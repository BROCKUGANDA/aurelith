/**
 * Commerce lifecycle + notifications against the emulators.
 *
 * Drives the real HTTPS webhook handler (signature → dedupe → dispatch), the
 * subscription reconciler and the plan-change callable. Storage is not used here;
 * the suite still runs under `emulators:exec --only firestore,storage`.
 */

import { EventEmitter } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import type { Request } from "firebase-functions/v2/https";
import type { Response } from "express";
import { getDb } from "../../src/lib/firebase";
import { setConfigForTests } from "../../src/config";
import { computeStripeSignature } from "../../src/payments/fiat/stripe";
import { fiatWebhook, fiatEventLogId } from "../../src/payments/fiat/webhook";
import { changeSubscription } from "../../src/billing/change-plan";
import { reconcileSubscription } from "../../src/billing/renewals";
import { applyInvoicePaid, readSubscription } from "../../src/billing/lifecycle";
import { GRACE_PERIOD_DAYS } from "../../src/billing/subscription-state";

const SECRET = "whsec_lifecycle_suite_0000000000000000";
const ORG = "org-life";
const OWNER = "owner-life";
const MEMBER = "member-life";
const DAY = 24 * 60 * 60 * 1000;

const db = () => getDb();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

interface WebhookResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

function signedHeader(body: string, timestampSeconds = Math.floor(Date.now() / 1000)): string {
  return `t=${timestampSeconds},v1=${computeStripeSignature(SECRET, timestampSeconds, body)}`;
}

async function postWebhook(
  body: Record<string, unknown>,
  options: { readonly signature?: string; readonly rawBody?: string } = {},
): Promise<WebhookResult> {
  const raw = options.rawBody ?? JSON.stringify(body);
  const signature = options.signature ?? signedHeader(raw);
  let status = 0;
  let payload: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  // firebase-functions' HTTPS wrapper instruments the response (listeners,
  // headers), so the fake must behave like a ServerResponse.
  const emitter = new EventEmitter();
  const response = Object.assign(emitter, {
    statusCode: 200,
    headersSent: false,
    finished: false,
    status(code: number) {
      status = code;
      response.statusCode = code;
      return response;
    },
    set(key: string, value: unknown) {
      headers[key] = String(value);
      return response;
    },
    setHeader(key: string, value: unknown) {
      headers[key] = String(value);
      return response;
    },
    getHeader(key: string) {
      return headers[key];
    },
    removeHeader(key: string) {
      delete headers[key];
    },
    json(value: Record<string, unknown>) {
      payload = value;
      response.finished = true;
      response.emit("finish");
      return response;
    },
    send(value?: unknown) {
      if (value !== undefined) payload = { body: value };
      response.finished = true;
      response.emit("finish");
      return response;
    },
    end() {
      response.finished = true;
      response.emit("finish");
      return response;
    },
    write() {
      return true;
    },
    type() {
      return response;
    },
  });
  const request = {
    method: "POST",
    rawBody: Buffer.from(raw, "utf8"),
    ip: "127.0.0.1",
    get(name: string) {
      return name.toLowerCase() === "stripe-signature" ? signature : undefined;
    },
  };
  await fiatWebhook(request as unknown as Request, response as unknown as Response);
  return { status, body: payload };
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "subscriptions",
    "invoices",
    "entitlements",
    "notifications",
    "payment_transactions",
    "payment_intents",
    "audit_events",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Lifecycle Org",
    slug: "lifecycle",
    status: "active",
    ownerUid: OWNER,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [
    [OWNER, ["org.owner"]],
    [MEMBER, ["org.member"]],
  ] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db().collection("users").doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      status: "active",
      notificationPrefs: {},
      createdAt: now,
      updatedAt: now,
    });
  }
  // A paid entitlement that suspension must revoke, plus storage which it must keep.
  for (const key of ["intelligence.cloud", "agents.execute", "knowledge.storage"]) {
    await db().collection("entitlements").doc(`ent-${key}`).set({
      entitlementId: `ent-${key}`,
      key,
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  setConfigForTests({
    projectId: "demo-aurelith",
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [],
    solanaChains: [],
    allowedOrigins: [],
    fiat: { provider: "hmac", webhookSecret: SECRET },
  });
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  await wipe();
});

async function forcePeriodEnd(
  orgId: string,
  periodEndMs: number,
  dunning?: { startedAtMs: number },
): Promise<void> {
  await db()
    .collection("subscriptions")
    .doc(orgId)
    .update({
      currentPeriodEnd: new Date(periodEndMs),
      currentPeriodEndMs: periodEndMs,
      ...(dunning === undefined
        ? {}
        : {
            dunning: {
              failureCount: 1,
              step: 0,
              startedAt: new Date(dunning.startedAtMs),
              nextAttemptAtMs: null,
            },
          }),
    });
}

function invoicePaidBody(eventId: string, opts: { periodEndMs?: number } = {}): Record<string, unknown> {
  const now = Date.now();
  return {
    id: eventId,
    type: "invoice.paid",
    data: {
      orgId: ORG,
      planKey: "pro",
      intentId: undefined,
      amountMinor: 9_900,
      currency: "usd",
      occurredAtMs: now,
      currentPeriodEndMs: opts.periodEndMs ?? now + 30 * DAY,
    },
  };
}

/** Minimal payment-intent document as `createPaymentIntent` would store it. */
async function seedSettledIntent(
  intentId: string,
  opts: { planId?: string; amountMinor?: number; currency?: string; status?: string; orgId?: string } = {},
): Promise<void> {
  const now = new Date();
  await db().collection("payment_intents").doc(intentId).set({
    intentId,
    orgId: opts.orgId ?? ORG,
    planId: opts.planId ?? "pro",
    purpose: "plan_change",
    amountMinor: opts.amountMinor ?? 9_900,
    currency: opts.currency ?? "USD",
    chain: "fiat",
    asset: "USD",
    status: opts.status ?? "SETTLED",
    createdBy: OWNER,
    createdAt: now,
    expiresAt: new Date(Date.now() + DAY),
    expiresAtMs: Date.now() + DAY,
    subscriptionPeriodDays: 30,
    updatedAt: now,
  });
}

describe("webhook dispatch", () => {
  it("extends the subscription, writes an invoice and notifies on invoice.paid", async () => {
    const before = Date.now();
    const result = await postWebhook(invoicePaidBody("evt_paid_1"));
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ received: true, duplicate: false, kind: "invoice_paid" });

    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("status")).toBe("active");
    expect(sub.get("planKey")).toBe("pro");
    expect(sub.get("currentPeriodEndMs")).toBeGreaterThan(before);

    const invoices = await db().collection("invoices").where("orgId", "==", ORG).get();
    expect(invoices.size).toBe(1);
    expect(invoices.docs[0]?.get("status")).toBe("paid");

    const entitlements = await db().collection("entitlements").where("orgId", "==", ORG).get();
    const keys = entitlements.docs.map((doc) => doc.get("key"));
    expect(keys).toContain("intelligence.cloud");

    const notifications = await db().collection("notifications").where("orgId", "==", ORG).get();
    expect(notifications.size).toBeGreaterThan(0);
    expect(notifications.docs.map((doc) => doc.get("kind"))).toContain("payment_succeeded");
  });

  it("de-duplicates a replayed delivery without reprocessing", async () => {
    const body = invoicePaidBody("evt_paid_dup");
    const first = await postWebhook(body);
    const second = await postWebhook(body);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ duplicate: true });

    const invoices = await db().collection("invoices").where("orgId", "==", ORG).get();
    expect(invoices.size).toBe(1);
    const notifications = await db().collection("notifications").where("orgId", "==", ORG).get();
    expect(notifications.size).toBe(1); // one per recipient, not per delivery
  });

  it("reprocesses a RECEIVED claim whose 5-minute lease expired", async () => {
    const eventId = "evt_stale_claim";
    const logId = fiatEventLogId("hmac", eventId);
    const now = new Date();
    await db().collection("payment_transactions").doc(logId).set({
      transactionId: logId,
      kind: "fiat_webhook_event",
      provider: "hmac",
      providerEventId: eventId,
      eventKind: "invoice_paid",
      status: "RECEIVED",
      orgId: ORG,
      attempts: 1,
      // Crashed ten minutes ago: past the lease.
      claimedAtMs: Date.now() - 10 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });

    const result = await postWebhook(invoicePaidBody(eventId));
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ duplicate: false });

    const log = await db().collection("payment_transactions").doc(logId).get();
    expect(log.get("status")).toBe("PROCESSED");
    expect(log.get("attempts")).toBe(2);
    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("planKey")).toBe("pro");
  });

  it("treats a fresh RECEIVED claim as a duplicate", async () => {
    const eventId = "evt_fresh_claim";
    const logId = fiatEventLogId("hmac", eventId);
    const now = new Date();
    await db().collection("payment_transactions").doc(logId).set({
      transactionId: logId,
      kind: "fiat_webhook_event",
      provider: "hmac",
      providerEventId: eventId,
      eventKind: "invoice_paid",
      status: "RECEIVED",
      orgId: ORG,
      attempts: 1,
      claimedAtMs: Date.now() - 1_000,
      createdAt: now,
      updatedAt: now,
    });

    const result = await postWebhook(invoicePaidBody(eventId));
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ duplicate: true });

    const log = await db().collection("payment_transactions").doc(logId).get();
    expect(log.get("status")).toBe("RECEIVED");
    expect(log.get("attempts")).toBe(1);
    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.exists).toBe(false);
  });

  it("extends the period and grants once for a repeated provider event id", async () => {
    const base = {
      orgId: ORG,
      planKey: "pro",
      amountMinor: 9_900,
      currency: "usd",
      providerEventId: "evt_repeat_apply",
      nowMs: Date.now(),
      correlationId: "corr-repeat",
    };
    const first = await applyInvoicePaid(base);
    const proEntitlement = await db()
      .collection("entitlements")
      .where("orgId", "==", ORG)
      .where("planId", "==", "pro")
      .get();
    const firstExpiry = proEntitlement.docs[0]?.get("expiresAtMs");

    const second = await applyInvoicePaid(base);
    expect(second.periodEndMs).toBe(first.periodEndMs);

    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("currentPeriodEndMs")).toBe(first.periodEndMs);
    expect(sub.get("lastInvoiceEventId")).toBe("evt_repeat_apply");
    expect(sub.get("lastGrantEventId")).toBe("evt_repeat_apply");

    const after = await db()
      .collection("entitlements")
      .where("orgId", "==", ORG)
      .where("planId", "==", "pro")
      .get();
    expect(after.size).toBe(proEntitlement.size);
    expect(after.docs[0]?.get("expiresAtMs")).toBe(firstExpiry);
    const invoices = await db().collection("invoices").where("orgId", "==", ORG).get();
    expect(invoices.size).toBe(1);
  });

  it("rejects a tampered body with 401 and processes nothing", async () => {
    const body = invoicePaidBody("evt_tamper");
    const raw = JSON.stringify(body);
    const tampered = raw.replace("pro", "enterprise");
    // Signature covers the original; the wire body is different.
    const result = await postWebhook(body, {
      rawBody: tampered,
      signature: signedHeader(raw),
    });
    expect(result.status).toBe(401);
    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.exists).toBe(false);
  });

  it("acknowledges an unknown event type instead of failing", async () => {
    const result = await postWebhook({
      id: "evt_unknown",
      type: "customer.discount.created",
      data: { orgId: ORG },
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ kind: "unknown", status: "IGNORED" });
    const log = await db()
      .collection("payment_transactions")
      .where("providerEventId", "==", "evt_unknown")
      .get();
    expect(log.size).toBe(1);
    expect(log.docs[0]?.get("status")).toBe("IGNORED");
  });

  it("moves to past_due with dunning on invoice.payment_failed", async () => {
    await postWebhook(invoicePaidBody("evt_paid_seed"));
    const failed = await postWebhook({
      id: "evt_failed_1",
      type: "invoice.payment_failed",
      data: { orgId: ORG, amountMinor: 9_900, currency: "usd", occurredAtMs: Date.now() },
    });
    expect(failed.status).toBe(200);

    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("status")).toBe("past_due");
    const dunning = sub.get("dunning") as Record<string, unknown>;
    expect(dunning["failureCount"]).toBe(1);
    expect(dunning["step"]).toBe(0);
    expect(dunning["nextAttemptAtMs"]).toBeGreaterThan(Date.now());

    const notifications = await db().collection("notifications").where("kind", "==", "payment_failed").get();
    expect(notifications.size).toBeGreaterThan(0);
  });
});

describe("grace and suspension", () => {
  it("suspends after the grace window and revokes paid keys, keeping storage", async () => {
    await postWebhook(invoicePaidBody("evt_paid_seed2"));
    await postWebhook({
      id: "evt_failed_2",
      type: "invoice.payment_failed",
      data: { orgId: ORG, amountMinor: 9_900, currency: "usd", occurredAtMs: Date.now() },
    });

    const past = Date.now() - (GRACE_PERIOD_DAYS + 2) * DAY;
    await forcePeriodEnd(ORG, past, { startedAtMs: past });
    const snap = await db().collection("subscriptions").doc(ORG).get();
    const view = readSubscription(ORG, snap.data() ?? {});
    const outcome = await reconcileSubscription(view, Date.now(), "corr-grace", {});
    expect(outcome).toBe("suspended");

    const after = await db().collection("subscriptions").doc(ORG).get();
    expect(after.get("status")).toBe("suspended");

    const entitlements = await db().collection("entitlements").where("orgId", "==", ORG).get();
    const byKey = new Map(entitlements.docs.map((doc) => [doc.get("key") as string, doc.get("status")]));
    expect(byKey.get("intelligence.cloud")).toBe("revoked");
    expect(byKey.get("agents.execute")).toBe("revoked");
    // Storage stays readable so the customer can retrieve their own knowledge.
    expect(byKey.get("knowledge.storage")).toBe("active");

    const suspendedNotification = await db()
      .collection("notifications")
      .where("kind", "==", "subscription_suspended")
      .get();
    expect(suspendedNotification.size).toBeGreaterThan(0);
  });

  it("does not suspend inside the grace window", async () => {
    await postWebhook(invoicePaidBody("evt_paid_seed3"));
    await postWebhook({
      id: "evt_failed_3",
      type: "invoice.payment_failed",
      data: { orgId: ORG, amountMinor: 9_900, currency: "usd", occurredAtMs: Date.now() },
    });
    const twoDaysAgo = Date.now() - 2 * DAY;
    await forcePeriodEnd(ORG, twoDaysAgo, { startedAtMs: twoDaysAgo });
    const snap = await db().collection("subscriptions").doc(ORG).get();
    const view = readSubscription(ORG, snap.data() ?? {});
    const outcome = await reconcileSubscription(view, Date.now(), "corr-grace2", {});
    expect(outcome).toBe("none");
    const after = await db().collection("subscriptions").doc(ORG).get();
    expect(after.get("status")).toBe("past_due");
  });

  it("does not invent a renewal when the provider is unreachable", async () => {
    await postWebhook(invoicePaidBody("evt_paid_seed4"));
    const past = Date.now() - DAY;
    await forcePeriodEnd(ORG, past);
    await db().collection("subscriptions").doc(ORG).update({ status: "active" });
    const snap = await db().collection("subscriptions").doc(ORG).get();
    const view = readSubscription(ORG, snap.data() ?? {});
    const outcome = await reconcileSubscription(view, Date.now(), "corr-unreachable", {});
    expect(outcome).toBe("past_due");
    const after = await snap.ref.get();
    expect(after.get("status")).toBe("past_due");
  });

  it("renews when the provider reports a longer paid period", async () => {
    await postWebhook(invoicePaidBody("evt_paid_seed5"));
    const now = Date.now();
    await forcePeriodEnd(ORG, now - DAY);
    // The probe path requires a provider reference (created only by checkout).
    await db().collection("subscriptions").doc(ORG).update({ providerRef: "sub_test" });
    const snap = await db().collection("subscriptions").doc(ORG).get();
    const view = readSubscription(ORG, snap.data() ?? {});
    const outcome = await reconcileSubscription(view, now, "corr-renew", {
      probeSubscription: async () => ({
        status: "active",
        currentPeriodEndMs: now + 30 * DAY,
        planKey: "pro",
      }),
    });
    expect(outcome).toBe("renewed");
    const after = await snap.ref.get();
    expect(after.get("status")).toBe("active");
  });
});

describe("changeSubscription", () => {
  async function seedSubscription(planKey: string): Promise<void> {
    const now = Date.now();
    await db().collection("subscriptions").doc(ORG).set({
      subscriptionId: ORG,
      orgId: ORG,
      planKey,
      status: "active",
      quantity: 1,
      provider: "stripe",
      providerRef: "sub_test",
      currentPeriodStart: new Date(now),
      currentPeriodEnd: new Date(now + 30 * DAY),
      currentPeriodStartMs: now,
      currentPeriodEndMs: now + 30 * DAY,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  }

  it("upgrades immediately with settled payment evidence and records integer proration", async () => {
    await seedSubscription("starter");
    await seedSettledIntent("intent_upgrade_1");
    const result = z
      .object({
        planKey: z.string(),
        immediate: z.boolean(),
        prorationMinor: z.number().int(),
        entitlementsRevoked: z.number(),
      })
      .parse(
        await changeSubscription.run(
          call(
            {
              orgId: ORG,
              planId: "pro",
              immediate: true,
              paymentEvidence: { intentId: "intent_upgrade_1" },
            },
            OWNER,
          ),
        ),
      );

    expect(result.planKey).toBe("pro");
    expect(result.immediate).toBe(true);
    expect(result.prorationMinor).toBeGreaterThan(0);
    expect(Number.isInteger(result.prorationMinor)).toBe(true);

    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("planKey")).toBe("pro");
    const proration = sub.get("proration") as Record<string, unknown>;
    expect(proration["prorationMinor"]).toBe(result.prorationMinor);
    expect(proration["fromPlanKey"]).toBe("starter");
    expect(proration["intentId"]).toBe("intent_upgrade_1");
  });
  it("rejects reusing settled evidence after another plan transition", async () => {
    await seedSubscription("starter");
    await seedSettledIntent("intent_reuse");
    const request = call(
      { orgId: ORG, planId: "pro", immediate: true, paymentEvidence: { intentId: "intent_reuse" } },
      OWNER,
    );
    await changeSubscription.run(request);
    await db().collection("subscriptions").doc(ORG).update({ planKey: "starter" });
    let caught: unknown;
    try {
      await changeSubscription.run(request);
    } catch (error) {
      caught = error;
    }
    expect((caught as { details?: { code?: string } }).details?.code).toBe("PAYMENT_VERIFICATION_FAILED");
  });

  it("refuses an upgrade without payment evidence", async () => {
    await seedSubscription("starter");
    const before = (await db().collection("entitlements").where("orgId", "==", ORG).get()).size;
    let caught: unknown;
    try {
      await changeSubscription.run(call({ orgId: ORG, planId: "pro", immediate: true }, OWNER));
    } catch (error) {
      caught = error;
    }
    const details = (caught as { details?: { code?: string } }).details;
    expect(details?.code).toBe("PAYMENT_VERIFICATION_FAILED");
    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("planKey")).toBe("starter");
    expect((await db().collection("entitlements").where("orgId", "==", ORG).get()).size).toBe(before);
  });

  it("refuses a settled intent that does not cover the proration", async () => {
    await seedSubscription("starter");
    await seedSettledIntent("intent_underpaid", { amountMinor: 1 });
    let caught: unknown;
    try {
      await changeSubscription.run(
        call(
          { orgId: ORG, planId: "pro", immediate: true, paymentEvidence: { intentId: "intent_underpaid" } },
          OWNER,
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect((caught as { details?: { code?: string } }).details?.code).toBe("PAYMENT_VERIFICATION_FAILED");
    const sub = await db().collection("subscriptions").doc(ORG).get();
    expect(sub.get("planKey")).toBe("starter");
  });

  it("refuses an intent that is not settled or belongs to another plan/org", async () => {
    await seedSubscription("starter");
    await seedSettledIntent("intent_pending", { status: "PENDING" });
    await seedSettledIntent("intent_other_plan", { planId: "enterprise" });
    await seedSettledIntent("intent_other_org", { orgId: "org-other" });
    for (const intentId of ["intent_pending", "intent_other_plan", "intent_other_org"]) {
      let caught: unknown;
      try {
        await changeSubscription.run(
          call({ orgId: ORG, planId: "pro", immediate: true, paymentEvidence: { intentId } }, OWNER),
        );
      } catch (error) {
        caught = error;
      }
      expect((caught as { details?: { code?: string } }).details?.code, intentId).toBe(
        "PAYMENT_VERIFICATION_FAILED",
      );
    }
  });

  it("revokes the superseded plan's entitlement documents on upgrade", async () => {
    await seedSubscription("starter");
    await seedSettledIntent("intent_upgrade_revoke");
    await db().collection("entitlements").doc("ent-starter-cloud").set({
      entitlementId: "ent-starter-cloud",
      key: "intelligence.cloud",
      scope: "org",
      orgId: ORG,
      status: "active",
      planId: "starter",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await changeSubscription.run(
      call(
        { orgId: ORG, planId: "pro", immediate: true, paymentEvidence: { intentId: "intent_upgrade_revoke" } },
        OWNER,
      ),
    );

    const old = await db().collection("entitlements").doc("ent-starter-cloud").get();
    expect(old.get("status")).toBe("revoked");
    const activePlanDocs = (await db().collection("entitlements").where("orgId", "==", ORG).get()).docs
      .filter((doc) => doc.get("planId") !== undefined && doc.get("status") === "active")
      .map((doc) => doc.get("planId"));
    expect(activePlanDocs.length).toBeGreaterThan(0);
    expect(activePlanDocs.every((planId) => planId === "pro")).toBe(true);
  });

  it("schedules a downgrade for period end even when immediate is requested", async () => {
    await seedSubscription("pro");
    const result = z
      .object({ immediate: z.boolean(), planKey: z.string(), pendingPlanKey: z.string().optional() })
      .parse(await changeSubscription.run(call({ orgId: ORG, planId: "starter", immediate: true }, OWNER)));

    expect(result.immediate).toBe(false);
    expect(result.planKey).toBe("pro");
    expect(result.pendingPlanKey).toBe("starter");

    const sub = await db().collection("subscriptions").doc(ORG).get();
    const pending = sub.get("pendingChange") as Record<string, unknown>;
    expect(pending["planKey"]).toBe("starter");
    expect((sub.get("currentPeriodEndMs") as number)).toBeGreaterThan(Date.now());
  });

  it("refuses non-owners", async () => {
    await seedSubscription("starter");
    let caught: unknown;
    try {
      await changeSubscription.run(call({ orgId: ORG, planId: "pro", immediate: true }, MEMBER));
    } catch (error) {
      caught = error;
    }
    const details = (caught as { details?: { code?: string } }).details;
    expect(details?.code).toBe("AUTH_DENIED");
  });
});
