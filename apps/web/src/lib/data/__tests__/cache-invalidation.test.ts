import { describe, expect, it, vi } from "vitest";
import {
  invalidateBillingAfterSettlement,
  invalidateOrgAfterMembershipChange,
  type QueryClientLike,
} from "@/lib/data/cache-invalidation";
import { billingKeys, currentPeriod, queryKeys } from "@/lib/data/query-keys";

function fakeClient() {
  const invalidated: (readonly unknown[])[] = [];
  const client: QueryClientLike = {
    invalidateQueries: vi.fn(async ({ queryKey }) => {
      invalidated.push(queryKey);
    }),
  };
  return { client, invalidated };
}

describe("billing settlement invalidation", () => {
  it("drops subscription, entitlement and usage caches for the paying org", async () => {
    const { client, invalidated } = fakeClient();
    await invalidateBillingAfterSettlement(client, "org_a");
    const period = currentPeriod();

    expect(invalidated).toEqual([
      billingKeys.subscription("org_a"),
      billingKeys.entitlements("org_a"),
      queryKeys.entitlements("org_a"),
      billingKeys.usage("org_a", period),
      queryKeys.usage("org_a", period),
    ]);
    expect(client.invalidateQueries).toHaveBeenCalledTimes(5);
  });

  it("never touches another org's keys", async () => {
    const { client, invalidated } = fakeClient();
    await invalidateBillingAfterSettlement(client, "org_a");
    for (const key of invalidated) {
      expect(key).not.toContain("org_b");
    }
  });
});

describe("membership mutation invalidation", () => {
  it("drops org-admin and entitlement caches so a self-demotion is visible", async () => {
    const { client, invalidated } = fakeClient();
    await invalidateOrgAfterMembershipChange(client, "org_a");
    expect(invalidated).toEqual([
      queryKeys.orgAdmin("org_a"),
      queryKeys.entitlements("org_a"),
    ]);
  });
});
