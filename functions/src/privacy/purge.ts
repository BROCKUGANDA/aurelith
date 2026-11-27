/**
 * Retention sweeper (daily).
 *
 * Boundaries are inclusive-of-expiry: a record created exactly `retentionDays`
 * ago is expired (`now - createdAt >= retention`). That makes the rule testable
 * at the boundary instead of depending on sub-second jitter.
 *
 * Never touched here: billing (`invoices`, `payment_*`, `subscriptions`),
 * entitlements, and audit events newer than AUDIT_RETENTION_DAYS.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { newCorrelationId, redactForLog } from "../lib/errors";
import { readMillis, readNumber, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { isLegalHoldActive } from "./legal-hold";
import { isVoiceArtefactExpired } from "../voice/probe";
import {
  VOICE_RETENTION_DAYS_DEFAULT,
  VOICE_RETENTION_DAYS_MAX,
  VOICE_RETENTION_DAYS_MIN,
} from "../voice/types";

export const AUDIT_RETENTION_DAYS = 400;
export const DEFAULT_ORG_RETENTION_DAYS = 365;
export const RETENTION_MIN_DAYS = 7;
export const RETENTION_MAX_DAYS = 365;
export const EXPORT_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Voice audio (uploads + synthesized output) defaults to 30 days. */
export const VOICE_RETENTION_ENV = "AURELITH_VOICE_RETENTION_DAYS";
/** Bounded so one org cannot monopolise the daily sweep. */
export const VOICE_PURGE_MAX_OBJECTS_PER_ORG = 500;

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 400;

/** Pure: expired once `now - createdAt >= retention` (boundary inclusive). */
export function isExpired(createdAtMs: number, retentionDays: number, nowMs: number): boolean {
  return nowMs - createdAtMs >= retentionDays * DAY_MS;
}

/** Pure: clamp a stored retention value into the allowed window. */
export function normaliseRetentionDays(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_ORG_RETENTION_DAYS;
  return Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, Math.floor(value)));
}

/** Pure: clamp voice retention into 1–365 days (default 30). */
export function normaliseVoiceRetentionDays(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return VOICE_RETENTION_DAYS_DEFAULT;
  return Math.min(
    VOICE_RETENTION_DAYS_MAX,
    Math.max(VOICE_RETENTION_DAYS_MIN, Math.floor(value)),
  );
}

/** Reads `AURELITH_VOICE_RETENTION_DAYS`; unset/invalid falls back to 30. */
export function voiceRetentionDaysFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env[VOICE_RETENTION_ENV];
  if (raw === undefined || raw.trim() === "") return VOICE_RETENTION_DAYS_DEFAULT;
  const parsed = Number(raw.trim());
  return normaliseVoiceRetentionDays(Number.isFinite(parsed) ? parsed : undefined);
}

export interface VoiceObjectTimes {
  readonly path: string;
  readonly updatedAtMs: number;
}

/** Pure: the subset of voice objects whose retention window has elapsed. */
export function selectExpiredVoiceObjects(
  objects: readonly VoiceObjectTimes[],
  retentionDays: number,
  nowMs: number,
): readonly VoiceObjectTimes[] {
  return objects.filter((object) =>
    isVoiceArtefactExpired(object.updatedAtMs, retentionDays, nowMs),
  );
}

export interface PurgeSummary {
  readonly orgsScanned: number;
  readonly documentsDeleted: number;
  readonly conversationsDeleted: number;
  readonly invitationsDeleted: number;
  readonly exportsDeleted: number;
  readonly exportUrlsStripped: number;
  readonly auditEventsDeleted: number;
  readonly approvalsExpired: number;
  readonly voiceObjectsDeleted: number;
}

export async function purgeOnce(nowMs: number, correlationId: string): Promise<PurgeSummary> {
  const db = getDb();
  const summary = {
    orgsScanned: 0,
    documentsDeleted: 0,
    conversationsDeleted: 0,
    invitationsDeleted: 0,
    exportsDeleted: 0,
    exportUrlsStripped: 0,
    auditEventsDeleted: 0,
    approvalsExpired: 0,
    voiceObjectsDeleted: 0,
  };
  const voiceRetentionDays = voiceRetentionDaysFromEnv();

  // ---- org-scoped retention ----
  const orgs = await db.collection(Collections.organizations).limit(100).get();
  let heldOrgs = 0;
  for (const org of orgs.docs) {
    if (isLegalHoldActive(org.get("legalHold"))) {
      heldOrgs += 1;
      continue;
    }
    summary.orgsScanned += 1;
    const retentionDays = normaliseRetentionDays(readNumber(org.get("retentionDays")));
    const cutoffMs = nowMs - retentionDays * DAY_MS;

    const expiredDocs = await db
      .collection(Collections.documents)
      .where("orgId", "==", org.id)
      .where("createdAt", "<", new Date(cutoffMs))
      .limit(BATCH)
      .get();
    for (const doc of expiredDocs.docs) {
      const chunks = await db
        .collection(Collections.knowledgeChunks)
        .where("documentId", "==", doc.id)
        .limit(BATCH)
        .get();
      const batch = db.batch();
      for (const chunk of chunks.docs) batch.delete(chunk.ref);
      batch.delete(doc.ref);
      batch.delete(db.collection(Collections.knowledgeIndexes).doc(doc.id));
      await batch.commit().catch(() => undefined);
      summary.documentsDeleted += 1;
    }

    const expiredConversations = await db
      .collection(Collections.conversations)
      .where("orgId", "==", org.id)
      .where("createdAt", "<", new Date(cutoffMs))
      .limit(BATCH)
      .get();
    for (const conversation of expiredConversations.docs) {
      const messages = await conversation.ref.collection("messages").limit(BATCH).get();
      const batch = db.batch();
      for (const message of messages.docs) batch.delete(message.ref);
      batch.delete(conversation.ref);
      await batch.commit().catch(() => undefined);
      summary.conversationsDeleted += 1;
    }

    // ---- voice artefacts (module K): flat prefix, 30-day default ----
    const voicePrefix = `orgs/${org.id}/voice/`;
    const bucket = getAdminStorage().bucket(defaultBucketName());
    const [voiceFiles] = await bucket.getFiles({
      prefix: voicePrefix,
      maxResults: VOICE_PURGE_MAX_OBJECTS_PER_ORG,
    });
    const voiceObjects = voiceFiles.flatMap((file) => {
      const updated = file.metadata.updated ?? file.metadata.timeCreated;
      const updatedAtMs = typeof updated === "string" ? Date.parse(updated) : NaN;
      return Number.isFinite(updatedAtMs) ? [{ path: file.name, updatedAtMs }] : [];
    });
    for (const object of selectExpiredVoiceObjects(voiceObjects, voiceRetentionDays, nowMs)) {
      try {
        await bucket.file(object.path).delete();
        summary.voiceObjectsDeleted += 1;
      } catch (error) {
        console.error(
          JSON.stringify({
            severity: "WARNING",
            message: "voice_artefact_delete_failed",
            path: object.path,
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }
  }

  // ---- expired invitations (pending only) ----
  const invitations = await db
    .collectionGroup("invitations")
    .where("status", "==", "pending")
    .where("expiresAtMs", "<", nowMs)
    .limit(BATCH)
    .get();
  if (invitations.size > 0) {
    const batch = db.batch();
    for (const invite of invitations.docs) batch.delete(invite.ref);
    await batch.commit();
    summary.invitationsDeleted = invitations.size;
  }

  // ---- expired export artefacts ----
  const exportTasks = await db.collectionGroup("export_tasks").limit(BATCH).get();
  for (const task of exportTasks.docs) {
    // A signed URL must not outlive its expiry on a readable task document.
    const urlExpiresAtMs = readMillis(task.get("downloadUrlExpiresAtMs"));
    const hasUrl = readString(task.get("downloadUrl")) !== undefined;
    if (hasUrl && urlExpiresAtMs !== undefined && urlExpiresAtMs <= nowMs) {
      await task.ref.set(
        { downloadUrl: null, downloadUrlExpiresAtMs: null, updatedAt: new Date(nowMs) },
        { merge: true },
      );
      summary.exportUrlsStripped += 1;
    }
    const completedAtMs = readMillis(task.get("completedAtMs")) ?? readMillis(task.get("requestedAt"));
    if (completedAtMs === undefined || nowMs - completedAtMs < EXPORT_RETENTION_MS) continue;
    const path = readString(task.get("path"));
    if (path !== undefined) {
      await getAdminStorage().bucket(defaultBucketName()).file(path).delete().catch(() => undefined);
    }
    await task.ref.delete();
    summary.exportsDeleted += 1;
  }

  // ---- expired workflow approvals (paused runs) ----
  const pausedRuns = await db
    .collection(Collections.workflowRuns)
    .where("status", "==", "paused")
    .limit(100)
    .get();
  for (const run of pausedRuns.docs) {
    const approvals = Array.isArray(run.get("approvals")) ? (run.get("approvals") as unknown[]) : [];
    let changed = false;
    const updated = approvals.map((entry) => {
      if (typeof entry !== "object" || entry === null) return entry;
      const record = entry as Record<string, unknown>;
      const expiresAtMs = readNumber(record["expiresAtMs"]);
      if (record["status"] !== "pending" || expiresAtMs === undefined || expiresAtMs > nowMs) return entry;
      changed = true;
      summary.approvalsExpired += 1;
      return { ...record, status: "expired", decidedAt: new Date(nowMs) };
    });
    if (changed) {
      await run.ref.update({
        status: "failed",
        phase: "REJECTED",
        errorCode: "AGENT_TIMEOUT",
        approvals: updated,
        endedAt: new Date(nowMs),
        updatedAt: new Date(nowMs),
      });
    }
  }

  // ---- audit retention (never before the window) ----
  const auditCutoff = new Date(nowMs - AUDIT_RETENTION_DAYS * DAY_MS);
  const oldAudit = await db
    .collection(Collections.auditEvents)
    .where("createdAt", "<", auditCutoff)
    .limit(BATCH)
    .get();
  if (oldAudit.size > 0) {
    const batch = db.batch();
    for (const event of oldAudit.docs) batch.delete(event.ref);
    await batch.commit();
    summary.auditEventsDeleted = oldAudit.size;
  }

  console.log(
    JSON.stringify({
      severity: "INFO",
      message: "purge_expired_data",
      correlationId,
      ...summary,
      heldOrgs,
    }),
  );
  return summary;
}

export const purgeExpiredData = onSchedule(
  {
    schedule: "every day 04:00",
    timeZone: "UTC",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "1GiB",
    retryCount: 0,
  },
  async () => {
    try {
      await purgeOnce(Date.now(), newCorrelationId());
    } catch (error) {
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "purge_expired_data_failed",
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
      throw error;
    }
  },
);
