import { describe, expect, it } from "vitest";
import { createFiatAdapter, HmacFiatAdapter, isRegisteredFiatProvider } from "../../src/payments/fiat/adapters";
import {
  computeStripeSignature,
  normalizeStripeEvent,
  stripeFetch,
  StripeAdapter,
  STRIPE_TOLERANCE_SECONDS,
  verifyStripeSignature,
} from "../../src/payments/fiat/stripe";

const SECRET = "whsec_test_5f3a9c1d2b7e4a6f8c0d1e2f3a4b5c6d";
const NOW = 1_800_000_000_000;

function headers(signature?: string) {
  const map = new Map<string, string>();
  if (signature !== undefined) map.set("stripe-signature", signature);
  return { get: (name: string) => map.get(name.toLowerCase()) };
}

function signed(body: string, timestampSeconds: number, secret = SECRET): string {
  return `t=${timestampSeconds},v1=${computeStripeSignature(secret, timestampSeconds, body)}`;
}

const BODY = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
const BODY_BUFFER = Buffer.from(BODY, "utf8");
const NOW_SECONDS = Math.floor(NOW / 1000);

describe("Stripe signature verification", () => {
  it("accepts a correctly signed body", () => {
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header: signed(BODY, NOW_SECONDS),
        secret: SECRET,
        nowMs: NOW,
      }),
    ).toMatchObject({ valid: true });
  });

  it("rejects a tampered body", () => {
    const tampered = Buffer.from(BODY.replace("evt_1", "evt_2"), "utf8");
    expect(
      verifyStripeSignature({
        rawBody: tampered,
        header: signed(BODY, NOW_SECONDS),
        secret: SECRET,
        nowMs: NOW,
      }),
    ).toMatchObject({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects the wrong secret", () => {
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header: signed(BODY, NOW_SECONDS, "whsec_other_0000000000000000000000000000"),
        secret: SECRET,
        nowMs: NOW,
      }),
    ).toMatchObject({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects an expired timestamp", () => {
    const old = NOW_SECONDS - STRIPE_TOLERANCE_SECONDS - 1;
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header: signed(BODY, old),
        secret: SECRET,
        nowMs: NOW,
      }),
    ).toMatchObject({ valid: false, reason: "signature_timestamp_too_old" });
  });

  it("rejects a future timestamp beyond tolerance", () => {
    const future = NOW_SECONDS + STRIPE_TOLERANCE_SECONDS + 30;
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header: signed(BODY, future),
        secret: SECRET,
        nowMs: NOW,
      }),
    ).toMatchObject({ valid: false, reason: "signature_timestamp_in_future" });
  });

  it("rejects a replayed signature once its window has passed", () => {
    const originalTimestamp = NOW_SECONDS - 60;
    const header = signed(BODY, originalTimestamp);
    // Fresh delivery: accepted.
    expect(
      verifyStripeSignature({ rawBody: BODY_BUFFER, header, secret: SECRET, nowMs: NOW }).valid,
    ).toBe(true);
    // Replayed an hour later: outside tolerance, refused.
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header,
        secret: SECRET,
        nowMs: NOW + 3_600_000,
      }),
    ).toMatchObject({ valid: false, reason: "signature_timestamp_too_old" });
  });

  it("accepts a valid signature among multiple v1 entries (rotation)", () => {
    const rotatedOut = computeStripeSignature("whsec_rotated_old_0000000000000000", NOW_SECONDS, BODY);
    const current = computeStripeSignature(SECRET, NOW_SECONDS, BODY);
    const header = `t=${NOW_SECONDS},v1=${rotatedOut},v1=${current}`;
    const verdict = verifyStripeSignature({
      rawBody: BODY_BUFFER,
      header,
      secret: SECRET,
      nowMs: NOW,
    });
    expect(verdict).toMatchObject({ valid: true, candidates: 2 });
  });

  it("rejects malformed headers", () => {
    for (const header of ["", "garbage", `t=abc,v1=${"a".repeat(64)}`, "t=123", `v1=${"a".repeat(64)}`]) {
      const verdict = verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header,
        secret: SECRET,
        nowMs: NOW,
      });
      expect(verdict.valid, `header=${header}`).toBe(false);
    }
    expect(
      verifyStripeSignature({ rawBody: BODY_BUFFER, header: undefined, secret: SECRET, nowMs: NOW }),
    ).toMatchObject({ valid: false, reason: "missing_signature_header" });
  });

  it("honours a custom tolerance", () => {
    const timestamp = NOW_SECONDS - 600;
    expect(
      verifyStripeSignature({
        rawBody: BODY_BUFFER,
        header: signed(BODY, timestamp),
        secret: SECRET,
        nowMs: NOW,
        toleranceSeconds: 900,
      }).valid,
    ).toBe(true);
  });
});

describe("Stripe event normalization", () => {
  const payload = {
    id: "evt_paid",
    type: "invoice.paid",
    created: NOW_SECONDS,
    data: {
      object: {
        id: "in_123",
        amount_paid: 9900,
        currency: "usd",
        subscription: "sub_123",
        metadata: { orgId: "org-a", planKey: "pro", intentId: "intent-1" },
        current_period_start: NOW_SECONDS,
        current_period_end: NOW_SECONDS + 86_400,
      },
    },
  };

  it("maps invoice.paid onto the internal union (seconds → ms)", () => {
    const event = normalizeStripeEvent(payload, NOW);
    expect(event).toMatchObject({
      provider: "stripe",
      eventId: "evt_paid",
      kind: "invoice_paid",
      orgId: "org-a",
      planKey: "pro",
      amountMinor: 9900,
      currency: "usd",
    });
    expect(event.currentPeriodEndMs).toBe((NOW_SECONDS + 86_400) * 1000);
    expect(event.occurredAtMs).toBe(NOW_SECONDS * 1000);
  });

  it("maps every documented type", () => {
    const types: Array<[string, string]> = [
      ["checkout.session.completed", "checkout_completed"],
      ["invoice.paid", "invoice_paid"],
      ["invoice.payment_failed", "invoice_payment_failed"],
      ["customer.subscription.created", "subscription_created"],
      ["customer.subscription.updated", "subscription_updated"],
      ["customer.subscription.deleted", "subscription_deleted"],
      ["charge.refunded", "charge_refunded"],
    ];
    for (const [type, kind] of types) {
      expect(normalizeStripeEvent({ ...payload, type }, NOW).kind).toBe(kind);
    }
  });

  it("records unknown types as unknown instead of failing", () => {
    const event = normalizeStripeEvent({ ...payload, type: "customer.discount.created" }, NOW);
    expect(event.kind).toBe("unknown");
    expect(event.eventId).toBe("evt_paid");
  });
});

describe("adapter registry", () => {
  it("knows the registered providers", () => {
    expect(isRegisteredFiatProvider("stripe")).toBe(true);
    expect(isRegisteredFiatProvider("hmac")).toBe(true);
    expect(isRegisteredFiatProvider("paypal")).toBe(false);
    expect(isRegisteredFiatProvider("__proto__")).toBe(false);
  });

  it("refuses to build an unknown provider and names the env var", () => {
    try {
      createFiatAdapter({ provider: "paypal", webhookSecret: SECRET });
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toMatchObject({ name: "ConfigurationError", variable: "AURELITH_FIAT_PROVIDER" });
    }
  });

  it("builds a Stripe adapter that verifies through the shared interface", () => {
    const adapter = createFiatAdapter({ provider: "stripe", webhookSecret: SECRET });
    expect(adapter.id).toBe("stripe");
    expect(adapter.apiConfigured).toBe(false); // no secret key supplied
    expect(
      adapter.verifySignature(BODY_BUFFER, headers(signed(BODY, NOW_SECONDS)), NOW).valid,
    ).toBe(true);
    expect(adapter.parseEvent(BODY_BUFFER, NOW).kind).toBe("invoice_paid");
  });

  it("reports the HMAC adapter as API-less and normalizes its events", () => {
    const adapter = new HmacFiatAdapter("hmac", SECRET);
    expect(adapter.apiConfigured).toBe(false);
    const body = JSON.stringify({
      id: "evt_h1",
      type: "payment.succeeded",
      data: { intentId: "intent-1", amountMinor: 4900, currency: "USD" },
    });
    const signature = signed(body, NOW_SECONDS);
    expect(
      adapter.verifySignature(Buffer.from(body), { get: () => signature }, NOW).valid,
    ).toBe(true);
    expect(adapter.parseEvent(Buffer.from(body), NOW)).toMatchObject({
      kind: "payment_succeeded",
      intentId: "intent-1",
      amountMinor: 4900,
    });
  });
});

describe("Stripe API wrapper", () => {
  const jsonResponse = (status: number, body: unknown): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  it("requires an idempotency key for POST", async () => {
    await expect(
      stripeFetch({ secretKey: "sk_test", path: "/customers", form: { email: "a@b.c" } }),
    ).rejects.toMatchObject({ code: "PAYMENT_REJECTED", details: { reason: "missing_idempotency_key" } });
  });

  it("retries a 5xx once and then succeeds", async () => {
    let calls = 0;
    const result = await stripeFetch({
      secretKey: "sk_test",
      path: "/customers",
      form: { email: "a@b.c" },
      idempotencyKey: "idem-1",
      fetchImpl: (async () => {
        calls += 1;
        return calls === 1 ? jsonResponse(503, { error: { code: "server_error" } }) : jsonResponse(200, { id: "cus_1" });
      }) as unknown as typeof fetch,
    });
    expect(calls).toBe(2);
    expect(result.body).toMatchObject({ id: "cus_1" });
  });

  it("maps auth failures and gives up immediately", async () => {
    await expect(
      stripeFetch({
        secretKey: "sk_test",
        path: "/refunds",
        form: { charge: "ch_1", amount: "100" },
        idempotencyKey: "idem-2",
        fetchImpl: (async () => jsonResponse(401, { error: { code: "api_key_invalid" } })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "INTEGRATION_AUTH_FAILED" });
  });

  it("aborts on timeout and reports unavailability", async () => {
    await expect(
      stripeFetch({
        secretKey: "sk_test",
        path: "/customers",
        form: { email: "a@b.c" },
        idempotencyKey: "idem-3",
        timeoutMs: 10,
        maxAttempts: 1,
        fetchImpl: ((_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
  });

  it("raises a ConfigurationError instead of calling the network without a key", async () => {
    let called = false;
    const adapter = new StripeAdapter({
      webhookSecret: SECRET,
      fetchImpl: (async () => {
        called = true;
        return jsonResponse(200, {});
      }) as unknown as typeof fetch,
    });
    await expect(
      adapter.createCheckoutSession({
        customerId: "cus_1",
        priceId: "price_1",
        quantity: 1,
        successUrl: "https://example.test/ok",
        cancelUrl: "https://example.test/no",
        orgId: "org-a",
        planKey: "pro",
        idempotencyKey: "idem-4",
      }),
    ).rejects.toMatchObject({ name: "ConfigurationError", variable: "AURELITH_STRIPE_SECRET_KEY" });
    expect(called).toBe(false);
  });

  it("never fabricates a checkout session id", async () => {
    const adapter = new StripeAdapter({
      webhookSecret: SECRET,
      secretKey: "sk_test",
      fetchImpl: (async () => jsonResponse(200, { id: "cs_1" })) as unknown as typeof fetch,
    });
    await expect(
      adapter.createCheckoutSession({
        customerId: "cus_1",
        priceId: "price_1",
        quantity: 1,
        successUrl: "https://example.test/ok",
        cancelUrl: "https://example.test/no",
        orgId: "org-a",
        planKey: "pro",
        idempotencyKey: "idem-5",
      }),
    ).rejects.toMatchObject({ details: { reason: "stripe_checkout_response_incomplete" } });
  });
});
