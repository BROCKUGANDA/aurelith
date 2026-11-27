/**
 * Stripe adapter.
 *
 * Signature scheme (Stripe's documented one): the `Stripe-Signature` header is
 * `t=<unix-seconds>,v1=<hex>[,v1=<hex>...]`; the signed payload is
 * `${t}.${rawBody}` HMAC-SHA256'd with the endpoint secret. We accept any
 * matching `v1` (secret rotation), compare in constant time, and reject
 * timestamps outside ±tolerance (default 300 s) — including future ones.
 *
 * API calls go through `stripeFetch`, which owns the timeout, the 5xx retry and
 * the error mapping. Without `AURELITH_STRIPE_SECRET_KEY` no network call is
 * attempted at all: the adapter raises ConfigurationError naming the variable.
 *
 * Nothing here fabricates a provider object. A failed create returns an error;
 * it never invents a session/customer/refund id.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { ConfigurationError, AurelithError } from "../../lib/errors";
import {
  asNumber,
  asString,
  normalizeEvent,
  readPath,
  toMillis,
  type FiatEventKind,
  type FiatProviderAdapter,
  type FiatWebhookHeaders,
  type NormalizedFiatEvent,
  type SignatureVerdict,
} from "./events";

export const STRIPE_TOLERANCE_SECONDS = 300;
export const STRIPE_API_BASE = "https://api.stripe.com/v1";
export const STRIPE_TIMEOUT_MS = 10_000;
export const STRIPE_MAX_ATTEMPTS = 2;

export interface StripeSignatureVerdict {
  readonly valid: boolean;
  readonly reason?: string;
  readonly timestamp?: number;
  /** Number of v1 signatures presented (rotation tolerance). */
  readonly candidates?: number;
}

interface ParsedHeader {
  readonly timestamp?: number;
  readonly signatures: readonly string[];
}

export function parseStripeSignatureHeader(header: string): ParsedHeader {
  const signatures: string[] = [];
  let timestamp: number | undefined;
  for (const part of header.split(",")) {
    const [rawKey, rawValue] = part.split("=", 2);
    if (rawKey === undefined || rawValue === undefined) continue;
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (key === "t" && /^[0-9]{1,12}$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed)) timestamp = parsed;
      continue;
    }
    if (key === "v1" && /^[0-9a-fA-F]{32,128}$/.test(value)) signatures.push(value.toLowerCase());
  }
  return { timestamp, signatures };
}

export function computeStripeSignature(
  secret: string,
  timestampSeconds: number,
  rawBody: Buffer | string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestampSeconds}.`)
    .update(rawBody)
    .digest("hex");
}

/**
 * Pure verification. `nowMs` is injected so tests can exercise clock skew
 * without sleeping.
 */
export function verifyStripeSignature(params: {
  readonly rawBody: Buffer;
  readonly header: string | undefined;
  readonly secret: string;
  readonly nowMs: number;
  readonly toleranceSeconds?: number;
}): StripeSignatureVerdict {
  const toleranceSeconds = params.toleranceSeconds ?? STRIPE_TOLERANCE_SECONDS;
  if (params.header === undefined || params.header.trim() === "") {
    return { valid: false, reason: "missing_signature_header" };
  }
  const parsed = parseStripeSignatureHeader(params.header);
  if (parsed.timestamp === undefined) return { valid: false, reason: "missing_timestamp" };
  if (parsed.signatures.length === 0) return { valid: false, reason: "missing_v1_signature" };

  const ageSeconds = params.nowMs / 1000 - parsed.timestamp;
  if (ageSeconds > toleranceSeconds) {
    return {
      valid: false,
      reason: "signature_timestamp_too_old",
      timestamp: parsed.timestamp,
      candidates: parsed.signatures.length,
    };
  }
  if (-ageSeconds > toleranceSeconds) {
    return {
      valid: false,
      reason: "signature_timestamp_in_future",
      timestamp: parsed.timestamp,
      candidates: parsed.signatures.length,
    };
  }

  const expected = Buffer.from(
    computeStripeSignature(params.secret, parsed.timestamp, params.rawBody),
    "utf8",
  );
  for (const candidate of parsed.signatures) {
    const provided = Buffer.from(candidate, "utf8");
    if (provided.length === expected.length && timingSafeEqual(provided, expected)) {
      return {
        valid: true,
        timestamp: parsed.timestamp,
        candidates: parsed.signatures.length,
      };
    }
  }
  return {
    valid: false,
    reason: "signature_mismatch",
    timestamp: parsed.timestamp,
    candidates: parsed.signatures.length,
  };
}

const STRIPE_TYPE_TO_KIND: Readonly<Record<string, FiatEventKind>> = {
  "checkout.session.completed": "checkout_completed",
  "invoice.paid": "invoice_paid",
  "invoice.payment_failed": "invoice_payment_failed",
  "customer.subscription.created": "subscription_created",
  "customer.subscription.updated": "subscription_updated",
  "customer.subscription.deleted": "subscription_deleted",
  "charge.refunded": "charge_refunded",
};

/**
 * Maps a Stripe event onto the internal union. Unknown types become `unknown`
 * (recorded, acknowledged) rather than an error.
 */
export function normalizeStripeEvent(payload: unknown, nowMs: number): NormalizedFiatEvent {
  const eventId = asString(readPath(payload, "id")) ?? "";
  const type = asString(readPath(payload, "type")) ?? "";
  const kind = STRIPE_TYPE_TO_KIND[type] ?? "unknown";

  const object = readPath(payload, "data", "object");
  const metadata = readPath(object, "metadata");
  const orgId =
    asString(readPath(metadata, "orgId")) ??
    asString(readPath(object, "client_reference_id")) ??
    asString(readPath(object, "subscription_details", "metadata", "orgId"));
  const planKey =
    asString(readPath(metadata, "planKey")) ??
    asString(readPath(object, "items", "data", "0", "price", "lookup_key"));
  const intentId = asString(readPath(metadata, "intentId"));

  const amountMinor =
    asNumber(readPath(object, "amount_paid")) ??
    asNumber(readPath(object, "amount_total")) ??
    asNumber(readPath(object, "amount_due")) ??
    asNumber(readPath(object, "amount"));
  const currency = asString(readPath(object, "currency"));
  const subscriptionId =
    asString(readPath(object, "subscription")) ?? asString(readPath(object, "id"));
  const providerStatus = asString(readPath(object, "status"));
  const currentPeriodEndMs = toMillis(readPath(object, "current_period_end"));
  const currentPeriodStartMs = toMillis(readPath(object, "current_period_start"));

  return normalizeEvent({
    provider: "stripe",
    eventId,
    kind,
    occurredAtMs: toMillis(readPath(payload, "created")) ?? nowMs,
    ...(orgId === undefined ? {} : { orgId }),
    ...(intentId === undefined ? {} : { intentId }),
    ...(kind.startsWith("subscription_") && subscriptionId !== undefined
      ? { subscriptionId }
      : {}),
    ...(planKey === undefined ? {} : { planKey }),
    ...(amountMinor === undefined ? {} : { amountMinor }),
    ...(currency === undefined ? {} : { currency }),
    ...(providerStatus === undefined ? {} : { providerStatus }),
    ...(currentPeriodEndMs === undefined ? {} : { currentPeriodEndMs }),
    ...(currentPeriodStartMs === undefined ? {} : { currentPeriodStartMs }),
    raw: {
      id: eventId,
      type,
      livemode: readPath(payload, "livemode") === true,
      objectId: asString(readPath(object, "id")) ?? null,
    },
  });
}

export interface StripeFetchOptions {
  readonly secretKey: string;
  readonly path: string;
  readonly method?: "GET" | "POST";
  readonly form?: Readonly<Record<string, string>>;
  /** Required for any non-idempotent call (Stripe rejects nothing, we do). */
  readonly idempotencyKey?: string;
  readonly nowMs?: number;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface StripeFetchResult {
  readonly status: number;
  readonly body: unknown;
}

function stripeError(status: number, body: unknown): AurelithError {
  const providerCode = asString(readPath(body, "error", "code"));
  const providerMessage = asString(readPath(body, "error", "message"));
  if (status === 401 || status === 403) {
    return new AurelithError("INTEGRATION_AUTH_FAILED", undefined, {
      reason: "stripe_auth_failed",
      diagnostics: { status, providerCode: providerCode ?? "unknown" },
    });
  }
  if (status === 429 || status >= 500) {
    return new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
      reason: "stripe_unavailable",
      diagnostics: { status, providerCode: providerCode ?? "unknown" },
    });
  }
  return new AurelithError("PAYMENT_REJECTED", undefined, {
    reason: "stripe_request_rejected",
    diagnostics: {
      status,
      providerCode: providerCode ?? "unknown",
      // Provider text is diagnostic, not user-facing.
      providerMessage: (providerMessage ?? "").slice(0, 120),
    },
  });
}

/**
 * Single network chokepoint: timeout, bounded retry on 5xx/timeout, typed errors.
 * Never called without a secret key (checked by the adapter before this runs).
 */
export async function stripeFetch(options: StripeFetchOptions): Promise<StripeFetchResult> {
  const method = options.method ?? "POST";
  const timeoutMs = options.timeoutMs ?? STRIPE_TIMEOUT_MS;
  const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? STRIPE_MAX_ATTEMPTS, 3));
  const fetchImpl = options.fetchImpl ?? fetch;

  if (method === "POST" && (options.idempotencyKey === undefined || options.idempotencyKey === "")) {
    throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "missing_idempotency_key" });
  }

  const body =
    options.form === undefined
      ? undefined
      : new URLSearchParams(Object.entries(options.form)).toString();

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${STRIPE_API_BASE}${options.path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.secretKey}`,
          ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
          ...(options.idempotencyKey === undefined
            ? {}
            : { "idempotency-key": options.idempotencyKey }),
        },
        ...(body === undefined ? {} : { body }),
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Non-JSON error page: keep the text for diagnostics only.
      }
      if (response.ok) return { status: response.status, body: parsed };
      if (response.status >= 500 && attempt < maxAttempts) {
        lastError = stripeError(response.status, parsed);
        continue;
      }
      throw stripeError(response.status, parsed);
    } catch (error) {
      if (error instanceof AurelithError) {
        if (error.code === "INTEGRATION_UNAVAILABLE" && attempt < maxAttempts) {
          lastError = error;
          continue;
        }
        throw error;
      }
      // Abort/timeout or transport failure: retryable.
      lastError = new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
        reason: "stripe_transport_error",
      }, error);
      if (attempt >= maxAttempts) throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "stripe_unavailable" });
}

export interface StripeAdapterOptions {
  readonly secretKey?: string;
  readonly webhookSecret: string;
  readonly toleranceSeconds?: number;
  readonly fetchImpl?: typeof fetch;
}

export class StripeAdapter implements FiatProviderAdapter {
  readonly id = "stripe";
  readonly #secretKey: string | undefined;
  readonly #webhookSecret: string;
  readonly #toleranceSeconds: number;
  readonly #fetchImpl: typeof fetch | undefined;

  constructor(options: StripeAdapterOptions) {
    this.#secretKey = options.secretKey;
    this.#webhookSecret = options.webhookSecret;
    this.#toleranceSeconds = options.toleranceSeconds ?? STRIPE_TOLERANCE_SECONDS;
    this.#fetchImpl = options.fetchImpl;
  }

  /** True when API calls are possible (webhook verification does not need it). */
  get apiConfigured(): boolean {
    return this.#secretKey !== undefined && this.#secretKey !== "";
  }

  verifySignature(
    rawBody: Buffer,
    headers: FiatWebhookHeaders,
    nowMs: number,
  ): SignatureVerdict {
    const verdict = verifyStripeSignature({
      rawBody,
      header: headers.get("stripe-signature"),
      secret: this.#webhookSecret,
      nowMs,
      toleranceSeconds: this.#toleranceSeconds,
    });
    return verdict.valid
      ? { valid: true }
      : { valid: false, reason: verdict.reason ?? "signature_invalid" };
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
    return normalizeStripeEvent(payload, nowMs);
  }

  #requireApi(): string {
    if (this.#secretKey === undefined || this.#secretKey === "") {
      throw new ConfigurationError(
        "AURELITH_STRIPE_SECRET_KEY",
        "required for Stripe API calls (checkout, customer, refund)",
      );
    }
    return this.#secretKey;
  }

  async createCustomer(params: {
    readonly email: string;
    readonly orgId: string;
    readonly name?: string;
    readonly idempotencyKey: string;
  }): Promise<{ readonly customerId: string }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({
      secretKey,
      path: "/customers",
      form: {
        email: params.email,
        ...(params.name === undefined ? {} : { name: params.name }),
        "metadata[orgId]": params.orgId,
      },
      idempotencyKey: params.idempotencyKey,
      ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }),
    });
    const customerId = asString(readPath(result.body, "id"));
    if (customerId === undefined) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
        reason: "stripe_customer_id_missing",
      });
    }
    return { customerId };
  }

  async createCheckoutSession(params: {
    readonly customerId: string;
    readonly priceId: string;
    readonly quantity: number;
    readonly successUrl: string;
    readonly cancelUrl: string;
    readonly orgId: string;
    readonly planKey: string;
    readonly idempotencyKey: string;
  }): Promise<{ readonly sessionId: string; readonly url: string }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({
      secretKey,
      path: "/checkout/sessions",
      form: {
        mode: "subscription",
        customer: params.customerId,
        "line_items[0][price]": params.priceId,
        "line_items[0][quantity]": String(params.quantity),
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        "metadata[orgId]": params.orgId,
        "metadata[planKey]": params.planKey,
        "subscription_data[metadata][orgId]": params.orgId,
        "subscription_data[metadata][planKey]": params.planKey,
      },
      idempotencyKey: params.idempotencyKey,
      ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }),
    });
    const sessionId = asString(readPath(result.body, "id"));
    const url = asString(readPath(result.body, "url"));
    if (sessionId === undefined || url === undefined) {
      // Never fabricate a session: a partial response is a failure.
      throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
        reason: "stripe_checkout_response_incomplete",
      });
    }
    return { sessionId, url };
  }

  async createPortalSession(params: {
    readonly customerId: string;
    readonly returnUrl: string;
    readonly idempotencyKey: string;
  }): Promise<{ readonly url: string }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({
      secretKey,
      path: "/billing_portal/sessions",
      form: { customer: params.customerId, return_url: params.returnUrl },
      idempotencyKey: params.idempotencyKey,
      ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }),
    });
    const url = asString(readPath(result.body, "url"));
    if (url === undefined) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "stripe_portal_response_incomplete" });
    }
    return { url };
  }

  /** Reads the provider's view of a subscription (renewal reconciliation). */
  async fetchSubscription(subscriptionId: string): Promise<{
    readonly status: string;
    readonly currentPeriodStartMs?: number;
    readonly currentPeriodEndMs?: number;
    readonly planKey?: string;
    readonly customerId?: string;
  }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({
      secretKey,
      path: `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      method: "GET",
      ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }),
    });
    const status = asString(readPath(result.body, "status"));
    if (status === undefined) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
        reason: "stripe_subscription_response_incomplete",
      });
    }
    const start = toMillis(readPath(result.body, "current_period_start"));
    const end = toMillis(readPath(result.body, "current_period_end"));
    const planKey =
      asString(readPath(result.body, "metadata", "planKey")) ??
      asString(readPath(result.body, "items", "data", "0", "price", "lookup_key"));
    const customerId = asString(readPath(result.body, "customer"));
    return {
      status,
      ...(start === undefined ? {} : { currentPeriodStartMs: start }),
      ...(end === undefined ? {} : { currentPeriodEndMs: end }),
      ...(planKey === undefined ? {} : { planKey }),
      ...(customerId === undefined ? {} : { customerId }),
    };
  }

  async fetchCharge(chargeId: string): Promise<{ readonly orgId?: string; readonly amountMinor: number; readonly refundedMinor: number; readonly currency: string }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({ secretKey, path: `/charges/${encodeURIComponent(chargeId)}`, method: "GET", ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }) });
    const amount = asNumber(readPath(result.body, "amount"));
    const currency = asString(readPath(result.body, "currency"));
    if (amount === undefined || currency === undefined) throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "stripe_charge_response_incomplete" });
    return { ...(asString(readPath(result.body, "metadata", "orgId")) === undefined ? {} : { orgId: asString(readPath(result.body, "metadata", "orgId")) as string }), amountMinor: amount, refundedMinor: asNumber(readPath(result.body, "amount_refunded")) ?? 0, currency };
  }

  async refund(params: {
    readonly chargeId: string;
    readonly amountMinor: number;
    readonly reason?: "duplicate" | "fraudulent" | "requested_by_customer";
    readonly idempotencyKey: string;
  }): Promise<{ readonly refundId: string; readonly status: string }> {
    const secretKey = this.#requireApi();
    const result = await stripeFetch({
      secretKey,
      path: "/refunds",
      form: {
        charge: params.chargeId,
        amount: String(params.amountMinor),
        ...(params.reason === undefined ? {} : { reason: params.reason }),
      },
      idempotencyKey: params.idempotencyKey,
      ...(this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl }),
    });
    const refundId = asString(readPath(result.body, "id"));
    const status = asString(readPath(result.body, "status"));
    if (refundId === undefined || status === undefined) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
        reason: "stripe_refund_response_incomplete",
      });
    }
    return { refundId, status };
  }
}
