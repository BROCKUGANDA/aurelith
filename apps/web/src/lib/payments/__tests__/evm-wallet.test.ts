import { describe, expect, it, vi } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import { assertWalletNetwork, paymentPhaseAfterVerify } from "@/lib/billing/contract";
import {
  connectEvmWallet,
  encodeErc20Transfer,
  requireIntentChainId,
  sendEvmTransfer,
  tokenAtomicAmount,
  type Eip1193Provider,
  type EvmWallet,
} from "@/lib/payments/evm-wallet";

describe("wallet network guard", () => {
  it("accepts the matching chain", () => {
    expect(assertWalletNetwork({ expectedChainId: 1, walletChainId: 1 })).toEqual({ ok: true });
  });

  it("refuses a mismatched chain with the taxonomy's network-mismatch reason", () => {
    const verdict = assertWalletNetwork({ expectedChainId: 1, walletChainId: 137 });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.reason).toBe("chain_mismatch");
    expect(verdict.detail).toContain("137");
  });

  it("refuses when the wallet reports no chain", () => {
    const verdict = assertWalletNetwork({ expectedChainId: 1, walletChainId: null });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("wallet_missing");
  });
});

describe("amount and calldata encoding", () => {
  it("scales integer minor units exactly", () => {
    expect(tokenAtomicAmount(2900, 6)).toBe(29_000_000n);
    expect(tokenAtomicAmount(2900, 18)).toBe(29_000_000_000_000_000_000n);
  });

  it("refuses an amount that cannot be represented exactly", () => {
    expect(() => tokenAtomicAmount(2901, 0)).toThrowError(
      expect.objectContaining({ code: "PAYMENT_VERIFICATION_FAILED" }),
    );
  });

  it("encodes ERC-20 transfer calldata with the recipient left-padded", () => {
    const data = encodeErc20Transfer({
      to: "0x1111111111111111111111111111111111111111",
      atomicAmount: 29_000_000n,
    });
    expect(data.startsWith("0xa9059cbb")).toBe(true);
    expect(data.slice(10, 74)).toBe("0000000000000000000000001111111111111111111111111111111111111111");
    expect(data.slice(74)).toBe((29_000_000n).toString(16).padStart(64, "0"));
  });

  it("rejects a malformed recipient instead of encoding it", () => {
    expect(() =>
      encodeErc20Transfer({ to: "0xnot-an-address", atomicAmount: 1n }),
    ).toThrowError(expect.objectContaining({ code: "PAYMENT_REJECTED" }));
  });
});

describe("pending is never success", () => {
  it("maps only SETTLED to the settled phase", () => {
    expect(paymentPhaseAfterVerify("SETTLED")).toBe("settled");
    expect(paymentPhaseAfterVerify("PENDING")).toBe("pending");
    expect(paymentPhaseAfterVerify("FAILED")).toBe("failed");
  });
});

function fakeWallet(chainId: number) {
  const requests: { method: string; params?: readonly unknown[] }[] = [];
  const provider: Eip1193Provider = {
    request: async (input) => {
      requests.push(input);
      if (input.method === "eth_requestAccounts") return ["0x2222222222222222222222222222222222222222"];
      if (input.method === "eth_chainId") return `0x${chainId.toString(16)}`;
      if (input.method === "eth_sendTransaction") return `0x${"a".repeat(64)}`;
      throw new Error(`unexpected method ${input.method}`);
    },
  };
  return { provider, requests };
}

describe("send refuses before building a transaction", () => {
  const walletOf = (provider: Eip1193Provider, chainId: number): EvmWallet => ({
    provider,
    address: "0x2222222222222222222222222222222222222222",
    chainId,
  });

  it("does not send when the chain differs from the intent", async () => {
    const { provider, requests } = fakeWallet(137);
    const wallet = walletOf(provider, 137);

    await expect(
      sendEvmTransfer({
        wallet,
        expectedChainId: 1,
        recipient: "0x1111111111111111111111111111111111111111",
        tokenAddress: null,
        atomicAmount: 1_000n,
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_NETWORK_MISMATCH" });

    expect(requests.map((entry) => entry.method)).toEqual(["eth_chainId"]);
    expect(requests.some((entry) => entry.method === "eth_sendTransaction")).toBe(false);
  });

  it("re-reads the chain and refuses after a wallet network switch", async () => {
    let activeChain = 1;
    const handler: { current: ((...args: unknown[]) => void) | null } = { current: null };
    const requests: string[] = [];
    const provider: Eip1193Provider = {
      request: async (input) => {
        requests.push(input.method);
        if (input.method === "eth_requestAccounts") {
          return ["0x2222222222222222222222222222222222222222"];
        }
        if (input.method === "eth_chainId") return `0x${activeChain.toString(16)}`;
        if (input.method === "eth_sendTransaction") return `0x${"a".repeat(64)}`;
        throw new Error(`unexpected method ${input.method}`);
      },
      on: (event, fn) => {
        if (event === "chainChanged") handler.current = fn;
      },
    };

    Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
    const wallet = await connectEvmWallet();
    expect(wallet.chainId).toBe(1);

    // The user switches network in the wallet UI after connecting.
    activeChain = 137;
    handler.current?.(`0x${activeChain.toString(16)}`);
    expect(wallet.chainId).toBe(137);

    requests.length = 0;
    await expect(
      sendEvmTransfer({
        wallet,
        expectedChainId: 1,
        recipient: "0x1111111111111111111111111111111111111111",
        tokenAddress: null,
        atomicAmount: 1_000n,
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_NETWORK_MISMATCH" });

    expect(requests).toEqual(["eth_chainId"]);
    expect(requests).not.toContain("eth_sendTransaction");
  });

  it("refuses an intent that carries no chain id instead of substituting the wallet's", () => {
    expect(() => requireIntentChainId(null)).toThrowError(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
    try {
      requireIntentChainId(null);
    } catch (error) {
      expect((error as AurelithError).context["reason"]).toBe("intent_missing_chain_id");
    }
    expect(requireIntentChainId(1)).toBe(1);
  });

  it("sends a native value transfer to the intent recipient", async () => {
    const { provider, requests } = fakeWallet(1);
    const hash = await sendEvmTransfer({
      wallet: walletOf(provider, 1),
      expectedChainId: 1,
      recipient: "0x1111111111111111111111111111111111111111",
      tokenAddress: null,
      atomicAmount: 1_000_000_000_000_000n,
    });

    expect(hash).toBe(`0x${"a".repeat(64)}`);
    const sent = requests.find((entry) => entry.method === "eth_sendTransaction");
    expect(sent?.params?.[0]).toMatchObject({
      to: "0x1111111111111111111111111111111111111111",
      value: "0x38d7ea4c68000",
    });
  });

  it("sends ERC-20 calldata to the token address, never to a user-supplied address", async () => {
    const { provider, requests } = fakeWallet(1);
    await sendEvmTransfer({
      wallet: walletOf(provider, 1),
      expectedChainId: 1,
      recipient: "0x1111111111111111111111111111111111111111",
      tokenAddress: "0x3333333333333333333333333333333333333333",
      atomicAmount: 29_000_000n,
    });

    const sent = requests.find((entry) => entry.method === "eth_sendTransaction");
    const tx = sent?.params?.[0] as { to?: string; data?: string; value?: string };
    expect(tx.to).toBe("0x3333333333333333333333333333333333333333");
    expect(tx.data?.startsWith("0xa9059cbb")).toBe(true);
    expect(tx.value).toBe("0x0");
  });
});

describe("connect", () => {
  it("fails with INTEGRATION_UNAVAILABLE when no provider is injected", async () => {
    const original = window.ethereum;
    Object.defineProperty(window, "ethereum", { value: undefined, configurable: true });
    await expect(connectEvmWallet()).rejects.toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
    Object.defineProperty(window, "ethereum", { value: original, configurable: true });
  });

  it("reads account and chain from the injected provider", async () => {
    const { provider } = fakeWallet(1);
    Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
    const wallet = await connectEvmWallet();
    expect(wallet.chainId).toBe(1);
    expect(wallet.address).toMatch(/^0x2222/);
  });

  it("wraps a rejected connection as INTEGRATION_AUTH_FAILED", async () => {
    const provider: Eip1193Provider = {
      request: async () => {
        throw new AurelithError("INTEGRATION_AUTH_FAILED");
      },
    };
    Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
    await expect(connectEvmWallet()).rejects.toMatchObject({ code: "INTEGRATION_AUTH_FAILED" });
  });
});

describe("no fabricated success", () => {
  it("never returns a success phase from a non-SETTLED server answer", () => {
    const phases = ["PENDING", "FAILED"].map((value) =>
      paymentPhaseAfterVerify(value as "PENDING" | "FAILED"),
    );
    expect(phases).toEqual(["pending", "failed"]);
    expect(phases).not.toContain("settled");
  });

  it("uses vi for deterministic spies where needed", () => {
    const spy = vi.fn();
    spy("called");
    expect(spy).toHaveBeenCalledWith("called");
  });
});
