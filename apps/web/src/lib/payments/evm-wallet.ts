"use client";

import { AurelithError } from "@/lib/domain/errors";

/**
 * Minimal EIP-1193 surface. Declared locally: the app does not depend on a wallet
 * SDK, and the provider is injected by the extension at runtime.
 */
export interface Eip1193Provider {
  request(input: { readonly method: string; readonly params?: readonly unknown[] }): Promise<unknown>;
  on?(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

export interface EvmWallet {
  readonly provider: Eip1193Provider;
  readonly address: string;
  /** Live value: updated by `chainChanged`; null when the wallet cannot report. */
  readonly chainId: number | null;
}

function providerFrom(windowLike: Window & typeof globalThis): Eip1193Provider | null {
  const candidate = windowLike.ethereum;
  if (
    candidate !== undefined &&
    typeof candidate === "object" &&
    candidate !== null &&
    "request" in candidate &&
    typeof candidate.request === "function"
  ) {
    return candidate as Eip1193Provider;
  }
  return null;
}

export function detectEvmProvider(): Eip1193Provider | null {
  return typeof window === "undefined" ? null : providerFrom(window);
}

export function detectedSolanaProviders(): string[] {
  if (typeof window === "undefined") return [];
  const detected: string[] = [];
  if (window.phantom?.solana !== undefined) detected.push("Phantom");
  if (window.solflare !== undefined) detected.push("Solflare");
  return detected;
}

function parseChainId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = value.startsWith("0x") ? Number.parseInt(value, 16) : Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Live chain per provider. The wallet's `chainChanged` event rewrites it, so a
 * network switch after connect invalidates the cached value instead of leaving
 * a stale `chainId` that makes the pre-send guard vacuous.
 */
const liveChainId = new WeakMap<Eip1193Provider, number | null>();

/** Re-reads `eth_chainId` from the wallet. Null means the wallet did not answer. */
export async function readEvmChainId(provider: Eip1193Provider): Promise<number | null> {
  try {
    const chainId = parseChainId(await provider.request({ method: "eth_chainId" }));
    liveChainId.set(provider, chainId);
    return chainId;
  } catch {
    return null;
  }
}

/**
 * A payment intent without a chain id cannot be guarded on-chain. Substituting
 * the wallet's own chain would let a wrong-network send through, so an EVM
 * intent must state its chain.
 */
export function requireIntentChainId(chainId: number | null): number {
  if (chainId === null) {
    throw new AurelithError("PAYMENT_REJECTED", {
      context: { reason: "intent_missing_chain_id" },
    });
  }
  return chainId;
}

export async function connectEvmWallet(): Promise<EvmWallet> {
  const provider = detectEvmProvider();
  if (provider === null) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", {
      context: { reason: "no_injected_evm_provider", wallet: "ethereum" },
    });
  }

  try {
    const accounts = await provider.request({ method: "eth_requestAccounts" });
    if (!Array.isArray(accounts) || typeof accounts[0] !== "string") {
      throw new AurelithError("INTEGRATION_AUTH_FAILED", {
        context: { reason: "wallet_returned_no_account" },
      });
    }
    const chainId = parseChainId(await provider.request({ method: "eth_chainId" }));
    if (chainId === null) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", {
        context: { reason: "wallet_chain_id_unreadable" },
      });
    }
    liveChainId.set(provider, chainId);
    provider.on?.("chainChanged", (value) => {
      liveChainId.set(provider, parseChainId(value));
    });
    return {
      provider,
      address: accounts[0],
      get chainId() {
        return liveChainId.get(provider) ?? null;
      },
    };
  } catch (error) {
    if (error instanceof AurelithError) throw error;
    throw new AurelithError("INTEGRATION_AUTH_FAILED", {
      cause: error,
      context: { reason: "wallet_connection_rejected" },
    });
  }
}

/** Atomic units from integer minor units; refuses when the scale is not exact. */
export function tokenAtomicAmount(amountMinor: number, decimals: number): bigint {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new AurelithError("PAYMENT_REJECTED", {
      context: { reason: "amount_not_integer_minor" },
    });
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new AurelithError("PAYMENT_REJECTED", { context: { reason: "invalid_decimals" } });
  }
  const scaled = BigInt(amountMinor) * 10n ** BigInt(decimals);
  if (scaled % 100n !== 0n) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", {
      context: { reason: "amount_not_representable_in_token_units" },
    });
  }
  return scaled / 100n;
}

function pad32(hexWithoutPrefix: string): string {
  if (hexWithoutPrefix.length > 64) {
    throw new AurelithError("PAYMENT_REJECTED", { context: { reason: "argument_too_wide" } });
  }
  return hexWithoutPrefix.padStart(64, "0");
}

/** `transfer(address,uint256)` calldata. The token address comes from the intent. */
export function encodeErc20Transfer(input: { to: string; atomicAmount: bigint }): string {
  const to = input.to.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(to)) {
    throw new AurelithError("PAYMENT_REJECTED", {
      context: { reason: "invalid_recipient_address" },
    });
  }
  const amount = pad32(input.atomicAmount.toString(16));
  return `0xa9059cbb${pad32(to)}${amount}`;
}

export function toHexQuantity(value: bigint): string {
  return `0x${value.toString(16)}`;
}

export interface SendEvmTransferInput {
  readonly wallet: EvmWallet;
  readonly expectedChainId: number;
  readonly recipient: string;
  readonly tokenAddress: string | null;
  readonly atomicAmount: bigint;
  /** Gas is estimated by the wallet; never guessed here. */
}

/**
 * Sends the transfer after the chain guard has passed. Native sends `value`;
 * ERC-20 sends `data` to the token contract, with the token address taken from
 * the server-issued intent — never from user input.
 */
export async function sendEvmTransfer(input: SendEvmTransferInput): Promise<string> {
  // Re-request immediately before building the transaction: a cached value can
  // be stale after the user switches networks in the wallet UI.
  const onChain = await readEvmChainId(input.wallet.provider);
  if (onChain === null) {
    throw new AurelithError("PAYMENT_NETWORK_MISMATCH", {
      context: { reason: "wallet_missing", expected: input.expectedChainId },
    });
  }
  if (onChain !== input.expectedChainId) {
    throw new AurelithError("PAYMENT_NETWORK_MISMATCH", {
      context: {
        reason: "chain_mismatch_before_send",
        expected: input.expectedChainId,
        actual: onChain,
      },
    });
  }

  const transaction =
    input.tokenAddress === null
      ? {
          from: input.wallet.address,
          to: input.recipient,
          value: toHexQuantity(input.atomicAmount),
        }
      : {
          from: input.wallet.address,
          to: input.tokenAddress,
          value: "0x0",
          data: encodeErc20Transfer({
            to: input.recipient,
            atomicAmount: input.atomicAmount,
          }),
        };

  try {
    const hash = await input.wallet.provider.request({
      method: "eth_sendTransaction",
      params: [transaction],
    });
    if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      throw new AurelithError("PAYMENT_REJECTED", {
        context: { reason: "wallet_returned_no_tx_hash" },
      });
    }
    return hash;
  } catch (error) {
    if (error instanceof AurelithError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/user rejected|denied/i.test(message)) {
      throw new AurelithError("PAYMENT_REJECTED", {
        cause: error,
        context: { reason: "wallet_rejected_transaction" },
      });
    }
    throw new AurelithError("PAYMENT_FAILED", {
      cause: error,
      context: { reason: "wallet_send_failed" },
    });
  }
}
