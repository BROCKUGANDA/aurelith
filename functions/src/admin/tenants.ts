/**
 * Tenant administration (platform admin only).
 *
 * Reads are projections over existing documents — no new collections. Mutations
 * are idempotent (re-suspending a suspended tenant is a no-op that still records
 * the attempt in the audit trail) and keep the documented storage keep-set.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readMillis, readNumber, readString } from "../lib/values";
import { computeUsageSummary } from "../lib/usage-summary";
import { currentPeriod } from "../lib/usage-ledger";
import { grantPlanEntitlements, revokePaidEntitlements } from "../billing/entitlements-sync";
import { resolvePlan } from "../billing/plans";
import { auditAdminAction, prefixUpperBound } from "./audit";

const TENANT_STATUSES = ["active", "suspended", "pendingDeletion"] as const;

const listTenantsSchema = z
  .object({
    query: z.string().trim().max(120).optional(),
    status: z.enum(TENANT_STATUSES).optional(),
    cursor: documentIdSchema().optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();

const tenantSchema = z.object({ orgId: documentIdSchema() }).strict();

const suspendSchema = z
  .object({
    orgId: documentIdSchema(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

interface TenantRow {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly plan: string;
  readonly seatLimit: number | null;
  readonly memberCount: number | null;
  readonly periodUsageTotal: number | null;
  readonly createdAtMs: number | null;
}

async function readTenantRow(orgId: string, data: Record<string, unknown>): Promise<TenantRow> {
  const counters = data["usageCounters"];
  const period = currentPeriod(Date.now());
  let periodUsageTotal: number | null = null;
  if (typeof counters === "object" && counters !== null && period in counters) {
    const bucket = Object.fromEntries(Object.entries(counters))[period];
    if (typeof bucket === "object" && bucket !== null) {
      const total = readNumber(Object.fromEntries(Object.entries(bucket))["__total"]);
      periodUsageTotal = total ?? null;
    }
  }
  return {
    orgId,
    name: readString(data["name"]) ?? "",
    slug: readString(data["slug"]) ?? "",
    status: readString(data["status"]) ?? "unknown",
    plan: readString(data["plan"]) ?? "free",
    seatLimit: readNumber(data["seatLimit"]) ?? null,
    memberCount: readNumber(data["memberCount"]) ?? null,
    periodUsageTotal,
    createdAtMs: readMillis(data["createdAt"]) ?? null,
  };
}

export const listTenants = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 30 },
  listTenantsSchema,
  async ({ data }) => {
    const db = getDb();
    const collection = db.collection(Collections.organizations);

    // Search is deliberately narrow: slug (exact), orgId (exact), name (prefix).
    if (data.query !== undefined && data.query !== "") {
      const query = data.query.trim();
      const bySlug = await collection.where("slug", "==", query).limit(data.limit).get();
      const byName = await collection
        .where("name", ">=", query)
        .where("name", "<=", prefixUpperBound(query))
        .limit(data.limit)
        .get();
      const merged = new Map<string, Record<string, unknown>>();
      for (const doc of [...bySlug.docs, ...byName.docs]) {
        merged.set(doc.id, doc.data());
      }
      const rows: TenantRow[] = [];
      for (const [orgId, record] of merged) rows.push(await readTenantRow(orgId, record));
      return { tenants: rows.slice(0, data.limit), nextCursor: null, scanned: merged.size };
    }

    let query = collection.orderBy("__name__").limit(data.limit + 1);
    if (data.status !== undefined) {
      query = collection
        .where("status", "==", data.status)
        .orderBy("__name__")
        .limit(data.limit + 1);
    }
    if (data.cursor !== undefined) query = query.startAfter(data.cursor);
    const snap = await query.get();
    const docs = snap.docs.slice(0, data.limit);
    const tenants: TenantRow[] = [];
    for (const doc of docs) tenants.push(await readTenantRow(doc.id, doc.data()));
    return {
      tenants,
      nextCursor: snap.docs.length > data.limit ? (docs.at(-1)?.id ?? null) : null,
      scanned: snap.size,
    };
  },
);

export const getTenantDetail = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 30 },
  tenantSchema,
  async ({ data, nowMs }) => {
    const db = getDb();
    const orgSnap = await db.collection(Collections.organizations).doc(data.orgId).get();
    if (!orgSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Tenant not found.", { reason: "org_missing" });
    }
    const org = orgSnap.data() ?? {};
    const [subscription, entitlements, memberships, integrations, audits] = await Promise.all([
      db.collection(Collections.subscriptions).doc(data.orgId).get(),
      db
        .collection(Collections.entitlements)
        .where("scope", "==", "org")
        .where("orgId", "==", data.orgId)
        .limit(50)
        .get(),
      db.collection(Collections.memberships(data.orgId)).limit(500).get(),
      db.collection(Collections.integrations).where("orgId", "==", data.orgId).limit(50).get(),
      db
        .collection(Collections.auditEvents)
        .where("orgId", "==", data.orgId)
        .orderBy("seq", "desc")
        .limit(10)
        .get(),
    ]);

    const membersByRole: Record<string, number> = {};
    for (const doc of memberships.docs) {
      if (readString(doc.get("status")) !== "active") continue;
      const roleIds = Array.isArray(doc.get("roleIds"))
        ? (doc.get("roleIds") as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : [];
      for (const role of roleIds) membersByRole[role] = (membersByRole[role] ?? 0) + 1;
    }
    const usage = await computeUsageSummary({ orgId: data.orgId, uid: "", nowMs });

    return {
      org: {
        orgId: data.orgId,
        name: readString(org["name"]) ?? "",
        slug: readString(org["slug"]) ?? "",
        status: readString(org["status"]) ?? "unknown",
        plan: readString(org["plan"]) ?? "free",
        ownerUid: readString(org["ownerUid"]) ?? null,
        seatLimit: readNumber(org["seatLimit"]) ?? null,
        retentionDays: readNumber(org["retentionDays"]) ?? null,
        createdAtMs: readMillis(org["createdAt"]),
      },
      subscription: subscription.exists
        ? {
            planKey: readString(subscription.get("planKey")) ?? null,
            status: readString(subscription.get("status")) ?? null,
            currentPeriodEndMs: readMillis(subscription.get("currentPeriodEnd")),
            cancelAtPeriodEnd: subscription.get("cancelAtPeriodEnd") === true,
          }
        : null,
      entitlements: entitlements.docs.map((doc) => ({
        key: readString(doc.get("key")) ?? "unknown",
        status: readString(doc.get("status")) ?? "unknown",
        quotaRemaining: readNumber(doc.get("quotaRemaining")) ?? null,
        expiresAtMs: readMillis(doc.get("expiresAt")),
      })),
      membersByRole,
      memberCount: memberships.docs.filter((doc) => readString(doc.get("status")) === "active").length,
      usage: { period: usage.period, metrics: usage.metrics, total: usage.total },
      integrations: integrations.docs.map((doc) => ({
        integrationId: doc.id,
        kind: readString(doc.get("kind")) ?? null,
        status: readString(doc.get("status")) ?? null,
      })),
      // Sanitised: action/target/actor only; no document contents or prompts.
      recentAudit: audits.docs.map((doc) => ({
        eventId: doc.id,
        action: readString(doc.get("action")) ?? "unknown",
        actorUid: readString(doc.get("actorUid")) ?? null,
        targetPath: readString(doc.get("targetPath")) ?? null,
        occurredAtIso: readString(doc.get("occurredAtIso")) ?? null,
      })),
    };
  },
);

export const suspendTenant = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 60 },
  suspendSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Tenant not found.", { reason: "org_missing" });
    }
    const previousStatus = readString(orgSnap.get("status")) ?? "unknown";
    const now = new Date(nowMs);

    const suspendedMembers = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(orgRef);
      const status = readString(fresh.get("status"));
      if (status === "suspended") return 0; // idempotent
      const members = await tx.get(
        db
          .collection(Collections.memberships(data.orgId))
          .where("status", "==", "active")
          .limit(500),
      );
      for (const doc of members.docs) {
        tx.update(doc.ref, {
          status: "suspended",
          suspendedByTenant: true,
          updatedAt: now,
        });
      }
      tx.update(orgRef, {
        status: "suspended",
        suspendedAt: now,
        suspendedReason: data.reason,
        updatedAt: now,
      });
      return members.size;
    });

    const revoked = await revokePaidEntitlements({
      orgId: data.orgId,
      nowMs,
      reason: "tenant_suspended",
    });

    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.tenant.suspended",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      orgId: data.orgId,
      before: { status: previousStatus },
      after: { status: "suspended", suspendedMembers, revoked: revoked.revoked },
      correlationId,
      reason: data.reason,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, status: "suspended", suspendedMembers, revoked: revoked.revoked };
  },
);

export const reinstateTenant = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 60 },
  suspendSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const orgSnap = await orgRef.get();
    if (!orgSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Tenant not found.", { reason: "org_missing" });
    }
    const previousStatus = readString(orgSnap.get("status")) ?? "unknown";
    const now = new Date(nowMs);

    const reinstatedMembers = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(orgRef);
      if (readString(fresh.get("status")) === "active") return 0; // idempotent
      // Only members suspended *by the tenant suspension* come back.
      const members = await tx.get(
        db
          .collection(Collections.memberships(data.orgId))
          .where("status", "==", "suspended")
          .where("suspendedByTenant", "==", true)
          .limit(500),
      );
      for (const doc of members.docs) {
        tx.update(doc.ref, {
          status: "active",
          suspendedByTenant: false,
          updatedAt: now,
        });
      }
      tx.update(orgRef, {
        status: "active",
        suspendedAt: null,
        suspendedReason: null,
        reinstatedAt: now,
        updatedAt: now,
      });
      return members.size;
    });

    const subscription = await db.collection(Collections.subscriptions).doc(data.orgId).get();
    const planKey = subscription.exists ? readString(subscription.get("planKey")) : undefined;
    const plan = planKey === undefined ? null : resolvePlan(planKey);
    const restored =
      plan === null
        ? { granted: [] as readonly string[], updated: 0 }
        : await grantPlanEntitlements({
            orgId: data.orgId,
            planId: plan.planId,
            nowMs,
            source: "plan_change",
          });

    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.tenant.reinstated",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      orgId: data.orgId,
      before: { status: previousStatus },
      after: { status: "active", reinstatedMembers, entitlements: restored.granted.length },
      correlationId,
      reason: data.reason,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      orgId: data.orgId,
      status: "active",
      reinstatedMembers,
      entitlementsRestored: restored.granted.length,
    };
  },
);
