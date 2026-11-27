/** Server-only workflow draft creation with transactional plan-cap enforcement. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalize, readAuditTail, sha256Hex, writeAuditEvent } from "../lib/audit";
import { CONTRIBUTOR_ROLE_KEYS, evaluateEntitlement, requireAnyRole } from "../lib/authz";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { Collections, getDb } from "../lib/firebase";
import { documentIdSchema } from "../lib/validation";
import { readString } from "../lib/values";
import { assertCreateWithinPlanLimit } from "./usage";
import { workflowDefinitionSchema } from "../workflows/types";

export const WORKFLOWS_CREATE_ENTITLEMENT = "workflows.create";
const idempotencyKeySchema = z.string().trim().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/);

export const workflowDraftCreateSchema = z.object({
  orgId: documentIdSchema(),
  idempotencyKey: idempotencyKeySchema,
  draft: workflowDefinitionSchema,
}).strict();

export function workflowDefinitionId(orgId: string, idempotencyKey: string): string {
  return createHash("sha256").update(`workflows\n${orgId}\n${idempotencyKey}`).digest("hex").slice(0, 32);
}

export const createWorkflowDraft = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  workflowDraftCreateSchema,
  async ({ caller, data, authz, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
    const verdict = evaluateEntitlement(
      await authz.getEntitlementsForOrg(data.orgId),
      { key: WORKFLOWS_CREATE_ENTITLEMENT, units: 1 },
      nowMs,
    );
    if (!verdict.allowed) {
      throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
        reason: "missing_workflows_create",
        diagnostics: { key: WORKFLOWS_CREATE_ENTITLEMENT },
      });
    }

    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const workflowRef = db.collection(Collections.workflows)
      .doc(workflowDefinitionId(data.orgId, data.idempotencyKey));
    const fingerprint = sha256Hex(canonicalize(data));
    const result = await db.runTransaction(async (tx) => {
      // The shared organization lock serializes both agent and workflow creates.
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists || orgSnap.get("status") !== "active") {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "org_not_active" });
      }
      const existing = await tx.get(workflowRef);
      if (existing.exists) {
        if (existing.get("orgId") !== data.orgId || existing.get("deletedAt") !== null) {
          throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "definition_id_conflict" });
        }
        if (existing.get("createFingerprint") !== fingerprint) {
          throw new AurelithError("SYNC_CONFLICT", "Idempotency key was already used for another draft.", {
            reason: "idempotency_payload_mismatch",
          });
        }
        return { workflowId: workflowRef.id, duplicate: true };
      }

      const count = await tx.get(
        db.collection(Collections.workflows).where("orgId", "==", data.orgId).where("deletedAt", "==", null),
      );
      assertCreateWithinPlanLimit({
        kind: "workflows",
        planId: readString(orgSnap.get("planId")) ?? readString(orgSnap.get("planKey")) ?? readString(orgSnap.get("plan")),
        activeCount: count.size,
      });
      const auditTail = await readAuditTail(tx, data.orgId);
      const now = new Date(nowMs);
      tx.create(workflowRef, {
        workflowId: workflowRef.id,
        orgId: data.orgId,
        name: data.draft.name,
        description: data.draft.description ?? "",
        status: "draft",
        draft: data.draft,
        publishedVersion: 0,
        publishedVersionId: null,
        currentVersionId: null,
        createdBy: caller.uid,
        createFingerprint: fingerprint,
        idempotencyKey: data.idempotencyKey,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      writeAuditEvent(tx, {
        orgId: data.orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "workflow.created",
        targetPath: `${Collections.workflows}/${workflowRef.id}`,
        targetId: workflowRef.id,
        after: { status: "draft", name: data.draft.name, trigger: data.draft.trigger },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      }, auditTail);
      return { workflowId: workflowRef.id, duplicate: false };
    });
    return result;
  },
);
