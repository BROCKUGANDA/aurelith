/**
 * Pure EVM settlement validation.
 *
 * Inputs are *observations* captured from the chain by an adapter; nothing here
 * touches the network, so the decision table is fully unit-testable. The order
 * of checks is meaningful: a wrong-network payment must be reported as
 * PAYMENT_NETWORK_MISMATCH even if the amount is also wrong, because the
 * remediation differs.
 */

import { AurelithError } from "../lib/errors";

export interface EvmTokenExpectation {
  readonly address: string;
  readonly symbol: string;
}

export interface EvmIntentExpectation {
  readonly intentId: string;
  readonly chainId: number;
  readonly recipient: string;
  /** `null` means the intent is priced in the chain's native coin. */
  readonly token: EvmTokenExpectation | null;
  /** Precision of the settled asset (token decimals, or native decimals). */
  readonly decimals: number;
  readonly amountMinor: number;
}

export interface EvmObservedTransfer {
  readonly txHash: string;
  readonly chainId: number;
  /** `null` for native transfers. */
  readonly tokenAddress: string | null;
  /** `to` for native transfers (null for a contract deployment); the log's `to` for ERC-20. */
  readonly recipient: string | null;
  /** Atomic units actually credited to `recipient`. */
  readonly atomicAmount: bigint;
  readonly confirmations: number;
  readonly status: "success" | "reverted";
  readonly blockNumber: number;
}

export interface EvmSettlementPolicy {
  readonly requiredConfirmations: number;
}

export type SettlementFailureCode =
  | "PAYMENT_PENDING"
  | "PAYMENT_FAILED"
  | "PAYMENT_REJECTED"
  | "PAYMENT_VERIFICATION_FAILED"
  | "PAYMENT_NETWORK_MISMATCH";

export type EvmValidationResult =
  | {
      readonly ok: true;
      readonly overpaidAtomic: bigint;
      readonly expectedAtomic: bigint;
    }
  | { readonly ok: false; readonly code: SettlementFailureCode; readonly reason: string };

/**
 * Converts a fiat-minor-unit price into on-chain atomic units.
 * Requires `decimals >= 2`; otherwise a "cent" price would be sub-atomic and
 * rounding would silently over/under-charge.
 */
export function expectedAtomicUnits(amountMinor: number, decimals: number): bigint {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "invalid_amount_minor" });
  }
  if (!Number.isInteger(decimals) || decimals < 2) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "asset_precision_too_low",
      diagnostics: { decimals },
    });
  }
  return BigInt(amountMinor) * 10n ** BigInt(decimals - 2);
}

function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

/** Validates a chain observation against the intent + policy. */
export function validateEvmSettlement(
  expected: EvmIntentExpectation,
  observed: EvmObservedTransfer,
  policy: EvmSettlementPolicy,
): EvmValidationResult {
  if (observed.status === "reverted") {
    return { ok: false, code: "PAYMENT_FAILED", reason: "transaction_reverted" };
  }

  if (observed.chainId !== expected.chainId) {
    return {
      ok: false,
      code: "PAYMENT_NETWORK_MISMATCH",
      reason: `chain_mismatch:expected=${expected.chainId}:observed=${observed.chainId}`,
    };
  }

  const expectedToken = expected.token === null ? null : expected.token.address;
  const observedToken = observed.tokenAddress;
  if (
    (expectedToken === null && observedToken !== null) ||
    (expectedToken !== null && observedToken === null) ||
    (expectedToken !== null &&
      observedToken !== null &&
      normalizeAddress(expectedToken) !== normalizeAddress(observedToken))
  ) {
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "asset_mismatch" };
  }

  // Native value with no `to` is a contract deployment, not a payment to the
  // treasury. It must be refused before any amount comparison.
  if (observed.recipient === null) {
    return {
      ok: false,
      code: "PAYMENT_VERIFICATION_FAILED",
      reason: expectedToken === null ? "native_recipient_missing" : "recipient_missing",
    };
  }

  if (
    normalizeAddress(observed.recipient) !== normalizeAddress(expected.recipient)
  ) {
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "recipient_mismatch" };
  }

  const expectedAtomic = expectedAtomicUnits(expected.amountMinor, expected.decimals);

  if (observed.atomicAmount < expectedAtomic) {
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "insufficient_amount" };
  }

  if (observed.confirmations < policy.requiredConfirmations) {
    return {
      ok: false,
      code: "PAYMENT_PENDING",
      reason: `confirmations_below_policy:have=${observed.confirmations}:need=${policy.requiredConfirmations}`,
    };
  }

  return {
    ok: true,
    expectedAtomic,
    overpaidAtomic: observed.atomicAmount - expectedAtomic,
  };
}

/**
 * Replay guard, kept pure for testability: a transaction hash may settle at
 * most one intent, ever.
 */
export function assertTransactionUnconsumed(
  consumedByIntentId: string | undefined,
  intentId: string,
): void {
  if (consumedByIntentId === undefined) return;
  if (consumedByIntentId === intentId) {
    // Idempotent re-verification of the same intent is allowed by the caller
    // (it short-circuits earlier); reaching here means state is inconsistent.
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "transaction_already_bound",
    });
  }
  throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
    reason: "transaction_replay",
    diagnostics: { consumedByIntentId },
  });
}

/** Deterministic ledger id: `chain:txHash`, so duplicates cannot be inserted. */
export function evmTransactionLedgerId(chainId: number, txHash: string): string {
  return `${chainId}:${txHash.trim().toLowerCase()}`;
}
