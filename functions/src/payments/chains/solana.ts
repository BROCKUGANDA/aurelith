/**
 * Solana chain adapter (@solana/web3.js).
 *
 * Reads only: resolves genesis hash, signature status, transaction meta, and the
 * recipient's SPL balance delta. `billing/solana-validation.ts` decides.
 */

import { Connection, PublicKey } from "@solana/web3.js";
import { AurelithError } from "../../lib/errors";
import type {
  SolanaCommitment,
  SolanaObservedTransfer,
} from "../../billing/solana-validation";

export interface SolanaObservationRequest {
  readonly rpcUrl: string;
  readonly genesisHash: string;
  readonly signature: string;
  /** Wallet (token account owner) that must be credited. */
  readonly recipient: string;
  readonly mint: string | null;
}

interface GenesisCacheEntry {
  readonly genesisHash: string;
  readonly expiresAtMs: number;
}

const genesisCache = new Map<string, GenesisCacheEntry>();
const GENESIS_TTL_MS = 10 * 60 * 1000;

function isLikelySignature(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
}

async function resolveGenesisHash(connection: Connection, rpcUrl: string): Promise<string> {
  const cached = genesisCache.get(rpcUrl);
  if (cached !== undefined && cached.expiresAtMs > Date.now()) return cached.genesisHash;

  const genesisHash = await connection.getGenesisHash().catch((error: unknown) => {
    throw new AurelithError(
      "NETWORK_UNAVAILABLE",
      undefined,
      { reason: "solana_rpc_unreachable" },
      error,
    );
  });
  genesisCache.set(rpcUrl, { genesisHash, expiresAtMs: Date.now() + GENESIS_TTL_MS });
  return genesisHash;
}

function readCommitment(value: string | null | undefined): SolanaCommitment {
  if (value === "finalized" || value === "confirmed" || value === "processed") return value;
  // A status without an explicit level is treated as the weakest one; the
  // validator then reports PAYMENT_PENDING instead of assuming depth.
  return "processed";
}

interface TokenBalanceEntry {
  readonly mint?: unknown;
  readonly owner?: unknown;
  readonly uiTokenAmount?: unknown;
}

function sumAtomicForOwner(
  balances: readonly TokenBalanceEntry[] | null | undefined,
  mint: string,
  owner: string,
): bigint {
  let total = 0n;
  for (const entry of balances ?? []) {
    if (entry.mint !== mint || entry.owner !== owner) continue;
    const amount = entry.uiTokenAmount;
    if (typeof amount !== "object" || amount === null || !("amount" in amount)) continue;
    const raw = amount.amount;
    if (typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw)) continue;
    total += BigInt(raw);
  }
  return total;
}

export async function observeSolanaTransfer(
  request: SolanaObservationRequest,
): Promise<SolanaObservedTransfer> {
  if (!isLikelySignature(request.signature)) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "invalid_signature_format",
    });
  }

  const connection = new Connection(request.rpcUrl, "confirmed");
  const genesisHash = await resolveGenesisHash(connection, request.rpcUrl);

  if (genesisHash !== request.genesisHash) {
    throw new AurelithError("PAYMENT_NETWORK_MISMATCH", undefined, {
      reason: "cluster_mismatch",
      diagnostics: {
        expected: request.genesisHash.slice(0, 8),
        observed: genesisHash.slice(0, 8),
      },
    });
  }

  const statuses = await connection
    .getSignatureStatuses([request.signature], { searchTransactionHistory: true })
    .catch((error: unknown) => {
      throw new AurelithError(
        "NETWORK_UNAVAILABLE",
        undefined,
        { reason: "solana_status_unavailable" },
        error,
      );
    });

  const status = statuses.value[0];
  if (status === null || status === undefined) {
    throw new AurelithError("PAYMENT_PENDING", undefined, { reason: "signature_not_found" });
  }

  const commitment = readCommitment(status.confirmationStatus);
  const transaction = await connection
    .getTransaction(request.signature, {
      // web3.js only accepts confirmed|finalized when fetching a transaction;
      // `processed` observations are fetched at `confirmed` (stricter).
      commitment: commitment === "processed" ? "confirmed" : commitment,
      maxSupportedTransactionVersion: 0,
    })
    .catch((error: unknown) => {
      throw new AurelithError(
        "NETWORK_UNAVAILABLE",
        undefined,
        { reason: "solana_transaction_unavailable" },
        error,
      );
    });

  if (transaction === null) {
    throw new AurelithError("PAYMENT_PENDING", undefined, { reason: "transaction_not_found" });
  }

  const meta = transaction.meta;
  if (meta === null) {
    throw new AurelithError("PAYMENT_PENDING", undefined, { reason: "metadata_unavailable" });
  }

  if (request.mint === null) {
    // Native SOL: recipient lamport delta + a parsed SystemProgram.transfer to
    // the treasury. Balance alone could be a rent refund from an unrelated event.
    const recipientKey = new PublicKey(request.recipient).toBase58();
    const parsed = await connection
      .getParsedTransaction(request.signature, {
        commitment: commitment === "processed" ? "confirmed" : commitment,
        maxSupportedTransactionVersion: 0,
      })
      .catch(() => null);
    const accountKeys = parsed?.transaction.message.accountKeys ?? [];
    const index = accountKeys.findIndex((key) => key.pubkey.toBase58() === recipientKey);
    if (index < 0) {
      throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
        reason: "recipient_not_in_transaction",
      });
    }
    const delta = BigInt(meta.postBalances[index] ?? 0) - BigInt(meta.preBalances[index] ?? 0);
    const instructions = parsed?.transaction.message.instructions ?? [];
    const nativeTransferToRecipient = instructions.some((instruction) => {
      if (!("parsed" in instruction) || typeof instruction.parsed !== "object" || instruction.parsed === null) {
        return false;
      }
      const parsedInstruction = instruction.parsed as { type?: unknown; info?: { destination?: unknown; lamports?: unknown } };
      return (
        parsedInstruction.type === "transfer" &&
        parsedInstruction.info?.destination === request.recipient
      );
    });
    return {
      signature: request.signature,
      genesisHash,
      recipientAtomicDelta: delta,
      mint: null,
      nativeTransferToRecipient,
      commitment,
      err: meta.err === null || meta.err === undefined ? null : JSON.stringify(meta.err),
      slot: transaction.slot,
    };
  }

  const pre = sumAtomicForOwner(meta.preTokenBalances, request.mint, request.recipient);
  const post = sumAtomicForOwner(meta.postTokenBalances, request.mint, request.recipient);

  return {
    signature: request.signature,
    genesisHash,
    recipientAtomicDelta: post - pre,
    mint: request.mint,
    nativeTransferToRecipient: false,
    commitment,
    err: meta.err === null || meta.err === undefined ? null : JSON.stringify(meta.err),
    slot: transaction.slot,
  };
}

/** Test seam: clears the cached cluster identity. */
export function clearGenesisCache(): void {
  genesisCache.clear();
}
