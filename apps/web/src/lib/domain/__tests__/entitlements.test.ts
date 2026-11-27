import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  DEFAULT_PLAN_ID,
  PLAN_CATALOG,
  assertEntitlement,
  evaluateEntitlement,
  formatEntitlementLimit,
} from "@/lib/domain/entitlements";
import { CANONICAL_ENTITLEMENT_KEYS, PLAN_LIST } from "@/lib/billing/plan-catalog";

describe("canonical plan catalogue", () => {
  it("uses server plan ids only", () => {
    expect(PLAN_LIST.map((plan) => plan.planId)).toEqual(["starter", "pro", "enterprise"]);
    expect(DEFAULT_PLAN_ID).toBe("starter");
    expect(PLAN_CATALOG.size).toBe(3);
  });

  it("grants only canonical keys", () => {
    const known = new Set<string>(CANONICAL_ENTITLEMENT_KEYS);
    for (const plan of PLAN_LIST) {
      for (const key of plan.entitlementKeys) {
        expect(known.has(key), `${plan.planId} grants unknown key ${key}`).toBe(true);
      }
    }
  });
});

describe("entitlement evaluation", () => {
  it("allows a metered capability below its limit", () => {
    const decision = evaluateEntitlement({
      planId: "starter",
      key: "intelligence.cloud",
      usage: 199_000,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.limit).toBe(200_000);
    expect(decision.remaining).toBe(1_000);
    expect(decision.reason).toBe("within_limit");
  });

  it("denies a metered capability at its limit with ENTITLEMENT_DENIED", () => {
    const decision = evaluateEntitlement({
      planId: "starter",
      key: "intelligence.cloud",
      usage: 200_000,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("limit_reached");
    expect(decision.errorCode).toBe("ENTITLEMENT_DENIED");
    expect(decision.remaining).toBe(0);
  });

  it("gates boolean capabilities by granted key", () => {
    expect(evaluateEntitlement({ planId: "starter", key: "workflows.execute" }).allowed).toBe(false);
    expect(evaluateEntitlement({ planId: "starter", key: "workflows.execute" }).reason).toBe(
      "not_included",
    );
    expect(evaluateEntitlement({ planId: "pro", key: "workflows.execute" }).allowed).toBe(true);
    expect(evaluateEntitlement({ planId: "pro", key: "workflows.execute" }).reason).toBe("included");
  });

  it("returns a typed denial for an unknown plan instead of throwing", () => {
    const decision = evaluateEntitlement({ planId: "atelier", key: "agents.create" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("unknown_plan");
    expect(decision.errorCode).toBe("ENTITLEMENT_DENIED");
    expect(decision.limit).toBeNull();
  });

  it("blocks premium capabilities when the subscription is suspended", () => {
    const decision = evaluateEntitlement({
      planId: "pro",
      key: "organization.audit",
      subscriptionStatus: "suspended",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("subscription_inactive");
    expect(decision.errorCode).toBe("SUBSCRIPTION_SUSPENDED");
  });

  it("maps expired and cancelled subscriptions to SUBSCRIPTION_EXPIRED", () => {
    expect(
      evaluateEntitlement({
        planId: "pro",
        key: "organization.members",
        subscriptionStatus: "expired",
      }).errorCode,
    ).toBe("SUBSCRIPTION_EXPIRED");
    expect(
      evaluateEntitlement({
        planId: "pro",
        key: "organization.members",
        subscriptionStatus: "cancelled",
      }).errorCode,
    ).toBe("SUBSCRIPTION_EXPIRED");
  });

  it("keeps past_due subscriptions inside the grace window", () => {
    const decision = evaluateEntitlement({
      planId: "pro",
      key: "organization.members",
      subscriptionStatus: "past_due",
    });
    expect(decision.allowed).toBe(true);
  });

  it("throws a taxonomy error from assertEntitlement when denied", () => {
    expect(() => assertEntitlement({ planId: "starter", key: "enterprise.sso" })).toThrowError(
      AurelithError,
    );
  });

  it("returns an allowed decision from assertEntitlement", () => {
    const decision = assertEntitlement({ planId: "starter", key: "knowledge.storage" });
    expect(decision.allowed).toBe(true);
    expect(decision.limit).toBe(true);
  });

  it("formats limits for display", () => {
    expect(formatEntitlementLimit(15)).toBe("15");
    expect(formatEntitlementLimit(5000)).toBe("5,000");
    expect(formatEntitlementLimit(true)).toBe("Included");
    expect(formatEntitlementLimit(false)).toBe("Not included");
    expect(formatEntitlementLimit(null)).toBe("Unlimited");
  });
});
