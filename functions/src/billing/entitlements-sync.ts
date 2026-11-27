/**
 * Entitlement synchronisation for plan changes and suspension.
 *
 * Two operations, both idempotent:
 *   - `grantPlanEntitlements`: upserts one document per plan key (deterministic
 *     id), so re-running never duplicates or double-counts.
 *   - `revokePaidEntitlements`: revokes *paid* capability keys but keeps
 *     `knowledge.storage` readable and never touches free-tier keys.
 *
 * Revocation set (explicit, per the suspension ruling):
 *   revoke every active `intelligence.*`, `agents.*`, `workflows.*`,
 *   `integrations.*`, `analytics.*`, `organization.members`, `enterprise.sso`,
 *   `payments.crypto`, `documents.advanced`, `knowledge.semantic_search`
 *   EXCEPT `knowledge.storage`, which is reduced to read-only access.
 *   Free-tier keys (`intelligence.local` quota, `knowledge.storage`,
 *   `agents.create`) are left alone: suspension removes paid capability, not
 *   access to already-stored knowledge.
 */

import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { readString } from "../lib/values";
import { FREE_TIER_ENTITLEMENTS, resolvePlan } from "./plans";

export const SUSPENSION_KEEP_KEYS = ["knowledge.storage"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export function planEntitlementId(orgId: string, key: string, planId: string): string {
  return `ent_${sha256Hex(`${orgId}\n${key}\n${planId}`).slice(0, 30)}`;
}

export interface GrantPlanResult {
  readonly granted: readonly string[];
  readonly updated: number;
}

/** Idempotent upsert of a plan's entitlements onto an org. */
export async function grantPlanEntitlements(params: {
  readonly orgId: string;
  readonly planId: string;
  readonly nowMs: number;
  readonly source: "payment" | "plan_change" | "manual";
  readonly intentId?: string;
}): Promise<GrantPlanResult> {
  const plan = resolvePlan(params.planId);
  const db = getDb();
  const now = new Date(params.nowMs);
  const expiresAtMs = params.nowMs + plan.intervalDays * DAY_MS;

  const granted: string[] = [];
  let updated = 0;
  const batch = db.batch();
  for (const key of plan.entitlementKeys) {
    const ref = db
      .collection(Collections.entitlements)
      .doc(planEntitlementId(params.orgId, key, plan.planId));
    const existing = await ref.get();
    const quotaUnits = plan.quota?.key === key ? plan.quota.units : undefined;
    batch.set(
      ref,
      {
        entitlementId: ref.id,
        key,
        scope: "org",
        orgId: params.orgId,
        status: "active",
        source: params.source,
        planId: plan.planId,
        ...(params.intentId === undefined ? {} : { intentId: params.intentId }),
        ...(quotaUnits === undefined ? {} : { quotaRemaining: quotaUnits }),
        expiresAtMs,
        expiresAt: new Date(expiresAtMs),
        grantedBy: "system",
        createdAt: existing.exists ? (existing.get("createdAt") ?? now) : now,
        updatedAt: now,
      },
      { merge: true },
    );
    granted.push(key);
    if (existing.exists) updated += 1;
  }
  await batch.commit();
  return { granted, updated };
}

export interface RevokeResult {
  readonly revoked: readonly string[];
  readonly kept: readonly string[];
}

/**
 * Revokes paid capabilities for suspension. Idempotent: already-revoked or
 * absent documents are skipped, not re-created.
 */
export async function revokePaidEntitlements(params: {
  readonly orgId: string;
  readonly nowMs: number;
  readonly reason: string;
}): Promise<RevokeResult> {
  const db = getDb();
  const snap = await db
    .collection(Collections.entitlements)
    .where("scope", "==", "org")
    .where("orgId", "==", params.orgId)
    .get();

  const freeKeys = new Set<string>(FREE_TIER_ENTITLEMENTS.map((seed) => seed.key));
  const keepKeys = new Set<string>(SUSPENSION_KEEP_KEYS);
  const now = new Date(params.nowMs);
  const revoked: string[] = [];
  const kept: string[] = [];
  const batch = db.batch();

  for (const doc of snap.docs) {
    const key = readString(doc.get("key"));
    const status = readString(doc.get("status"));
    if (key === undefined) continue;
    if (freeKeys.has(key) || keepKeys.has(key)) {
      kept.push(key);
      continue;
    }
    if (status !== "active") {
      kept.push(key);
      continue;
    }
    batch.update(doc.ref, {
      status: "revoked",
      revokedReason: params.reason,
      revokedAt: now,
      updatedAt: now,
    });
    revoked.push(key);
  }

  if (revoked.length > 0) await batch.commit();
  return { revoked, kept };
}

/** Re-activates a plan after a recovered payment (idempotent). */
export async function restorePlanEntitlements(params: {
  readonly orgId: string;
  readonly planId: string;
  readonly nowMs: number;
}): Promise<GrantPlanResult> {
  return grantPlanEntitlements({
    orgId: params.orgId,
    planId: params.planId,
    nowMs: params.nowMs,
    source: "plan_change",
  });
}

/**
 * Plan changes create a new set of `(org,key,plan)` documents; the previous
 * plan's documents stay `active` unless revoked, which would keep the higher
 * plan's capabilities alive after a downgrade or provider re-sync. This revokes
 * every active org entitlement whose `planId` is a different, known plan.
 * Documents without a `planId` (free-tier seeds, manual grants) are untouched.
 */
export async function revokeSupersededPlanEntitlements(params: {
  readonly orgId: string;
  readonly keepPlanId: string;
  readonly nowMs: number;
  readonly reason: string;
}): Promise<Readonly<{ revoked: readonly string[] }>> {
  const db = getDb();
  const snap = await db
    .collection(Collections.entitlements)
    .where("scope", "==", "org")
    .where("orgId", "==", params.orgId)
    .get();

  const now = new Date(params.nowMs);
  const revoked: string[] = [];
  const batch = db.batch();
  for (const doc of snap.docs) {
    const key = readString(doc.get("key"));
    const planId = readString(doc.get("planId"));
    const status = readString(doc.get("status"));
    if (key === undefined || planId === undefined || status !== "active") continue;
    if (planId === params.keepPlanId) continue;
    batch.update(doc.ref, {
      status: "revoked",
      revokedReason: params.reason,
      revokedAt: now,
      updatedAt: now,
    });
    revoked.push(key);
  }
  if (revoked.length > 0) await batch.commit();
  return { revoked };
}
