/**
 * Subscription lifecycle handlers (webhook-driven and scheduler-driven).
 *
 * Contract v1 §3.16 fields: `planKey`, `status`, `currentPeriodStart/End`
 * (Timestamps), `cancelAtPeriodEnd`, `provider`, `providerRef`, `pendingChange`.
 * Millisecond mirrors (`currentPeriodEndMs`) are kept beside the Timestamps so
 * arithmetic never re-parses dates.
 *
 * Dunning is recorded on the document (`dunning.{failureCount,step,startedAt,
 * nextAttemptAtMs}`) and scheduled by constants, not by guesswork.
 */

import { Collections, getDb } from "../lib/firebase";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { readMillis, readNumber, readString } from "../lib/values";
import { notifyOrgAdmins } from "../notifications/create";
import type { EmailProvider } from "../notifications/email";
import {
  DUNNING_OFFSETS_DAYS,
  assertSubscriptionTransition,
  dunningStepFor,
  type SubscriptionState,
} from "./subscription-state";
import { grantPlanEntitlements, revokePaidEntitlements, revokeSupersededPlanEntitlements } from "./entitlements-sync";
import { resolvePlan } from "./plans";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SubscriptionView {
  readonly orgId: string;
  readonly planKey: string | undefined;
  readonly status: SubscriptionState;
  readonly periodStartMs: number | undefined;
  readonly periodEndMs: number | undefined;
  readonly dunningStartedAtMs: number | undefined;
  readonly failureCount: number;
  readonly cancelAtPeriodEnd: boolean;
  readonly provider: string | undefined;
  readonly providerRef: string | undefined;
}

export function readSubscription(orgId: string, data: Record<string, unknown>): SubscriptionView {
  const status = readString(data["status"]) ?? "active";
  const allowed: readonly SubscriptionState[] = [
    "trialing",
    "active",
    "past_due",
    "suspended",
    "canceled",
    "expired",
  ];
  return {
    orgId,
    planKey: readString(data["planKey"]) ?? readString(data["planId"]),
    status: (allowed as readonly string[]).includes(status) ? (status as SubscriptionState) : "active",
    periodStartMs:
      readMillis(data["currentPeriodStart"]) ?? readNumber(data["currentPeriodStartMs"]),
    periodEndMs: readMillis(data["currentPeriodEnd"]) ?? readNumber(data["currentPeriodEndMs"]),
    dunningStartedAtMs: readMillis(data["dunning"] !== undefined ? readNested(data, "dunning", "startedAt") : undefined),
    failureCount: readNumber(readNested(data, "dunning", "failureCount")) ?? 0,
    cancelAtPeriodEnd: data["cancelAtPeriodEnd"] === true,
    provider: readString(data["provider"]),
    providerRef: readString(data["providerRef"]),
  };
}

function readNested(source: Record<string, unknown>, key: string, nested: string): unknown {
  const value = source[key];
  if (typeof value !== "object" || value === null) return undefined;
  return (value as Record<string, unknown>)[nested];
}

export function subscriptionDocumentId(orgId: string): string {
  return orgId;
}

async function readSubscriptionDoc(orgId: string): Promise<SubscriptionView | null> {
  const snap = await getDb().collection(Collections.subscriptions).doc(orgId).get();
  if (!snap.exists) return null;
  return readSubscription(orgId, snap.data() ?? {});
}

export interface InvoiceWrite {
  readonly orgId: string;
  readonly number: string;
  readonly status: "draft" | "open" | "paid" | "void" | "uncollectible";
  readonly periodStartMs: number;
  readonly periodEndMs: number;
  readonly subtotalMinor: number;
  readonly totalMinor: number;
  readonly currency: string;
  readonly paidAtMs?: number;
  readonly providerEventId: string;
  readonly lines?: readonly {
    readonly description: string;
    readonly quantity: number;
    readonly unitAmountMinor: number;
    readonly amountMinor: number;
  }[];
}

export async function writeInvoice(invoice: InvoiceWrite): Promise<string> {
  const db = getDb();
  const invoiceId = `inv_${invoice.providerEventId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}`;
  const now = new Date();
  await db
    .collection(Collections.invoices)
    .doc(invoiceId)
    .set(
      {
        invoiceId,
        orgId: invoice.orgId,
        number: invoice.number,
        status: invoice.status,
        periodStart: new Date(invoice.periodStartMs),
        periodEnd: new Date(invoice.periodEndMs),
        periodStartMs: invoice.periodStartMs,
        periodEndMs: invoice.periodEndMs,
        lines: invoice.lines ?? [],
        subtotalMinor: invoice.subtotalMinor,
        // No tax calculation has run: zero is a claim, not a placeholder.
        taxMinor: null,
        taxStatus: "unknown",
        totalMinor: invoice.totalMinor,
        currency: invoice.currency.toUpperCase(),
        ...(invoice.paidAtMs === undefined ? {} : { paidAt: new Date(invoice.paidAtMs) }),
        providerEventId: invoice.providerEventId,
        updatedAt: now,
        createdAt: now,
      },
      { merge: true },
    );
  return invoiceId;
}

/** Extends the period by the plan interval from the later of now / current end. */
export function nextPeriodEnd(
  currentEndMs: number | undefined,
  nowMs: number,
  intervalDays: number,
): number {
  const base = Math.max(currentEndMs ?? 0, nowMs);
  return base + intervalDays * DAY_MS;
}

export interface LifecycleResult {
  readonly status: SubscriptionState;
  readonly planKey: string | undefined;
  readonly periodEndMs: number | undefined;
  readonly entitlementsRestored: boolean;
  readonly entitlementsRevoked: readonly string[];
}

/**
 * `invoice.paid` (or a provider sync that reports a paid period): extend the
 * period, clear dunning, restore paid entitlements.
 */
export async function applyInvoicePaid(params: {
  readonly orgId: string;
  readonly planKey?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly periodStartMs?: number;
  readonly periodEndMs?: number;
  readonly invoiceNumber?: string;
  readonly providerEventId: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly emailProvider?: EmailProvider;
}): Promise<LifecycleResult> {
  const db = getDb();
  const ref = db.collection(Collections.subscriptions).doc(params.orgId);
  const existing = await readSubscriptionDoc(params.orgId);
  const planKey = params.planKey ?? existing?.planKey;
  if (planKey === undefined) {
    throw new AurelithError("DOCUMENT_INVALID", "Subscription has no plan.", {
      reason: "subscription_plan_missing",
    });
  }
   const plan = resolvePlan(planKey);
  if (params.amountMinor === undefined || params.currency === undefined ||
      params.amountMinor < plan.amountMinor ||
      params.currency.toUpperCase() !== plan.currency.toUpperCase()) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Paid invoice does not match the plan price.", {
      reason: "invoice_amount_or_currency_mismatch",
      diagnostics: {
        paidMinor: params.amountMinor ?? 0,
        requiredMinor: plan.amountMinor,
        paidCurrency: params.currency ?? "unknown",
        requiredCurrency: plan.currency,
      },
    });
  }
   const fromState = existing?.status ?? "active";
   const toState = assertSubscriptionTransition(
     fromState === "canceled" || fromState === "expired" ? "active" : fromState,
     "active",
   );
   const periodStartMs = params.periodStartMs ?? existing?.periodStartMs ?? params.nowMs;
  const computedPeriodEndMs =
    params.periodEndMs ??
    nextPeriodEnd(existing?.periodEndMs, params.nowMs, plan.intervalDays);

  // One transaction owns the period extension and the event markers. A provider
  // retry with the same event id must never extend the period twice: the first
  // delivery writes `lastInvoiceEventId` with the extension; a later one returns
  // the stored period. `lastGrantEventId` is written after the (idempotent)
  // grant, so a crash between the two re-runs the grant without re-extending.
  const step = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const lastEventId = readString(snap.get("lastInvoiceEventId"));
    const lastGrantEventId = readString(snap.get("lastGrantEventId"));
    if (lastEventId === params.providerEventId) {
      return {
        replayed: true,
        needsGrant: lastGrantEventId !== params.providerEventId,
        periodStartMs: readNumber(snap.get("currentPeriodStartMs")) ?? periodStartMs,
        periodEndMs: readNumber(snap.get("currentPeriodEndMs")) ?? computedPeriodEndMs,
      };
    }
    const now = new Date(params.nowMs);
    tx.set(
      ref,
      {
        subscriptionId: params.orgId,
        orgId: params.orgId,
        planKey: plan.planId,
        status: toState,
        quantity: 1,
        provider: existing?.provider ?? "stripe",
        providerRef: existing?.providerRef ?? null,
        currentPeriodStart: new Date(periodStartMs),
        currentPeriodEnd: new Date(computedPeriodEndMs),
        currentPeriodStartMs: periodStartMs,
        currentPeriodEndMs: computedPeriodEndMs,
        cancelAtPeriodEnd: false,
        dunning: { failureCount: 0, step: 0, startedAt: null, nextAttemptAtMs: null },
        lastInvoiceEventId: params.providerEventId,
        ...(snap.exists ? {} : { createdAt: now }),
        updatedAt: now,
      },
      { merge: true },
    );
    return { replayed: false, needsGrant: true, periodStartMs, periodEndMs: computedPeriodEndMs };
  });

  if (step.replayed && !step.needsGrant) {
    return {
      status: toState,
      planKey: plan.planId,
      periodEndMs: step.periodEndMs,
      entitlementsRestored: false,
      entitlementsRevoked: [],
    };
  }

  if (!step.replayed && params.amountMinor !== undefined && params.currency !== undefined) {
    await writeInvoice({
      orgId: params.orgId,
      number: params.invoiceNumber ?? params.providerEventId,
      status: "paid",
      periodStartMs: step.periodStartMs,
      periodEndMs: step.periodEndMs,
      subtotalMinor: params.amountMinor,
      totalMinor: params.amountMinor,
      currency: params.currency,
      paidAtMs: params.nowMs,
      providerEventId: params.providerEventId,
      lines: [
        {
          description: `${plan.displayName} plan`,
          quantity: 1,
          unitAmountMinor: params.amountMinor,
          amountMinor: params.amountMinor,
        },
      ],
    });
  }

  // Idempotent upsert: on a retry after a crash the documents are rewritten with
  // the same expiry, never granted a second period.
  const granted = await grantPlanEntitlements({
    orgId: params.orgId,
    planId: plan.planId,
    nowMs: params.nowMs,
    source: "payment",
  });
  const superseded = await revokeSupersededPlanEntitlements({
    orgId: params.orgId,
    keepPlanId: plan.planId,
    nowMs: params.nowMs,
    reason: "plan_superseded",
  });
  await ref.set({ lastGrantEventId: params.providerEventId }, { merge: true });

  if (step.replayed) {
    // Grant-only recovery: the event was already acknowledged/extended.
    return {
      status: toState,
      planKey: plan.planId,
      periodEndMs: step.periodEndMs,
      entitlementsRestored: granted.granted.length > 0,
      entitlementsRevoked: superseded.revoked,
    };
  }

  await appendAuditEvent({
    orgId: params.orgId,
    actor: { uid: "provider:stripe", type: "system" },
    action: "subscription.invoice_paid",
    targetPath: `${Collections.subscriptions}/${params.orgId}`,
    targetId: params.orgId,
    before: { status: fromState },
    after: { status: toState, periodEndMs: step.periodEndMs, entitlements: granted.granted.length },
    correlationId: params.correlationId,
    metadata: { eventId: params.providerEventId },
  });

  await notifyOrgAdmins({
    orgId: params.orgId,
    kind: "payment_succeeded",
    data: {
      orgName: params.orgId,
      planKey: plan.planId,
      amountMinor: params.amountMinor ?? plan.amountMinor,
      currency: params.currency ?? plan.currency,
    },
    idempotencyKey: `invoice_paid:${params.providerEventId}`,
    nowMs: params.nowMs,
    correlationId: params.correlationId,
    ...(params.emailProvider === undefined ? {} : { emailProvider: params.emailProvider }),
  }).catch(() => undefined); // notification failure must not fail billing

  return {
    status: toState,
    planKey: plan.planId,
    periodEndMs: step.periodEndMs,
    entitlementsRestored: granted.granted.length > 0,
    entitlementsRevoked: superseded.revoked,
  };
}

/**
 * `invoice.payment_failed`: past due + dunning step + notification. Access is
 * retained; suspension is decided by the scheduler once grace expires.
 */
export async function applyInvoicePaymentFailed(params: {
  readonly orgId: string;
  readonly planKey?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly providerEventId: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly emailProvider?: EmailProvider;
}): Promise<LifecycleResult> {
  const db = getDb();
  const ref = db.collection(Collections.subscriptions).doc(params.orgId);
  const existing = await readSubscriptionDoc(params.orgId);
  if (existing === null) {
    throw new AurelithError("DOCUMENT_INVALID", "Subscription not found.", {
      reason: "subscription_missing",
    });
  }
  const planKey = params.planKey ?? existing.planKey ?? "starter";
  const fromState = existing.status;
  // A suspended subscription stays suspended until payment recovers; anything
  // else moves into (or stays in) dunning.
  const toState =
    fromState === "suspended" ? "suspended" : assertSubscriptionTransition(fromState, "past_due");
  const failureCount = existing.failureCount + 1;
  const step = dunningStepFor(failureCount);
  const startedAtMs = existing.dunningStartedAtMs ?? params.nowMs;
  const offsetDays = DUNNING_OFFSETS_DAYS[step] ?? 0;
  const nextAttemptAtMs =
    step + 1 < DUNNING_OFFSETS_DAYS.length
      ? startedAtMs + ((DUNNING_OFFSETS_DAYS[step + 1] ?? 0) * DAY_MS)
      : null;

  await db.runTransaction(async (tx) => {
    const now = new Date(params.nowMs);
    tx.set(
      ref,
      {
        subscriptionId: params.orgId,
        orgId: params.orgId,
        planKey,
        status: toState,
        ...(existing.periodStartMs === undefined
          ? {}
          : { currentPeriodStartMs: existing.periodStartMs }),
        ...(existing.periodEndMs === undefined ? {} : { currentPeriodEndMs: existing.periodEndMs }),
        dunning: {
          failureCount,
          step,
          offsetDays,
          startedAt: new Date(startedAtMs),
          nextAttemptAtMs,
        },
        lastFailureEventId: params.providerEventId,
        updatedAt: now,
      },
      { merge: true },
    );
  });

  await writeInvoice({
    orgId: params.orgId,
    number: params.providerEventId,
    status: "open",
    periodStartMs: existing.periodStartMs ?? params.nowMs,
    periodEndMs: existing.periodEndMs ?? params.nowMs,
    subtotalMinor: params.amountMinor ?? 0,
    totalMinor: params.amountMinor ?? 0,
    currency: params.currency ?? "USD",
    providerEventId: params.providerEventId,
  });

  await appendAuditEvent({
    orgId: params.orgId,
    actor: { uid: "provider:stripe", type: "system" },
    action: "subscription.invoice_payment_failed",
    targetPath: `${Collections.subscriptions}/${params.orgId}`,
    targetId: params.orgId,
    before: { status: fromState },
    after: { status: toState, failureCount, step, nextAttemptAtMs },
    correlationId: params.correlationId,
    metadata: { eventId: params.providerEventId },
  });

  await notifyOrgAdmins({
    orgId: params.orgId,
    kind: "payment_failed",
    data: {
      orgName: params.orgId,
      planKey,
      attempt: step,
      ...(nextAttemptAtMs === null ? {} : { nextAttemptAtMs }),
    },
    idempotencyKey: `invoice_failed:${params.providerEventId}`,
    nowMs: params.nowMs,
    correlationId: params.correlationId,
    ...(params.emailProvider === undefined ? {} : { emailProvider: params.emailProvider }),
  }).catch(() => undefined);

  return {
    status: toState,
    planKey,
    periodEndMs: existing.periodEndMs,
    entitlementsRestored: false,
    entitlementsRevoked: [],
  };
}

/** Grace expired: suspend and revoke paid capability (storage stays readable). */
export async function suspendSubscription(params: {
  readonly orgId: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly emailProvider?: EmailProvider;
}): Promise<LifecycleResult> {
  const db = getDb();
  const ref = db.collection(Collections.subscriptions).doc(params.orgId);
  const existing = await readSubscriptionDoc(params.orgId);
  if (existing === null) {
    throw new AurelithError("DOCUMENT_INVALID", "Subscription not found.", {
      reason: "subscription_missing",
    });
  }
  const toState = assertSubscriptionTransition(existing.status, "suspended");
  await ref.update({
    status: toState,
    suspendedAt: new Date(params.nowMs),
    updatedAt: new Date(params.nowMs),
  });
  const revoked = await revokePaidEntitlements({
    orgId: params.orgId,
    nowMs: params.nowMs,
    reason: "subscription_suspended",
  });
  await appendAuditEvent({
    orgId: params.orgId,
    actor: { uid: "system:billing", type: "system" },
    action: "subscription.suspended",
    targetPath: `${Collections.subscriptions}/${params.orgId}`,
    targetId: params.orgId,
    before: { status: existing.status },
    after: { status: toState, revoked: revoked.revoked },
    correlationId: params.correlationId,
  });
  await notifyOrgAdmins({
    orgId: params.orgId,
    kind: "subscription_suspended",
    data: {
      orgName: params.orgId,
      planKey: existing.planKey ?? "unknown",
      periodEndMs: existing.periodEndMs ?? params.nowMs,
    },
    idempotencyKey: `suspended:${params.nowMs}`,
    nowMs: params.nowMs,
    correlationId: params.correlationId,
    ...(params.emailProvider === undefined ? {} : { emailProvider: params.emailProvider }),
  }).catch(() => undefined);

  return {
    status: toState,
    planKey: existing.planKey,
    periodEndMs: existing.periodEndMs,
    entitlementsRestored: false,
    entitlementsRevoked: revoked.revoked,
  };
}

/**
 * `customer.subscription.deleted`: cancel. Access is revoked at period end when
 * the paid period has not yet elapsed, otherwise immediately.
 */
export async function applySubscriptionDeleted(params: {
  readonly orgId: string;
  readonly providerEventId: string;
  readonly nowMs: number;
  readonly correlationId: string;
}): Promise<LifecycleResult> {
  const db = getDb();
  const ref = db.collection(Collections.subscriptions).doc(params.orgId);
  const existing = await readSubscriptionDoc(params.orgId);
  if (existing === null) {
    throw new AurelithError("DOCUMENT_INVALID", "Subscription not found.", {
      reason: "subscription_missing",
    });
  }
  const toState = assertSubscriptionTransition(
    existing.status === "canceled" ? "canceled" : existing.status,
    "canceled",
  );
  const periodEndMs = existing.periodEndMs;
  const revokeAtMs = periodEndMs !== undefined && periodEndMs > params.nowMs ? periodEndMs : params.nowMs;

  await ref.update({
    status: toState,
    cancelAtPeriodEnd: revokeAtMs > params.nowMs,
    canceledAt: new Date(params.nowMs),
    revokeAtMs,
    lastCancelEventId: params.providerEventId,
    updatedAt: new Date(params.nowMs),
  });

  let revoked: readonly string[] = [];
  if (revokeAtMs <= params.nowMs) {
    const result = await revokePaidEntitlements({
      orgId: params.orgId,
      nowMs: params.nowMs,
      reason: "subscription_canceled",
    });
    revoked = result.revoked;
  }

  await appendAuditEvent({
    orgId: params.orgId,
    actor: { uid: "provider:stripe", type: "system" },
    action: "subscription.canceled",
    targetPath: `${Collections.subscriptions}/${params.orgId}`,
    targetId: params.orgId,
    before: { status: existing.status },
    after: { status: toState, revokeAtMs, revoked },
    correlationId: params.correlationId,
  });

  return {
    status: toState,
    planKey: existing.planKey,
    periodEndMs,
    entitlementsRestored: false,
    entitlementsRevoked: revoked,
  };
}

/** Apply period-end downgrades/cancellations exactly once per scheduled revision. */
export async function applyScheduledSubscriptionChangesOnce(nowMs: number): Promise<{ applied: number }> {
  const db = getDb();
  const snap = await db.collection(Collections.subscriptions).limit(300).get();
  let applied = 0;
  for (const doc of snap.docs) {
    const data = doc.data() ?? {};
    const pending = data["pendingChange"];
    const effectiveAtMs = typeof pending === "object" && pending !== null
      ? readNumber((pending as Record<string, unknown>)["effectiveAtMs"])
      : undefined;
    const revokeAtMs = readNumber(data["revokeAtMs"]);
    if ((effectiveAtMs === undefined || effectiveAtMs > nowMs) && (revokeAtMs === undefined || revokeAtMs > nowMs)) continue;
    const view = readSubscription(doc.id, data);
    if (effectiveAtMs !== undefined && effectiveAtMs <= nowMs) {
      const planKey = readString((pending as Record<string, unknown>)["planKey"]);
      if (planKey === undefined) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "pending_plan_missing" });
      await applySubscriptionSync({ orgId: doc.id, planKey, providerStatus: "active", provider: readString(data["provider"]) ?? "internal", periodEndMs: view.periodEndMs, nowMs, correlationId: `scheduled:${doc.id}:${effectiveAtMs}` });
      await doc.ref.update({ pendingChange: null, updatedAt: new Date(nowMs) });
      applied += 1;
    }
    if (revokeAtMs !== undefined && revokeAtMs <= nowMs) {
      await revokePaidEntitlements({ orgId: doc.id, nowMs, reason: "subscription_canceled" });
      await doc.ref.update({ revokeAtMs: null, cancelAtPeriodEnd: false, entitlementsRevokedAt: new Date(nowMs) });
      applied += 1;
    }
  }
  return { applied };
}

/** Provider-authoritative sync (subscription.created/updated, renewal probe). */
export async function applySubscriptionSync(params: {
  readonly orgId: string;
  readonly planKey?: string;
  readonly providerStatus?: string;
  readonly periodStartMs?: number;
  readonly periodEndMs?: number;
  readonly provider: string;
  readonly providerRef?: string;
  readonly nowMs: number;
  readonly correlationId: string;
}): Promise<LifecycleResult> {
  const db = getDb();
  const ref = db.collection(Collections.subscriptions).doc(params.orgId);
  const existing = await readSubscriptionDoc(params.orgId);
  const planKey = params.planKey ?? existing?.planKey;
  if (planKey === undefined) {
    throw new AurelithError("DOCUMENT_INVALID", "Subscription has no plan.", {
      reason: "subscription_plan_missing",
    });
  }
  const plan = resolvePlan(planKey);

   const providerStatus = params.providerStatus ?? "active";
   const targetState: SubscriptionState = (() => {
    switch (providerStatus) {
      case "active": return "active";
      case "trialing": return "trialing";
      case "past_due": return "past_due";
      case "canceled": return "canceled";
      case "unpaid":
      case "incomplete":
      case "incomplete_expired":
      case "paused": return "suspended";
      default:
        throw new AurelithError("PAYMENT_REJECTED", "Unsupported provider subscription status.", {
          reason: "unsupported_provider_status",
          diagnostics: { providerStatus },
        });
    }
  })();

  const fromState = existing?.status ?? targetState;
  if (fromState !== targetState && !(fromState === "past_due" && targetState === "active")) {
    // Only legal edges are applied; an unexpected provider state is recorded but
    // does not force an illegal transition.
    const legal = (() => {
      try {
        assertSubscriptionTransition(fromState, targetState);
        return true;
      } catch {
        return false;
      }
    })();
    if (!legal) {
      await appendAuditEvent({
        orgId: params.orgId,
        actor: { uid: `provider:${params.provider}`, type: "system" },
        action: "subscription.sync_ignored",
        targetPath: `${Collections.subscriptions}/${params.orgId}`,
        targetId: params.orgId,
        before: { status: fromState },
        after: { providerStatus, targetState },
        correlationId: params.correlationId,
      });
      return {
        status: fromState,
        planKey: plan.planId,
        periodEndMs: existing?.periodEndMs,
        entitlementsRestored: false,
        entitlementsRevoked: [],
      };
    }
  }

  const periodStartMs = params.periodStartMs ?? existing?.periodStartMs ?? params.nowMs;
  const periodEndMs =
    params.periodEndMs ?? nextPeriodEnd(existing?.periodEndMs, params.nowMs, plan.intervalDays);

  await ref.set(
    {
      subscriptionId: params.orgId,
      orgId: params.orgId,
      planKey: plan.planId,
      status: targetState,
      quantity: 1,
      provider: params.provider,
      providerRef: params.providerRef ?? existing?.providerRef ?? null,
      currentPeriodStart: new Date(periodStartMs),
      currentPeriodEnd: new Date(periodEndMs),
      currentPeriodStartMs: periodStartMs,
      currentPeriodEndMs: periodEndMs,
      updatedAt: new Date(params.nowMs),
      ...(existing === null ? { createdAt: new Date(params.nowMs) } : {}),
    },
    { merge: true },
  );

  let entitlementsRestored = false;
  if (targetState === "active" || targetState === "trialing") {
    const granted = await grantPlanEntitlements({
      orgId: params.orgId,
      planId: plan.planId,
      nowMs: params.nowMs,
      source: "plan_change",
    });
    entitlementsRestored = granted.granted.length > 0;
  }
  // A provider re-sync back to a lower plan must revoke the higher plan's
  // documents; per `(org,key,plan)` ids they would otherwise stay active.
  const superseded = await revokeSupersededPlanEntitlements({
    orgId: params.orgId,
    keepPlanId: plan.planId,
    nowMs: params.nowMs,
    reason: "plan_superseded",
  });

  await appendAuditEvent({
    orgId: params.orgId,
    actor: { uid: `provider:${params.provider}`, type: "system" },
    action: "subscription.synced",
    targetPath: `${Collections.subscriptions}/${params.orgId}`,
    targetId: params.orgId,
    before: { status: fromState },
    after: { status: targetState, periodEndMs, planKey: plan.planId, revoked: superseded.revoked.length },
    correlationId: params.correlationId,
  });

  return {
    status: targetState,
    planKey: plan.planId,
    periodEndMs,
    entitlementsRestored,
    entitlementsRevoked: superseded.revoked,
  };
}
