/**
 * Collection sharing + org activity.
 *
 * Storage shape: `collections/{id}.shares` is a single MAP with two key forms:
 *   - `user_<uid>`   — a direct grant;
 *   - `team_<teamId>` — a team grant, expanded to current members at read time.
 * An array of maps is not iterable in Firestore rules, so a map is the only
 * enforceable shape. Direct grants are rule-enforced (`shareAccess`); team
 * membership cannot be expressed in rules, so **team-granted reads are
 * callable-served** (search/list) and documented as such. Team membership is
 * never frozen into the share: adding/removing a member changes visibility
 * immediately.
 *
 * Only org admins may grant/revoke; clients can never write `shares` (rules).
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, requireAnyRole, requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { readString } from "../lib/values";

const shareSchema = z
  .object({
    collectionId: documentIdSchema(),
    target: z
      .object({ kind: z.enum(["team", "user"]), id: documentIdSchema() })
      .strict(),
    access: z.enum(["view", "edit"]),
  })
  .strict();

const revokeSchema = z
  .object({
    collectionId: documentIdSchema(),
    target: z.object({ kind: z.enum(["team", "user"]), id: documentIdSchema() }).strict(),
  })
  .strict();

const activitySchema = z
  .object({
    orgId: documentIdSchema(),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().max(200).optional(),
    filters: z
      .object({
        actions: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
        actorUid: documentIdSchema().optional(),
        fromMs: z.number().int().min(0).optional(),
        toMs: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function encodeActivityCursor(createdAtMs: number, seq: number): string {
  return Buffer.from(JSON.stringify({ t: createdAtMs, s: seq }), "utf8").toString("base64url");
}

export function decodeActivityCursor(cursor: string): { createdAtMs: number; seq: number } | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    return typeof record["t"] === "number" && typeof record["s"] === "number"
      ? { createdAtMs: record["t"], seq: record["s"] }
      : null;
  } catch {
    return null;
  }
}

export function shareKey(uid: string): string {
  return `user_${uid}`;
}

export function teamShareKey(teamId: string): string {
  return `team_${teamId}`;
}

async function loadCollection(collectionId: string): Promise<{ orgId: string; shares: Record<string, unknown> }> {
  const snap = await getDb().collection(Collections.collections).doc(collectionId).get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Collection not found.", {
      reason: "collection_missing",
    });
  }
  const orgId = readString(snap.get("orgId"));
  if (orgId === undefined) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "collection_malformed" });
  }
  const sharesRaw = snap.get("shares");
  return {
    orgId,
    shares:
      typeof sharesRaw === "object" && sharesRaw !== null
        ? { ...(sharesRaw as Record<string, unknown>) }
        : {},
  };
}

export const shareCollection = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  shareSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const collection = await loadCollection(data.collectionId);
    const actor = requireAnyRole(caller, collection.orgId, ADMIN_ROLE_KEYS);
    const db = getDb();
    const now = new Date(nowMs);

    let recipients: string[];
    if (data.target.kind === "user") {
      const membership = await db
        .collection(Collections.memberships(collection.orgId))
        .doc(data.target.id)
        .get();
      if (!membership.exists || readString(membership.get("status")) !== "active") {
        // Cross-org or non-member targets are refused, never silently dropped.
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "share_target_not_member" });
      }
      recipients = [data.target.id];
    } else {
      const team = await db
        .collection(Collections.organizations)
        .doc(collection.orgId)
        .collection("teams")
        .doc(data.target.id)
        .get();
      if (!team.exists || readString(team.get("orgId")) !== collection.orgId) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "share_team_not_in_org" });
      }
      const memberUids = Array.isArray(team.get("memberUids"))
        ? (team.get("memberUids") as unknown[]).filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [];
      recipients = memberUids;
    }

    // One key per grant target: direct grants do not fan out to member keys, and
    // team grants are resolved against current membership at read time.
    const shares = { ...collection.shares };
    const key = data.target.kind === "user" ? shareKey(data.target.id) : teamShareKey(data.target.id);
    shares[key] = {
      kind: data.target.kind,
      access: data.access,
      grantedBy: caller.uid,
      grantedAt: now,
    };
    await db
      .collection(Collections.collections)
      .doc(data.collectionId)
      .update({ shares, updatedAt: now });

    await appendAuditEvent({
      orgId: collection.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "collection.shared",
      targetPath: `${Collections.collections}/${data.collectionId}`,
      targetId: data.collectionId,
      after: { targetKind: data.target.kind, access: data.access, recipients: recipients.length },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { collectionId: data.collectionId, access: data.access, recipients: recipients.length };
  },
);

export const revokeShare = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  revokeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const collection = await loadCollection(data.collectionId);
    const actor = requireAnyRole(caller, collection.orgId, ADMIN_ROLE_KEYS);
    const db = getDb();

    let recipients: string[] = [];
    if (data.target.kind === "user") {
      recipients = [data.target.id];
    } else {
      const team = await db
        .collection(Collections.organizations)
        .doc(collection.orgId)
        .collection("teams")
        .doc(data.target.id)
        .get();
      recipients = Array.isArray(team.get("memberUids"))
        ? (team.get("memberUids") as unknown[]).filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [];
    }

    const shares = { ...collection.shares };
    // Exactly one key is removed: a team revoke never touches `user_<uid>`
    // grants, and a direct revoke never touches `team_<teamId>` grants.
    delete shares[data.target.kind === "user" ? shareKey(data.target.id) : teamShareKey(data.target.id)];
    // Legacy frozen expansions are removed only for the revoked target.
    delete shares["__teams"];
    await db
      .collection(Collections.collections)
      .doc(data.collectionId)
      .update({ shares, updatedAt: new Date(nowMs) });

    await appendAuditEvent({
      orgId: collection.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "collection.share_revoked",
      targetPath: `${Collections.collections}/${data.collectionId}`,
      targetId: data.collectionId,
      after: { targetKind: data.target.kind, recipients: recipients.length },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { collectionId: data.collectionId, revoked: recipients.length };
  },
);

/** Sanitised org activity: actor, action, target type, time. No payloads. */
export const listOrgActivity = defineCallable(
  { timeoutSeconds: 30 },
  activitySchema,
  async ({ caller, data, nowMs }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireOrgEntitlement(
      createFirestoreAuthzSource(),
      data.orgId,
      "organization.audit",
      nowMs,
    );
    const db = getDb();
    const limit = data.limit;
    const filters = data.filters ?? {};
    let query = db
      .collection(Collections.auditEvents)
      .where("orgId", "==", data.orgId) as FirebaseFirestore.Query;
    if (filters.actions !== undefined && filters.actions.length > 0) {
      query = query.where("action", "in", filters.actions);
    }
    if (filters.actorUid !== undefined) query = query.where("actorUid", "==", filters.actorUid);
    if (filters.fromMs !== undefined) query = query.where("createdAt", ">=", new Date(filters.fromMs));
    if (filters.toMs !== undefined) query = query.where("createdAt", "<=", new Date(filters.toMs));
    query = query.orderBy("createdAt", "desc").orderBy("seq", "desc").limit(limit + 1);
    if (data.cursor !== undefined) {
      const decoded = decodeActivityCursor(data.cursor);
      if (decoded === null) {
        throw new AurelithError("DOCUMENT_INVALID", "Invalid activity cursor.", { reason: "invalid_cursor" });
      }
      query = query.startAfter(new Date(decoded.createdAtMs), decoded.seq);
    }
    const snap = await query.get();
    const hasMore = snap.size > limit;
    const docs = snap.docs.slice(0, limit);
    const last = docs.at(-1);
    const lastCreatedAt = last?.get("createdAt");
    const createdAtMs =
      lastCreatedAt instanceof Date
        ? lastCreatedAt.getTime()
        : typeof lastCreatedAt === "object" && lastCreatedAt !== null && "toMillis" in lastCreatedAt
          ? (lastCreatedAt as { toMillis(): number }).toMillis()
          : 0;
    return {
      orgId: data.orgId,
      activity: docs.map((doc) => ({
        eventId: doc.id,
        actorUid: readString(doc.get("actorUid")) ?? null,
        actorType: readString(doc.get("actorType")) ?? "unknown",
        action: readString(doc.get("action")) ?? "unknown",
        targetType: (readString(doc.get("targetPath")) ?? "").split("/")[0] ?? "unknown",
        occurredAtIso: readString(doc.get("occurredAtIso")) ?? null,
      })),
      ...(hasMore && last !== undefined
        ? { nextCursor: encodeActivityCursor(createdAtMs, Number(last.get("seq")) || 0) }
        : {}),
      truncated: hasMore,
    };
  },
);
