/**
 * Daily subscription reconciler.
 *
 * Renewal is provider-driven (the invoice.paid webhook extends the period). This
 * job is the safety net for the cases webhooks do not cover:
 *   - the period ended and no invoice event arrived: probe the provider once;
 *   - the provider is unreachable or says "unpaid": enter `past_due` (dunning
 *     starts, access retained);
 *   - `past_due` and the grace window has elapsed: suspend and revoke paid
 *     capability.
 *
 * It never invents a renewal: a period only advances when the provider reports a
 * paid/active period, or when an invoice event already did.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { newCorrelationId, redactForLog } from "../lib/errors";
import { readNumber } from "../lib/values";
import { FUNCTIONS_REGION, loadConfig } from "../config";
import { StripeAdapter } from "../payments/fiat/stripe";
import {
  applySubscriptionSync,
  readSubscription,
  suspendSubscription,
  applyInvoicePaymentFailed,
  type SubscriptionView,
} from "./lifecycle";
import { evaluateGrace } from "./subscription-state";

export const RECONCILE_LIMIT = 300;

export interface RenewalDeps {
  /** Optional provider probe; absent means "provider not configured". */
  readonly probeSubscription?: (
    providerRef: string,
  ) => Promise<{ status: string; currentPeriodEndMs?: number; currentPeriodStartMs?: number; planKey?: string }>;
}

export interface RenewalSummary {
  readonly scanned: number;
  readonly renewed: number;
  readonly pastDue: number;
  readonly suspended: number;
  readonly failures: number;
}

/** Builds a probe from config, or none when Stripe API credentials are absent. */
export function renewalDepsFromConfig(): RenewalDeps {
  try {
    const config = loadConfig();
    const fiat = config.fiat;
    if (fiat?.provider !== "stripe" || fiat.webhookSecret === undefined) return {};
    if (fiat.stripeSecretKey === undefined) return {};
    const adapter = new StripeAdapter({
      secretKey: fiat.stripeSecretKey,
      webhookSecret: fiat.webhookSecret,
    });
    return { probeSubscription: (ref) => adapter.fetchSubscription(ref) };
  } catch {
    // Configuration problems mean "no probe", never a fabricated renewal.
    return {};
  }
}

export async function reconcileSubscription(
  view: SubscriptionView,
  nowMs: number,
  correlationId: string,
  deps: RenewalDeps,
): Promise<"renewed" | "past_due" | "suspended" | "none" | "failed"> {
  if (view.planKey === undefined) return "none";
  if (view.status === "canceled" || view.status === "expired") {
    // Provider cancellation may leave a future entitlement revoke marker.
    const raw = getDb().collection(Collections.subscriptions).doc(view.orgId);
    const snapshot = await raw.get();
    const revokeAtMs = readNumber(snapshot.get("revokeAtMs"));
    if (revokeAtMs !== undefined && revokeAtMs <= nowMs) {
      const { revokePaidEntitlements } = await import("./entitlements-sync");
      await revokePaidEntitlements({ orgId: view.orgId, nowMs, reason: "subscription_canceled" });
      await raw.update({ revokeAtMs: null, cancelAtPeriodEnd: false, entitlementsRevokedAt: new Date(nowMs) });
    }
    return "none";
  }

  const periodEndMs = view.periodEndMs;

  // 1. Period still running: nothing to do.
  if (periodEndMs !== undefined && nowMs <= periodEndMs) return "none";

  // 2. Past due with expired grace → suspend.
  const grace = evaluateGrace({
    state: view.status,
    periodEndMs: periodEndMs ?? nowMs,
    ...(view.dunningStartedAtMs === undefined ? {} : { dunningStartedAtMs: view.dunningStartedAtMs }),
    nowMs,
  });
  if (grace.action === "suspend") {
    await suspendSubscription({ orgId: view.orgId, nowMs, correlationId });
    return "suspended";
  }

  // 3. The provider may already have renewed: reconcile first.
  if (deps.probeSubscription !== undefined && view.providerRef !== undefined) {
    try {
      const provider = await deps.probeSubscription(view.providerRef);
      if (
        (provider.status === "active" || provider.status === "trialing") &&
        provider.currentPeriodEndMs !== undefined &&
        provider.currentPeriodEndMs > nowMs
      ) {
        await applySubscriptionSync({
          orgId: view.orgId,
          planKey: provider.planKey ?? view.planKey,
          providerStatus: provider.status,
          ...(provider.currentPeriodStartMs === undefined
            ? {}
            : { periodStartMs: provider.currentPeriodStartMs }),
          periodEndMs: provider.currentPeriodEndMs,
          provider: "stripe",
          providerRef: view.providerRef,
          nowMs,
          correlationId,
        });
        return "renewed";
      }
      if (provider.status === "unpaid" || provider.status === "canceled") {
        await applySubscriptionSync({
          orgId: view.orgId,
          planKey: view.planKey,
          providerStatus: provider.status,
          provider: "stripe",
          providerRef: view.providerRef,
          nowMs,
          correlationId,
        });
      }
    } catch (error) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "renewal_probe_failed",
          correlationId,
          orgId: view.orgId,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
      // Fall through: an unreachable provider must not look like a renewal.
    }
  }

  // 4. Still unpaid inside grace → past_due (dunning), but only once.
  if (grace.action === "past_due") {
    await applyInvoicePaymentFailed({
      orgId: view.orgId,
      planKey: view.planKey,
      providerEventId: `renewal-${view.orgId}-${view.periodEndMs ?? nowMs}`,
      nowMs,
      correlationId,
    });
    return "past_due";
  }

  return "none";
}

export async function reconcileSubscriptionsOnce(
  nowMs: number,
  correlationId: string,
  deps: RenewalDeps,
): Promise<RenewalSummary> {
  const db = getDb();
  const snap = await db
    .collection(Collections.subscriptions)
    .where("status", "in", ["trialing", "active", "past_due"])
    .limit(RECONCILE_LIMIT)
    .get();

  let renewed = 0;
  let pastDue = 0;
  let suspended = 0;
  let failures = 0;

  for (const doc of snap.docs) {
    const view = readSubscription(doc.id, doc.data());
    try {
      const outcome = await reconcileSubscription(view, nowMs, correlationId, deps);
      if (outcome === "renewed") renewed += 1;
      if (outcome === "past_due") pastDue += 1;
      if (outcome === "suspended") suspended += 1;
    } catch (error) {
      failures += 1;
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "subscription_reconcile_failed",
          correlationId,
          orgId: doc.id,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
    }
  }

  return { scanned: snap.size, renewed, pastDue, suspended, failures };
}

export const renewSubscriptionsDaily = onSchedule(
  {
    schedule: "every day 03:00",
    timeZone: "UTC",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 0,
  },
  async () => {
    const correlationId = newCorrelationId();
    const summary = await reconcileSubscriptionsOnce(Date.now(), correlationId, renewalDepsFromConfig());
    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "renew_subscriptions_daily",
        correlationId,
        ...summary,
      }),
    );
  },
);
