/**
 * Provider-neutral webhook events.
 *
 * Every fiat adapter (Stripe, the reference HMAC adapter) normalizes its native
 * payload into this union before the webhook handler sees it, so settlement and
 * subscription code never parses a provider's JSON shape.
 *
 * `unknown` is a first-class kind: unrecognised events are recorded in the event
 * log and acknowledged with 200 — a provider replaying a type we do not model is
 * not an error, and returning 500 would only make it replay forever.
 */

export const FIAT_EVENT_KINDS = [
  "checkout_completed",
  "invoice_paid",
  "invoice_payment_failed",
  "subscription_created",
  "subscription_updated",
  "subscription_deleted",
  "charge_refunded",
  "payment_succeeded",
  "payment_failed",
  "payment_refunded",
  "unknown",
] as const;

export type FiatEventKind = (typeof FIAT_EVENT_KINDS)[number];

/** Timestamps in a provider payload are frequently seconds; normalize to ms. */
export function toMillis(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Stripe uses seconds; anything below ~10^11 is seconds-scale.
    return value < 100_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && /^[0-9]{9,14}$/.test(value)) {
    const numeric = Number(value);
    return numeric < 100_000_000_000 ? numeric * 1000 : numeric;
  }
  return undefined;
}

export interface NormalizedFiatEvent {
  readonly provider: string;
  readonly eventId: string;
  readonly kind: FiatEventKind;
  readonly occurredAtMs: number;
  readonly orgId?: string;
  /** Payment intent id (crypto intents reuse the same field). */
  readonly intentId?: string;
  readonly subscriptionId?: string;
  readonly planKey?: string;
  /** Minor units (cents). */
  readonly amountMinor?: number;
  readonly currency?: string;
  /** Provider status string, when the event carries one. */
  readonly providerStatus?: string;
  readonly currentPeriodEndMs?: number;
  readonly currentPeriodStartMs?: number;
  /** Trimmed, non-sensitive payload retained in the event log. */
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface NormalizedFiatEventInput {
  readonly provider: string;
  readonly eventId: string;
  readonly kind: FiatEventKind;
  readonly occurredAtMs: number;
  readonly orgId?: string;
  readonly intentId?: string;
  readonly subscriptionId?: string;
  readonly planKey?: string;
  readonly amountMinor?: number;
  readonly currency?: string;
  readonly providerStatus?: string;
  readonly currentPeriodEndMs?: number;
  readonly currentPeriodStartMs?: number;
  readonly raw?: Readonly<Record<string, unknown>>;
}

export function normalizeEvent(input: NormalizedFiatEventInput): NormalizedFiatEvent {
  return {
    provider: input.provider,
    eventId: input.eventId,
    kind: input.kind,
    occurredAtMs: input.occurredAtMs,
    ...(input.orgId === undefined ? {} : { orgId: input.orgId }),
    ...(input.intentId === undefined ? {} : { intentId: input.intentId }),
    ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
    ...(input.planKey === undefined ? {} : { planKey: input.planKey }),
    ...(input.amountMinor === undefined ? {} : { amountMinor: input.amountMinor }),
    ...(input.currency === undefined ? {} : { currency: input.currency }),
    ...(input.providerStatus === undefined ? {} : { providerStatus: input.providerStatus }),
    ...(input.currentPeriodEndMs === undefined
      ? {}
      : { currentPeriodEndMs: input.currentPeriodEndMs }),
    ...(input.currentPeriodStartMs === undefined
      ? {}
      : { currentPeriodStartMs: input.currentPeriodStartMs }),
    raw: input.raw ?? {},
  };
}

/** Reads a nested string without trusting any level of the payload. */
export function readPath(source: unknown, ...path: readonly string[]): unknown {
  let cursor: unknown = source;
  for (const segment of path) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    if (!(segment in cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Minimal header view the webhook handler can supply. */
export interface FiatWebhookHeaders {
  get(name: string): string | undefined;
}

export type SignatureVerdict =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string };

export interface FiatProviderAdapter {
  readonly id: string;
  /** True when outbound API calls are possible. */
  readonly apiConfigured: boolean;
  verifySignature(rawBody: Buffer, headers: FiatWebhookHeaders, nowMs: number): SignatureVerdict;
  parseEvent(rawBody: Buffer, nowMs: number): NormalizedFiatEvent;
}
