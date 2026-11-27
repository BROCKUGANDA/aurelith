/** Commerce operations: hosted checkout, portal, refunds, receipts and reconciliation. */
import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError, ConfigurationError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { hasAnyRole, requireAnyRole, ADMIN_ROLE_KEYS } from "../lib/authz";
import { readNumber, readString, readMillis } from "../lib/values";
import { loadConfig, FUNCTIONS_REGION } from "../config";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { applyScheduledSubscriptionChangesOnce } from "../billing/lifecycle";
 import { resolvePlan } from "../billing/plans";
 import { StripeAdapter } from "../payments/fiat/stripe";
import { PAYMENT_SETTLEMENT_GRACE_MS } from "../payments/settle";

export interface TaxStatus { readonly status: "zero" | "unknown"; readonly provider: string | null; }
export interface TaxProviderAdapter {
  readonly id: string;
  calculate(input: { readonly orgId: string; readonly subtotalMinor: number; readonly currency: string }): Promise<TaxStatus>;
}
/** No configured provider means unknown, never an assertion of zero tax. */
export const unconfiguredTaxProvider: TaxProviderAdapter = { id: "unconfigured", async calculate() { return defaultTaxStatus(); } };
export function defaultTaxStatus(): TaxStatus { return { status: "unknown", provider: null }; }

export function buildReceipt(input: { invoiceId: string; number: string; orgId: string; currency: string; subtotalMinor: number; taxMinor: number | null; totalMinor: number; taxStatus: TaxStatus; paidAtMs: number | null; lines: readonly unknown[] }) {
  return {
    format: "application/json" as const,
    filename: `receipt-${input.number.replace(/[^A-Za-z0-9_-]/g, "-")}.json`,
    document: { type: "aurelith.receipt", version: 1, invoiceId: input.invoiceId, number: input.number, orgId: input.orgId, currency: input.currency, subtotalMinor: input.subtotalMinor, taxMinor: input.taxMinor, taxStatus: input.taxStatus.status, taxProvider: input.taxStatus.provider, totalMinor: input.totalMinor, paidAtMs: input.paidAtMs, lines: input.lines },
  };
}

function stripe(): StripeAdapter {
  const config = loadConfig();
  if (config.fiat?.provider !== "stripe") throw new ConfigurationError("AURELITH_FIAT_PROVIDER", "Stripe is not configured.");
  if (config.fiat.stripeSecretKey === undefined || config.fiat.webhookSecret === undefined) {
    throw new ConfigurationError("AURELITH_STRIPE_SECRET_KEY", "Stripe API and webhook credentials are required.");
  }
  return new StripeAdapter({ secretKey: config.fiat.stripeSecretKey, webhookSecret: config.fiat.webhookSecret });
}
function httpsUrl(value: string, name: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "invalid_url", diagnostics: { field: name } }); }
  if (url.protocol !== "https:" && !(url.hostname === "localhost" && process.env["AURELITH_ENV"] === "local")) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "https_required", diagnostics: { field: name } });
  return url.toString();
}
function owner(caller: Parameters<typeof hasAnyRole>[0], orgId: string) {
  if (!hasAnyRole(caller, orgId, ["org.owner"]) && !caller.platformAdmin) throw new AurelithError("AUTH_DENIED", undefined, { reason: "owner_required" });
}

export const createStripeCheckoutSession = defineCallable({ timeoutSeconds: 60, consumeAppCheckToken: true }, z.object({ orgId: documentIdSchema(), planId: z.string().min(2).max(40), successUrl: z.string().url(), cancelUrl: z.string().url() }).strict(), async ({ caller, data, nowMs, correlationId }) => {
  owner(caller, data.orgId);
  const plan = resolvePlan(data.planId);
  const priceId = process.env[`AURELITH_STRIPE_PRICE_${plan.planId.toUpperCase()}`];
  if (priceId === undefined || priceId.trim() === "") throw new ConfigurationError(`AURELITH_STRIPE_PRICE_${plan.planId.toUpperCase()}`, "A server-side recurring Stripe price is required.");
  const db = getDb();
  const org = await db.collection(Collections.organizations).doc(data.orgId).get();
  const existingCustomer = readString(org.get("stripeCustomerId"));
  const adapter = stripe();
  const customerId = existingCustomer ?? (await adapter.createCustomer({ email: readString(org.get("billingEmail")) ?? caller.email ?? "", orgId: data.orgId, name: readString(org.get("name")) ?? undefined, idempotencyKey: `customer:${data.orgId}` })).customerId;
  if (existingCustomer === undefined) await org.ref.set({ stripeCustomerId: customerId, updatedAt: new Date(nowMs) }, { merge: true });
  const session = await adapter.createCheckoutSession({ customerId, priceId, quantity: 1, successUrl: httpsUrl(data.successUrl, "successUrl"), cancelUrl: httpsUrl(data.cancelUrl, "cancelUrl"), orgId: data.orgId, planKey: plan.planId, idempotencyKey: `checkout:${data.orgId}:${plan.planId}:${caller.uid}:${Math.floor(nowMs / 60000)}` });
  await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "user" }, action: "payment.checkout_created", targetPath: `${Collections.paymentIntents}/${session.sessionId}`, targetId: session.sessionId, correlationId, metadata: { planId: plan.planId } });
  return { sessionId: session.sessionId, url: session.url, status: "pending" as const };
});

export const createStripePortalSession = defineCallable({ timeoutSeconds: 45, consumeAppCheckToken: true }, z.object({ orgId: documentIdSchema(), returnUrl: z.string().url() }).strict(), async ({ caller, data }) => {
  requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
  const org = await getDb().collection(Collections.organizations).doc(data.orgId).get();
  const customerId = readString(org.get("stripeCustomerId"));
  if (customerId === undefined) throw new AurelithError("DOCUMENT_INVALID", "No Stripe customer exists for this workspace.", { reason: "stripe_customer_missing" });
  return stripe().createPortalSession({ customerId, returnUrl: httpsUrl(data.returnUrl, "returnUrl"), idempotencyKey: `portal:${data.orgId}:${caller.uid}:${Date.now()}` });
});

const requestSchema = z.object({ orgId: documentIdSchema(), paymentId: z.string().min(1).max(128), amountMinor: z.number().int().positive(), reason: z.string().trim().min(3).max(500) }).strict();

export const REFUND_STATUSES = ["requested", "processing", "denied", "submitted", "approved_for_treasury", "pending", "succeeded", "failed", "canceled"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export type RefundKind = "fiat" | "crypto" | "unknown";
export type RefundDecision = "approve" | "deny";

export interface AdminRefundRequest {
  readonly requestId: string;
  readonly kind: RefundKind;
  readonly orgId: string | null;
  readonly paymentId: string | null;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly reason: string | null;
  readonly destination: string | null;
  readonly status: string;
  readonly requestedBy: string | null;
  readonly decidedBy: string | null;
  readonly decision: RefundDecision | null;
  readonly note: string | null;
  readonly providerRefundId: string | null;
  readonly createdAtMs: number | null;
  readonly updatedAtMs: number | null;
  readonly decidedAtMs: number | null;
}

function boundedText(value: unknown, maxLength: number): string | null {
  const text = readString(value);
  return text === undefined ? null : text.slice(0, maxLength);
}

/** Explicit allowlist: provider credentials and arbitrary stored metadata never cross this boundary. */
export function sanitizeRefundRequest(requestId: string, data: Record<string, unknown>): AdminRefundRequest {
  const rawKind = readString(data["kind"]);
  const rawDecision = readString(data["decision"]);
  return {
    requestId,
    kind: rawKind === "fiat" || rawKind === "crypto" ? rawKind : "unknown",
    orgId: boundedText(data["orgId"], 128),
    paymentId: boundedText(data["paymentId"], 128),
    amountMinor: readNumber(data["amountMinor"]) ?? null,
    currency: boundedText(data["currency"], 8),
    reason: boundedText(data["reason"], 500),
    destination: boundedText(data["destination"], 128),
    status: boundedText(data["status"], 64) ?? "unknown",
    requestedBy: boundedText(data["requestedBy"], 128),
    decidedBy: boundedText(data["decidedBy"], 128),
    decision: rawDecision === "approve" || rawDecision === "deny" ? rawDecision : null,
    note: boundedText(data["note"], 500),
    providerRefundId: boundedText(data["providerRefundId"], 128),
    createdAtMs: readMillis(data["createdAt"]) ?? null,
    updatedAtMs: readMillis(data["updatedAt"]) ?? null,
    decidedAtMs: readMillis(data["decidedAt"]) ?? null,
  };
}

export const listRefundRequests = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 30 },
  z.object({
    status: z.enum(REFUND_STATUSES).optional(),
    kind: z.enum(["fiat", "crypto"]).optional(),
    cursor: documentIdSchema().optional(),
    limit: z.number().int().min(1).max(50).default(25),
  }).strict(),
  async ({ data }) => {
    let query = getDb().collection("refund_requests").orderBy("__name__");
    if (data.status !== undefined) query = query.where("status", "==", data.status);
    if (data.kind !== undefined) query = query.where("kind", "==", data.kind);
    query = query.limit(data.limit + 1);
    if (data.cursor !== undefined) query = query.startAfter(data.cursor);
    const snap = await query.get();
    const docs = snap.docs.slice(0, data.limit);
    return {
      requests: docs.map((doc) => sanitizeRefundRequest(doc.id, doc.data())),
      nextCursor: snap.docs.length > data.limit ? (docs.at(-1)?.id ?? null) : null,
    };
  },
);

function existingRefundDecision(data: Record<string, unknown>, kind: "fiat" | "crypto", decision: RefundDecision): { status: string; alreadyDecided: true } | null {
  const status = readString(data["status"]) ?? "unknown";
  const recorded = readString(data["decision"]);
  if (recorded === decision) return { status, alreadyDecided: true };
  // Legacy decisions predate the explicit decision field.
  if (recorded === undefined && decision === "deny" && status === "denied") return { status, alreadyDecided: true };
  if (recorded === undefined && decision === "approve" && kind === "crypto" && status === "approved_for_treasury") return { status, alreadyDecided: true };
  if (recorded === undefined && decision === "approve" && kind === "fiat" && ["processing", "submitted", "pending", "succeeded", "failed", "canceled"].includes(status)) return { status, alreadyDecided: true };
  return null;
}

function requireRefundKind(data: Record<string, unknown>, expected: "fiat" | "crypto"): void {
  if (data["kind"] !== expected) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "refund_request_missing" });
}

const CRYPTO_REFUND_RESERVED_STATUSES = new Set([
  "requested", "processing", "submitted", "approved_for_treasury", "pending", "succeeded",
]);
const CRYPTO_REFUND_RELEASED_STATUSES = new Set(["denied", "failed", "canceled"]);

function verifiedRefundDestination(payment: Record<string, unknown>): string | undefined {
  const direct = readString(payment["refundDestination"])?.trim();
  const details = payment["details"];
  const nested = typeof details === "object" && details !== null
    ? readString((details as Record<string, unknown>)["refundDestination"])?.trim()
    : undefined;
  if (direct !== undefined && nested !== undefined && direct !== nested) return undefined;
  const destination = direct ?? nested;
  return destination === undefined || destination === "" ? undefined : destination;
}

function normalizeRefundDestination(chain: unknown, destination: string): string {
  const value = destination.trim();
  return chain === "evm" ? value.toLowerCase() : value;
}

function invalidCryptoRefund(): AurelithError {
  return new AurelithError("PAYMENT_REJECTED", undefined, { reason: "crypto_refund_invalid" });
}

export const requestRefund = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, requestSchema, async ({ caller, data, correlationId, nowMs }) => {
  owner(caller, data.orgId);
  const charge = await stripe().fetchCharge(data.paymentId);
  if (charge.orgId !== data.orgId) throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "charge_org_unverified" });
  if (charge.amountMinor - charge.refundedMinor < data.amountMinor || charge.currency.toUpperCase() !== "USD") throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "refund_amount_invalid" });
  const ref = getDb().collection("refund_requests").doc();
  await ref.create({ requestId: ref.id, kind: "fiat", orgId: data.orgId, paymentId: data.paymentId, amountMinor: data.amountMinor, reason: data.reason, status: "requested", requestedBy: caller.uid, createdAt: new Date(nowMs), updatedAt: new Date(nowMs) });
  await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "user" }, action: "refund.requested", targetPath: `refund_requests/${ref.id}`, targetId: ref.id, correlationId, metadata: { paymentId: data.paymentId, amountMinor: data.amountMinor } });
  return { requestId: ref.id, status: "requested" as const };
});

export const approveFiatRefund = defineCallable({ timeoutSeconds: 60, consumeAppCheckToken: true }, z.object({ orgId: documentIdSchema(), requestId: documentIdSchema(), decision: z.enum(["approve", "deny"]) }).strict(), async ({ caller, data, correlationId, nowMs }) => {
  if (!caller.platformAdmin) throw new AurelithError("AUTH_DENIED", undefined, { reason: "platform_admin_required" });
  const db = getDb();
  const ref = db.collection("refund_requests").doc(data.requestId);
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("orgId") !== data.orgId) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "refund_request_missing" });
    const stored = snap.data() ?? {};
    requireRefundKind(stored, "fiat");
    if (stored["status"] !== "requested") {
      const existing = existingRefundDecision(stored, "fiat", data.decision);
      if (existing !== null) return { executeProvider: false as const, requestId: data.requestId, ...existing };
      throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "refund_already_decided" });
    }
    const paymentId = readString(stored["paymentId"]);
    const amount = readNumber(stored["amountMinor"]);
    if (data.decision === "deny") {
      tx.update(ref, { status: "denied", decision: "deny", decidedBy: caller.uid, decidedAt: new Date(nowMs), updatedAt: new Date(nowMs) });
      return { executeProvider: false as const, requestId: data.requestId, status: "denied", alreadyDecided: false as const };
    }
    if (paymentId === undefined || amount === undefined || !Number.isInteger(amount) || amount <= 0) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "refund_malformed" });
    // Claim before the external call. Concurrent/stale decisions cannot pass this transaction.
    tx.update(ref, { status: "processing", decision: "approve", decidedBy: caller.uid, decidedAt: new Date(nowMs), updatedAt: new Date(nowMs) });
    return { executeProvider: true as const, requestId: data.requestId, paymentId, amount };
  });

  if (!claim.executeProvider) {
    if (!claim.alreadyDecided) {
      await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "platform_admin" }, action: "refund.denied", targetPath: `refund_requests/${data.requestId}`, targetId: data.requestId, correlationId });
    }
    return { requestId: claim.requestId, status: claim.status, alreadyDecided: claim.alreadyDecided };
  }

  let result: { readonly refundId: string; readonly status: string };
  try {
    const charge = await stripe().fetchCharge(claim.paymentId);
    if (charge.orgId !== data.orgId || charge.amountMinor - charge.refundedMinor < claim.amount) throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "refund_no_longer_valid" });
    result = await stripe().refund({ chargeId: claim.paymentId, amountMinor: claim.amount, reason: "requested_by_customer", idempotencyKey: `refund:${data.requestId}` });
  } catch (error) {
    // Release the claim after a thrown provider error. The stable provider idempotency
    // key makes a retry safe even if the provider outcome was uncertain; success is
    // written only from an actual provider result.
    await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const stored = current.data() ?? {};
      if (stored["status"] === "processing" && stored["decision"] === "approve" && stored["decidedBy"] === caller.uid) {
        tx.update(ref, { status: "requested", decision: null, decidedBy: null, decidedAt: null, updatedAt: new Date(nowMs) });
      }
    });
    throw error;
  }

  const status = await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const stored = current.data() ?? {};
    if (stored["status"] !== "processing" || stored["decision"] !== "approve") {
      throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "refund_decision_changed" });
    }
    tx.update(ref, { status: result.status, providerRefundId: result.refundId, updatedAt: new Date(nowMs) });
    return result.status;
  });
  await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "platform_admin" }, action: "refund.approved", targetPath: `refund_requests/${data.requestId}`, targetId: data.requestId, correlationId });
  return { requestId: data.requestId, status, alreadyDecided: false };
});

export const requestCryptoRefund = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ orgId: documentIdSchema(), paymentId: z.string().min(1).max(128), destination: z.string().trim().min(20).max(128), amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), currency: z.enum(["USD", "EUR"]), reason: z.string().trim().min(3).max(500) }).strict(), async ({ caller, data, correlationId, nowMs }) => {
  owner(caller, data.orgId);
  const db = getDb();
  const paymentRef = db.collection(Collections.paymentTransactions).doc(data.paymentId);
  const refundRef = db.collection("refund_requests").doc();
  const requestId = await db.runTransaction(async (tx) => {
    const payment = await tx.get(paymentRef);
    if (!payment.exists || payment.get("orgId") !== data.orgId || payment.get("status") !== "SETTLED") {
      throw new AurelithError("PAYMENT_REJECTED", undefined, { reason: "crypto_payment_unverified" });
    }
    const stored = payment.data() ?? {};
    const chain = stored["chain"];
    const settledAmount = readNumber(stored["amountMinor"]);
    const settledCurrency = readString(stored["currency"]);
    const payerDestination = verifiedRefundDestination(stored);
    if (
      (chain !== "evm" && chain !== "solana") ||
      settledAmount === undefined || !Number.isSafeInteger(settledAmount) || settledAmount <= 0 ||
      settledCurrency === undefined || settledCurrency.toUpperCase() !== data.currency ||
      payerDestination === undefined ||
      normalizeRefundDestination(chain, payerDestination) !== normalizeRefundDestination(chain, data.destination)
    ) {
      throw invalidCryptoRefund();
    }

    const alreadyRefunded = readNumber(stored["refundedMinor"]) ?? 0;
    if (!Number.isSafeInteger(alreadyRefunded) || alreadyRefunded < 0 || alreadyRefunded > settledAmount) {
      throw invalidCryptoRefund();
    }
    let remaining = settledAmount - alreadyRefunded;
    const priorRefunds = await tx.get(
      db.collection("refund_requests").where("paymentId", "==", data.paymentId),
    );
    for (const prior of priorRefunds.docs) {
      const request = prior.data();
      if (request["kind"] !== "crypto" || request["orgId"] !== data.orgId) throw invalidCryptoRefund();
      const status = readString(request["status"]);
      if (status !== undefined && CRYPTO_REFUND_RELEASED_STATUSES.has(status)) continue;
      if (status === undefined || !CRYPTO_REFUND_RESERVED_STATUSES.has(status)) throw invalidCryptoRefund();
      const amount = readNumber(request["amountMinor"]);
      const currency = readString(request["currency"]);
      if (
        amount === undefined || !Number.isSafeInteger(amount) || amount <= 0 ||
        currency === undefined || currency.toUpperCase() !== data.currency ||
        amount > remaining
      ) {
        throw invalidCryptoRefund();
      }
      remaining -= amount;
    }
    if (data.amountMinor > remaining) throw invalidCryptoRefund();

    tx.create(refundRef, {
      requestId: refundRef.id,
      kind: "crypto",
      orgId: data.orgId,
      paymentId: data.paymentId,
      destination: data.destination,
      amountMinor: data.amountMinor,
      currency: data.currency,
      reason: data.reason,
      status: "requested",
      requestedBy: caller.uid,
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    });
    return refundRef.id;
  });
  await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "user" }, action: "crypto_refund.requested", targetPath: `refund_requests/${requestId}`, targetId: requestId, correlationId });
  return { requestId, status: "requested" as const };
});
export const approveCryptoRefund = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ orgId: documentIdSchema(), requestId: documentIdSchema(), decision: z.enum(["approve", "deny"]), note: z.string().max(500).optional() }).strict(), async ({ caller, data, correlationId, nowMs }) => {
  if (!caller.platformAdmin) throw new AurelithError("AUTH_DENIED", undefined, { reason: "platform_admin_required" });
  const db = getDb();
  const ref = db.collection("refund_requests").doc(data.requestId);
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("orgId") !== data.orgId) throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "crypto_refund_not_pending" });
    const stored = snap.data() ?? {};
    requireRefundKind(stored, "crypto");
    if (stored["status"] !== "requested") {
      const existing = existingRefundDecision(stored, "crypto", data.decision);
      if (existing !== null) return { requestId: data.requestId, ...existing };
      throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "crypto_refund_not_pending" });
    }
    const status = data.decision === "approve" ? "approved_for_treasury" : "denied";
    // Approval authorizes treasury execution; it does not fabricate a chain transfer.
    tx.update(ref, { status, decision: data.decision, decidedBy: caller.uid, decidedAt: new Date(nowMs), note: data.note ?? null, updatedAt: new Date(nowMs) });
    return { requestId: data.requestId, status, alreadyDecided: false as const };
  });
  if (!outcome.alreadyDecided) {
    await appendAuditEvent({ orgId: data.orgId, actor: { uid: caller.uid, type: "platform_admin" }, action: `crypto_refund.${data.decision}d`, targetPath: `refund_requests/${data.requestId}`, targetId: data.requestId, correlationId, metadata: { note: data.note ?? "" } });
  }
  return outcome;
});

 export const generateInvoiceReceipt = defineCallable({ timeoutSeconds: 20 }, z.object({ orgId: documentIdSchema(), invoiceId: documentIdSchema() }).strict(), async ({ caller, data }) => {
  requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
   const snap = await getDb().collection(Collections.invoices).doc(data.invoiceId).get();
   if (!snap.exists || snap.get("orgId") !== data.orgId) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "invoice_missing" });
  if (snap.get("status") !== "paid" || snap.get("paidAt") == null) {
    throw new AurelithError("PAYMENT_PENDING", "A receipt is available only after payment completes.", {
      reason: "invoice_not_paid",
    });
  }
  const taxMinor = readNumber(snap.get("taxMinor"));
  return buildReceipt({ invoiceId: data.invoiceId, number: readString(snap.get("number")) ?? data.invoiceId, orgId: data.orgId, currency: readString(snap.get("currency")) ?? "USD", subtotalMinor: readNumber(snap.get("subtotalMinor")) ?? 0, taxMinor: taxMinor ?? null, totalMinor: readNumber(snap.get("totalMinor")) ?? 0, taxStatus: taxMinor === undefined ? defaultTaxStatus() : { status: "zero", provider: "invoice" }, paidAtMs: snap.get("paidAt")?.toMillis?.() ?? null, lines: snap.get("lines") ?? [] });
});

export const reconcileCommerceHourly = onSchedule({ schedule: "every 60 minutes", timeZone: "UTC", region: FUNCTIONS_REGION, timeoutSeconds: 300 }, async () => {
  const nowMs = Date.now();
  const intents = await reconcileAbandonedIntentsOnce(nowMs);
  const schedules = await applyScheduledSubscriptionChangesOnce(nowMs);
  console.log(JSON.stringify({ message: "commerce_reconciled", ...intents, ...schedules }));
});

export async function reconcileAbandonedIntentsOnce(nowMs: number): Promise<{ expired: number }> {
  const snap = await getDb().collection(Collections.paymentIntents).where("status", "==", "PENDING").where("expiresAtMs", "<=", nowMs).limit(300).get();
  let expired = 0;
  const db = getDb();
  for (const doc of snap.docs) {
    const changed = await db.runTransaction(async (tx) => {
      const current = await tx.get(doc.ref);
      const expiresAtMs = readNumber(current.get("expiresAtMs")) ?? Infinity;
      if (current.get("status") !== "PENDING" || expiresAtMs + PAYMENT_SETTLEMENT_GRACE_MS > nowMs) return false;
      tx.update(doc.ref, { status: "EXPIRED", expiredAt: new Date(nowMs), updatedAt: new Date(nowMs) });
      return true;
    });
    if (changed) expired += 1;
  }
  return { expired };
}
