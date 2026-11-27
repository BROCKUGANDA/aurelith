import { describe, expect, it } from "vitest";
import {
  assertTransactionUnconsumed,
  evmTransactionLedgerId,
  expectedAtomicUnits,
  validateEvmSettlement,
  type EvmIntentExpectation,
  type EvmObservedTransfer,
} from "../../src/billing/evm-validation";

const TOKEN_ADDRESS = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const TREASURY = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

const intent: EvmIntentExpectation = {
  intentId: "intent-1",
  chainId: 84532,
  recipient: TREASURY,
  token: { address: TOKEN_ADDRESS, symbol: "USDC" },
  decimals: 6,
  amountMinor: 4900,
};

function observation(overrides: Partial<EvmObservedTransfer> = {}): EvmObservedTransfer {
  return {
    txHash: "0x" + "ab".repeat(32),
    chainId: 84532,
    tokenAddress: TOKEN_ADDRESS,
    recipient: TREASURY,
    // 49.00 USDC at 6 decimals = 49_000_000
    atomicAmount: 49_000_000n,
    confirmations: 12,
    status: "success",
    blockNumber: 1000,
    ...overrides,
  };
}

const policy = { requiredConfirmations: 6 };

describe("expectedAtomicUnits", () => {
  it("converts minor units at the asset's precision", () => {
    expect(expectedAtomicUnits(4900, 6)).toBe(49_000_000n);
    expect(expectedAtomicUnits(4900, 18)).toBe(49_000_000_000_000_000_000n);
    expect(expectedAtomicUnits(1, 2)).toBe(1n);
  });

  it("refuses assets that cannot represent minor units", () => {
    expect(() => expectedAtomicUnits(4900, 1)).toThrow(
      expect.objectContaining({ code: "PAYMENT_VERIFICATION_FAILED" }),
    );
    expect(() => expectedAtomicUnits(0, 6)).toThrow(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
    expect(() => expectedAtomicUnits(1.5, 6)).toThrow(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
  });
});

describe("validateEvmSettlement", () => {
  it("settles an exact payment", () => {
    const result = validateEvmSettlement(intent, observation(), policy);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.expectedAtomic).toBe(49_000_000n);
      expect(result.overpaidAtomic).toBe(0n);
    }
  });

  it("accepts overpayment without inventing a refund", () => {
    const result = validateEvmSettlement(
      intent,
      observation({ atomicAmount: 60_000_000n }),
      policy,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.overpaidAtomic).toBe(11_000_000n);
  });

  it("rejects a reverted transaction", () => {
    expect(validateEvmSettlement(intent, observation({ status: "reverted" }), policy)).toEqual({
      ok: false,
      code: "PAYMENT_FAILED",
      reason: "transaction_reverted",
    });
  });

  it("reports a network mismatch before any amount reasoning", () => {
    // Wrong chain AND short amount: the network verdict must win.
    const result = validateEvmSettlement(
      intent,
      observation({ chainId: 1, atomicAmount: 1n }),
      policy,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("PAYMENT_NETWORK_MISMATCH");
  });

  it("rejects the wrong token", () => {
    const result = validateEvmSettlement(
      intent,
      observation({ tokenAddress: OTHER }),
      policy,
    );
    expect(result).toMatchObject({ ok: false, code: "PAYMENT_VERIFICATION_FAILED", reason: "asset_mismatch" });
  });

  it("distinguishes native from token payments", () => {
    const nativeIntent: EvmIntentExpectation = {
      ...intent,
      token: null,
      decimals: 18,
      amountMinor: 4900,
    };
    expect(
      validateEvmSettlement(nativeIntent, observation({ tokenAddress: TOKEN_ADDRESS }), policy),
    ).toMatchObject({ ok: false, reason: "asset_mismatch" });
    expect(
      validateEvmSettlement(
        nativeIntent,
        observation({
          tokenAddress: null,
          recipient: TREASURY,
          // 49.00 in 18-decimal native units.
          atomicAmount: 49_000_000_000_000_000_000n,
        }),
        policy,
      ).ok,
    ).toBe(true);
  });

  it("rejects a payment to the wrong recipient", () => {
    expect(validateEvmSettlement(intent, observation({ recipient: OTHER }), policy)).toMatchObject({
      ok: false,
      code: "PAYMENT_VERIFICATION_FAILED",
      reason: "recipient_mismatch",
    });
  });

  it("refuses a native transfer whose recipient is absent (contract deployment)", () => {
    const nativeIntent: EvmIntentExpectation = {
      ...intent,
      token: null,
      decimals: 18,
      amountMinor: 100,
    };
    const nativeObservation = observation({
      tokenAddress: null,
      recipient: null,
      atomicAmount: 10n ** 18n,
    });
    expect(validateEvmSettlement(nativeIntent, nativeObservation, policy)).toEqual({
      ok: false,
      code: "PAYMENT_VERIFICATION_FAILED",
      reason: "native_recipient_missing",
    });
  });

  it("refuses a native contract call with value sent to a non-treasury address", () => {
    const nativeIntent: EvmIntentExpectation = {
      ...intent,
      token: null,
      decimals: 18,
      amountMinor: 100,
    };
    const wrongRecipient = observation({
      tokenAddress: null,
      recipient: OTHER,
      atomicAmount: 10n ** 18n,
    });
    expect(validateEvmSettlement(nativeIntent, wrongRecipient, policy)).toEqual({
      ok: false,
      code: "PAYMENT_VERIFICATION_FAILED",
      reason: "recipient_mismatch",
    });
  });

  it("still settles a genuine native transfer to the treasury", () => {
    const nativeIntent: EvmIntentExpectation = {
      ...intent,
      token: null,
      decimals: 18,
      amountMinor: 100,
    };
    const genuine = observation({
      tokenAddress: null,
      recipient: TREASURY,
      atomicAmount: 10n ** 18n,
    });
    const result = validateEvmSettlement(nativeIntent, genuine, policy);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.expectedAtomic).toBe(10n ** 18n);
  });

  it("rejects a short payment", () => {
    expect(
      validateEvmSettlement(intent, observation({ atomicAmount: 48_999_999n }), policy),
    ).toMatchObject({ ok: false, reason: "insufficient_amount" });
  });

  it("reports pending (not failure) while confirmations accrue", () => {
    const result = validateEvmSettlement(intent, observation({ confirmations: 5 }), policy);
    expect(result).toMatchObject({ ok: false, code: "PAYMENT_PENDING" });
    if (!result.ok) expect(result.reason).toContain("confirmations_below_policy");
  });

  it("compares addresses case-insensitively but requires an exact match", () => {
    const lowercaseToken = TOKEN_ADDRESS.toLowerCase();
    expect(
      validateEvmSettlement(intent, observation({ tokenAddress: lowercaseToken }), policy).ok,
    ).toBe(true);
    expect(
      validateEvmSettlement(
        intent,
        observation({ recipient: "0x036cbd53842c5426634e7929541ec2318f3dcf7d" }),
        policy,
      ).ok,
    ).toBe(false);
  });
});

describe("replay protection", () => {
  it("allows an unconsumed transaction", () => {
    expect(() => assertTransactionUnconsumed(undefined, "intent-1")).not.toThrow();
  });

  it("blocks a transaction bound to another intent", () => {
    try {
      assertTransactionUnconsumed("intent-other", "intent-1");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toMatchObject({ code: "PAYMENT_VERIFICATION_FAILED" });
    }
  });

  it("flags internal inconsistency for a self-bound transaction", () => {
    expect(() => assertTransactionUnconsumed("intent-1", "intent-1")).toThrow(
      expect.objectContaining({ code: "PAYMENT_VERIFICATION_FAILED" }),
    );
  });

  it("normalises ledger ids so case cannot create a second entry", () => {
    const upper = "0xABCDEF" + "1".repeat(58);
    expect(evmTransactionLedgerId(84532, upper)).toBe(
      evmTransactionLedgerId(84532, upper.toLowerCase()),
    );
    expect(evmTransactionLedgerId(84532, upper)).not.toBe(evmTransactionLedgerId(1, upper));
  });
});
