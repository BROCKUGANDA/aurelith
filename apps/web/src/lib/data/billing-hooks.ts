"use client";

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { AurelithError } from "@/lib/domain/errors";
import {
  changeSubscription,
  getSubscription,
  getUsageSummary,
  listEntitlementRecords,
  listInvoices,
  readReservedCounters,
  type EntitlementRecord,
  type InvoiceDoc,
  type SubscriptionDoc,
} from "./repositories/billing";
import { billingKeys } from "./query-keys";
import type { OrgContext } from "./org-context";
import type {
  ChangeSubscriptionResponse,
  UsageSummaryResponse,
} from "@/lib/billing/contract";

function useBillingQuery<T>(
  key: readonly unknown[],
  context: OrgContext | null,
  run: (context: OrgContext) => Promise<T>,
  options?: { readonly enabled?: boolean },
): UseQueryResult<T, AurelithError> {
  return useQuery<T, AurelithError>({
    queryKey: key,
    enabled: context !== null && (options?.enabled ?? true),
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return run(context);
    },
    staleTime: 15_000,
  });
}

export function useSubscription(context: OrgContext | null) {
  return useBillingQuery<SubscriptionDoc | null>(
    context === null ? ["org", "none", "subscription"] : billingKeys.subscription(context.orgId),
    context,
    getSubscription,
  );
}

export function useInvoices(context: OrgContext | null) {
  return useBillingQuery<InvoiceDoc[]>(
    context === null ? ["org", "none", "invoices"] : billingKeys.invoices(context.orgId),
    context,
    listInvoices,
    { enabled: context?.isAdmin === true },
  );
}

export function useEntitlementRecords(context: OrgContext | null) {
  return useBillingQuery<EntitlementRecord[]>(
    context === null ? ["org", "none", "entitlements"] : billingKeys.entitlements(context.orgId),
    context,
    listEntitlementRecords,
  );
}

export function useUsageSummary(context: OrgContext | null, period: string) {
  return useBillingQuery<UsageSummaryResponse>(
    context === null ? ["org", "none", "usage", period] : billingKeys.usage(context.orgId, period),
    context,
    (ctx) => getUsageSummary(ctx, period),
  );
}

export function useReservedCounters(context: OrgContext | null, period: string) {
  return useBillingQuery<Record<string, number>>(
    context === null ? ["org", "none", "reserved", period] : billingKeys.reserved(context.orgId, period),
    context,
    (ctx) => readReservedCounters(ctx, period),
  );
}

export function useChangeSubscription(context: OrgContext | null) {
  const client = useQueryClient();
  return useMutation<ChangeSubscriptionResponse, AurelithError, { planId: string; immediate: boolean }>({
    mutationFn: async (input) => {
      if (context === null) throw new Error("org context missing");
      return changeSubscription({ orgId: context.orgId, planId: input.planId, immediate: input.immediate });
    },
    onSuccess: async () => {
      if (context === null) return;
      await client.invalidateQueries({ queryKey: billingKeys.subscription(context.orgId) });
      await client.invalidateQueries({ queryKey: billingKeys.entitlements(context.orgId) });
      await client.invalidateQueries({ queryKey: ["org", context.orgId, "agents"] });
    },
  });
}
