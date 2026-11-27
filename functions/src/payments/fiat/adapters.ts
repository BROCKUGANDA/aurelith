/**
 * Fiat provider registry.
 *
 * Two adapters:
 *   - `stripe`: production, Stripe's documented signature scheme + API wrapper.
 *   - `hmac`: the local/reference adapter with the same `t=,v1=` header shape,
 *     used by the emulator suites. It exists so tests exercise the real
 *     verification code path without a provider account.
 *
 * An unknown provider is a ConfigurationError naming `AURELITH_FIAT_PROVIDER` —
 * never a silent fallback to "accept anything".
 */

import { AurelithError, ConfigurationError } from "../../lib/errors";
import {
  asNumber,
  asString,
  normalizeEvent,
  readPath,
  toMillis,
  type FiatProviderAdapter,
  type FiatWebhookHeaders,
  type NormalizedFiatEvent,
  type SignatureVerdict,
} from "./events";
import { StripeAdapter, verifyStripeSignature } from "./stripe";

export type { FiatProviderAdapter, FiatWebhookHeaders, SignatureVerdict };

/** Reference adapter: same signature shape as Stripe, simplified payload. */
export class HmacFiatAdapter implements FiatProviderAdapter {
  readonly id: string;
  readonly apiConfigured = false;
  readonly #secret: string;

  constructor(id: string, secret: string) {
    this.id = id;
    this.#secret = secret;
  }

  verifySignature(rawBody: Buffer, headers: FiatWebhookHeaders, nowMs: number): SignatureVerdict {
    const header = headers.get("x-aurelith-signature") ?? headers.get("stripe-signature");
    const verdict = verifyStripeSignature({
      rawBody,
      header,
      secret: this.#secret,
      nowMs,
    });
    return verdict.valid ? { valid: true } : { valid: false, reason: verdict.reason ?? "invalid" };
  }

  parseEvent(rawBody: Buffer, nowMs: number): NormalizedFiatEvent {
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new AurelithError("DOCUMENT_INVALID", "Webhook body is not valid JSON.", {
        reason: "webhook_body_not_json",
      });
    }
    const eventId = asString(readPath(payload, "id")) ?? "";
    const type = asString(readPath(payload, "type")) ?? "";
    const kinds: Readonly<Record<string, NormalizedFiatEvent["kind"]>> = {
      "payment.succeeded": "payment_succeeded",
      "payment.failed": "payment_failed",
      "payment.refunded": "payment_refunded",
      "invoice.paid": "invoice_paid",
      "invoice.payment_failed": "invoice_payment_failed",
      "customer.subscription.updated": "subscription_updated",
      "customer.subscription.deleted": "subscription_deleted",
    };
    const kind = kinds[type] ?? "unknown";
    const periodEndMs = toMillis(readPath(payload, "data", "currentPeriodEndMs"));
    return normalizeEvent({
      provider: this.id,
      eventId,
      kind,
      occurredAtMs: toMillis(readPath(payload, "data", "occurredAtMs")) ?? nowMs,
      ...(asString(readPath(payload, "data", "intentId")) === undefined
        ? {}
        : { intentId: asString(readPath(payload, "data", "intentId")) as string }),
      ...(asString(readPath(payload, "data", "orgId")) === undefined
        ? {}
        : { orgId: asString(readPath(payload, "data", "orgId")) as string }),
      ...(asNumber(readPath(payload, "data", "amountMinor")) === undefined
        ? {}
        : { amountMinor: asNumber(readPath(payload, "data", "amountMinor")) as number }),
      ...(asString(readPath(payload, "data", "currency")) === undefined
        ? {}
        : { currency: asString(readPath(payload, "data", "currency")) as string }),
      ...(asString(readPath(payload, "data", "planKey")) === undefined
        ? {}
        : { planKey: asString(readPath(payload, "data", "planKey")) as string }),
      ...(asString(readPath(payload, "data", "subscriptionId")) === undefined
        ? {}
        : { subscriptionId: asString(readPath(payload, "data", "subscriptionId")) as string }),
      ...(asString(readPath(payload, "data", "providerStatus")) === undefined
        ? {}
        : { providerStatus: asString(readPath(payload, "data", "providerStatus")) as string }),
      ...(periodEndMs === undefined ? {} : { currentPeriodEndMs: periodEndMs }),
      raw: { id: eventId, type },
    });
  }
}

export interface FiatAdapterOptions {
  readonly provider: string;
  readonly webhookSecret: string;
  readonly stripeSecretKey?: string;
}

export function isRegisteredFiatProvider(providerId: string): boolean {
  return providerId === "stripe" || providerId === "hmac";
}

export function createFiatAdapter(options: FiatAdapterOptions): FiatProviderAdapter {
  if (options.provider === "stripe") {
    return new StripeAdapter({
      ...(options.stripeSecretKey === undefined ? {} : { secretKey: options.stripeSecretKey }),
      webhookSecret: options.webhookSecret,
    });
  }
  if (options.provider === "hmac") {
    return new HmacFiatAdapter("hmac", options.webhookSecret);
  }
  throw new ConfigurationError(
    "AURELITH_FIAT_PROVIDER",
    `no adapter registered for provider "${options.provider}" (expected "stripe" or "hmac")`,
  );
}
