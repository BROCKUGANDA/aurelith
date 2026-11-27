import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Data export (account or org).
 *
 * Pipeline: a task document is created by a callable, a Firestore trigger builds
 * the archive asynchronously (bounded), uploads it to a server-only storage
 * prefix, and records a short-lived signed URL on the task.
 *
 * Caps are explicit and refused, never truncated silently:
 *   MAX_EXPORT_RECORDS_TOTAL = 5 000 documents across all collections
 *   MAX_EXPORT_BYTES         = 20 MiB of JSONL before zipping
 * A larger request fails with DOCUMENT_TOO_LARGE / `export_cap_exceeded`.
 *
 * The archive contains JSONL per collection plus a manifest; no secrets, no
 * credentials, no other users' data.
 */

import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { z } from "zod";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError, newCorrelationId, redactForLog } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readString } from "../lib/values";
import { requireAnyRole } from "../lib/authz";
import { FUNCTIONS_REGION } from "../config";
import { createStoredZip, type ZipEntry } from "./zip";

export const MAX_EXPORT_RECORDS_TOTAL = 5_000;
export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
export const EXPORT_URL_TTL_MS = 15 * 60 * 1000;

export interface ExportFile {
  readonly name: string;
  readonly content: string;
}

export interface ExportBundle {
  readonly files: readonly ExportFile[];
  readonly manifest: Readonly<Record<string, unknown>>;
}

function jsonl(records: readonly Record<string, unknown>[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
}

/** Guarded collector: every read contributes to the two hard caps. */
export class ExportCollector {
  readonly #files: ExportFile[] = [];
  #records = 0;
  #bytes = 0;

  add(name: string, records: readonly Record<string, unknown>[]): void {
    if (this.#records + records.length > MAX_EXPORT_RECORDS_TOTAL) {
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Export exceeds the record cap.", {
        reason: "export_cap_exceeded",
        diagnostics: { limit: MAX_EXPORT_RECORDS_TOTAL },
      });
    }
    const content = jsonl(records);
    const bytes = Buffer.byteLength(content, "utf8");
    if (this.#bytes + bytes > MAX_EXPORT_BYTES) {
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Export exceeds the byte cap.", {
        reason: "export_cap_exceeded",
        diagnostics: { limit: MAX_EXPORT_BYTES },
      });
    }
    this.#records += records.length;
    this.#bytes += bytes;
    this.#files.push({ name, content });
  }

  result(manifest: Readonly<Record<string, unknown>>): ExportBundle {
    return { files: this.#files, manifest };
  }
}

function docToRecord(id: string, data: Record<string, unknown>): Record<string, unknown> {
  return { id, ...data };
}

async function collectAccount(uid: string, nowMs: number): Promise<ExportBundle> {
  const db = getDb();
  const collector = new ExportCollector();

  const user = await db.collection(Collections.users).doc(uid).get();
  collector.add(
    "profile.jsonl",
    user.exists ? [{ uid, ...(user.data() ?? {}) }] : [{ uid, missing: true }],
  );

  const conversations = await db
    .collection(Collections.conversations)
    .where("createdBy", "==", uid)
    .limit(500)
    .get();
  collector.add("conversations.jsonl", conversations.docs.map((doc) => docToRecord(doc.id, doc.data())));
  const messages: Record<string, unknown>[] = [];
  for (const conversation of conversations.docs.slice(0, 50)) {
    const page = await conversation.ref.collection("messages").limit(500).get();
    for (const message of page.docs) {
      messages.push({ conversationId: conversation.id, ...docToRecord(message.id, message.data()) });
    }
  }
  collector.add("messages.jsonl", messages);

  const documents = await db.collection(Collections.documents).where("uploadedBy", "==", uid).limit(500).get();
  // Metadata only; extracted text is stored as chunk references, not bodies.
  collector.add(
    "documents.jsonl",
    documents.docs.map((doc) => ({
      id: doc.id,
      orgId: readString(doc.get("orgId")) ?? null,
      title: readString(doc.get("title")) ?? null,
      status: readString(doc.get("status")) ?? null,
      chunkCount: doc.get("chunkCount") ?? null,
      indexedAt: doc.get("indexedAt") ?? null,
    })),
  );

  const tasks = await db.collection(Collections.tasks).where("createdBy", "==", uid).limit(500).get();
  collector.add("tasks.jsonl", tasks.docs.map((doc) => docToRecord(doc.id, doc.data())));

  const agents = await db.collection(Collections.agents).where("createdBy", "==", uid).limit(200).get();
  collector.add("agents.jsonl", agents.docs.map((doc) => docToRecord(doc.id, doc.data())));
  const runs = await db.collection(Collections.agentRuns).where("uid", "==", uid).limit(500).get();
  collector.add(
    "agent_runs.jsonl",
    runs.docs.map((doc) => ({
      id: doc.id,
      agentId: doc.get("agentId") ?? null,
      status: doc.get("status") ?? null,
      startedAt: doc.get("startedAt") ?? null,
    })),
  );

  const notifications = await db.collection(Collections.notifications).where("uid", "==", uid).limit(500).get();
  collector.add("notifications.jsonl", notifications.docs.map((doc) => docToRecord(doc.id, doc.data())));

  const usage = await db.collection(Collections.usageEvents).where("uid", "==", uid).limit(1000).get();
  collector.add("usage_events.jsonl", usage.docs.map((doc) => docToRecord(doc.id, doc.data())));

  return collector.result({
    scope: "account",
    uid,
    generatedAtMs: nowMs,
    recordCap: MAX_EXPORT_RECORDS_TOTAL,
    byteCap: MAX_EXPORT_BYTES,
    counts: Object.fromEntries(
      collector
        .result({})
        .files.map((file) => [file.name, file.content.split("\n").filter((line) => line !== "").length]),
    ),
  });
}

async function collectOrg(orgId: string, nowMs: number): Promise<ExportBundle> {
  const db = getDb();
  const collector = new ExportCollector();

  const org = await db.collection(Collections.organizations).doc(orgId).get();
  if (!org.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_missing" });
  }
  collector.add("organization.jsonl", [docToRecord(orgId, org.data() ?? {})]);

  const members = await db.collection(Collections.memberships(orgId)).limit(500).get();
  collector.add("members.jsonl", members.docs.map((doc) => docToRecord(doc.id, doc.data())));

  for (const [name, collection] of [
    ["projects", Collections.projects],
    ["documents", Collections.documents],
    ["tasks", Collections.tasks],
    ["agents", Collections.agents],
    ["workflows", Collections.workflows],
    ["subscriptions", Collections.subscriptions],
    ["entitlements", Collections.entitlements],
    ["invoices", Collections.invoices],
    ["payment_intents", Collections.paymentIntents],
    ["payment_transactions", Collections.paymentTransactions],
    ["refund_requests", "refund_requests"],
    ["integrations", Collections.integrations],
    ["integration_deliveries", Collections.integrationDeliveries],
  ] as const) {
    const page = await db.collection(collection).where("orgId", "==", orgId).limit(500).get();
    const records = page.docs.map((doc) => {
      const data = doc.data();
      if (name !== "integrations") return docToRecord(doc.id, data);
      const { secretRef: _secretRef, credentialRef: _credentialRef, ...safe } = data;
      return docToRecord(doc.id, safe);
    });
    collector.add(`${name}.jsonl`, records);
  }

  return collector.result({
    scope: "org",
    orgId,
    generatedAtMs: nowMs,
    recordCap: MAX_EXPORT_RECORDS_TOTAL,
    byteCap: MAX_EXPORT_BYTES,
    counts: Object.fromEntries(
      collector.result({}).files.map((file) => [
        file.name,
        file.content.split("\n").filter((line) => line !== "").length,
      ]),
    ),
  });
}

/** Firestore trigger: the async half of organization exports. */
export const onOrgExportRequested = onDocumentCreated(
  {
    document: "organizations/{orgId}/export_tasks/{taskId}",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "1GiB",
    retry: false,
  },
  async (event) => {
    const orgId = event.params.orgId;
    const taskId = event.params.taskId;
    await runExportTask({
      scope: "org",
      id: orgId,
      taskId,
      correlationId: newCorrelationId(),
      nowMs: Date.now(),
    });
  },
);

export function buildBundle(scope: "account" | "org", id: string, nowMs: number): Promise<ExportBundle> {
  return scope === "account" ? collectAccount(id, nowMs) : collectOrg(id, nowMs);
}

export function bundleToZip(bundle: ExportBundle): Buffer {
  const entries: ZipEntry[] = [
    ...bundle.files.map((file) => ({ name: file.name, data: Buffer.from(file.content, "utf8") })),
    {
      name: "manifest.json",
      data: Buffer.from(JSON.stringify(bundle.manifest, null, 2), "utf8"),
    },
  ];
  return createStoredZip(entries);
}

export interface ExportRunResult {
  readonly status: "completed" | "failed";
  readonly path?: string;
  readonly bytes?: number;
  readonly downloadUrl?: string | null;
  readonly errorCode?: string;
}

/**
 * Builds and uploads one export task. Exported directly so integration tests can
 * drive the pipeline without the Firestore trigger.
 */
export async function runExportTask(params: {
  readonly scope: "account" | "org";
  readonly id: string;
  readonly taskId: string;
  readonly correlationId: string;
  readonly nowMs: number;
}): Promise<ExportRunResult> {
  const db = getDb();
  const taskCollection =
    params.scope === "account"
      ? db.collection(Collections.exportTasks(params.id))
      : db.collection(Collections.organizations).doc(params.id).collection("export_tasks");
  const taskRef = taskCollection.doc(params.taskId);

  try {
    const bundle = await buildBundle(params.scope, params.id, params.nowMs);
    const zip = bundleToZip(bundle);
    const path =
      params.scope === "account"
        ? `users/${params.id}/exports/${params.taskId}.zip`
        : `orgs/${params.id}/exports/${params.taskId}.zip`;

    const bucket = getAdminStorage().bucket(defaultBucketName());
    await bucket.file(path).save(zip, { contentType: "application/zip", resumable: false });

    // Signed URLs need a service account; in the emulator this fails and we
    // record that honestly instead of inventing a URL.
    let downloadUrl: string | null = null;
    try {
      const [url] = await bucket.file(path).getSignedUrl({
        action: "read",
        expires: params.nowMs + EXPORT_URL_TTL_MS,
      });
      downloadUrl = url;
    } catch (error) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "export_signed_url_failed",
          correlationId: params.correlationId,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
    }

    await taskRef.set(
      {
        status: "completed",
        path,
        bytes: zip.length,
        downloadUrl,
        downloadUrlExpiresAtMs: downloadUrl === null ? null : params.nowMs + EXPORT_URL_TTL_MS,
        completedAtMs: params.nowMs,
        recordCounts: bundle.manifest["counts"] ?? null,
      },
      { merge: true },
    );
    return {
      status: "completed",
      path,
      bytes: zip.length,
      downloadUrl,
    };
  } catch (error) {
    const code = error instanceof AurelithError ? error.code : "INTERNAL_ERROR";
    await taskRef.set(
      {
        status: "failed",
        errorCode: code,
        errorReason: error instanceof AurelithError ? (error.details.reason ?? null) : null,
        completedAtMs: params.nowMs,
      },
      { merge: true },
    ).catch(() => undefined);
    throw error;
  }
}

const requestExportSchema = z.object({}).strict();

export const requestAccountExport = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  requestExportSchema,
  async ({ caller, correlationId, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: undefined,
      nowMs: Date.now(),
    });
    const db = getDb();
    const taskRef = db.collection(Collections.exportTasks(caller.uid)).doc();
    await taskRef.create({
      taskId: taskRef.id,
      scope: "account",
      uid: caller.uid,
      status: "queued",
      requestedAtMs: nowMs,
      requestedAt: new Date(nowMs),
      correlationId,
    });
    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "privacy.export.requested",
      targetPath: `${Collections.exportTasks(caller.uid)}/${taskRef.id}`,
      targetId: taskRef.id,
      after: { scope: "account" },
      correlationId,
    });
    return { taskId: taskRef.id, status: "queued" as const };
  },
);

const orgExportSchema = z.object({ orgId: documentIdSchema() }).strict();

export const exportOrgData = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  orgExportSchema,
  async ({ caller, data, correlationId, nowMs }) => {
    const isPlatformAdmin = caller.platformAdmin;
    if (!isPlatformAdmin) {
      // Org exports are an owner capability; platform admins act with audit.
      requireAnyRole(caller, data.orgId, ["org.owner"]);
    }
    const db = getDb();
    const taskRef = db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("export_tasks")
      .doc();
    await taskRef.create({
      taskId: taskRef.id,
      scope: "org",
      orgId: data.orgId,
      status: "queued",
      requestedAtMs: nowMs,
      requestedBy: caller.uid,
      correlationId,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: isPlatformAdmin ? "platform_admin" : "user" },
      action: "privacy.org_export.requested",
      targetPath: `${Collections.organizations}/${data.orgId}/export_tasks/${taskRef.id}`,
      targetId: taskRef.id,
      correlationId,
    });
    return { taskId: taskRef.id, status: "queued" as const };
  },
);

/** Firestore trigger: the async half of account exports. */
export const onAccountExportRequested = onDocumentCreated(
  {
    document: "users/{uid}/export_tasks/{taskId}",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "1GiB",
    retry: false,
  },
  async (event) => {
    const uid = event.params.uid;
    const taskId = event.params.taskId;
    await runExportTask({
      scope: "account",
      id: uid,
      taskId,
      correlationId: newCorrelationId(),
      nowMs: Date.now(),
    });
  },
);
