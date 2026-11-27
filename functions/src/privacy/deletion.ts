import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Account deletion: request → grace window → hard delete.
 *
 * The request is a *flag*, not a delete: data stays intact for
 * ACCOUNT_DELETION_GRACE_DAYS (30) so the user can change their mind and so
 * billing/legal references remain resolvable. The scheduled job then removes the
 * account's data in dependency order and leaves a tombstone that contains no PII
 * (only a hash of the uid and counts).
 *
 * Refresh tokens are revoked immediately (best-effort) and `resolveCaller`
 * refuses `pendingDeletion` profiles regardless.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { z } from "zod";
import { Collections, defaultBucketName, getAdminAuth, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent, sha256Hex } from "../lib/audit";
import { AurelithError, newCorrelationId, redactForLog } from "../lib/errors";
import { readMillis, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { isLegalHoldActive } from "./legal-hold";

export const ACCOUNT_DELETION_GRACE_DAYS = 30;
export const DELETION_BATCH = 400;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Pure: true once the grace window has elapsed. */
export function isDeletionDue(requestedAtMs: number, nowMs: number, graceDays = ACCOUNT_DELETION_GRACE_DAYS): boolean {
  return nowMs >= requestedAtMs + graceDays * DAY_MS;
}

/** Pure, non-PII tombstone payload. */
export function deletionTombstone(uid: string, deletedAtMs: number, counts: Readonly<Record<string, number>>): Record<string, unknown> {
  return {
    uidHash: sha256Hex(uid).slice(0, 32),
    deletedAtMs,
    counts,
    // No email, no display name, no IP: the hash is the only identifier.
  };
}

export const requestAccountDeletion = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  z.object({}).strict(),
  async ({ caller, correlationId, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: undefined,
      nowMs: Date.now(),
    });
    const db = getDb();
    const userRef = db.collection(Collections.users).doc(caller.uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Profile not found.", { reason: "profile_missing" });
    }
    const now = new Date(nowMs);
    await userRef.set(
      {
        status: "pendingDeletion",
        deletionRequestedAt: now,
        deletionRequestedAtMs: nowMs,
        updatedAt: now,
      },
      { merge: true },
    );

    let tokensRevoked = false;
    try {
      await getAdminAuth().revokeRefreshTokens(caller.uid);
      tokensRevoked = true;
    } catch (error) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "deletion_revoke_tokens_failed",
          correlationId,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
    }

    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "privacy.deletion.requested",
      targetPath: `${Collections.users}/${caller.uid}`,
      targetId: caller.uid,
      after: { status: "pendingDeletion", graceDays: ACCOUNT_DELETION_GRACE_DAYS },
      correlationId,
    });

    return {
      uid: caller.uid,
      status: "pendingDeletion" as const,
      deletionScheduledAtMs: nowMs + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS,
      tokensRevoked,
    };
  },
);

/** Cancels a pending deletion while the 30-day grace window is still open. */
export const cancelAccountDeletion = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true, allowPendingDeletion: true },
  z.object({}).strict(),
  async ({ caller, correlationId, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: undefined,
      nowMs: Date.now(),
    });
    const userRef = getDb().collection(Collections.users).doc(caller.uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Profile not found.", { reason: "profile_missing" });
    }

    const status = readString(snap.get("status")) ?? "active";
    if (status !== "pendingDeletion") {
      // Idempotent: cancelling an already-active account is a no-op success.
      if (status === "active") {
        return {
          uid: caller.uid,
          status: "active" as const,
          alreadyCancelled: true,
          cancelledAtMs: readMillis(snap.get("deletionCancelledAtMs")) ?? null,
        };
      }
      throw new AurelithError("DOCUMENT_INVALID", "Account is not pending deletion.", {
        reason: "not_pending_deletion",
        diagnostics: { status },
      });
    }

    const requestedAtMs =
      readMillis(snap.get("deletionRequestedAtMs")) ?? readMillis(snap.get("deletionRequestedAt"));
    if (requestedAtMs === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "Deletion request has no timestamp.", {
        reason: "deletion_request_missing",
      });
    }
    if (isDeletionDue(requestedAtMs, nowMs)) {
      throw new AurelithError("DOCUMENT_INVALID", "The deletion grace window has expired.", {
        reason: "deletion_grace_expired",
        diagnostics: { requestedAtMs },
      });
    }

    const now = new Date(nowMs);
    await userRef.set(
      {
        status: "active",
        deletionRequestedAt: null,
        deletionRequestedAtMs: null,
        deletionCancelledAtMs: nowMs,
        updatedAt: now,
      },
      { merge: true },
    );

    await appendAuditEvent({
      actor: { uid: caller.uid, type: "user" },
      action: "account.deletion.cancelled",
      targetPath: `${Collections.users}/${caller.uid}`,
      targetId: caller.uid,
      before: { status: "pendingDeletion", requestedAtMs },
      after: { status: "active", cancelledAtMs: nowMs },
      correlationId,
    });

    return { uid: caller.uid, status: "active" as const, alreadyCancelled: false, cancelledAtMs: nowMs };
  },
);

async function deleteQuery(collectionPath: string, uid: string, field: string): Promise<number> {
  const db = getDb();
  const snap = await db.collection(collectionPath).where(field, "==", uid).limit(DELETION_BATCH * 5).get();
  let deleted = 0;
  for (let offset = 0; offset < snap.docs.length; offset += DELETION_BATCH) {
    const batch = db.batch();
    for (const doc of snap.docs.slice(offset, offset + DELETION_BATCH)) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

/**
 * Hard delete in dependency order. Idempotent: missing documents are fine, and a
 * second run simply deletes nothing. Tenant-owned knowledge is *not* removed
 * (it belongs to the org), only the user's own artefacts.
 */
export async function hardDeleteUser(uid: string, nowMs: number): Promise<Record<string, number>> {
  const db = getDb();
  const counts: Record<string, number> = {};

  // 1. Conversations + their messages.
  const conversations = await db
    .collection(Collections.conversations)
    .where("createdBy", "==", uid)
    .limit(DELETION_BATCH * 5)
    .get();
  let messages = 0;
  for (const conversation of conversations.docs) {
    const page = await conversation.ref.collection("messages").limit(DELETION_BATCH * 5).get();
    for (let offset = 0; offset < page.docs.length; offset += DELETION_BATCH) {
      const batch = db.batch();
      for (const message of page.docs.slice(offset, offset + DELETION_BATCH)) {
        batch.delete(message.ref);
        messages += 1;
      }
      await batch.commit();
    }
    await conversation.ref.delete();
  }
  counts["conversations"] = conversations.size;
  counts["messages"] = messages;

  // 2. Delete only genuinely personal documents. Organization-owned knowledge is
  // retained and attribution is anonymized so shared citations do not disappear.
  const documents = await db.collection(Collections.documents).where("uploadedBy", "==", uid).limit(DELETION_BATCH * 5).get();
  let chunks = 0;
  let documentsDeleted = 0;
  let documentsAnonymized = 0;
  const deletedActor = `deleted:${sha256Hex(uid).slice(0, 24)}`;
  for (const document of documents.docs) {
    if (document.get("orgId") !== null) {
      await document.ref.update({ uploadedBy: deletedActor, updatedAt: new Date(nowMs) });
      documentsAnonymized += 1;
      continue;
    }
    const chunkPage = await db
      .collection(Collections.knowledgeChunks)
      .where("documentId", "==", document.id)
      .limit(DELETION_BATCH * 5)
      .get();
    for (let offset = 0; offset < chunkPage.docs.length; offset += DELETION_BATCH) {
      const batch = db.batch();
      for (const chunk of chunkPage.docs.slice(offset, offset + DELETION_BATCH)) {
        batch.delete(chunk.ref);
        chunks += 1;
      }
      await batch.commit();
    }
    await db.collection(Collections.knowledgeIndexes).doc(document.id).delete().catch(() => undefined);
    const storagePath = readString(document.get("storagePath"));
    if (storagePath !== undefined) {
      await getAdminStorage().bucket(defaultBucketName()).file(storagePath).delete().catch(() => undefined);
    }
    await document.ref.delete();
    documentsDeleted += 1;
  }
  counts["documents"] = documentsDeleted;
  counts["documents_anonymized"] = documentsAnonymized;
  counts["knowledge_chunks"] = chunks;

  // 3. Tasks, agents, runs, notifications, usage, exports.
  counts["tasks"] = await deleteQuery(Collections.tasks, uid, "createdBy");
  counts["agents"] = await deleteQuery(Collections.agents, uid, "createdBy");
  counts["agent_runs"] = await deleteQuery(Collections.agentRuns, uid, "uid");
  counts["notifications"] = await deleteQuery(Collections.notifications, uid, "uid");
  counts["usage_events"] = await deleteQuery(Collections.usageEvents, uid, "uid");

  const tasks = await db.collection(Collections.exportTasks(uid)).limit(50).get();
  for (const task of tasks.docs) {
    const taskId = task.id;
    await getAdminStorage()
      .bucket(defaultBucketName())
      .file(`users/${uid}/exports/${taskId}.zip`)
      .delete()
      .catch(() => undefined);
    await task.ref.delete();
  }
  counts["export_tasks"] = tasks.size;

  // 4. The profile itself, then the tombstone (no PII).
  await db.collection(Collections.users).doc(uid).delete();
  counts["profile"] = 1;
  await db
    .collection(Collections.deletionTombstones)
    .doc(sha256Hex(uid).slice(0, 32))
    .set(deletionTombstone(uid, nowMs, counts));

  return counts;
}

export const deleteAccountData = onSchedule(
  {
    schedule: "every day 04:30",
    timeZone: "UTC",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "1GiB",
    retryCount: 0,
  },
  async () => {
    const db = getDb();
    const nowMs = Date.now();
    const correlationId = newCorrelationId();
    const snap = await db
      .collection(Collections.users)
      .where("status", "==", "pendingDeletion")
      .limit(50)
      .get();

    let deleted = 0;
    let deferred = 0;
    let held = 0;
    let failed = 0;
    for (const doc of snap.docs) {
      const requestedAtMs =
        readMillis(doc.get("deletionRequestedAt")) ?? readMillis(doc.get("deletionRequestedAtMs"));
      if (requestedAtMs === undefined || !isDeletionDue(requestedAtMs, nowMs)) {
        deferred += 1;
        continue;
      }
      if (isLegalHoldActive(doc.get("legalHold"))) {
        held += 1;
        continue;
      }
      try {
        const counts = await hardDeleteUser(doc.id, nowMs);
        deleted += 1;
        await appendAuditEvent({
          actor: { uid: "system:privacy", type: "system" },
          action: "privacy.deletion.completed",
          targetPath: `${Collections.deletionTombstones}/${sha256Hex(doc.id).slice(0, 32)}`,
          targetId: sha256Hex(doc.id).slice(0, 32),
          after: { counts },
          correlationId,
        });
      } catch (error) {
        failed += 1;
        console.error(
          JSON.stringify({
            severity: "ERROR",
            message: "account_deletion_failed",
            correlationId,
            uidHash: sha256Hex(doc.id).slice(0, 8),
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "delete_account_data",
        correlationId,
        scanned: snap.size,
        deleted,
        deferred,
        held,
        failed,
      }),
    );
  },
);
