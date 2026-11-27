/**
 * Settlement: the only place a payment becomes an entitlement.
 *
 * Preconditions: the caller has already validated a *chain observation* against
 * the intent (amount, asset, recipient, network, confirmations). Here we do the
 * durable part inside one Firestore transaction:
 *
 *   1. re-read the intent (state may have changed since the chain read),
 *   2. reject replays via a deterministic ledger document id,
 *   3. write the ledger entry, mark the intent SETTLED,
 *   4. grant exactly the entitlements in the server-side plan catalog,
 *   5. extend the subscription period,
 *   6. append the audit event.
 *
 * Any failure aborts all of it. No step ever reports success it did not reach.
 */

import { Collections, getDb } from "../lib/firebase";
import { readAuditTail, sha256Hex, writeAuditEvent } from "../lib/audit";
import { notifyOrgAdmins } from "../notifications/create";
import { AurelithError } from "../lib/errors";
import { readNumber, readString } from "../lib/values";
import { resolvePlan } from "../billing/plans";
import type { PaymentIntentRecord, SettlementOutcome } from "./types";

 const DAY_MS = 24 * 60 * 60 * 1000;
export const PAYMENT_SETTLEMENT_GRACE_MS = 24 * 60 * 60 * 1000;

export interface SettleParams {
  readonly intent: PaymentIntentRecord;
  readonly ledgerId: string;
  readonly chainKind: "evm" | "solana" | "fiat";
  readonly txHash: string;
  readonly amountAtomic: bigint;
  readonly confirmations: number;
  readonly blockRef: string;
  readonly details: Readonly<Record<string, string | number | boolean>>;
  readonly actorUid: string;
  readonly actorRoleIds: readonly string[];
  /** `system` for provider webhooks, `user` for callable-driven verification. */
  readonly actorType?: "user" | "system";
  readonly correlationId: string;
  readonly ip: string | undefined;
  readonly nowMs: number;
}

export function entitlementDocumentId(orgId: string, key: string, intentId: string): string {
  return `ent_${sha256Hex(`${orgId}\n${key}\n${intentId}`).slice(0, 30)}`;
}

export async function settleVerifiedPayment(params: SettleParams): Promise<SettlementOutcome> {
  const { intent } = params;
  const plan = resolvePlan(intent.planId);
  const db = getDb();

  const intentRef = db.collection(Collections.paymentIntents).doc(intent.intentId);
  const ledgerRef = db.collection(Collections.paymentTransactions).doc(params.ledgerId);
  const subscriptionRef = db.collection(Collections.subscriptions).doc(intent.orgId);
  const now = new Date(params.nowMs);

  const outcome = await db.runTransaction(async (tx) => {
    const intentSnap = await tx.get(intentRef);
    const ledgerSnap = await tx.get(ledgerRef);
    const subscriptionSnap = await tx.get(subscriptionRef);
    // Chain tail is a read: it must happen before any write below.
    const auditTail = await readAuditTail(tx, intent.orgId);

    if (!intentSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Payment intent not found.", {
        reason: "intent_missing",
      });
    }

    if (ledgerSnap.exists) {
      const ledgerIntentId = readString(ledgerSnap.get("intentId"));
      const ledgerStatus = readString(ledgerSnap.get("status"));
      if (ledgerIntentId === intent.intentId && ledgerStatus === "SETTLED") {
        const keys: unknown = ledgerSnap.get("entitlementKeys");
        return {
          status: "SETTLED" as const,
          intentId: intent.intentId,
          txHash: params.txHash,
          settledAtMs: readNumber(ledgerSnap.get("settledAtMs")) ?? params.nowMs,
          entitlementKeys: Array.isArray(keys)
            ? keys.filter((key): key is string => typeof key === "string")
            : [],
          alreadySettled: true,
        };
      }
      throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
        reason: "transaction_replay",
      });
    }

    const currentStatus = readString(intentSnap.get("status"));
    if (currentStatus === "SETTLED") {
      // Ledger missing for a settled intent: state is inconsistent. Do not
      // re-grant entitlements on the strength of the intent flag alone.
      throw new AurelithError("INTERNAL_ERROR", undefined, {
        reason: "settled_without_ledger",
      });
    }
    if (currentStatus !== "PENDING") {
      throw new AurelithError("PAYMENT_REJECTED", undefined, {
        reason: "intent_not_pending",
        diagnostics: { status: currentStatus ?? "unknown" },
      });
    }

     const expiresAtMs = readNumber(intentSnap.get("expiresAtMs")) ?? intent.expiresAtMs;
    if (params.nowMs > expiresAtMs + PAYMENT_SETTLEMENT_GRACE_MS) {
      throw new AurelithError("PAYMENT_FAILED", undefined, { reason: "intent_expired" });
     }
 
     const entitlementKeys = [...plan.entitlementKeys];
     const entitlementExpiry = new Date(params.nowMs + plan.intervalDays * DAY_MS);
    const priorEntitlements = await tx.get(
      db.collection(Collections.entitlements)
        .where("orgId", "==", intent.orgId)
        .where("status", "==", "active")
        .limit(200),
    );
    const revokedEntitlementIds: string[] = [];
    for (const entitlement of priorEntitlements.docs) {
      const priorPlan = readString(entitlement.get("planId"));
      if (priorPlan !== undefined && priorPlan !== plan.planId) {
        tx.update(entitlement.ref, {
          status: "revoked",
          revokedAtMs: params.nowMs,
          revokeReason: "plan_superseded",
          updatedAt: now,
        });
        revokedEntitlementIds.push(entitlement.id);
      }
    }

    // One document per key. The metered allowance rides on the key it belongs to
    // (e.g. intelligence.cloud) instead of creating a second entitlement —
    // two grants of the same key would collide on the deterministic doc id.
    for (const key of plan.entitlementKeys) {
      const ref = db
        .collection(Collections.entitlements)
        .doc(entitlementDocumentId(intent.orgId, key, intent.intentId));
      const quotaUnits = plan.quota?.key === key ? plan.quota.units : undefined;
      tx.create(ref, {
        entitlementId: ref.id,
        key,
        scope: "org",
        orgId: intent.orgId,
        status: "active",
        source: "payment",
        planId: plan.planId,
        intentId: intent.intentId,
        transactionId: params.ledgerId,
        ...(quotaUnits === undefined ? {} : { quotaRemaining: quotaUnits }),
        expiresAtMs: entitlementExpiry.getTime(),
        expiresAt: entitlementExpiry,
        grantedBy: params.actorUid,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Extend (never shorten) the current paid period.
    let periodStartMs = params.nowMs;
    if (subscriptionSnap.exists) {
      const currentEnd = readNumber(subscriptionSnap.get("currentPeriodEndMs")) ?? 0;
      periodStartMs = Math.max(params.nowMs, currentEnd);
    }
    const periodEndMs = periodStartMs + intent.subscriptionPeriodDays * DAY_MS;

    tx.set(
      subscriptionRef,
      {
        planKey: plan.planId,
        orgId: intent.orgId,
        planId: plan.planId,
        status: "active",
        currentPeriodStartMs: periodStartMs,
        currentPeriodEndMs: periodEndMs,
        currentPeriodStart: new Date(periodStartMs),
        currentPeriodEnd: new Date(periodEndMs),
        lastIntentId: intent.intentId,
        lastTransactionId: params.ledgerId,
        updatedAt: now,
        createdAt: subscriptionSnap.exists ? subscriptionSnap.get("createdAt") ?? now : now,
      },
      { merge: true },
    );

    tx.create(ledgerRef, {
      transactionId: params.ledgerId,
      intentId: intent.intentId,
      orgId: intent.orgId,
      planId: plan.planId,
      chain: params.chainKind,
      txHash: params.txHash,
      status: "SETTLED",
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      amountAtomic: params.amountAtomic.toString(),
      confirmations: params.confirmations,
      blockRef: params.blockRef,
      entitlementKeys,
      details: params.details,
      revokedEntitlementIds,
      verifiedAt: now,
      createdBy: params.actorUid,
    });

    const invoiceId = `inv_${params.ledgerId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}`;
    tx.set(db.collection(Collections.invoices).doc(invoiceId), {
      invoiceId,
      orgId: intent.orgId,
      number: invoiceId,
      status: "paid",
      periodStartMs,
      periodEndMs,
      periodStart: new Date(periodStartMs),
      periodEnd: new Date(periodEndMs),
      lines: [{
        description: `${plan.displayName} plan`,
        quantity: 1,
        unitAmountMinor: intent.amountMinor,
        amountMinor: intent.amountMinor,
      }],
      subtotalMinor: intent.amountMinor,
      taxMinor: null,
      taxStatus: "unknown",
      totalMinor: intent.amountMinor,
      currency: intent.currency.toUpperCase(),
      paidAt: now,
      providerEventId: params.ledgerId,
      transactionId: params.ledgerId,
      createdAt: now,
      updatedAt: now,
    }, { merge: true });
    tx.update(intentRef, {
      status: "SETTLED",
      settledAt: now,
      settledAtMs: params.nowMs,
      settledTransactionId: params.ledgerId,
      settledAmountAtomic: params.amountAtomic.toString(),
       confirmations: params.confirmations,
      planChangeConsumedBy: intent.purpose === "plan_change" ? null : "subscription",
       updatedAt: now,
    });

    writeAuditEvent(tx, {
      orgId: intent.orgId,
      actor: {
        uid: params.actorUid,
        type: params.actorType ?? "user",
        roleIds: params.actorRoleIds,
      },
      action: "payment.settled",
      targetPath: `${Collections.paymentIntents}/${intent.intentId}`,
      targetId: intent.intentId,
      before: { status: "PENDING" },
      after: {
        status: "SETTLED",
        transactionId: params.ledgerId,
        planId: plan.planId,
        // Amount is part of the hashed snapshot: a changed amount breaks the chain.
        amountAtomic: params.amountAtomic.toString(),
      },
      correlationId: params.correlationId,
      ...(params.ip === undefined ? {} : { ip: params.ip }),
      metadata: { chain: params.chainKind },
    }, auditTail);

    return {
      status: "SETTLED" as const,
      intentId: intent.intentId,
      txHash: params.txHash,
      settledAtMs: params.nowMs,
      entitlementKeys,
      alreadySettled: false,
    };
  });

  // Best-effort: a notification failure must never fail a settled payment.
  await notifyOrgAdmins({
    orgId: intent.orgId,
    kind: "payment_succeeded",
    data: {
      orgName: intent.orgId,
      planKey: plan.planId,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
    },
    idempotencyKey: `settled:${params.ledgerId}`,
    nowMs: params.nowMs,
    correlationId: params.correlationId,
  }).catch(() => undefined);

  return outcome;
}
