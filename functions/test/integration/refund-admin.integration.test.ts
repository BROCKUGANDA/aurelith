import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import type { AurelithCallable } from "../../src/lib/callable";
import { Collections, getDb } from "../../src/lib/firebase";
import { AurelithError } from "../../src/lib/errors";
import { setConfigForTests } from "../../src/config";
import { StripeAdapter } from "../../src/payments/fiat/stripe";
import {
  approveCryptoRefund,
  approveFiatRefund,
  listRefundRequests,
  requestCryptoRefund,
} from "../../src/modules/commerce";

const ORG = "org-refund-admin";
const OWNER = "owner-refund-admin";
const PLATFORM = "platform-refund-admin";
const MEMBER = "member-refund-admin";
const PAYMENT = "payment-crypto";
const PAYER = "0x1111111111111111111111111111111111111111";
const db = () => getDb();

const pageSchema = z.object({
  requests: z.array(z.object({
    requestId: z.string(),
    kind: z.string(),
    orgId: z.string(),
    status: z.string(),
  }).passthrough()),
  nextCursor: z.string().nullable(),
});

function call(data: unknown, uid: string, platformAdmin = false): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true, ...(platformAdmin ? { platformAdmin: true } : {}) },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

async function run(fn: AurelithCallable, data: unknown, uid = PLATFORM): Promise<unknown> {
  return fn.run(call(data, uid, uid === PLATFORM));
}

async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error) || typeof error.details !== "object" || error.details === null || !("code" in error.details)) return undefined;
  return typeof error.details.code === "string" ? error.details.code : undefined;
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of ["organizations", "payment_transactions", "refund_requests", "audit_events"]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seedOwner(): Promise<void> {
  const now = new Date("2026-01-01T00:00:00.000Z");
  await db().collection("organizations").doc(ORG).set({
    name: "Refund Org", status: "active", ownerUid: OWNER, createdAt: now, updatedAt: now,
  });
  await db().collection("organizations").doc(ORG).collection("memberships").doc(OWNER).set({
    uid: OWNER, orgId: ORG, roleIds: ["org.owner"], status: "active", createdAt: now, updatedAt: now,
  });
  await db().collection("users").doc(OWNER).set({
    uid: OWNER, email: `${OWNER}@example.com`, status: "active", createdAt: now, updatedAt: now,
  });
}

async function seedCryptoPayment(patch: Record<string, unknown> = {}): Promise<void> {
  await db().collection(Collections.paymentTransactions).doc(PAYMENT).set({
    transactionId: PAYMENT,
    intentId: "intent-crypto",
    orgId: ORG,
    chain: "evm",
    status: "SETTLED",
    amountMinor: 1000,
    currency: "USD",
    refundDestination: PAYER,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...patch,
  });
}

const cryptoRefundInput = {
  orgId: ORG,
  paymentId: PAYMENT,
  destination: PAYER,
  amountMinor: 600,
  currency: "USD",
  reason: "Duplicate charge",
} as const;

async function seedRefund(id: string, patch: Record<string, unknown> = {}): Promise<void> {
  await db().collection("refund_requests").doc(id).set({
    requestId: id,
    kind: "fiat",
    orgId: ORG,
    paymentId: `payment-${id}`,
    amountMinor: 1200,
    currency: "USD",
    reason: "Duplicate charge",
    status: "requested",
    requestedBy: MEMBER,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...patch,
  });
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires Storage emulator").toBeDefined();
  setConfigForTests({
    projectId: "demo-aurelith",
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [],
    solanaChains: [],
    fiat: { provider: "stripe", stripeSecretKey: "sk_test_refund_admin", webhookSecret: "whsec_refund_admin" },
    inviteSigningSecret: "refund-admin-integration-secret",
    allowedOrigins: [],
  });
});

beforeEach(async () => {
  await wipe();
  await seedOwner();
});
afterEach(() => vi.restoreAllMocks());
afterAll(wipe);

describe("requestCryptoRefund security", () => {
  it("rejects a refund larger than the settled payment without writing a request", async () => {
    await seedCryptoPayment();
    const error = await failureOf(() => run(requestCryptoRefund, { ...cryptoRefundInput, amountMinor: 1001 }, OWNER));
    expect(errorCode(error)).toBe("PAYMENT_REJECTED");
    expect((await db().collection("refund_requests").get()).size).toBe(0);
    expect((await db().collection("audit_events").get()).size).toBe(0);
  });

  it("rejects a currency that differs from the settled payment", async () => {
    await seedCryptoPayment();
    const error = await failureOf(() => run(requestCryptoRefund, { ...cryptoRefundInput, currency: "EUR" }, OWNER));
    expect(errorCode(error)).toBe("PAYMENT_REJECTED");
    expect((await db().collection("refund_requests").get()).size).toBe(0);
  });

  it("rejects a destination other than the verified payer destination", async () => {
    await seedCryptoPayment();
    const error = await failureOf(() => run(requestCryptoRefund, {
      ...cryptoRefundInput,
      destination: "0x2222222222222222222222222222222222222222",
    }, OWNER));
    expect(errorCode(error)).toBe("PAYMENT_REJECTED");
    expect((await db().collection("refund_requests").get()).size).toBe(0);
  });

  it("fails closed when the settled payment has no verified refund destination", async () => {
    await seedCryptoPayment({ refundDestination: null });
    const error = await failureOf(() => run(requestCryptoRefund, cryptoRefundInput, OWNER));
    expect(errorCode(error)).toBe("PAYMENT_REJECTED");
    expect((await db().collection("refund_requests").get()).size).toBe(0);
  });

  it("includes prior successful refunds in the refundable amount", async () => {
    await seedCryptoPayment();
    await seedRefund("refund-crypto-prior", {
      kind: "crypto", paymentId: PAYMENT, amountMinor: 400, status: "succeeded", destination: PAYER,
    });
    const error = await failureOf(() => run(requestCryptoRefund, { ...cryptoRefundInput, amountMinor: 700 }, OWNER));
    expect(errorCode(error)).toBe("PAYMENT_REJECTED");
    expect((await db().collection("refund_requests").where("paymentId", "==", PAYMENT).get()).size).toBe(1);
  });

  it("allows only one of two concurrent requests that would exceed the payment together", async () => {
    await seedCryptoPayment();
    const results = await Promise.allSettled([
      run(requestCryptoRefund, cryptoRefundInput, OWNER),
      run(requestCryptoRefund, cryptoRefundInput, OWNER),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") expect(errorCode(rejected.reason)).toBe("PAYMENT_REJECTED");
    const stored = await db().collection("refund_requests").where("paymentId", "==", PAYMENT).get();
    expect(stored.size).toBe(1);
    expect(stored.docs[0]?.get("amountMinor")).toBe(600);
  });
});

describe("listRefundRequests", () => {
  it("rejects a non-platform-admin", async () => {
    await seedRefund("refund-a");
    const error = await failureOf(() => run(listRefundRequests, { limit: 25 }, MEMBER));
    expect(errorCode(error)).toBe("AUTH_DENIED");
  });

  it("filters by status and kind, paginates within bounds, and strips secrets", async () => {
    await seedRefund("refund-fiat-1", { apiKey: "sk_live_do_not_return", internalMetadata: { token: "secret-token" } });
    await seedRefund("refund-fiat-2");
    await seedRefund("refund-crypto-1", { kind: "crypto", destination: "treasury-address", currency: "EUR" });
    await seedRefund("refund-denied-1", { status: "denied" });

    const first = pageSchema.parse(await run(listRefundRequests, { kind: "fiat", status: "requested", limit: 1 }));
    expect(first.requests.map((row) => row.requestId)).toEqual(["refund-fiat-1"]);
    expect(first.nextCursor).toBe("refund-fiat-1");
    expect(JSON.stringify(first)).not.toContain("sk_live_do_not_return");
    expect(JSON.stringify(first)).not.toContain("secret-token");

    const second = pageSchema.parse(await run(listRefundRequests, { kind: "fiat", status: "requested", limit: 1, cursor: first.nextCursor ?? undefined }));
    expect(second.requests.map((row) => row.requestId)).toEqual(["refund-fiat-2"]);
    expect(second.nextCursor).toBeNull();

    const crypto = pageSchema.parse(await run(listRefundRequests, { kind: "crypto", status: "requested" }));
    expect(crypto.requests.map((row) => row.requestId)).toEqual(["refund-crypto-1"]);
  });

  it.each([0, 51])("rejects out-of-bounds page size %s", async (limit) => {
    const error = await failureOf(() => run(listRefundRequests, { limit }));
    expect(errorCode(error)).toBe("DOCUMENT_INVALID");
  });
});

describe("transactional refund decisions", () => {
  it("makes a repeated crypto approval idempotent and audited once", async () => {
    await seedRefund("refund-crypto", { kind: "crypto", destination: "treasury-address" });
    const first = z.object({ requestId: z.string(), status: z.string(), alreadyDecided: z.boolean() }).parse(
      await run(approveCryptoRefund, { orgId: ORG, requestId: "refund-crypto", decision: "approve" }),
    );
    const second = z.object({ requestId: z.string(), status: z.string(), alreadyDecided: z.boolean() }).parse(
      await run(approveCryptoRefund, { orgId: ORG, requestId: "refund-crypto", decision: "approve" }),
    );
    expect(first).toEqual({ requestId: "refund-crypto", status: "approved_for_treasury", alreadyDecided: false });
    expect(second).toEqual({ requestId: "refund-crypto", status: "approved_for_treasury", alreadyDecided: true });
    const audits = await db().collection("audit_events").where("targetId", "==", "refund-crypto").get();
    expect(audits.size).toBe(1);
  });

  it("allows only one of concurrent opposite crypto decisions", async () => {
    await seedRefund("refund-crypto", { kind: "crypto", destination: "treasury-address" });
    const results = await Promise.allSettled([
      run(approveCryptoRefund, { orgId: ORG, requestId: "refund-crypto", decision: "approve" }),
      run(approveCryptoRefund, { orgId: ORG, requestId: "refund-crypto", decision: "deny" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") expect(errorCode(rejected.reason)).toBe("SYNC_CONFLICT");
    const stored = await db().collection("refund_requests").doc("refund-crypto").get();
    expect(["approved_for_treasury", "denied"]).toContain(stored.get("status"));
    const audits = await db().collection("audit_events").where("targetId", "==", "refund-crypto").get();
    expect(audits.size).toBe(1);
  });

  it("calls Stripe once for concurrent fiat approvals and stores the real provider result", async () => {
    await seedRefund("refund-fiat");
    vi.spyOn(StripeAdapter.prototype, "fetchCharge").mockResolvedValue({ orgId: ORG, amountMinor: 1200, refundedMinor: 0, currency: "USD" });
    const refund = vi.spyOn(StripeAdapter.prototype, "refund").mockResolvedValue({ refundId: "re_test_1", status: "succeeded" });

    const results = await Promise.allSettled([
      run(approveFiatRefund, { orgId: ORG, requestId: "refund-fiat", decision: "approve" }),
      run(approveFiatRefund, { orgId: ORG, requestId: "refund-fiat", decision: "approve" }),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith({ chargeId: "payment-refund-fiat", amountMinor: 1200, reason: "requested_by_customer", idempotencyKey: "refund:refund-fiat" });
    const stored = await db().collection("refund_requests").doc("refund-fiat").get();
    expect(stored.get("status")).toBe("succeeded");
    expect(stored.get("providerRefundId")).toBe("re_test_1");
    expect(stored.get("decision")).toBe("approve");
  });

  it("rejects a stale fiat approval after denial without calling Stripe", async () => {
    await seedRefund("refund-fiat");
    await run(approveFiatRefund, { orgId: ORG, requestId: "refund-fiat", decision: "deny" });
    const fetchCharge = vi.spyOn(StripeAdapter.prototype, "fetchCharge");
    const error = await failureOf(() => run(approveFiatRefund, { orgId: ORG, requestId: "refund-fiat", decision: "approve" }));
    expect(errorCode(error)).toBe("SYNC_CONFLICT");
    expect(fetchCharge).not.toHaveBeenCalled();
  });

  it("does not fabricate fiat success when the provider fails", async () => {
    await seedRefund("refund-fiat");
    vi.spyOn(StripeAdapter.prototype, "fetchCharge").mockResolvedValue({ orgId: ORG, amountMinor: 1200, refundedMinor: 0, currency: "USD" });
    vi.spyOn(StripeAdapter.prototype, "refund").mockRejectedValue(new AurelithError("INTEGRATION_UNAVAILABLE"));
    const error = await failureOf(() => run(approveFiatRefund, { orgId: ORG, requestId: "refund-fiat", decision: "approve" }));
    expect(errorCode(error)).toBe("INTEGRATION_UNAVAILABLE");
    const stored = await db().collection("refund_requests").doc("refund-fiat").get();
    expect(stored.get("status")).toBe("requested");
    expect(stored.get("decision")).toBeNull();
    expect(stored.get("providerRefundId")).toBeUndefined();
  });
});
