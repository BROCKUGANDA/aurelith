import { describe, expect, it } from "vitest";
import {
  CANONICAL_ENTITLEMENT_KEYS,
  FREE_TIER_ENTITLEMENTS,
  PAYMENT_INTENT_TTL_MS,
  PLAN_CATALOG,
  assertPlanQuote,
  isCanonicalEntitlementKey,
  quoteExpiry,
  resolvePlan,
} from "../../src/billing/plans";

describe("plan catalog", () => {
  it("prices every plan in minor units with a positive interval", () => {
    expect(PLAN_CATALOG.size).toBeGreaterThan(0);
    for (const plan of PLAN_CATALOG.values()) {
      expect(Number.isSafeInteger(plan.amountMinor)).toBe(true);
      expect(plan.amountMinor).toBeGreaterThan(0);
      expect(plan.intervalDays).toBeGreaterThan(0);
      expect(plan.entitlementKeys.length).toBeGreaterThan(0);
      expect(plan.currency).toMatch(/^[A-Z]{3}$/);
    }
  });

  it("rejects unknown plans instead of defaulting", () => {
    try {
      resolvePlan("does-not-exist");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toMatchObject({ code: "PAYMENT_REJECTED", details: { reason: "unknown_plan" } });
    }
  });

  it("seeds the free tier with metered limits and canonical keys", () => {
    expect(FREE_TIER_ENTITLEMENTS.length).toBeGreaterThan(0);
    for (const seed of FREE_TIER_ENTITLEMENTS) {
      expect(isCanonicalEntitlementKey(seed.key)).toBe(true);
      expect(seed.key.startsWith("inference.")).toBe(false);
      expect(seed.quotaRemaining).toBeGreaterThan(0);
    }
  });

  it("never emits a retired inference.* key (alias regression guard)", () => {
    const emitted: string[] = [];
    for (const plan of PLAN_CATALOG.values()) {
      emitted.push(...plan.entitlementKeys);
      if (plan.quota !== undefined) emitted.push(plan.quota.key);
    }
    for (const seed of FREE_TIER_ENTITLEMENTS) emitted.push(seed.key);

    const offenders = emitted.filter((key) => key.startsWith("inference."));
    expect(offenders, `retired namespace reintroduced: ${offenders.join(", ")}`).toEqual([]);
  });

  it("grants only canonical keys, and quotas ride on a granted key", () => {
    for (const plan of PLAN_CATALOG.values()) {
      expect(new Set(plan.entitlementKeys).size).toBe(plan.entitlementKeys.length);
      for (const key of plan.entitlementKeys) {
        expect(CANONICAL_ENTITLEMENT_KEYS).toContain(key);
      }
      if (plan.quota !== undefined) {
        // The quota is written onto this key's own entitlement document, so it
        // must be granted by the same plan — otherwise it would never exist.
        expect(plan.entitlementKeys).toContain(plan.quota.key);
        expect(plan.quota.units).toBeGreaterThan(0);
      }
    }
  });

  it("covers the agent and workflow capabilities paid tiers rely on", () => {
    const all = new Set<string>();
    for (const plan of PLAN_CATALOG.values()) {
      for (const key of plan.entitlementKeys) all.add(key);
    }
    for (const required of ["agents.execute", "agents.create", "workflows.execute"]) {
      expect(all.has(required)).toBe(true);
    }
  });
});

describe("quote checking", () => {
  const starter = resolvePlan("starter");

  it("accepts an exact quote", () => {
    expect(() => assertPlanQuote(starter, starter.amountMinor, starter.currency)).not.toThrow();
  });

  it("rejects a stale amount or currency without 'fixing' it", () => {
    expect(() => assertPlanQuote(starter, starter.amountMinor - 1, starter.currency)).toThrow(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
    expect(() => assertPlanQuote(starter, starter.amountMinor, "EUR")).toThrow(
      expect.objectContaining({ code: "PAYMENT_REJECTED" }),
    );
    try {
      assertPlanQuote(starter, 1, "USD");
    } catch (error) {
      const details = (error as { details: { reason: string; diagnostics: Record<string, unknown> } })
        .details;
      expect(details.reason).toBe("quote_mismatch");
      // The authoritative amount is reported; the client value is not echoed.
      expect(details.diagnostics["expectedMinor"]).toBe(starter.amountMinor);
    }
  });

  it("expires quotes in the future", () => {
    const now = 1_800_000_000_000;
    expect(quoteExpiry(now).getTime()).toBe(now + PAYMENT_INTENT_TTL_MS);
    expect(quoteExpiry(now).getTime()).toBeGreaterThan(now);
  });
});
