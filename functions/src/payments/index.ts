import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Payment callables.
 *
 * Invariants:
 *   - The browser never supplies price, recipient, token, decimals or policy;
 *     it picks a plan and a network, and echoes the quote for staleness checks.
 *   - Verification reads the chain, validates, then settles atomically.
 *   - Every failure path returns a taxonomy code with a reason; none returns a
 *     success shape. `createPaymentIntent` always answers PENDING.
 */

import { z } from "zod";
import { getRemoteConfig } from "firebase-admin/remote-config";
import { Collections, getAdminApp, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import {
  ADMIN_ROLE_KEYS,
  requireAnyRole,
  requireMember,
  requireOrgEntitlement,
  type Caller,
} from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import {
  assertPlanQuote,
  quoteExpiry,
  resolvePlan,
} from "../billing/plans";
import {
  evmTransactionLedgerId,
  validateEvmSettlement,
} from "../billing/evm-validation";
import {
  solanaTransactionLedgerId,
  validateSolanaSettlement,
} from "../billing/solana-validation";
import { findEvmChain, findSolanaChain, loadConfig } from "../config";
import { observeEvmTransfer } from "./chains/evm";
import { observeSolanaTransfer } from "./chains/solana";
import { settleVerifiedPayment } from "./settle";
import { parsePaymentIntent, type PaymentIntentRecord } from "./types";

 const currencySchema = z.enum(["USD", "EUR"]);
const purposeSchema = z.enum(["subscription", "plan_change"]).default("subscription");

const createIntentSchema = z.discriminatedUnion("network", [
  z
    .object({
      network: z.literal("fiat"),
      orgId: documentIdSchema(),
      planId: z.string().trim().min(2).max(40),
      amountMinor: z.number().int().positive(),
      currency: currencySchema,
      purpose: purposeSchema,
    })
    .strict(),
  z
    .object({
      network: z.literal("evm"),
      orgId: documentIdSchema(),
      planId: z.string().trim().min(2).max(40),
      amountMinor: z.number().int().positive(),
      currency: currencySchema,
      purpose: purposeSchema,
      chainId: z.number().int().positive(),
      asset: z.string().trim().min(1).max(16),
    })
    .strict(),
  z
    .object({
      network: z.literal("solana"),
      orgId: documentIdSchema(),
      planId: z.string().trim().min(2).max(40),
      amountMinor: z.number().int().positive(),
      currency: currencySchema,
      purpose: purposeSchema,
      genesisHash: z.string().trim().min(32).max(64),
      /** SPL mint address, or SOL/NATIVE for native lamports. */
      asset: z.string().trim().min(1).max(44),
    })
    .strict(),
]);

const verifyEvmSchema = z.object({ intentId: documentIdSchema(), txHash: z.string().trim() }).strict();
const verifySolanaSchema = z
  .object({ intentId: documentIdSchema(), signature: z.string().trim() })
  .strict();

const PAYMENTS_ACCEPT_NEW_KEY = "feature_flags.payments_accept_new";
const PAYMENTS_ACCEPT_NEW_CACHE_MS = 60_000;
let acceptanceCache: { accepted: boolean; fetchedAtMs: number } | undefined;
let acceptanceLoad: Promise<boolean> | undefined;

async function loadPaymentsAcceptance(): Promise<boolean> {
  const remoteConfig = getRemoteConfig(getAdminApp());
  const template = await remoteConfig.getServerTemplate({
    defaultConfig: { "feature_flags.payments_accept_new": "false" },
  });
  return template.evaluate().getBoolean(PAYMENTS_ACCEPT_NEW_KEY) === true;
}

/** Fresh server-template reads are cached briefly; stale or unavailable values never allow payment. */
export async function areNewPaymentsAccepted(): Promise<boolean> {
  const nowMs = Date.now();
  if (acceptanceCache !== undefined) {
    const ageMs = nowMs - acceptanceCache.fetchedAtMs;
    if (ageMs >= 0 && ageMs < PAYMENTS_ACCEPT_NEW_CACHE_MS) return acceptanceCache.accepted;
    acceptanceCache = undefined;
  }
  if (acceptanceLoad === undefined) {
    acceptanceLoad = loadPaymentsAcceptance().then(
      (accepted) => {
        acceptanceCache = { accepted, fetchedAtMs: Date.now() };
        return accepted;
      },
      () => {
        acceptanceCache = undefined;
        throw new AurelithError("PAYMENT_REJECTED", "New payments are temporarily disabled.", {
          reason: "payments_accept_new_unavailable",
        });
      },
    ).finally(() => {
      acceptanceLoad = undefined;
    });
  }
  return acceptanceLoad;
}

async function loadIntent(intentId: string): Promise<PaymentIntentRecord> {
  const snap = await getDb().collection(Collections.paymentIntents).doc(intentId).get();
  return parsePaymentIntent(snap);
}

/** Settlement authorization: org member or platform admin (audited). */
function authorizeSettlement(caller: Caller, intent: PaymentIntentRecord): readonly string[] {
  if (caller.platformAdmin) return ["platform_admin"];
  const membership = requireMember(caller, intent.orgId);
  return membership.roleIds;
}

export const createPaymentIntent = defineCallable(
  { timeoutSeconds: 30 },
  createIntentSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    await consumeRateLimit({
      tier: "payment.intent",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    if (!(await areNewPaymentsAccepted())) {
      throw new AurelithError("PAYMENT_REJECTED", "New payments are temporarily disabled.", {
        reason: "payments_accept_new_disabled",
      });
    }
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const plan = resolvePlan(data.planId);
    assertPlanQuote(plan, data.amountMinor, data.currency);

    if (data.network === "evm" || data.network === "solana") {
      // Crypto settlement is a paid capability: gate it after the admin role
      // check and before any chain configuration is derived. `ENTITLEMENT_DENIED`
      // propagates unchanged (there is deliberately no catch-all), so a missing
      // key is never reported as an internal fault. Fiat stays ungated.
      await requireOrgEntitlement(
        createFirestoreAuthzSource(),
        data.orgId,
        "payments.crypto",
        nowMs,
      );
    }

    const config = loadConfig();
    const intentId = getDb().collection(Collections.paymentIntents).doc().id;
    const expiresAtMs = quoteExpiry(nowMs).getTime();

    let chainId: number | null = null;
    let tokenAddress: string | null = null;
    let assetDecimals: number | null = null;
    let recipient: string | null = null;
    let genesisHash: string | null = null;
    // Canonical, server-derived asset label stored on the intent.
    let assetLabel: string = data.currency;

    if (data.network === "fiat") {
      if (config.fiat?.provider === undefined) {
        // No provider adapter configured: refuse to create an intent that could
        // never be verified, instead of accepting money we cannot confirm.
        throw new AurelithError(
          "INTEGRATION_UNAVAILABLE",
          "Card payments are not enabled for this deployment.",
          { reason: "fiat_provider_not_configured" },
        );
      }
    } else if (data.network === "evm") {
      const chain = findEvmChain(data.chainId);
      chainId = chain.chainId;
      recipient = chain.recipient;

      const nativeSymbol = chain.native?.symbol;
      const isNative =
        data.asset.toUpperCase() === "NATIVE" ||
        (nativeSymbol !== undefined && data.asset.toUpperCase() === nativeSymbol.toUpperCase());

      if (isNative) {
        if (chain.native === undefined) {
          throw new AurelithError("DOCUMENT_INVALID", "Native payments are not enabled here.", {
            reason: "native_asset_not_configured",
          });
        }
        tokenAddress = null;
        assetDecimals = chain.native.decimals;
        assetLabel = chain.native.symbol.toUpperCase();
      } else {
        const entry = Object.entries(chain.tokens).find(
          ([symbol]) => symbol.toUpperCase() === data.asset.toUpperCase(),
        );
        if (entry === undefined) {
          throw new AurelithError("DOCUMENT_INVALID", "Unsupported asset for this network.", {
            reason: "unsupported_asset",
            diagnostics: { asset: data.asset, chainId: chain.chainId },
          });
        }
        tokenAddress = entry[1].address;
        assetDecimals = entry[1].decimals;
        assetLabel = data.asset.toUpperCase();
      }
    } else {
      const cluster = findSolanaChain(data.genesisHash);
      genesisHash = cluster.genesisHash;
      recipient = cluster.recipient;
      const nativeSymbol = cluster.native.symbol.toUpperCase();
      const isNative = data.asset.toUpperCase() === "NATIVE" || data.asset.toUpperCase() === nativeSymbol;
      if (isNative) {
        tokenAddress = null;
        assetDecimals = cluster.native.decimals;
        assetLabel = nativeSymbol;
      } else {
        const mint = Object.entries(cluster.tokens).find(([address]) => address === data.asset);
        if (mint === undefined) {
          throw new AurelithError("DOCUMENT_INVALID", "Unsupported asset for this cluster.", {
            reason: "unsupported_asset",
          });
        }
        tokenAddress = data.asset;
        assetDecimals = mint[1].decimals;
        assetLabel = data.asset;
      }
    }

    const db = getDb();
    const now = new Date(nowMs);
    await db
      .collection(Collections.paymentIntents)
      .doc(intentId)
      .create({
        intentId,
        orgId: data.orgId,
        planId: plan.planId,
        amountMinor: plan.amountMinor,
        currency: plan.currency,
        purpose: data.purpose,
        chain: data.network,
        chainId,
        asset: assetLabel,
        tokenAddress,
        assetDecimals,
        recipient,
        genesisHash,
        subscriptionPeriodDays: plan.intervalDays,
        status: "PENDING",
        createdBy: caller.uid,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(expiresAtMs),
        expiresAtMs,
        correlationId,
      });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "payment.intent.created",
      targetPath: `${Collections.paymentIntents}/${intentId}`,
      targetId: intentId,
      after: {
        planId: plan.planId,
        amountMinor: plan.amountMinor,
        currency: plan.currency,
        chain: data.network,
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      intentId,
      // Explicitly not "success": the money has not moved yet.
      status: "PENDING" as const,
      planId: plan.planId,
      amountMinor: plan.amountMinor,
      currency: plan.currency,
      network: data.network,
      chainId,
      genesisHash,
      asset: assetLabel,
      tokenAddress,
      assetDecimals,
      recipient,
      expiresAtMs,
    };
  },
);

export const verifyEvmPayment = defineCallable(
  { timeoutSeconds: 120, consumeAppCheckToken: true },
  verifyEvmSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const intent = await loadIntent(data.intentId);
    const actorRoleIds = authorizeSettlement(caller, intent);

    if (intent.chain !== "evm" || intent.chainId === null) {
      throw new AurelithError("PAYMENT_REJECTED", undefined, {
        reason: "intent_not_evm",
        diagnostics: { chain: intent.chain },
      });
    }
    if (intent.status === "EXPIRED" || intent.status === "FAILED") {
      throw new AurelithError("PAYMENT_REJECTED", undefined, {
        reason: "intent_closed",
        diagnostics: { status: intent.status },
      });
    }
    if (intent.assetDecimals === null || intent.recipient === null) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "intent_incomplete" });
    }

    const chain = findEvmChain(intent.chainId);
    const observation = await observeEvmTransfer({
      rpcUrl: chain.rpcUrl,
      chainId: chain.chainId,
      txHash: data.txHash,
      recipient: chain.recipient,
      tokenAddress: intent.tokenAddress,
    });

    const verdict = validateEvmSettlement(
      {
        intentId: intent.intentId,
        chainId: chain.chainId,
        recipient: chain.recipient,
        token:
          intent.tokenAddress === null
            ? null
            : { address: intent.tokenAddress, symbol: intent.asset },
        decimals: intent.assetDecimals,
        amountMinor: intent.amountMinor,
      },
      observation.observed,
      { requiredConfirmations: chain.confirmations },
    );

    if (!verdict.ok) {
      throw new AurelithError(verdict.code, undefined, {
        reason: verdict.reason,
        diagnostics: {
          confirmations: observation.observed.confirmations,
          requiredConfirmations: chain.confirmations,
        },
      });
    }

    return settleVerifiedPayment({
      intent,
      ledgerId: evmTransactionLedgerId(chain.chainId, observation.observed.txHash),
      chainKind: "evm",
      txHash: observation.observed.txHash,
      amountAtomic: observation.observed.atomicAmount,
      confirmations: observation.observed.confirmations,
      blockRef: `block:${observation.observed.blockNumber}`,
      details: {
        chainId: chain.chainId,
        expectedAtomic: verdict.expectedAtomic.toString(),
        overpaidAtomic: verdict.overpaidAtomic.toString(),
        tokenAddress: intent.tokenAddress ?? "native",
      },
      actorUid: caller.uid,
      actorRoleIds,
      correlationId,
      ip,
      nowMs,
    });
  },
);

export const verifySolanaPayment = defineCallable(
  { timeoutSeconds: 120, consumeAppCheckToken: true },
  verifySolanaSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const intent = await loadIntent(data.intentId);
    const actorRoleIds = authorizeSettlement(caller, intent);

    if (intent.chain !== "solana" || intent.genesisHash === null) {
      throw new AurelithError("PAYMENT_REJECTED", undefined, {
        reason: "intent_not_solana",
        diagnostics: { chain: intent.chain },
      });
    }
    if (intent.status === "EXPIRED" || intent.status === "FAILED") {
      throw new AurelithError("PAYMENT_REJECTED", undefined, {
        reason: "intent_closed",
        diagnostics: { status: intent.status },
      });
    }
    if (intent.assetDecimals === null || intent.recipient === null) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "intent_incomplete" });
    }

    const cluster = findSolanaChain(intent.genesisHash);
    const observed = await observeSolanaTransfer({
      rpcUrl: cluster.rpcUrl,
      genesisHash: cluster.genesisHash,
      signature: data.signature,
      recipient: cluster.recipient,
      mint: intent.tokenAddress,
    });

    const verdict = validateSolanaSettlement(
      {
        intentId: intent.intentId,
        genesisHash: cluster.genesisHash,
        recipient: cluster.recipient,
        mint: intent.tokenAddress,
        decimals: intent.assetDecimals,
        amountMinor: intent.amountMinor,
      },
      observed,
      { requiredCommitment: cluster.commitment },
    );

    if (!verdict.ok) {
      throw new AurelithError(verdict.code, undefined, {
        reason: verdict.reason,
        diagnostics: { commitment: observed.commitment, slot: observed.slot },
      });
    }

    return settleVerifiedPayment({
      intent,
      ledgerId: solanaTransactionLedgerId(cluster.genesisHash, observed.signature),
      chainKind: "solana",
      txHash: observed.signature,
      amountAtomic: observed.recipientAtomicDelta,
      confirmations: observed.commitment === "finalized" ? 3 : observed.commitment === "confirmed" ? 2 : 1,
      blockRef: `slot:${observed.slot}`,
      details: {
        mint: intent.tokenAddress ?? "SOL",
        commitment: observed.commitment,
        expectedAtomic: verdict.expectedAtomic.toString(),
        overpaidAtomic: verdict.overpaidAtomic.toString(),
      },
      actorUid: caller.uid,
      actorRoleIds,
      correlationId,
      ip,
      nowMs,
    });
  },
);
