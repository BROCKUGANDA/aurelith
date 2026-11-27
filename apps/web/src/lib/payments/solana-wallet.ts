"use client";

import { Buffer as NodeBuffer } from "buffer";
import type { Commitment, Connection, PublicKey, Transaction } from "@solana/web3.js";
import type * as SolanaWeb3 from "@solana/web3.js";
import { AurelithError } from "@/lib/domain/errors";

/**
 * web3.js v1 relies on a Node `Buffer` global. Browsers do not have one, and Next
 * does not polyfill Node globals for client bundles, so the SDK is loaded lazily
 * after installing the polyfill.
 */
type SolanaSdk = {
  readonly web3: typeof SolanaWeb3;
};

let sdkPromise: Promise<SolanaSdk> | null = null;

async function loadSolanaSdk(): Promise<SolanaSdk> {
  const globalScope = globalThis as { Buffer?: unknown };
  if (globalScope.Buffer === undefined) {
    globalScope.Buffer = NodeBuffer;
  }
  sdkPromise ??= import("@solana/web3.js").then((web3) => ({ web3 }));
  return sdkPromise;
}

/**
 * Solana injected-wallet adapter.
 *
 * Trust boundaries:
 * - the intent (server-issued) supplies mint, recipient, decimals and cluster;
 * - the wallet supplies only a public key and a signature;
 * - the cluster is checked against the intent BEFORE a transaction is built.
 */

export interface SolanaProvider {
  connect(options?: { readonly onlyIfTrusted?: boolean }): Promise<{ readonly publicKey: { toString(): string } }>;
  signAndSendTransaction(
    transaction: Transaction,
    options?: { readonly commitment?: Commitment },
  ): Promise<{ readonly signature: string }>;
  publicKey?: { toString(): string } | null;
  isPhantom?: boolean;
}

export interface SolanaWallet {
  readonly provider: SolanaProvider;
  readonly publicKey: string;
  readonly providerName: string;
}

export const SOLANA_COMMITMENT: Commitment = "confirmed";

type WalletGlobal = {
  readonly phantom?: { readonly solana?: unknown };
  readonly solflare?: unknown;
  readonly backpack?: unknown;
};

function walletScope(): WalletGlobal | null {
  if (typeof globalThis === "undefined") return null;
  return globalThis as unknown as WalletGlobal;
}

export function detectSolanaWallet(): { name: string; provider: SolanaProvider } | null {
  const scope = walletScope();
  if (scope === null) return null;
  const phantom = scope.phantom?.solana;
  if (isProvider(phantom)) return { name: "Phantom", provider: phantom };
  const solflare = scope.solflare;
  if (isProvider(solflare)) return { name: "Solflare", provider: solflare };
  const backpack = scope.backpack;
  if (isProvider(backpack)) return { name: "Backpack", provider: backpack };
  return null;
}

export function detectedSolanaWalletNames(): string[] {
  const scope = walletScope();
  if (scope === null) return [];
  const names: string[] = [];
  if (isProvider(scope.phantom?.solana)) names.push("Phantom");
  if (isProvider(scope.solflare)) names.push("Solflare");
  if (isProvider(scope.backpack)) names.push("Backpack");
  return names;
}

function isProvider(value: unknown): value is SolanaProvider {
  return (
    typeof value === "object" &&
    value !== null &&
    "connect" in value &&
    typeof (value as { connect?: unknown }).connect === "function" &&
    "signAndSendTransaction" in value &&
    typeof (value as { signAndSendTransaction?: unknown }).signAndSendTransaction === "function"
  );
}

export async function connectSolanaWallet(): Promise<SolanaWallet> {
  const detected = detectSolanaWallet();
  if (detected === null) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", {
      context: {
        reason: "no_injected_solana_provider",
        expected: "Phantom,Solflare,Backpack",
      },
    });
  }
  try {
    const result = await detected.provider.connect();
    return {
      provider: detected.provider,
      publicKey: result.publicKey.toString(),
      providerName: detected.name,
    };
  } catch (error) {
    throw new AurelithError("INTEGRATION_AUTH_FAILED", {
      cause: error,
      context: { reason: "solana_wallet_connection_rejected", wallet: detected.name },
    });
  }
}

/** Genesis-hash guard: refuses a wallet/cluster that does not match the intent. */
export async function assertSolanaCluster(input: {
  readonly connection: Pick<SolanaConnectionLike, "getGenesisHash">;
  readonly expectedGenesisHash: string;
}): Promise<{ ok: true; genesisHash: string }> {
  let genesisHash: string;
  try {
    genesisHash = await input.connection.getGenesisHash();
  } catch (error) {
    throw new AurelithError("NETWORK_UNAVAILABLE", {
      cause: error,
      context: { reason: "solana_rpc_unreachable" },
    });
  }
  if (genesisHash !== input.expectedGenesisHash) {
    throw new AurelithError("PAYMENT_NETWORK_MISMATCH", {
      context: {
        reason: "solana_cluster_mismatch",
        expected: input.expectedGenesisHash,
        actual: genesisHash,
      },
    });
  }
  return { ok: true, genesisHash };
}

export interface SolanaConnectionLike {
  getAccountInfo(address: unknown, commitment?: Commitment): Promise<unknown>;
  getGenesisHash(): Promise<string>;
  getLatestBlockhash(commitment?: Commitment): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
}

export interface BuildSolanaTransferInput {
  readonly connection: SolanaConnectionLike;
  readonly payer: string;
  readonly recipient: string;
  readonly atomicAmount: bigint;
  /** Mint address for SPL; null for native SOL. */
  readonly mint: string | null;
  /** From the server intent; never guessed. */
  readonly decimals: number | null;
}

/**
 * Builds the transfer. Native → `SystemProgram.transfer`. SPL → associated token
 * accounts derived deterministically from the intent's mint and owner; a missing
 * recipient ATA is created in the same transaction instead of transferring to a
 * non-existent account.
 */
export async function buildSolanaTransfer(
  input: BuildSolanaTransferInput,
): Promise<{ transaction: Transaction; kind: "native" | "spl"; destinationAta: string | null }> {
  const { web3 } = await loadSolanaSdk();
  const payer = new web3.PublicKey(input.payer);
  const recipient = new web3.PublicKey(input.recipient);
  const transaction = new web3.Transaction();

  if (input.mint === null) {
    // web3.js v1 encodes `lamports` as a u64 number; refuse values beyond
    // Number.MAX_SAFE_INTEGER instead of silently truncating a payment.
    if (input.atomicAmount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new AurelithError("PAYMENT_REJECTED", {
        context: { reason: "lamports_exceed_safe_integer" },
      });
    }
    transaction.add(
      web3.SystemProgram.transfer({
        fromPubkey: payer,
        toPubkey: recipient,
        lamports: Number(input.atomicAmount),
      }),
    );
    return { transaction, kind: "native", destinationAta: null };
  }

  if (input.decimals === null) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "spl_intent_missing_decimals" },
    });
  }

  const mint = new web3.PublicKey(input.mint);
  const tokenProgram = new web3.PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const associatedTokenProgram = new web3.PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const deriveAta = (owner: PublicKey): PublicKey =>
    web3.PublicKey.findProgramAddressSync(
      [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
      associatedTokenProgram,
    )[0];
  const sourceAta = deriveAta(payer);
  const destinationAta = deriveAta(recipient);

  const existing = await input.connection.getAccountInfo(destinationAta, SOLANA_COMMITMENT);
  if (existing === null) {
    transaction.add(new web3.TransactionInstruction({
      programId: associatedTokenProgram,
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: destinationAta, isSigner: false, isWritable: true },
        { pubkey: recipient, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: web3.SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: tokenProgram, isSigner: false, isWritable: false },
      ],
      data: NodeBuffer.alloc(0),
    }));
  }

  const transferData = NodeBuffer.alloc(9);
  transferData.writeUInt8(3, 0);
  transferData.writeBigUInt64LE(input.atomicAmount, 1);
  transaction.add(new web3.TransactionInstruction({
    programId: tokenProgram,
    keys: [
      { pubkey: sourceAta, isSigner: false, isWritable: true },
      { pubkey: destinationAta, isSigner: false, isWritable: true },
      { pubkey: payer, isSigner: true, isWritable: false },
    ],
    data: transferData,
  }));

  return { transaction, kind: "spl", destinationAta: destinationAta.toBase58() };
}

export interface SendSolanaTransferInput extends BuildSolanaTransferInput {
  readonly wallet: SolanaWallet;
  readonly expectedGenesisHash: string;
}

/** Cluster guard → build → sign+send. A mismatch throws before any signing. */
export async function sendSolanaTransfer(
  input: SendSolanaTransferInput,
): Promise<{ signature: string; kind: "native" | "spl"; destinationAta: string | null }> {
  await assertSolanaCluster({
    connection: input.connection,
    expectedGenesisHash: input.expectedGenesisHash,
  });

  const built = await buildSolanaTransfer(input);
  const { blockhash, lastValidBlockHeight } = await input.connection.getLatestBlockhash(SOLANA_COMMITMENT);
  const { web3 } = await loadSolanaSdk();
  built.transaction.recentBlockhash = blockhash;
  built.transaction.feePayer = new web3.PublicKey(input.wallet.publicKey);

  try {
    const result = await input.wallet.provider.signAndSendTransaction(built.transaction, {
      commitment: SOLANA_COMMITMENT,
    });
    if (typeof result.signature !== "string" || result.signature.length < 32) {
      throw new AurelithError("PAYMENT_REJECTED", {
        context: { reason: "wallet_returned_no_signature" },
      });
    }
    // Do not block the UI on confirmation: the server verifies settlement.
    void lastValidBlockHeight;
    return { signature: result.signature, kind: built.kind, destinationAta: built.destinationAta };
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
      context: { reason: "solana_send_failed" },
    });
  }
}

export function rpcEndpoint(): string {
  return process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
}

export async function createSolanaConnection(): Promise<Connection> {
  const { web3 } = await loadSolanaSdk();
  return new web3.Connection(rpcEndpoint(), SOLANA_COMMITMENT);
}
