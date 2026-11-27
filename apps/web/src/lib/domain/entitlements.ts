import { AurelithError } from "./errors";
import { ACTIVE_SUBSCRIPTION_STATUSES, type SubscriptionStatus } from "./schemas/billing";
import type { EntitlementValue } from "./schemas/billing";
import {
  CANONICAL_ENTITLEMENT_KEYS,
  PLAN_CATALOG,
  type CanonicalEntitlementKey,
  type PlanId,
} from "@/lib/billing/plan-catalog";

/**
 * Entitlement engine.
 *
 * Plan ids, prices, granted keys and quotas are NOT declared here: they come
 * from `@/lib/billing/plan-catalog`, the client mirror of the server-authoritative
 * `functions/src/billing/plans.ts`. `__tests__/entitlement-mirror.test.ts` parses
 * the server file and fails on any drift. Removing a plan from the server removes
 * it here in the same change.
 */

export { PLAN_CATALOG };
export const DEFAULT_PLAN_ID: PlanId = "starter";

export type EntitlementReason =
  | "included"
  | "within_limit"
  | "limit_reached"
  | "not_included"
  | "subscription_inactive"
  | "unknown_plan"
  | "unknown_key";

export interface EntitlementQuery {
  /** Server plan id. A string because an unknown id must deny, never throw. */
  readonly planId: string;
  readonly key: CanonicalEntitlementKey;
  /** Current usage for metered entitlements. Defaults to 0. */
  readonly usage?: number;
  /** When supplied, inactive subscriptions block every premium capability. */
  readonly subscriptionStatus?: SubscriptionStatus;
}

export interface EntitlementDecision {
  readonly allowed: boolean;
  readonly planId: string;
  readonly key: CanonicalEntitlementKey;
  readonly limit: EntitlementValue | null;
  readonly usage: number | null;
  readonly remaining: number | null;
  readonly reason: EntitlementReason;
  /** Taxonomy code to surface when denied. */
  readonly errorCode: "ENTITLEMENT_DENIED" | "SUBSCRIPTION_EXPIRED" | "SUBSCRIPTION_SUSPENDED";
}

function deny(
  query: EntitlementQuery,
  reason: EntitlementReason,
  limit: EntitlementValue | null,
  usage: number | null,
  errorCode: EntitlementDecision["errorCode"],
): EntitlementDecision {
  return {
    allowed: false,
    planId: query.planId,
    key: query.key,
    limit,
    usage,
    remaining: 0,
    reason,
    errorCode,
  };
}

/**
 * Evaluates one entitlement. Pure, synchronous and data-driven — no UI code may
 * hardcode a plan check. An unknown plan or key is an explicit typed denial
 * (`ENTITLEMENT_DENIED`), never an exception: a stale client must fail closed,
 * not crash the page.
 */
export function evaluateEntitlement(query: EntitlementQuery): EntitlementDecision {
  const plan = PLAN_CATALOG.get(query.planId as PlanId);
  if (plan === undefined) {
    return deny(query, "unknown_plan", null, null, "ENTITLEMENT_DENIED");
  }

  if (query.subscriptionStatus !== undefined) {
    const active = ACTIVE_SUBSCRIPTION_STATUSES.includes(query.subscriptionStatus);
    if (!active) {
      const code =
        query.subscriptionStatus === "suspended" ? "SUBSCRIPTION_SUSPENDED" : "SUBSCRIPTION_EXPIRED";
      return deny(query, "subscription_inactive", null, null, code);
    }
  }

  if (!plan.entitlementKeys.includes(query.key)) {
    return deny(query, "not_included", false, null, "ENTITLEMENT_DENIED");
  }

  // A quota is written onto its own key; that key is metered, everything else
  // the plan grants is an unmetered boolean capability.
  const limit: EntitlementValue =
    plan.quota !== undefined && plan.quota.key === query.key ? plan.quota.units : true;

  if (limit === true) {
    return {
      allowed: true,
      planId: plan.planId,
      key: query.key,
      limit,
      usage: null,
      remaining: null,
      reason: "included",
      errorCode: "ENTITLEMENT_DENIED",
    };
  }

  const usage = Math.max(0, query.usage ?? 0);
  if (usage < limit) {
    return {
      allowed: true,
      planId: plan.planId,
      key: query.key,
      limit,
      usage,
      remaining: limit - usage,
      reason: "within_limit",
      errorCode: "ENTITLEMENT_DENIED",
    };
  }

  return deny(query, "limit_reached", limit, usage, "ENTITLEMENT_DENIED");
}

/** Throwing variant for execution paths that cannot continue when denied. */
export function assertEntitlement(query: EntitlementQuery): EntitlementDecision {
  const decision = evaluateEntitlement(query);
  if (!decision.allowed) {
    throw new AurelithError(decision.errorCode, {
      context: {
        key: decision.key,
        planId: decision.planId,
        reason: decision.reason,
        limit: decision.limit === null ? null : String(decision.limit),
        usage: decision.usage,
      },
    });
  }
  return decision;
}

/** Human-readable limit label. `null` means "not metered". */
export function formatEntitlementLimit(value: EntitlementValue | null): string {
  if (value === null) return "Unlimited";
  if (value === true) return "Included";
  if (value === false) return "Not included";
  if (value === "unlimited") return "Unlimited";
  return new Intl.NumberFormat("en-US").format(value);
}

/** All canonical keys, for callers that render the full capability surface. */
export const ALL_ENTITLEMENT_KEYS = CANONICAL_ENTITLEMENT_KEYS;
