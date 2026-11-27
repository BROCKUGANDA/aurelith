/**
 * Server-authoritative plan catalog.
 *
 * The browser may *ask* for a plan, and must echo `amountMinor`/`currency` when
 * it does — but the numbers charged, the entitlement keys granted, and the
 * duration all come from here. A mismatch is rejected, never "corrected".
 *
 * Entitlement keys are canonical (`intelligence.*`, `knowledge.*`, `agents.*`,
 * …). The retired `inference.*` namespace must never reappear: a plan that
 * grants two names for the same capability makes the alias impossible to delete
 * later. `test/unit/plans.test.ts` enforces that.
 *
 * Prices are product decisions, not runtime configuration: editing this table
 * is a reviewed code change, so a compromised client or a bad env var can never
 * move money or widen entitlements.
 */

import { AurelithError } from "../lib/errors";

export type PlanCurrency = "USD" | "EUR";

/** The only entitlement keys a plan may grant. */
export const CANONICAL_ENTITLEMENT_KEYS = [
  "intelligence.local",
  "intelligence.cloud",
  "intelligence.multimodal",
  "knowledge.storage",
  "knowledge.semantic_search",
  "documents.advanced",
  "agents.create",
  "agents.execute",
  "workflows.create",
  "workflows.execute",
  "integrations.connect",
  "analytics.advanced",
  "organization.members",
  "organization.audit",
  "enterprise.sso",
  "payments.crypto",
] as const;

export type CanonicalEntitlementKey = (typeof CANONICAL_ENTITLEMENT_KEYS)[number];

export interface PlanDefinition {
  readonly planId: string;
  /** Minor units of `currency` (cents). */
  readonly amountMinor: number;
  readonly currency: PlanCurrency;
  readonly intervalDays: number;
  /** Entitlement keys granted on settlement; canonical only. */
  readonly entitlementKeys: readonly CanonicalEntitlementKey[];
  /**
   * Metered allowance attached to one of `entitlementKeys`. It is written onto
   * that same entitlement document, so a plan never needs a second key just to
   * carry a number.
   */
  readonly quota?: { readonly key: CanonicalEntitlementKey; readonly units: number };
  /** Maximum active resources of a create-gated kind. */
  readonly resourceLimits?: { readonly agents?: number; readonly workflows?: number };
  readonly displayName: string;
}

const STARTER_KEYS: readonly CanonicalEntitlementKey[] = [
  "intelligence.local",
  "intelligence.cloud",
  "knowledge.storage",
  "knowledge.semantic_search",
  "documents.advanced",
  "agents.create",
  "agents.execute",
];

const PRO_KEYS: readonly CanonicalEntitlementKey[] = [
  ...STARTER_KEYS,
  "intelligence.multimodal",
  "workflows.create",
  "workflows.execute",
  "integrations.connect",
  "analytics.advanced",
  "organization.members",
];

const ENTERPRISE_KEYS: readonly CanonicalEntitlementKey[] = [
  ...PRO_KEYS,
  "organization.audit",
  "enterprise.sso",
  "payments.crypto",
];

const PLAN_LIST: readonly PlanDefinition[] = [
  {
    planId: "starter",
    amountMinor: 2900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: STARTER_KEYS,
    quota: { key: "intelligence.cloud", units: 200_000 },
    resourceLimits: { agents: 5 },
    displayName: "Starter",
  },
  {
    planId: "pro",
    amountMinor: 9900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: PRO_KEYS,
    quota: { key: "intelligence.cloud", units: 2_000_000 },
    resourceLimits: { agents: 50, workflows: 20 },
    displayName: "Pro",
  },
  {
    planId: "enterprise",
    amountMinor: 49_900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: ENTERPRISE_KEYS,
    quota: { key: "intelligence.cloud", units: 20_000_000 },
    resourceLimits: { agents: 500, workflows: 200 },
    displayName: "Enterprise",
  },
];

export const PLAN_CATALOG: ReadonlyMap<string, PlanDefinition> = new Map(
  PLAN_LIST.map((plan) => [plan.planId, plan]),
);

/** Resolves a plan or fails with PAYMENT_REJECTED (never silently defaults). */
export function resolvePlan(planId: string): PlanDefinition {
  const plan = PLAN_CATALOG.get(planId);
  if (plan === undefined) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, {
      reason: "unknown_plan",
      diagnostics: { planId },
    });
  }
  return plan;
}

/**
 * The client echoes an amount; it must equal the catalog exactly.
 * This exists to catch stale UIs, not to let the client set the price.
 */
export function assertPlanQuote(
  plan: PlanDefinition,
  quotedAmountMinor: number,
  quotedCurrency: string,
): void {
  if (plan.amountMinor !== quotedAmountMinor || plan.currency !== quotedCurrency) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, {
      reason: "quote_mismatch",
      diagnostics: {
        planId: plan.planId,
        expectedMinor: plan.amountMinor,
        expectedCurrency: plan.currency,
      },
    });
  }
}

/** True when a plan may grant `key` (compile-time and runtime guard). */
export function isCanonicalEntitlementKey(key: string): key is CanonicalEntitlementKey {
  return (CANONICAL_ENTITLEMENT_KEYS as readonly string[]).includes(key);
}

/**
 * Seeded on organization creation. Free tier is intentionally narrow, and it
 * lives here (next to paid plans) so quota truth is not duplicated per module.
 */
export const FREE_TIER_ENTITLEMENTS: readonly {
  readonly key: CanonicalEntitlementKey;
  readonly quotaRemaining?: number;
}[] = [
  { key: "intelligence.local", quotaRemaining: 20_000 },
  { key: "knowledge.storage", quotaRemaining: 200 },
  { key: "agents.create", quotaRemaining: 5 },
];

/** Settlement expiry: intents older than this can no longer be verified. */
export const PAYMENT_INTENT_TTL_MS = 60 * 60 * 1000;

export function quoteExpiry(nowMs: number): Date {
  return new Date(nowMs + PAYMENT_INTENT_TTL_MS);
}
