/**
 * Pure Solana settlement validation.
 *
 * The adapter reads the signature and computes the recipient's SPL token
 * balance delta; this module decides. "Recipient received at least the quoted
 * amount of the right mint, on the right cluster, at the right commitment" is
 * the only path to a settled intent.
 */

import { AurelithError } from "../lib/errors";
import type { SettlementFailureCode } from "./evm-validation";

export type SolanaCommitment = "processed" | "confirmed" | "finalized";

const COMMITMENT_RANK: Readonly<Record<SolanaCommitment, number>> = {
  processed: 1,
  confirmed: 2,
  finalized: 3,
};

export function commitmentAtLeast(
  achieved: SolanaCommitment,
  required: SolanaCommitment,
): boolean {
  return COMMITMENT_RANK[achieved] >= COMMITMENT_RANK[required];
}

export interface SolanaIntentExpectation {
  readonly intentId: string;
  /** Genesis hash of the cluster the intent was created for. */
  readonly genesisHash: string;
  /** Wallet (owner) that must be credited. */
  readonly recipient: string;
  /** SPL mint address, or null for native SOL (lamports). */
  readonly mint: string | null;
  readonly decimals: number;
  readonly amountMinor: number;
}

export interface SolanaObservedTransfer {
  readonly signature: string;
  readonly genesisHash: string;
  /** Net atomic delta of `recipient`'s associated token account for `mint`. */
  readonly recipientAtomicDelta: bigint;
  readonly mint: string | null;
  /** True when the transaction contains SystemProgram.transfer to `recipient`. */
  readonly nativeTransferToRecipient?: boolean;
  readonly commitment: SolanaCommitment;
  /** RPC error string for a failed transaction, otherwise null. */
  readonly err: string | null;
  readonly slot: number;
}

export interface SolanaSettlementPolicy {
  readonly requiredCommitment: SolanaCommitment;
}

export type SolanaValidationResult =
  | { readonly ok: true; readonly expectedAtomic: bigint; readonly overpaidAtomic: bigint }
  | { readonly ok: false; readonly code: SettlementFailureCode; readonly reason: string };

/** SPL amounts are u64; anything beyond that is not a real transfer. */
export const SOLANA_MAX_ATOMIC = 2n ** 64n - 1n;

export function expectedSolanaAtomicUnits(amountMinor: number, decimals: number): bigint {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "invalid_amount_minor" });
  }
  if (!Number.isInteger(decimals) || decimals < 2) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "asset_precision_too_low",
      diagnostics: { decimals },
    });
  }
  const atomic = BigInt(amountMinor) * 10n ** BigInt(decimals - 2);
  if (atomic > SOLANA_MAX_ATOMIC) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "amount_exceeds_u64" });
  }
  return atomic;
}

export function validateSolanaSettlement(
  expected: SolanaIntentExpectation,
  observed: SolanaObservedTransfer,
  policy: SolanaSettlementPolicy,
): SolanaValidationResult {
  if (observed.err !== null) {
    return { ok: false, code: "PAYMENT_FAILED", reason: `transaction_failed:${observed.err}` };
  }

  if (observed.genesisHash !== expected.genesisHash) {
    return {
      ok: false,
      code: "PAYMENT_NETWORK_MISMATCH",
      reason: `cluster_mismatch:expected=${expected.genesisHash.slice(0, 8)}:observed=${observed.genesisHash.slice(0, 8)}`,
    };
  }

  if (expected.mint === null) {
    // Native SOL: the credit must be a SystemProgram.transfer to the treasury,
    // not merely any lamport increase (rent refunds/close accounts are not pay).
    if (observed.mint !== null || observed.nativeTransferToRecipient !== true) {
      return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "native_transfer_missing" };
    }
  } else if (observed.mint !== expected.mint) {
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "asset_mismatch" };
  }

  if (observed.recipientAtomicDelta <= 0n) {
    // No credit to the recipient: wrong destination account, or a transfer the
    // recipient was not part of. Never infer success from a valid signature.
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "recipient_not_credited" };
  }

  const expectedAtomic = expectedSolanaAtomicUnits(expected.amountMinor, expected.decimals);
  if (observed.recipientAtomicDelta < expectedAtomic) {
    return { ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "insufficient_amount" };
  }

  if (!commitmentAtLeast(observed.commitment, policy.requiredCommitment)) {
    return {
      ok: false,
      code: "PAYMENT_PENDING",
      reason: `commitment_below_policy:have=${observed.commitment}:need=${policy.requiredCommitment}`,
    };
  }

  return {
    ok: true,
    expectedAtomic,
    overpaidAtomic: observed.recipientAtomicDelta - expectedAtomic,
  };
}

/** Signature ledger id; Solana signatures are base58 and case-sensitive. */
export function solanaTransactionLedgerId(genesisHash: string, signature: string): string {
  return `solana:${genesisHash.slice(0, 12)}:${signature.trim()}`;
}
