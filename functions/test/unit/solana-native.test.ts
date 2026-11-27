/** Native SOL settlement: system transfer verification + SPL unaffected. */
import { describe, expect, it } from "vitest";
import { validateSolanaSettlement } from "../../src/billing/solana-validation";

const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const RECIPIENT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const POLICY = { requiredCommitment: "confirmed" as const };
const expected = { intentId: "pi_1", genesisHash: GENESIS, recipient: RECIPIENT, mint: null, decimals: 9, amountMinor: 1_500 };

const observed = (overrides: Record<string, unknown> = {}) => ({
  signature: "sig",
  genesisHash: GENESIS,
  recipientAtomicDelta: 15_000_000_000n,
  mint: null,
  nativeTransferToRecipient: true,
  commitment: "confirmed" as const,
  err: null,
  slot: 1,
  ...overrides,
});

describe("native SOL", () => {
  it("verifies a system transfer with the exact expected lamports", () => {
    expect(validateSolanaSettlement(expected, observed(), POLICY)).toEqual({
      ok: true,
      expectedAtomic: 15_000_000_000n,
      overpaidAtomic: 0n,
    });
  });

  it("refuses a lamport increase without a SystemProgram.transfer to the recipient", () => {
    const verdict = validateSolanaSettlement(expected, observed({ nativeTransferToRecipient: false }), POLICY);
    expect(verdict).toMatchObject({ ok: false, reason: "native_transfer_missing" });
  });

  it("refuses underpayment", () => {
    const verdict = validateSolanaSettlement(expected, observed({ recipientAtomicDelta: 14_999_999_999n }), POLICY);
    expect(verdict).toMatchObject({ ok: false, reason: "insufficient_amount" });
  });

  it("leaves the SPL path unchanged", () => {
    const splExpected = { ...expected, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 };
    const splObserved = observed({
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      recipientAtomicDelta: 15_000_000n,
      nativeTransferToRecipient: false,
    });
    expect(validateSolanaSettlement(splExpected, splObserved, POLICY)).toMatchObject({ ok: true });
    expect(
      validateSolanaSettlement(splExpected, observed({ mint: "other-mint", nativeTransferToRecipient: false }), POLICY),
    ).toMatchObject({ ok: false, reason: "asset_mismatch" });
  });
});
