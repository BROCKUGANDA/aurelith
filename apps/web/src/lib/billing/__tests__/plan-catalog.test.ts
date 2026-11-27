import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_ENTITLEMENT_KEYS,
  PLAN_LIST,
  formatMinor,
  groupEntitlementKeys,
  previewProration,
} from "@/lib/billing/plan-catalog";

/**
 * Drift gate: the browser mirror must equal the server catalog. Parsing the
 * TypeScript with regexes is deliberate — a wrong parse fails loudly below
 * because the extracted plan list would not have three entries.
 */
const serverSource = readFileSync(
  path.resolve(process.cwd(), "../../functions/src/billing/plans.ts"),
  "utf8",
);

interface ParsedPlan {
  planId: string;
  amountMinor: number;
  currency: string;
  intervalDays: number;
  displayName: string;
}

function parseServerPlans(): ParsedPlan[] {
  const listStart = serverSource.indexOf("const PLAN_LIST");
  const listEnd = serverSource.indexOf("export const PLAN_CATALOG");
  const block = serverSource.slice(listStart, listEnd);
  // Split on each `planId:` so a plan cannot consume the next one's fields.
  const segments = block.split(/(?=planId:\s*")/).filter((segment) => segment.includes("planId:"));
  const plans: ParsedPlan[] = [];
  for (const segment of segments) {
    const planId = /planId:\s*"([a-z]+)"/.exec(segment)?.[1];
    const amountMinor = /amountMinor:\s*([\d_]+)/.exec(segment)?.[1];
    const currency = /currency:\s*"([A-Z]+)"/.exec(segment)?.[1];
    const intervalDays = /intervalDays:\s*([\d_]+)/.exec(segment)?.[1];
    const displayName = /displayName:\s*"([^"]+)"/.exec(segment)?.[1];
    if (
      planId === undefined ||
      amountMinor === undefined ||
      currency === undefined ||
      intervalDays === undefined ||
      displayName === undefined
    ) {
      continue;
    }
    plans.push({
      planId,
      amountMinor: Number(amountMinor.replaceAll("_", "")),
      currency,
      intervalDays: Number(intervalDays.replaceAll("_", "")),
      displayName,
    });
  }
  return plans;
}

describe("plan catalog parity with the server", () => {
  const serverPlans = parseServerPlans();

  it("parses the server catalog", () => {
    expect(serverPlans).toHaveLength(3);
  });

  it("matches every plan id, amount, currency, interval and label", () => {
    expect(PLAN_LIST.map((plan) => plan.planId)).toEqual(serverPlans.map((plan) => plan.planId));
    for (const plan of PLAN_LIST) {
      const server = serverPlans.find((entry) => entry.planId === plan.planId);
      expect(server).toBeDefined();
      expect(plan.amountMinor).toBe(Number(server?.amountMinor));
      expect(plan.currency).toBe(server?.currency);
      expect(plan.intervalDays).toBe(Number(server?.intervalDays));
      expect(plan.displayName).toBe(server?.displayName);
    }
  });

  it("keeps the entitlement key set identical to the server constant", () => {
    const block = serverSource.slice(
      serverSource.indexOf("export const CANONICAL_ENTITLEMENT_KEYS"),
      serverSource.indexOf("export type CanonicalEntitlementKey"),
    );
    const serverKeys = [...block.matchAll(/"([a-z][a-z0-9._]+)"/g)]
      .map((match) => match[1])
      .filter((key): key is string => key !== undefined);
    expect([...CANONICAL_ENTITLEMENT_KEYS]).toEqual(serverKeys);
    expect(CANONICAL_ENTITLEMENT_KEYS).toHaveLength(16);
  });

  it("groups all keys by domain exactly once", () => {
    const grouped = groupEntitlementKeys();
    const flattened = grouped.flatMap((group) => group.keys);
    expect(flattened).toHaveLength(16);
    expect(new Set(flattened).size).toBe(16);
    expect(grouped.map((group) => group.domain)).toContain("Payments");
  });
});

describe("money formatting and proration preview", () => {
  it("formats minor units without floating-point drift", () => {
    expect(formatMinor(2900, "USD")).toBe("$29.00");
    expect(formatMinor(99_900, "USD")).toBe("$999.00");
    expect(formatMinor(49_900, "USD")).toBe("$499.00");
  });

  it("matches the documented proration formula (half-up, integer)", () => {
    const periodStartMs = Date.UTC(2026, 0, 1);
    const periodEndMs = Date.UTC(2026, 0, 31);
    const nowMs = Date.UTC(2026, 0, 16);

    const preview = previewProration({
      fromPriceMinor: 2900,
      toPriceMinor: 9900,
      periodStartMs,
      periodEndMs,
      nowMs,
    });

    // 15 of 30 days remaining → half the delta.
    expect(preview.remainingBasisPoints).toBe(5_000);
    expect(preview.prorationMinor).toBe(3_500);
  });

  it("returns a credit (negative) for a downgrade snapshot", () => {
    const preview = previewProration({
      fromPriceMinor: 9900,
      toPriceMinor: 2900,
      periodStartMs: Date.UTC(2026, 0, 1),
      periodEndMs: Date.UTC(2026, 0, 31),
      nowMs: Date.UTC(2026, 0, 1),
    });
    expect(preview.prorationMinor).toBe(-7_000);
  });
});
