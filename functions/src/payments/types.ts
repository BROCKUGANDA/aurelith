/**
 * Payment intent records and their strict readers.
 *
 * An intent is the only bridge between "the user clicked buy" and "the chain
 * says money moved". Every field that decides settlement (amount, asset,
 * recipient, chain) is written server-side from the plan catalog and the chain
 * registry, then re-read and re-validated at verification time.
 */

import type { DocumentSnapshot } from "firebase-admin/firestore";
import { AurelithError } from "../lib/errors";
import { readMillis, readNumber, readString } from "../lib/values";

export const PAYMENT_CHAINS = ["fiat", "evm", "solana"] as const;
export type PaymentChain = (typeof PAYMENT_CHAINS)[number];

export const INTENT_STATUSES = ["PENDING", "SETTLED", "FAILED", "EXPIRED"] as const;
export type IntentStatus = (typeof INTENT_STATUSES)[number];

export interface PaymentIntentRecord {
  readonly intentId: string;
  readonly orgId: string;
   readonly planId: string;
  readonly purpose: "subscription" | "plan_change";
   readonly amountMinor: number;
  readonly currency: string;
  readonly chain: PaymentChain;
  /** EVM only. */
  readonly chainId: number | null;
  /** EVM token symbol, SPL mint, or fiat currency code. */
  readonly asset: string;
  readonly tokenAddress: string | null;
  readonly assetDecimals: number | null;
  readonly recipient: string | null;
  /** Solana only: genesis hash identifying the cluster. */
  readonly genesisHash: string | null;
  readonly status: IntentStatus;
  readonly createdBy: string;
  readonly createdAtMs: number | null;
  readonly expiresAtMs: number;
  readonly subscriptionPeriodDays: number;
  readonly correlationId: string | null;
}

function isPaymentChain(value: string): value is PaymentChain {
  return (PAYMENT_CHAINS as readonly string[]).includes(value);
}

function isIntentStatus(value: string): value is IntentStatus {
  return (INTENT_STATUSES as readonly string[]).includes(value);
}

/** Reads an intent document, failing closed on any malformed required field. */
export function parsePaymentIntent(snap: DocumentSnapshot): PaymentIntentRecord {
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Payment intent not found.", {
      reason: "intent_missing",
    });
  }
  const data = snap.data() ?? {};

  const orgId = readString(data["orgId"]);
  const planId = readString(data["planId"]);
  const currency = readString(data["currency"]);
  const chainRaw = readString(data["chain"]);
  const asset = readString(data["asset"]);
  const statusRaw = readString(data["status"]);
  const createdBy = readString(data["createdBy"]);
  const amountMinor = readNumber(data["amountMinor"]);
  const expiresAtMs = readMillis(data["expiresAt"]);
  const subscriptionPeriodDays = readNumber(data["subscriptionPeriodDays"]);

  if (
    orgId === undefined ||
    planId === undefined ||
    currency === undefined ||
    chainRaw === undefined ||
    asset === undefined ||
    statusRaw === undefined ||
    createdBy === undefined ||
    amountMinor === undefined ||
    expiresAtMs === undefined ||
    subscriptionPeriodDays === undefined ||
    !isPaymentChain(chainRaw) ||
    !isIntentStatus(statusRaw)
  ) {
    throw new AurelithError("INTERNAL_ERROR", undefined, {
      reason: "intent_malformed",
      diagnostics: { intentId: snap.id },
    });
  }

  return {
    intentId: snap.id,
    orgId,
    planId,
    purpose: data["purpose"] === "plan_change" ? "plan_change" : "subscription",
    amountMinor,
    currency,
    chain: chainRaw,
    asset,
    chainId: readNumber(data["chainId"]) ?? null,
    tokenAddress: readString(data["tokenAddress"]) ?? null,
    assetDecimals: readNumber(data["assetDecimals"]) ?? null,
    recipient: readString(data["recipient"]) ?? null,
    genesisHash: readString(data["genesisHash"]) ?? null,
    status: statusRaw,
    createdBy,
    createdAtMs: readMillis(data["createdAt"]) ?? null,
    expiresAtMs,
    subscriptionPeriodDays,
    correlationId: readString(data["correlationId"]) ?? null,
  };
}

export interface SettlementOutcome {
  readonly status: "SETTLED";
  readonly intentId: string;
  readonly txHash: string;
  readonly settledAtMs: number;
  readonly entitlementKeys: readonly string[];
  readonly alreadySettled: boolean;
}

export interface VerifiedChainPayment {
  readonly txHash: string;
  readonly amountAtomic: bigint;
  readonly confirmations: number;
  readonly blockRef: string;
  /** Extra, non-sensitive chain facts for the ledger entry. */
  readonly details: Readonly<Record<string, string | number | boolean>>;
}
