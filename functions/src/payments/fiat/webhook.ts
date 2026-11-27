/**
 * Fiat provider webhook (HTTPS, unauthenticated by Firebase Auth by design).
 *
 * Trust boundary: the provider signature is the only authentication. Therefore:
 *   - no configured provider/secret  → 503 naming the missing env var;
 *   - bad signature                  → 401, nothing processed;
 *   - duplicate delivery             → 200, no reprocessing (idempotent log);
 *   - unknown event type             → 200, recorded and ignored (never 500);
 *   - processing failure             → 500 with the log row marked FAILED so a
 *                                      provider retry reprocesses exactly once.
 */

import { onRequest, type Request } from "firebase-functions/v2/https";
import type { Response } from "express";
import { Collections, getDb } from "../../lib/firebase";
import { appendAuditEvent, webhookDeliveryId } from "../../lib/audit";
import { AurelithError, isAurelithError, newCorrelationId, redactForLog } from "../../lib/errors";
import { FUNCTIONS_REGION, loadConfig } from "../../config";
import { readNumber, readString } from "../../lib/values";
import { parsePaymentIntent } from "../types";
import { settleVerifiedPayment } from "../settle";
import { createFiatAdapter, isRegisteredFiatProvider } from "./adapters";
import type { NormalizedFiatEvent } from "./events";
import {
  applyInvoicePaid,
  applyInvoicePaymentFailed,
  applySubscriptionDeleted,
  applySubscriptionSync,
} from "../../billing/lifecycle";

function respond(
  res: Response,
  status: number,
  body: Readonly<Record<string, unknown>>,
  correlationId: string,
): void {
  res.status(status).set("cache-control", "no-store").json({ ...body, correlationId });
}

export function fiatEventLogId(provider: string, eventId: string): string {
  return `fiat-event_${webhookDeliveryId(provider, eventId)}`;
}

/** A `RECEIVED` claim older than this is considered abandoned and may retry. */
export const FIAT_EVENT_LEASE_MS = 5 * 60 * 1000;

export type ClaimOutcome = "fresh" | "duplicate" | "retry";

/**
 * Pure decision for an existing claim row.
 *   PROCESSED / IGNORED → duplicate (terminal)
 *   FAILED              → retry
 *   RECEIVED within the lease → duplicate (another delivery in flight)
 *   RECEIVED past the lease   → retry (the previous attempt crashed)
 *   anything else       → duplicate (never reprocess unknown state)
 */
export function classifyExistingClaim(params: {
  readonly status: string;
  readonly claimedAtMs: number | undefined;
  readonly nowMs: number;
}): ClaimOutcome {
  if (params.status === "PROCESSED" || params.status === "IGNORED") return "duplicate";
  if (params.status === "FAILED") return "retry";
  if (params.status !== "RECEIVED") return "duplicate";
  // A RECEIVED row without a lease timestamp cannot prove it is in flight;
  // reprocessing is the safe recovery (effects are idempotent per event id).
  if (params.claimedAtMs === undefined) return "retry";
  return params.nowMs - params.claimedAtMs >= FIAT_EVENT_LEASE_MS ? "retry" : "duplicate";
}

/**
 * Claims the event in a deterministic log document. `RECEIVED` means another
 * delivery is in flight (or crashed mid-way); `PROCESSED`/`IGNORED` are terminal;
 * `FAILED` may be retried.
 */
async function claimEvent(
  event: NormalizedFiatEvent,
  correlationId: string,
): Promise<{ outcome: ClaimOutcome; logId: string }> {
  const db = getDb();
  const logId = fiatEventLogId(event.provider, event.eventId);
  const ref = db.collection(Collections.paymentTransactions).doc(logId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = new Date();
    if (!snap.exists) {
      tx.create(ref, {
        transactionId: logId,
        kind: "fiat_webhook_event",
        provider: event.provider,
        providerEventId: event.eventId,
        eventKind: event.kind,
        status: "RECEIVED",
        claimedAtMs: now.getTime(),
        orgId: event.orgId ?? null,
        attempts: 1,
        event: {
          kind: event.kind,
          occurredAtMs: event.occurredAtMs,
          amountMinor: event.amountMinor ?? null,
          currency: event.currency ?? null,
          planKey: event.planKey ?? null,
          intentId: event.intentId ?? null,
          subscriptionId: event.subscriptionId ?? null,
          raw: event.raw,
        },
        correlationId,
        createdAt: now,
        updatedAt: now,
      });
      return { outcome: "fresh" as const, logId };
    }

    const status = readString(snap.get("status")) ?? "RECEIVED";
    const outcome = classifyExistingClaim({
      status,
      claimedAtMs: readNumber(snap.get("claimedAtMs")),
      nowMs: now.getTime(),
    });
    if (outcome === "duplicate") {
      return { outcome: "duplicate" as const, logId };
    }
    // FAILED, or a RECEIVED row whose lease expired: reclaim and reprocess.
    const attempts = readNumber(snap.get("attempts")) ?? 1;
    tx.update(ref, {
      status: "RECEIVED",
      attempts: attempts + 1,
      claimedAtMs: now.getTime(),
      updatedAt: now,
      correlationId,
    });
    return { outcome: "retry" as const, logId };
  });
}

async function finishEvent(
  logId: string,
  status: "PROCESSED" | "IGNORED" | "FAILED",
  extra: Readonly<Record<string, unknown>>,
): Promise<void> {
  await getDb()
    .collection(Collections.paymentTransactions)
    .doc(logId)
    .set({ status, ...extra, updatedAt: new Date() }, { merge: true });
}

/**
 * Settlement path for a payment-intent event (crypto-style intent reuse). The
 * amount/currency checks are the same ones the callable path uses.
 */
async function settleIntentEvent(
  event: NormalizedFiatEvent,
  correlationId: string,
  req: Request,
): Promise<Record<string, unknown>> {
  if (event.intentId === undefined || event.amountMinor === undefined || event.currency === undefined) {
    throw new AurelithError("DOCUMENT_INVALID", "Event is missing intent fields.", {
      reason: "event_incomplete",
    });
  }
  const db = getDb();
  const intent = parsePaymentIntent(
    await db.collection(Collections.paymentIntents).doc(event.intentId).get(),
  );
  if (event.currency.toUpperCase() !== intent.currency.toUpperCase()) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "currency_mismatch" });
  }
  if (event.amountMinor < intent.amountMinor) {
    throw new AurelithError("PAYMENT_VERIFICATION_FAILED", undefined, {
      reason: "insufficient_amount",
    });
  }
  const outcome = await settleVerifiedPayment({
    intent,
    ledgerId: `fiat:${event.provider}:${webhookDeliveryId(event.provider, event.eventId)}`,
    chainKind: "fiat",
    txHash: event.eventId,
    amountAtomic: BigInt(event.amountMinor),
    confirmations: 1,
    blockRef: `provider:${event.provider}`,
    details: {
      provider: event.provider,
      providerEventId: event.eventId,
      eventKind: event.kind,
    },
    actorUid: `provider:${event.provider}`,
    actorRoleIds: ["system"],
    actorType: "system",
    correlationId,
    ip: req.ip ?? undefined,
    nowMs: Date.now(),
  });
  return { settled: true, ...outcome };
}

async function dispatch(
  event: NormalizedFiatEvent,
  correlationId: string,
  req: Request,
): Promise<{ status: "PROCESSED" | "IGNORED"; result: Record<string, unknown> }> {
  switch (event.kind) {
    case "payment_succeeded":
    case "checkout_completed":
      // checkout_completed carries no money; the invoice/subscription events do.
      if (event.kind === "checkout_completed") {
        return { status: "IGNORED", result: { reason: "awaiting_invoice_event" } };
      }
      return { status: "PROCESSED", result: await settleIntentEvent(event, correlationId, req) };

    case "invoice_paid": {
      if (event.orgId === undefined) {
        return { status: "IGNORED", result: { reason: "missing_org_scope" } };
      }
      const result = await applyInvoicePaid({
        orgId: event.orgId,
        ...(event.planKey === undefined ? {} : { planKey: event.planKey }),
        ...(event.amountMinor === undefined ? {} : { amountMinor: event.amountMinor }),
        ...(event.currency === undefined ? {} : { currency: event.currency }),
        ...(event.currentPeriodStartMs === undefined
          ? {}
          : { periodStartMs: event.currentPeriodStartMs }),
        ...(event.currentPeriodEndMs === undefined ? {} : { periodEndMs: event.currentPeriodEndMs }),
        invoiceNumber: event.eventId,
        providerEventId: event.eventId,
        nowMs: Date.now(),
        correlationId,
      });
      return { status: "PROCESSED", result: { ...result } };
    }

    case "invoice_payment_failed": {
      if (event.orgId === undefined) {
        return { status: "IGNORED", result: { reason: "missing_org_scope" } };
      }
      const result = await applyInvoicePaymentFailed({
        orgId: event.orgId,
        ...(event.planKey === undefined ? {} : { planKey: event.planKey }),
        ...(event.amountMinor === undefined ? {} : { amountMinor: event.amountMinor }),
        ...(event.currency === undefined ? {} : { currency: event.currency }),
        providerEventId: event.eventId,
        nowMs: Date.now(),
        correlationId,
      });
      return { status: "PROCESSED", result: { ...result } };
    }

    case "subscription_created":
    case "subscription_updated": {
      if (event.orgId === undefined) {
        return { status: "IGNORED", result: { reason: "missing_org_scope" } };
      }
      const result = await applySubscriptionSync({
        orgId: event.orgId,
        ...(event.planKey === undefined ? {} : { planKey: event.planKey }),
        ...(event.providerStatus === undefined ? {} : { providerStatus: event.providerStatus }),
        ...(event.currentPeriodStartMs === undefined
          ? {}
          : { periodStartMs: event.currentPeriodStartMs }),
        ...(event.currentPeriodEndMs === undefined ? {} : { periodEndMs: event.currentPeriodEndMs }),
        provider: event.provider,
        ...(event.subscriptionId === undefined ? {} : { providerRef: event.subscriptionId }),
        nowMs: Date.now(),
        correlationId,
      });
      return { status: "PROCESSED", result: { ...result } };
    }

    case "subscription_deleted": {
      if (event.orgId === undefined) {
        return { status: "IGNORED", result: { reason: "missing_org_scope" } };
      }
      const result = await applySubscriptionDeleted({
        orgId: event.orgId,
        providerEventId: event.eventId,
        nowMs: Date.now(),
        correlationId,
      });
      return { status: "PROCESSED", result: { ...result } };
    }

    case "charge_refunded":
    case "payment_refunded": {
      // Refunds require a human decision about entitlement clawback: record the
      // event (the log row) and flag it, but never revoke automatically.
      await appendAuditEvent({
        ...(event.orgId === undefined ? {} : { orgId: event.orgId }),
        actor: { uid: `provider:${event.provider}`, type: "system" },
        action: "payment.refund_recorded",
        targetPath: `${Collections.paymentTransactions}/${fiatEventLogId(event.provider, event.eventId)}`,
        targetId: event.eventId,
        after: { amountMinor: event.amountMinor ?? null, currency: event.currency ?? null },
        correlationId,
      });
      return {
        status: "IGNORED",
        result: { reason: "refund_requires_manual_review", refundRecorded: true },
      };
    }

    case "payment_failed": {
      if (event.orgId !== undefined) {
        const result = await applyInvoicePaymentFailed({
          orgId: event.orgId,
          ...(event.amountMinor === undefined ? {} : { amountMinor: event.amountMinor }),
          ...(event.currency === undefined ? {} : { currency: event.currency }),
          providerEventId: event.eventId,
          nowMs: Date.now(),
          correlationId,
        });
        return { status: "PROCESSED", result: { ...result } };
      }
      return { status: "IGNORED", result: { reason: "missing_org_scope" } };
    }

    case "unknown":
      return { status: "IGNORED", result: { reason: "unknown_event_type" } };
  }
}

export const fiatWebhook = onRequest(
  {
    region: FUNCTIONS_REGION,
    cors: false,
    timeoutSeconds: 120,
    memory: "512MiB",
  },
  async (req: Request, res: Response): Promise<void> => {
    const headerCorrelation = req.get("x-correlation-id");
    const correlationId =
      typeof headerCorrelation === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(headerCorrelation)
        ? headerCorrelation
        : newCorrelationId();

    if (req.method !== "POST") {
      respond(res, 405, { code: "AUTH_DENIED", message: "POST required." }, correlationId);
      return;
    }

    let config;
    try {
      config = loadConfig();
    } catch (error) {
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "fiat_webhook_configuration_error",
          correlationId,
          error: error instanceof Error ? error.name : typeof error,
        }),
      );
      respond(
        res,
        503,
        {
          code: "INTERNAL_ERROR",
          message: "Payments are not configured for this deployment.",
          recovery: "contact_support",
          retryable: true,
        },
        correlationId,
      );
      return;
    }

    const providerId = config.fiat?.provider;
    if (providerId === undefined || !isRegisteredFiatProvider(providerId)) {
      respond(
        res,
        503,
        {
          code: "INTEGRATION_UNAVAILABLE",
          message: "Fiat provider is not configured; events cannot be verified.",
          recovery: "contact_support",
          retryable: true,
          missingEnv: providerId === undefined ? "AURELITH_FIAT_PROVIDER" : "AURELITH_FIAT_PROVIDER",
        },
        correlationId,
      );
      return;
    }
    const secret = config.fiat?.webhookSecret;
    if (secret === undefined) {
      respond(
        res,
        503,
        {
          code: "INTEGRATION_UNAVAILABLE",
          message: "Webhook signing secret is not configured.",
          recovery: "contact_support",
          retryable: true,
          missingEnv: "AURELITH_FIAT_WEBHOOK_SECRET",
        },
        correlationId,
      );
      return;
    }

    try {
      const adapter = createFiatAdapter({
        provider: providerId,
        webhookSecret: secret,
        ...(config.fiat?.stripeSecretKey === undefined
          ? {}
          : { stripeSecretKey: config.fiat.stripeSecretKey }),
      });

      const verdict = adapter.verifySignature(
        req.rawBody,
        { get: (name: string) => req.get(name) ?? undefined },
        Date.now(),
      );
      if (!verdict.valid) {
        respond(
          res,
          401,
          {
            code: "INTEGRATION_AUTH_FAILED",
            message: "Webhook signature verification failed.",
            recovery: "contact_support",
            retryable: false,
            reason: verdict.reason,
          },
          correlationId,
        );
        return;
      }

      const event = adapter.parseEvent(req.rawBody, Date.now());
      if (event.eventId === "") {
        respond(
          res,
          400,
          {
            code: "DOCUMENT_INVALID",
            message: "Event has no id and cannot be de-duplicated.",
            recovery: "contact_support",
            retryable: false,
          },
          correlationId,
        );
        return;
      }

      const claim = await claimEvent(event, correlationId);
      if (claim.outcome === "duplicate") {
        respond(res, 200, { received: true, duplicate: true, kind: event.kind }, correlationId);
        return;
      }

      try {
        const outcome = await dispatch(event, correlationId, req);
        await finishEvent(claim.logId, outcome.status, {
          result: outcome.result,
          processedAt: new Date(),
        });
        respond(
          res,
          200,
          { received: true, duplicate: false, kind: event.kind, status: outcome.status, ...outcome.result },
          correlationId,
        );
      } catch (error) {
        const code = isAurelithError(error) ? error.code : "INTERNAL_ERROR";
        await finishEvent(claim.logId, "FAILED", { errorCode: code });
        console.error(
          JSON.stringify({
            severity: "ERROR",
            message: "fiat_webhook_processing_failed",
            correlationId,
            kind: event.kind,
            code,
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
        respond(
          res,
          code === "PAYMENT_REJECTED" || code === "PAYMENT_VERIFICATION_FAILED" ? 422 : 500,
          {
            code,
            message: "Event processing failed; the provider may retry.",
            recovery: "contact_support",
            retryable: true,
          },
          correlationId,
        );
      }
    } catch (error) {
      if (isAurelithError(error)) {
        respond(
          res,
          error.httpStatus,
          { ...error.toWire(correlationId), reason: error.details.reason ?? null },
          correlationId,
        );
        return;
      }
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "fiat_webhook_unhandled",
          correlationId,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
      respond(
        res,
        500,
        {
          code: "INTERNAL_ERROR",
          message: "Webhook processing failed.",
          recovery: "retry_later",
          retryable: true,
        },
        correlationId,
      );
    }
  },
);
