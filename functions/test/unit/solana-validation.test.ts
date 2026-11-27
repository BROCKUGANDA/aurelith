import { describe, expect, it } from "vitest";
import {
  commitmentAtLeast,
  expectedSolanaAtomicUnits,
  solanaTransactionLedgerId,
  validateSolanaSettlement,
  type SolanaIntentExpectation,
  type SolanaObservedTransfer,
} from "../../src/billing/solana-validation";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const OTHER_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2NFD";
const RECIPIENT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

const intent: SolanaIntentExpectation = {
  intentId: "intent-s1",
  genesisHash: GENESIS,
  recipient: RECIPIENT,
  mint: MINT,
  decimals: 6,
  amountMinor: 4900,
};

function observation(overrides: Partial<SolanaObservedTransfer> = {}): SolanaObservedTransfer {
  return {
    signature: "5".repeat(87),
    genesisHash: GENESIS,
    recipientAtomicDelta: 49_000_000n,
    mint: MINT,
    commitment: "confirmed",
    err: null,
    slot: 250_000_000,
    ...overrides,
  };
}

const policy = { requiredCommitment: "confirmed" as const };

describe("commitment ordering", () => {
  it("ranks processed < confirmed < finalized", () => {
    expect(commitmentAtLeast("finalized", "confirmed")).toBe(true);
    expect(commitmentAtLeast("confirmed", "confirmed")).toBe(true);
    expect(commitmentAtLeast("processed", "confirmed")).toBe(false);
    expect(commitmentAtLeast("confirmed", "finalized")).toBe(false);
  });
});

describe("expectedSolanaAtomicUnits", () => {
  it("scales minor units", () => {
    expect(expectedSolanaAtomicUnits(4900, 6)).toBe(49_000_000n);
  });

  it("refuses to exceed u64", () => {
    expect(() => expectedSolanaAtomicUnits(Number.MAX_SAFE_INTEGER, 18)).toThrow(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
  });
});

describe("validateSolanaSettlement", () => {
  it("settles a matching transfer", () => {
    const result = validateSolanaSettlement(intent, observation(), policy);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.expectedAtomic).toBe(49_000_000n);
  });

  it("rejects a failed transaction even with a balance delta", () => {
    expect(
      validateSolanaSettlement(intent, observation({ err: "InstructionError" }), policy),
    ).toMatchObject({ ok: false, code: "PAYMENT_FAILED" });
  });

  it("reports a cluster mismatch", () => {
    expect(
      validateSolanaSettlement(intent, observation({ genesisHash: OTHER_GENESIS }), policy),
    ).toMatchObject({ ok: false, code: "PAYMENT_NETWORK_MISMATCH" });
  });

  it("rejects the wrong mint", () => {
    expect(validateSolanaSettlement(intent, observation({ mint: OTHER_GENESIS }), policy)).toMatchObject(
      { ok: false, reason: "asset_mismatch" },
    );
  });

  it("never treats an uncredited recipient as success", () => {
    expect(
      validateSolanaSettlement(intent, observation({ recipientAtomicDelta: 0n }), policy),
    ).toMatchObject({ ok: false, reason: "recipient_not_credited" });
    expect(
      validateSolanaSettlement(intent, observation({ recipientAtomicDelta: -1n }), policy),
    ).toMatchObject({ ok: false, reason: "recipient_not_credited" });
  });

  it("rejects a short payment", () => {
    expect(
      validateSolanaSettlement(intent, observation({ recipientAtomicDelta: 48_999_999n }), policy),
    ).toMatchObject({ ok: false, reason: "insufficient_amount" });
  });

  it("reports pending below the required commitment", () => {
    expect(
      validateSolanaSettlement(intent, observation({ commitment: "processed" }), policy),
    ).toMatchObject({ ok: false, code: "PAYMENT_PENDING" });
  });

  it("accepts a finalized tx when only confirmed is required", () => {
    expect(
      validateSolanaSettlement(intent, observation({ commitment: "finalized" }), policy).ok,
    ).toBe(true);
  });

  it("keeps ledger ids cluster- and case-sensitive", () => {
    const signature = "AbC" + "2".repeat(84);
    expect(solanaTransactionLedgerId(GENESIS, signature)).not.toBe(
      solanaTransactionLedgerId(OTHER_GENESIS, signature),
    );
    expect(solanaTransactionLedgerId(GENESIS, signature)).not.toBe(
      solanaTransactionLedgerId(GENESIS, signature.toLowerCase()),
    );
  });
});
