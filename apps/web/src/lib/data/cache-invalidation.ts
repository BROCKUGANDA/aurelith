"use client";

import { billingKeys, currentPeriod, queryKeys } from "./query-keys";

/**
 * Post-mutation cache effects shared by the billing and organization surfaces.
 * Kept as plain functions taking a `QueryClient`-shaped object so a fake can
 * assert exactly which keys are invalidated.
 */
export interface QueryClientLike {
  invalidateQueries(input: { readonly queryKey: readonly unknown[] }): Promise<unknown> | unknown;
}

/**
 * After SETTLED: the subscription document, both entitlement caches, and the
 * current-period usage counters all changed server-side. Without this the UI
 * keeps showing the pre-payment plan until a hard reload.
 */
export async function invalidateBillingAfterSettlement(
  client: QueryClientLike,
  orgId: string,
): Promise<void> {
  const period = currentPeriod();
  await Promise.all([
    client.invalidateQueries({ queryKey: billingKeys.subscription(orgId) }),
    client.invalidateQueries({ queryKey: billingKeys.entitlements(orgId) }),
    client.invalidateQueries({ queryKey: queryKeys.entitlements(orgId) }),
    client.invalidateQueries({ queryKey: billingKeys.usage(orgId, period) }),
    client.invalidateQueries({ queryKey: queryKeys.usage(orgId, period) }),
  ]);
}

/**
 * After a role/membership mutation: the caller's own claims may have changed
 * (self-demotion, removal, transfer). Callers must also `refreshSession()`; this
 * only drops the org-scoped query data so the refresh is not masked by cache.
 */
export async function invalidateOrgAfterMembershipChange(
  client: QueryClientLike,
  orgId: string,
): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.orgAdmin(orgId) }),
    client.invalidateQueries({ queryKey: queryKeys.entitlements(orgId) }),
  ]);
}
