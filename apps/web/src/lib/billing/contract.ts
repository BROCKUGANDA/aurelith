import { z } from "zod";

/** Six-state subscription lifecycle, mirrored from functions/src/billing/subscription-state.ts. */
export const SUBSCRIPTION_STATES = [
  "trialing",
  "active",
  "past_due",
  "suspended",
  "canceled",
  "expired",
] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const SUBSCRIPTION_STATE_VIEW: Readonly<
  Record<SubscriptionState, { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info"; entitlementsActive: boolean; meaning: string }>
> = {
  trialing: { label: "Trialing", tone: "info", entitlementsActive: true, meaning: "Trial period; full access, no charge yet." },
  active: { label: "Active", tone: "success", entitlementsActive: true, meaning: "Paid and current." },
  past_due: { label: "Past due", tone: "warning", entitlementsActive: true, meaning: "Payment failed; inside the grace window, access retained." },
  suspended: { label: "Suspended", tone: "danger", entitlementsActive: false, meaning: "Grace expired; paid features revoked, storage kept readable." },
  canceled: { label: "Canceled", tone: "neutral", entitlementsActive: false, meaning: "Ended; access stops at period end." },
  expired: { label: "Expired", tone: "danger", entitlementsActive: false, meaning: "Lapsed without renewal." },
};

export const GRACE_PERIOD_DAYS = 7;
export const DUNNING_OFFSETS_DAYS = [0, 3, 7] as const;

export const subscriptionSchema = z.object({
  orgId: z.string().min(1),
  planKey: z.string().min(1).max(40),
  status: z.enum(SUBSCRIPTION_STATES),
  quantity: z.number().int().positive().default(1),
  currentPeriodStartMs: z.number().int().nullable().default(null),
  currentPeriodEndMs: z.number().int().nullable().default(null),
  cancelAtPeriodEnd: z.boolean().default(false),
  provider: z.string().max(40).nullable().default(null),
  pendingChange: z
    .object({
      planKey: z.string().min(1).max(40),
      effectiveAtMs: z.number().int(),
      requestedAtMs: z.number().int().nullable().default(null),
    })
    .nullable()
    .default(null),
  dunning: z
    .object({
      failureCount: z.number().int().nonnegative(),
      step: z.number().int().nonnegative(),
      offsetDays: z.number().int().nonnegative(),
      nextAttemptAtMs: z.number().int().nullable(),
    })
    .nullable()
    .default(null),
  suspendedAt: z.number().int().nullable().default(null),
  cancelReason: z.string().max(200).nullable().default(null),
});
export type SubscriptionRecord = z.infer<typeof subscriptionSchema>;

export const invoiceLineSchema = z.object({
  description: z.string().max(200),
  quantity: z.number().int().nonnegative(),
  unitAmountMinor: z.number().int().nonnegative(),
  amountMinor: z.number().int().nonnegative(),
});

export const invoiceSchema = z.object({
  orgId: z.string().min(1),
  number: z.string().min(1).max(60),
  status: z.string().min(1).max(40),
  currency: z.enum(["USD", "EUR"]),
  subtotalMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative().nullable().default(null),
  totalMinor: z.number().int().nonnegative(),
  periodStartMs: z.number().int().nullable().default(null),
  periodEndMs: z.number().int().nullable().default(null),
  paidAtMs: z.number().int().nullable().default(null),
  providerEventId: z.string().max(128).nullable().default(null),
  lines: z.array(invoiceLineSchema).max(50).default([]),
});
export type InvoiceRecord = z.infer<typeof invoiceSchema>;

export const entitlementDocSchema = z.object({
  orgId: z.string().nullable().default(null),
  uid: z.string().nullable().default(null),
  key: z.string().min(1).max(64),
  status: z.string().min(1).max(30),
  source: z.string().min(1).max(30),
  quotaRemaining: z.number().int().nonnegative().nullable().default(null),
  expiresAtMs: z.number().int().nullable().default(null),
  revokedAtMs: z.number().int().nullable().default(null),
  grantedAtMs: z.number().int().nullable().default(null),
});
export type EntitlementDoc = z.infer<typeof entitlementDocSchema>;

/* -------------------------------------------------------------------------- */
/* Callables                                                                  */
/* -------------------------------------------------------------------------- */

export interface ChangeSubscriptionInput {
  readonly orgId: string;
  readonly planId: string;
  readonly immediate: boolean;
}

export const changeSubscriptionResponseSchema = z.object({
  orgId: z.string(),
  status: z.string(),
  planKey: z.string(),
  immediate: z.boolean(),
  pendingPlanKey: z.string().optional(),
  effectiveAtMs: z.number().int().optional(),
  prorationMinor: z.number().int(),
  reason: z.string().optional(),
});
export type ChangeSubscriptionResponse = z.infer<typeof changeSubscriptionResponseSchema>;

export type CryptoNetwork = "evm" | "solana";

export interface CreateIntentInput {
  readonly network: CryptoNetwork;
  readonly orgId: string;
  readonly planId: string;
  readonly amountMinor: number;
  readonly currency: "USD" | "EUR";
  readonly chainId?: number;
  readonly genesisHash?: string;
  readonly asset: string;
}

export const paymentIntentResponseSchema = z.object({
  intentId: z.string().min(1),
  status: z.literal("PENDING"),
  planId: z.string(),
  amountMinor: z.number().int().positive(),
  currency: z.enum(["USD", "EUR"]),
  network: z.enum(["evm", "solana", "fiat"]),
  chainId: z.number().int().nullable().default(null),
  genesisHash: z.string().nullable().default(null),
  asset: z.string(),
  tokenAddress: z.string().nullable().default(null),
  assetDecimals: z.number().int().nullable().default(null),
  recipient: z.string().nullable().default(null),
  expiresAtMs: z.number().int(),
});
export type PaymentIntentResponse = z.infer<typeof paymentIntentResponseSchema>;

export const settlementResponseSchema = z.object({
  status: z.literal("SETTLED"),
  intentId: z.string(),
  txHash: z.string(),
  settledAtMs: z.number().int(),
  entitlementKeys: z.array(z.string()).default([]),
  alreadySettled: z.boolean().default(false),
});
export type SettlementResponse = z.infer<typeof settlementResponseSchema>;

export const usageSummaryResponseSchema = z.object({
  scope: z.enum(["org", "user"]),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  metrics: z.record(z.string(), z.number()),
  total: z.number(),
  aggregate: z.literal("counters"),
  usageUpdatedAtMs: z.number().int().nullable(),
  fingerprint: z.string(),
  limits: z.record(z.string(), z.number()).optional(),
});
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponseSchema>;

export const entitlementCheckSchema = z.object({
  key: z.string(),
  scope: z.enum(["org", "user"]),
  allowed: z.boolean(),
  reason: z.string(),
  quotaRemaining: z.number().int().nullable(),
  expiresAtMs: z.number().int().nullable(),
  checkedAtMs: z.number().int(),
});
export type EntitlementCheck = z.infer<typeof entitlementCheckSchema>;

/**
 * Payment UI phase. Derived from what the SERVER said, never assumed:
 * an intent is `pending` until `verify*` returns SETTLED.
 */
export type PaymentPhase =
  | "idle"
  | "creating_intent"
  | "awaiting_wallet"
  | "pending"
  | "settled"
  | "failed"
  | "mismatch"
  | "unavailable";

export function paymentPhaseAfterVerify(result: "SETTLED" | "PENDING" | "FAILED"): PaymentPhase {
  if (result === "SETTLED") return "settled";
  if (result === "PENDING") return "pending";
  return "failed";
}

/** Wrong-chain is refused before building a transaction. */
export function assertWalletNetwork(input: {
  readonly expectedChainId: number;
  readonly walletChainId: number | null;
}): { ok: true } | { ok: false; reason: "wallet_missing" | "chain_mismatch"; detail: string } {
  if (input.walletChainId === null) {
    return { ok: false, reason: "wallet_missing", detail: "No chain id reported by the wallet." };
  }
  if (input.walletChainId !== input.expectedChainId) {
    return {
      ok: false,
      reason: "chain_mismatch",
      detail: `The intent expects chain ${input.expectedChainId}; the wallet is on ${input.walletChainId}.`,
    };
  }
  return { ok: true };
}
