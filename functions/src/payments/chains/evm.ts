/**
 * EVM chain adapter (viem).
 *
 * Reads only. It never decides whether a payment is acceptable — it returns an
 * observation, and `billing/evm-validation.ts` judges it. The RPC endpoint comes
 * from the server-side chain registry, never from the caller.
 */

import {
  createPublicClient,
  erc20Abi,
  http,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Hash,
} from "viem";
import { AurelithError } from "../../lib/errors";
import type { EvmObservedTransfer } from "../../billing/evm-validation";

export interface EvmObservationRequest {
  readonly rpcUrl: string;
  readonly chainId: number;
  readonly txHash: string;
  readonly recipient: string;
  /** `null` means native-coin transfer. */
  readonly tokenAddress: string | null;
}

export interface EvmObservation {
  readonly observed: EvmObservedTransfer;
  readonly latestBlock: number;
}

const RPC_TIMEOUT_MS = 15_000;

function isHash(value: string): value is Hash {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

export async function observeEvmTransfer(
  request: EvmObservationRequest,
): Promise<EvmObservation> {
  if (!isHash(request.txHash)) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "invalid_transaction_hash",
    });
  }

  const client = createPublicClient({
    transport: http(request.rpcUrl, { timeout: RPC_TIMEOUT_MS, retryCount: 1 }),
  });

  // The RPC might be misconfigured (wrong network). Observe, then let the
  // validator report PAYMENT_NETWORK_MISMATCH with both ids.
  const observedChainId = await client.getChainId().catch((error: unknown) => {
    throw new AurelithError(
      "NETWORK_UNAVAILABLE",
      undefined,
      { reason: "evm_rpc_unreachable" },
      error,
    );
  });

  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: request.txHash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) {
      throw new AurelithError("PAYMENT_PENDING", undefined, {
        reason: "transaction_not_found",
      });
    }
    throw new AurelithError(
      "NETWORK_UNAVAILABLE",
      undefined,
      { reason: "evm_receipt_unavailable" },
      error,
    );
  }

  const latestBlock = Number(await client.getBlockNumber());
  const minedInBlock = receipt.blockNumber === null ? null : Number(receipt.blockNumber);
  const confirmations = minedInBlock === null ? 0 : Math.max(0, latestBlock - minedInBlock + 1);

  let tokenAddress: string | null = null;
  let recipient: string | null = request.recipient;
  let atomicAmount = 0n;

  if (request.tokenAddress === null) {
    const tx = await client.getTransaction({ hash: request.txHash }).catch((error: unknown) => {
      throw new AurelithError(
        "NETWORK_UNAVAILABLE",
        undefined,
        { reason: "evm_transaction_unavailable" },
        error,
      );
    });
    atomicAmount = tx.value;
    // Contract creation has no `to`. Never substitute the expected recipient:
    // the validator must see the absence and refuse (deployment txs can run
    // arbitrary constructor code that returns the funds to the sender).
    recipient = tx.to === null ? null : tx.to;
  } else {
    tokenAddress = request.tokenAddress;
    const transfers = parseEventLogs({
      abi: erc20Abi,
      logs: receipt.logs,
      eventName: "Transfer",
    }).filter(
      (log) =>
        log.address.toLowerCase() === request.tokenAddress?.toLowerCase() &&
        typeof log.args.to === "string" &&
        log.args.to.toLowerCase() === request.recipient.toLowerCase() &&
        typeof log.args.value === "bigint",
    );

    for (const transfer of transfers) {
      if (typeof transfer.args.value === "bigint") {
        atomicAmount += transfer.args.value;
      }
    }

    // Report the recipient seen in the log if any (validator compares it).
    const firstArgs = transfers[0]?.args;
    if (typeof firstArgs?.to === "string") recipient = firstArgs.to;
  }

  return {
    latestBlock,
    observed: {
      txHash: request.txHash,
      chainId: observedChainId,
      tokenAddress,
      recipient,
      atomicAmount,
      confirmations,
      status: receipt.status === "success" ? "success" : "reverted",
      blockNumber: minedInBlock ?? 0,
    },
  };
}
