import { z } from "zod";
import {
  currencySchema,
  idSchema,
  metadataSchema,
  timestampSchema,
} from "./common";

/**
 * Plan ids and entitlement keys mirror `functions/src/billing/plans.ts` through
 * `@/lib/billing/plan-catalog` — the single client source. Do not redeclare
 * either list here; the parity tests fail on drift.
 */
export { PLAN_IDS, type PlanId } from "@/lib/billing/plan-catalog";
import { PLAN_IDS } from "@/lib/billing/plan-catalog";

export const planIdSchema = z.enum(PLAN_IDS);

/* -------------------------------------------------------------------------- */
/* Entitlements                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Keys of the stored subscription entitlement map (`entitlementSetSchema`).
 * Runtime gating uses `CanonicalEntitlementKey` from `@/lib/billing/plan-catalog`;
 * this list describes persisted data, so changing it is a data migration.
 */
export const LEGACY_ENTITLEMENT_MATRIX_KEYS = [
  "workspace.members.max",
  "workspace.projects.max",
  "intelligence.inference.monthly",
  "intelligence.cloud.enabled",
  "intelligence.local.enabled",
  "intelligence.premium_models",
  "knowledge.collections.max",
  "knowledge.documents.max",
  "knowledge.document_size.max_bytes",
  "agents.max",
  "agents.concurrent_runs.max",
  "workflows.max",
  "workflows.monthly_runs.max",
  "integrations.max",
  "audit.retention.days",
  "audit.export.enabled",
  "support.priority",
  "branding.custom",
  "sso.enabled",
  "api.access",
] as const;
export const entitlementKeySchema = z.enum(LEGACY_ENTITLEMENT_MATRIX_KEYS);
/** Stored-shape key union; runtime gating uses `CanonicalEntitlementKey`. */
export type EntitlementKey = z.infer<typeof entitlementKeySchema>;

/** `"unlimited"` is explicit, never encoded as -1 or Infinity. */
export const entitlementValueSchema = z.union([
  z.boolean(),
  z.number().int().nonnegative(),
  z.literal("unlimited"),
]);
export type EntitlementValue = z.infer<typeof entitlementValueSchema>;

export const entitlementSetSchema = z.record(entitlementKeySchema, entitlementValueSchema);
export type EntitlementSet = z.infer<typeof entitlementSetSchema>;

export const PLAN_INTERVALS = ["month", "year"] as const;
export const planIntervalSchema = z.enum(PLAN_INTERVALS);
export type PlanInterval = z.infer<typeof planIntervalSchema>;

export const planSchema = z.object({
  id: planIdSchema,
  name: z.string().trim().min(2).max(40),
  tagline: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(400),
  priceMonthlyMinor: z.number().int().nonnegative(),
  currency: currencySchema,
  interval: planIntervalSchema,
  trialDays: z.number().int().min(0).max(90),
  isPublic: z.boolean(),
  highlights: z.array(z.string().trim().min(1).max(120)).max(8),
  entitlements: entitlementSetSchema,
});
export type Plan = z.infer<typeof planSchema>;

/* -------------------------------------------------------------------------- */
/* Subscription                                                               */
/* -------------------------------------------------------------------------- */

export const SUBSCRIPTION_STATUSES = [
  "trialing",
  "active",
  "past_due",
  "cancelled",
  "expired",
  "suspended",
] as const;
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

export const BILLING_PROVIDERS = ["none", "stripe", "coinbase"] as const;
export const billingProviderSchema = z.enum(BILLING_PROVIDERS);

export const subscriptionSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  planId: planIdSchema,
  status: subscriptionStatusSchema,
  provider: billingProviderSchema.default("none"),
  providerSubscriptionId: z.string().max(200).nullish(),
  currentPeriodStart: timestampSchema,
  currentPeriodEnd: timestampSchema,
  cancelAtPeriodEnd: z.boolean().default(false),
  trialEndsAt: timestampSchema.nullish(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Subscription = z.infer<typeof subscriptionSchema>;

/** Statuses that keep premium capabilities available. */
export const ACTIVE_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  "trialing",
  "active",
  "past_due",
];

/* -------------------------------------------------------------------------- */
/* Payments                                                                   */
/* -------------------------------------------------------------------------- */

export const PAYMENT_NETWORKS = ["stripe", "evm", "solana"] as const;
export const paymentNetworkSchema = z.enum(PAYMENT_NETWORKS);
export type PaymentNetwork = z.infer<typeof paymentNetworkSchema>;

export const PAYMENT_INTENT_STATUSES = [
  "requires_payment",
  "pending",
  "processing",
  "succeeded",
  "failed",
  "expired",
] as const;
export const paymentIntentStatusSchema = z.enum(PAYMENT_INTENT_STATUSES);
export type PaymentIntentStatus = z.infer<typeof paymentIntentStatusSchema>;

export const paymentIntentSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  planId: planIdSchema,
  network: paymentNetworkSchema,
  status: paymentIntentStatusSchema,
  amountMinor: z.number().int().positive(),
  currency: currencySchema,
  chainId: z.number().int().positive().nullish(),
  recipientAddress: z.string().min(8).max(128).nullish(),
  reference: z.string().min(4).max(64),
  expiresAt: timestampSchema,
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type PaymentIntent = z.infer<typeof paymentIntentSchema>;

export const PAYMENT_TRANSACTION_STATUSES = [
  "detected",
  "confirmed",
  "finalized",
  "failed",
  "rejected",
] as const;
export const paymentTransactionStatusSchema = z.enum(PAYMENT_TRANSACTION_STATUSES);

export const PAYMENT_VERIFICATION_STATES = ["pending", "verified", "mismatch"] as const;
export const paymentVerificationSchema = z.enum(PAYMENT_VERIFICATION_STATES);

export const paymentTransactionSchema = z.object({
  id: idSchema,
  intentId: idSchema,
  organizationId: idSchema,
  network: paymentNetworkSchema,
  status: paymentTransactionStatusSchema,
  verification: paymentVerificationSchema.default("pending"),
  txHash: z.string().min(32).max(128),
  fromAddress: z.string().min(8).max(128),
  toAddress: z.string().min(8).max(128),
  amountMinor: z.number().int().positive(),
  confirmations: z.number().int().nonnegative().default(0),
  observedAt: timestampSchema,
  settledAt: timestampSchema.nullish(),
  metadata: metadataSchema.default({}),
});
export type PaymentTransaction = z.infer<typeof paymentTransactionSchema>;

/**
 * A transaction only unlocks entitlements when the network matches the invoice
 * and verification passed. Used by the billing state machine and tests.
 */
export const paymentSettlementSchema = z
  .object({
    intent: paymentIntentSchema,
    transaction: paymentTransactionSchema,
  })
  .refine((value) => value.intent.network === value.transaction.network, {
    message: "Transaction network does not match the invoice network",
    path: ["transaction", "network"],
  })
  .refine((value) => value.intent.amountMinor === value.transaction.amountMinor, {
    message: "Transaction amount does not match the invoice amount",
    path: ["transaction", "amountMinor"],
  })
  .refine((value) => value.transaction.verification === "verified", {
    message: "Transaction has not been verified",
    path: ["transaction", "verification"],
  });
