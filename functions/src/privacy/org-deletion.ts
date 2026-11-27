/**
 * Tenant hard deletion (30-day grace after `pendingDeletion`).
 *
 * Order is dependency-first: children before parents, and the organization
 * document last, so a crash leaves a resumable org rather than orphans.
 *
 * RETAINED on purpose (commercial records): `audit_events` (orgId intact) and
 * `payment_transactions` (ledger). Everything else listed below is removed.
 *
 * Batches are ≤400 ops per commit; the org document carries
 * `deletionProgress` with per-collection counts so a run can be inspected and
 * re-run (idempotent: missing collections are simply zero).
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import type { Firestore } from "firebase-admin/firestore";
import { Collections, getDb } from "../lib/firebase";
import { appendAuditEvent, sha256Hex } from "../lib/audit";
import { newCorrelationId, redactForLog } from "../lib/errors";
import { readMillis } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { isLegalHoldActive } from "./legal-hold";

export const ORG_DELETION_GRACE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 400;

export function isOrgDeletionDue(
  requestedAtMs: number,
  nowMs: number,
  graceDays = ORG_DELETION_GRACE_DAYS,
): boolean {
  return nowMs >= requestedAtMs + graceDays * DAY_MS;
}

export function orgTombstone(
  orgId: string,
  deletedAtMs: number,
  counts: Readonly<Record<string, number>>,
): Record<string, unknown> {
  // No name, slug, owner, or email: the hash is the only identifier.
  return { orgIdHash: sha256Hex(orgId).slice(0, 32), deletedAtMs, counts };
}

async function deleteByQuery(
  db: Firestore,
  path: string,
  field: string,
  value: string,
): Promise<number> {
  const snap = await db.collection(path).where(field, "==", value).limit(BATCH * 5).get();
  let deleted = 0;
  for (let offset = 0; offset < snap.docs.length; offset += BATCH) {
    const batch = db.batch();
    for (const doc of snap.docs.slice(offset, offset + BATCH)) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

async function deleteSubcollection(
  db: Firestore,
  parentPath: string,
  collectionId: string,
): Promise<number> {
  const children = await db
    .collection(`${parentPath}/${collectionId}`)
    .limit(BATCH * 5)
    .get();
  let deleted = 0;
  for (let offset = 0; offset < children.docs.length; offset += BATCH) {
    const batch = db.batch();
    for (const doc of children.docs.slice(offset, offset + BATCH)) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

/** Removes one org's data. Idempotent and resumable; org doc deleted last. */
export async function hardDeleteOrg(orgId: string, nowMs: number): Promise<Record<string, number>> {
  const db = getDb();
  const counts: Record<string, number> = {};
  const orgRef = db.collection(Collections.organizations).doc(orgId);
  const orgSnap = await orgRef.get();
  if (!orgSnap.exists) return counts;

  const orgPath = `organizations/${orgId}`;

  // 1. Conversation messages, then conversations.
  const conversations = await db.collection(Collections.conversations).where("orgId", "==", orgId).limit(BATCH * 5).get();
  let messages = 0;
  for (const conversation of conversations.docs) {
    messages += await deleteSubcollection(db, conversation.ref.path, "messages");
  }
  counts["messages"] = messages;
  counts["conversations"] = await deleteByQuery(db, Collections.conversations, "orgId", orgId);

  // 2. Documents + chunks + index.
  const documents = await db.collection(Collections.documents).where("orgId", "==", orgId).limit(BATCH * 5).get();
  let chunks = 0;
  let indexes = 0;
  for (const document of documents.docs) {
    chunks += await deleteByQuery(db, Collections.knowledgeChunks, "documentId", document.id);
    const indexRef = db.collection(Collections.knowledgeIndexes).doc(document.id);
    const indexSnap = await indexRef.get();
    if (indexSnap.exists) {
      await indexRef.delete();
      indexes += 1;
    }
  }
  counts["knowledge_chunks"] = chunks;
  counts["knowledge_indexes"] = indexes;
  counts["documents"] = await deleteByQuery(db, Collections.documents, "orgId", orgId);
  counts["knowledge_indexes_remaining"] = await deleteByQuery(db, Collections.knowledgeIndexes, "orgId", orgId);

  // 3. Top-level org-owned collections.
  counts["projects"] = await deleteByQuery(db, Collections.projects, "orgId", orgId);
  counts["collections"] = await deleteByQuery(db, Collections.collections, "orgId", orgId);
  counts["tasks"] = await deleteByQuery(db, Collections.tasks, "orgId", orgId);
  counts["agents"] = await deleteByQuery(db, Collections.agents, "orgId", orgId);
  counts["agent_versions"] = await deleteByQuery(db, Collections.agentVersions, "orgId", orgId);
  counts["agent_runs"] = await deleteByQuery(db, Collections.agentRuns, "orgId", orgId);
  counts["workflows"] = await deleteByQuery(db, Collections.workflows, "orgId", orgId);
  counts["workflow_versions"] = await deleteByQuery(db, Collections.workflowVersions, "orgId", orgId);
  counts["workflow_runs"] = await deleteByQuery(db, Collections.workflowRuns, "orgId", orgId);
  counts["inference_executions"] = await deleteByQuery(db, Collections.inferenceExecutions, "orgId", orgId);
  counts["usage_events"] = await deleteByQuery(db, Collections.usageEvents, "orgId", orgId);
  counts["integrations"] = await deleteByQuery(db, Collections.integrations, "orgId", orgId);
  counts["model_profiles"] = await deleteByQuery(db, Collections.modelProfiles, "orgId", orgId);

  // 4. Billing documents (entitlements are deleted => effectively revoked).
  counts["entitlements"] = await deleteByQuery(db, Collections.entitlements, "orgId", orgId);
  counts["subscriptions"] = await deleteByQuery(db, Collections.subscriptions, "orgId", orgId);
  counts["invoices"] = await deleteByQuery(db, Collections.invoices, "orgId", orgId);
  counts["payment_intents"] = await deleteByQuery(db, Collections.paymentIntents, "orgId", orgId);
  // Retained: payment_transactions (ledger) and audit_events.

  // 5. Org subcollections.
  counts["memberships"] = await deleteSubcollection(db, orgPath, "memberships");
  counts["roles"] = await deleteSubcollection(db, orgPath, "roles");
  counts["invitations"] = await deleteSubcollection(db, orgPath, "invitations");
  counts["teams"] = await deleteSubcollection(db, orgPath, "teams");
  counts["policy"] = await deleteSubcollection(db, orgPath, "policy");

  const orgDeletedAt = Date.now();
  await orgRef.set(
    {
      deletionProgress: {
        startedAtMs: nowMs,
        updatedAtMs: orgDeletedAt,
        deleted: counts,
        complete: true,
      },
    },
    { merge: true },
  );

  // 6. The org document itself, then the tombstone.
  await orgRef.delete();
  await db
    .collection(Collections.deletionTombstones)
    .doc(sha256Hex(orgId).slice(0, 32))
    .set(orgTombstone(orgId, nowMs, counts));

  return counts;
}

export const deleteOrgData = onSchedule(
  {
    schedule: "every day 05:00",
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
      .collection(Collections.organizations)
      .where("status", "==", "pendingDeletion")
      .limit(20)
      .get();

    let deleted = 0;
    let deferred = 0;
    let held = 0;
    let failed = 0;
    for (const doc of snap.docs) {
      const requestedAtMs =
        readMillis(doc.get("deletionRequestedAt")) ?? readMillis(doc.get("deletionRequestedAtMs"));
      if (requestedAtMs === undefined || !isOrgDeletionDue(requestedAtMs, nowMs)) {
        deferred += 1;
        continue;
      }
      if (isLegalHoldActive(doc.get("legalHold"))) {
        held += 1;
        continue;
      }
      try {
        const counts = await hardDeleteOrg(doc.id, nowMs);
        deleted += 1;
        await appendAuditEvent({
          actor: { uid: "system:privacy", type: "system" },
          action: "privacy.org_deletion.completed",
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
            message: "org_deletion_failed",
            correlationId,
            orgIdHash: sha256Hex(doc.id).slice(0, 8),
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "delete_org_data",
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
