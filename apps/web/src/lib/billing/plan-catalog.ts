/**
 * Client mirror of `functions/src/billing/plans.ts`.
 *
 * The server catalog is a reviewed code table, not an API response, so the browser
 * cannot fetch it. Components read THIS module — never inline prices — and
 * `__tests__/plan-parity.test.ts` parses the server file at test time and fails if
 * any plan id, amount, currency, interval, entitlement key or quota drifts.
 */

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
export type PlanCurrency = "USD" | "EUR";

/**
 * The server plan ids, in catalog order. This tuple is the client's only plan-id
 * source: `domain/schemas/billing.ts` re-exports it and every consumer derives
 * from `PLAN_LIST`. `__tests__/plan-catalog.test.ts` fails on any server drift.
 */
export const PLAN_IDS = ["starter", "pro", "enterprise"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanDefinition {
  readonly planId: PlanId;
  readonly amountMinor: number;
  readonly currency: PlanCurrency;
  readonly intervalDays: number;
  readonly entitlementKeys: readonly CanonicalEntitlementKey[];
  readonly quota?: { readonly key: CanonicalEntitlementKey; readonly units: number };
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

export const PLAN_LIST: readonly PlanDefinition[] = [
  {
    planId: "starter",
    amountMinor: 2900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: STARTER_KEYS,
    quota: { key: "intelligence.cloud", units: 200_000 },
    displayName: "Starter",
  },
  {
    planId: "pro",
    amountMinor: 9900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: PRO_KEYS,
    quota: { key: "intelligence.cloud", units: 2_000_000 },
    displayName: "Pro",
  },
  {
    planId: "enterprise",
    amountMinor: 49_900,
    currency: "USD",
    intervalDays: 30,
    entitlementKeys: ENTERPRISE_KEYS,
    quota: { key: "intelligence.cloud", units: 20_000_000 },
    displayName: "Enterprise",
  },
];

export const PLAN_CATALOG: ReadonlyMap<PlanId, PlanDefinition> = new Map(
  PLAN_LIST.map((plan) => [plan.planId, plan]),
);

/** Plan ids assert the catalog order; used by the parity test and pickers. */
export const PLAN_LIST_IDS: readonly PlanId[] = PLAN_LIST.map((plan) => plan.planId);

/** Boundary guard for ids arriving as strings (server records, form values). */
export function parsePlanId(value: string): PlanId | null {
  return (PLAN_IDS as readonly string[]).includes(value) ? (value as PlanId) : null;
}

/** Resolves a plan from an untrusted string; null means "unknown plan". */
export function planById(value: string): PlanDefinition | null {
  const id = parsePlanId(value);
  return id === null ? null : PLAN_CATALOG.get(id) ?? null;
}

export const PAYMENT_INTENT_TTL_MS = 60 * 60 * 1000;

export const FREE_TIER_ENTITLEMENTS: readonly {
  readonly key: CanonicalEntitlementKey;
  readonly quotaRemaining?: number;
}[] = [
  { key: "intelligence.local", quotaRemaining: 20_000 },
  { key: "knowledge.storage", quotaRemaining: 200 },
  { key: "agents.create", quotaRemaining: 5 },
];

/** Entitlement key → domain, for the grouped entitlements view. */
export function entitlementDomain(key: string): string {
  const prefix = key.split(".")[0];
  switch (prefix) {
    case "intelligence":
      return "Intelligence";
    case "knowledge":
    case "documents":
      return "Knowledge";
    case "agents":
      return "Agents";
    case "workflows":
      return "Workflows";
    case "integrations":
      return "Integrations";
    case "analytics":
      return "Analytics";
    case "organization":
      return "Organization";
    case "enterprise":
      return "Enterprise";
    case "payments":
      return "Payments";
    default:
      return "Other";
  }
}

export function groupEntitlementKeys(): { domain: string; keys: readonly CanonicalEntitlementKey[] }[] {
  const groups = new Map<string, CanonicalEntitlementKey[]>();
  for (const key of CANONICAL_ENTITLEMENT_KEYS) {
    const domain = entitlementDomain(key);
    const bucket = groups.get(domain) ?? [];
    bucket.push(key);
    groups.set(domain, bucket);
  }
  return [...groups.entries()].map(([domain, keys]) => ({ domain, keys }));
}

/**
 * Minor units → display string. The catalog only uses currencies with 2 minor
 * digits (USD, EUR), asserted by the parity test, so the divisor is explicit
 * rather than guessed per locale.
 */
export function formatMinor(amountMinor: number, currency: PlanCurrency): string {
  const formatter = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return formatter.format(amountMinor / 100);
}

/** Documented proration formula, mirrored for display only; the server recomputes. */
export function previewProration(input: {
  readonly fromPriceMinor: number;
  readonly toPriceMinor: number;
  readonly periodStartMs: number;
  readonly periodEndMs: number;
  readonly nowMs: number;
}): { prorationMinor: number; remainingBasisPoints: number; remainingMs: number } {
  const periodMs = input.periodEndMs - input.periodStartMs;
  if (periodMs <= 0) return { prorationMinor: 0, remainingBasisPoints: 0, remainingMs: 0 };
  const clampedNow = Math.max(input.periodStartMs, Math.min(input.periodEndMs, input.nowMs));
  const remainingMs = Math.max(0, input.periodEndMs - clampedNow);
  const deltaMinor = input.toPriceMinor - input.fromPriceMinor;
  const numerator = BigInt(deltaMinor) * BigInt(remainingMs);
  const denominator = BigInt(periodMs);
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (2n * denominator);
  return {
    prorationMinor: Number(negative ? -rounded : rounded),
    remainingBasisPoints: Number((BigInt(remainingMs) * 10_000n) / denominator),
    remainingMs,
  };
}
