/** Server-only agent draft creation with transactional plan-cap enforcement. */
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

export const AGENTS_CREATE_ENTITLEMENT = "agents.create";
const idempotencyKeySchema = z.string().trim().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/);

export const agentDraftCreateSchema = z.object({
  orgId: documentIdSchema(),
  idempotencyKey: idempotencyKeySchema,
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1_200).default(""),
  instructions: z.string().trim().min(1).max(8_000),
  toolPermissions: z.array(z.string().trim().min(1).max(80)).max(24).default([]),
  memoryScope: z.enum(["none", "run", "conversation", "project"]),
}).strict();

export function agentDefinitionId(orgId: string, idempotencyKey: string): string {
  return createHash("sha256").update(`agents\n${orgId}\n${idempotencyKey}`).digest("hex").slice(0, 32);
}

export const createAgentDraft = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  agentDraftCreateSchema,
  async ({ caller, data, authz, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
    const verdict = evaluateEntitlement(
      await authz.getEntitlementsForOrg(data.orgId),
      { key: AGENTS_CREATE_ENTITLEMENT, units: 1 },
      nowMs,
    );
    if (!verdict.allowed) {
      throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
        reason: "missing_agents_create",
        diagnostics: { key: AGENTS_CREATE_ENTITLEMENT },
      });
    }

    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const agentRef = db.collection(Collections.agents).doc(agentDefinitionId(data.orgId, data.idempotencyKey));
    const fingerprint = sha256Hex(canonicalize(data));
    const result = await db.runTransaction(async (tx) => {
      // Every create for this tenant takes the same document lock before counting.
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists || orgSnap.get("status") !== "active") {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "org_not_active" });
      }
      const existing = await tx.get(agentRef);
      if (existing.exists) {
        if (existing.get("orgId") !== data.orgId || existing.get("deletedAt") !== null) {
          throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "definition_id_conflict" });
        }
        if (existing.get("createFingerprint") !== fingerprint) {
          throw new AurelithError("SYNC_CONFLICT", "Idempotency key was already used for another draft.", {
            reason: "idempotency_payload_mismatch",
          });
        }
        return { agentId: agentRef.id, duplicate: true };
      }

      const count = await tx.get(
        db.collection(Collections.agents).where("orgId", "==", data.orgId).where("deletedAt", "==", null),
      );
      assertCreateWithinPlanLimit({
        kind: "agents",
        planId: readString(orgSnap.get("planId")) ?? readString(orgSnap.get("planKey")) ?? readString(orgSnap.get("plan")),
        activeCount: count.size,
      });
      const auditTail = await readAuditTail(tx, data.orgId);
      const now = new Date(nowMs);
      const document = {
        agentId: agentRef.id,
        orgId: data.orgId,
        name: data.name,
        description: data.description,
        status: "draft",
        createdBy: caller.uid,
        config: {
          instructions: data.instructions,
          toolPermissions: [...data.toolPermissions],
          memoryScope: data.memoryScope,
        },
        createFingerprint: fingerprint,
        idempotencyKey: data.idempotencyKey,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      tx.create(agentRef, document);
      writeAuditEvent(tx, {
        orgId: data.orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "agent.created",
        targetPath: `${Collections.agents}/${agentRef.id}`,
        targetId: agentRef.id,
        after: { status: "draft", name: data.name },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      }, auditTail);
      return { agentId: agentRef.id, duplicate: false };
    });
    return result;
  },
);
