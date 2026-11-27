"use client";

import { where } from "firebase/firestore";
import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import type { OrgContext } from "../org-context";
import { requireAdmin } from "../org-context";
import { getOrgDocument, listOrgDocuments } from "../firestore-io";
import {
  changeSubscriptionResponseSchema,
  entitlementDocSchema,
  entitlementCheckSchema,
  invoiceSchema,
  paymentIntentResponseSchema,
  settlementResponseSchema,
  subscriptionSchema,
  usageSummaryResponseSchema,
  type ChangeSubscriptionInput,
  type ChangeSubscriptionResponse,
  type CreateIntentInput,
  type EntitlementCheck,
  type EntitlementDoc,
  type InvoiceRecord,
  type PaymentIntentResponse,
  type SettlementResponse,
  type SubscriptionRecord,
  type UsageSummaryResponse,
} from "@/lib/billing/contract";

const SUBSCRIPTIONS = "subscriptions";
const INVOICES = "invoices";
const ENTITLEMENTS = "entitlements";

export type SubscriptionDoc = SubscriptionRecord & { id: string };
export type InvoiceDoc = InvoiceRecord & { id: string };
export type EntitlementRecord = EntitlementDoc & { id: string };

function parseCallable<T>(schema: z.ZodType<T>, raw: unknown, operation: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "callable_shape_mismatch",
        operation,
        fields: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 6).join(","),
      },
    });
  }
  return parsed.data;
}

export async function getSubscription(context: OrgContext): Promise<SubscriptionDoc | null> {
  return getOrgDocument<SubscriptionDoc>({
    orgId: context.orgId,
    collectionPath: SUBSCRIPTIONS,
    id: context.orgId,
    schema: subscriptionSchema,
    schemaName: "subscriptions",
    tenantBy: "id",
  });
}

export async function listInvoices(context: OrgContext): Promise<InvoiceDoc[]> {
  requireAdmin(context, "invoices.list");
  const slice = await listOrgDocuments<InvoiceDoc>({
    orgId: context.orgId,
    collectionPath: INVOICES,
    schema: invoiceSchema,
    cacheKey: `invoices:${context.orgId}`,
    constraints: [where("orgId", "==", context.orgId)],
    max: 50,
  });
  return [...slice.items].sort((left, right) =>
    (right.periodStartMs ?? 0) - (left.periodStartMs ?? 0),
  );
}

export async function listEntitlementRecords(context: OrgContext): Promise<EntitlementRecord[]> {
  const slice = await listOrgDocuments<EntitlementRecord>({
    orgId: context.orgId,
    collectionPath: ENTITLEMENTS,
    schema: entitlementDocSchema,
    cacheKey: `entitlements:${context.orgId}`,
    max: 100,
  });
  return [...slice.items];
}

/** Reserved holds live on the org document as `usageCounters[period]["reserved.*"]`. */
export async function readReservedCounters(
  context: OrgContext,
  period: string,
): Promise<Record<string, number>> {
  const org = await getOrgDocument<{ usageCounters?: Record<string, Record<string, number>> }>({
    orgId: context.orgId,
    collectionPath: "organizations",
    id: context.orgId,
    schema: z.object({
      usageCounters: z.record(z.string(), z.record(z.string(), z.number())).optional(),
    }),
    schemaName: "organizations.usageCounters",
    tenantBy: "id",
  });
  return org?.usageCounters?.[period] ?? {};
}

/* -------------------------------------------------------------------------- */
/* Callables                                                                  */
/* -------------------------------------------------------------------------- */

export async function changeSubscription(
  input: ChangeSubscriptionInput,
): Promise<ChangeSubscriptionResponse> {
  const raw = await callFunction<ChangeSubscriptionInput, unknown>("changeSubscription", input);
  return parseCallable(changeSubscriptionResponseSchema, raw, "changeSubscription");
}

export async function createPaymentIntent(
  input: CreateIntentInput,
): Promise<PaymentIntentResponse> {
  const raw = await callFunction<CreateIntentInput, unknown>("createPaymentIntent", input);
  return parseCallable(paymentIntentResponseSchema, raw, "createPaymentIntent");
}

export async function verifyEvmPayment(input: {
  intentId: string;
  txHash: string;
}): Promise<SettlementResponse> {
  const raw = await callFunction<typeof input, unknown>("verifyEvmPayment", input);
  return parseCallable(settlementResponseSchema, raw, "verifyEvmPayment");
}

export async function verifySolanaPayment(input: {
  intentId: string;
  signature: string;
}): Promise<SettlementResponse> {
  const raw = await callFunction<typeof input, unknown>("verifySolanaPayment", input);
  return parseCallable(settlementResponseSchema, raw, "verifySolanaPayment");
}

export async function getUsageSummary(
  context: OrgContext,
  period: string,
): Promise<UsageSummaryResponse> {
  const raw = await callFunction<{ orgId: string; period: string }, unknown>("getUsageSummary", {
    orgId: context.orgId,
    period,
  });
  return parseCallable(usageSummaryResponseSchema, raw, "getUsageSummary");
}

export async function checkEntitlement(
  context: OrgContext,
  key: string,
  units = 1,
): Promise<EntitlementCheck> {
  const raw = await callFunction<{ orgId: string; key: string; units: number }, unknown>(
    "checkEntitlement",
    { orgId: context.orgId, key, units },
  );
  return parseCallable(entitlementCheckSchema, raw, "checkEntitlement");
}
