import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_ENTITLEMENT_KEYS,
  PLAN_CATALOG,
  PLAN_IDS,
  PLAN_LIST,
  type CanonicalEntitlementKey,
} from "@/lib/billing/plan-catalog";
import { evaluateEntitlement } from "@/lib/domain/entitlements";

/**
 * Drift gate for the entitlement mirror. The server catalog is a reviewed code
 * table, so the client cannot fetch it; this test parses
 * `functions/src/billing/plans.ts` and fails if an id, amount, currency,
 * interval, granted key or quota differs. The regex parser is deliberately
 * strict: a parse that yields the wrong number of plans fails loudly above.
 */
const serverSource = readFileSync(
  path.resolve(process.cwd(), "../../functions/src/billing/plans.ts"),
  "utf8",
);

interface ServerPlan {
  planId: string;
  amountMinor: number;
  currency: string;
  intervalDays: number;
  entitlementKeys: readonly string[];
  quota: { key: string; units: number } | null;
}

function parseKeyConstants(): Map<string, string[]> {
  const constants = new Map<string, string[]>();
  for (const name of ["STARTER_KEYS", "PRO_KEYS", "ENTERPRISE_KEYS"] as const) {
    const start = serverSource.indexOf(`const ${name}`);
    const assignment = serverSource.indexOf("= [", start);
    const end = serverSource.indexOf("];", assignment);
    expect(start, `${name} is missing from the server catalog`).toBeGreaterThan(-1);
    const body = serverSource.slice(assignment + 3, end);
    const keys: string[] = [];
    for (const rawEntry of body.split(",")) {
      const entry = rawEntry.trim();
      if (entry === "") continue;
      const spread = /^\.\.\.([A-Z_]+)$/.exec(entry);
      if (spread?.[1] !== undefined) {
        const previous = constants.get(spread[1]);
        expect(previous, `unknown spread ...${spread[1]}`).toBeDefined();
        keys.push(...(previous ?? []));
        continue;
      }
      const literal = /^"([a-z][a-z0-9._]+)"$/.exec(entry);
      expect(literal, `unparsed key entry ${entry}`).not.toBeNull();
      if (literal?.[1] !== undefined) keys.push(literal[1]);
    }
    constants.set(name, keys);
  }
  return constants;
}

function parseServerPlans(): ServerPlan[] {
  const constants = parseKeyConstants();
  const listStart = serverSource.indexOf("const PLAN_LIST");
  const listEnd = serverSource.indexOf("export const PLAN_CATALOG");
  expect(listStart).toBeGreaterThan(-1);
  expect(listEnd).toBeGreaterThan(listStart);
  const block = serverSource.slice(listStart, listEnd);
  const segments = block.split(/(?=planId:\s*")/).filter((segment) => segment.includes("planId:"));

  return segments.map((segment) => {
    const planId = /planId:\s*"([a-z]+)"/.exec(segment)?.[1];
    const amountMinor = /amountMinor:\s*([\d_]+)/.exec(segment)?.[1];
    const currency = /currency:\s*"([A-Z]+)"/.exec(segment)?.[1];
    const intervalDays = /intervalDays:\s*([\d_]+)/.exec(segment)?.[1];
    const keysName = /entitlementKeys:\s*([A-Z_]+)/.exec(segment)?.[1];
    const quotaKey = /quota:\s*\{\s*key:\s*"([a-z.]+)"/.exec(segment)?.[1];
    const quotaUnits = /quota:\s*\{\s*key:\s*"[a-z.]+",\s*units:\s*([\d_]+)/.exec(segment)?.[1];
    expect(planId, "plan id").toBeDefined();
    expect(amountMinor, "amountMinor").toBeDefined();
    expect(currency, "currency").toBeDefined();
    expect(intervalDays, "intervalDays").toBeDefined();
    expect(keysName, "entitlementKeys variable").toBeDefined();
    const entitlementKeys = constants.get(keysName ?? "");
    expect(entitlementKeys, `keys for ${String(planId)}`).toBeDefined();
    return {
      planId: planId ?? "",
      amountMinor: Number((amountMinor ?? "0").replaceAll("_", "")),
      currency: currency ?? "",
      intervalDays: Number((intervalDays ?? "0").replaceAll("_", "")),
      entitlementKeys: entitlementKeys ?? [],
      quota:
        quotaKey === undefined || quotaUnits === undefined
          ? null
          : { key: quotaKey, units: Number(quotaUnits.replaceAll("_", "")) },
    };
  });
}

describe("client entitlement mirror equals the server catalog", () => {
  const serverPlans = parseServerPlans();

  it("parses exactly the three server plans", () => {
    expect(serverPlans.map((plan) => plan.planId)).toEqual(["starter", "pro", "enterprise"]);
  });

  it("matches ids, amounts, currencies, intervals, keys and quotas", () => {
    expect(PLAN_LIST).toHaveLength(serverPlans.length);
    for (const server of serverPlans) {
      const client = PLAN_CATALOG.get(server.planId as never);
      expect(client, `client is missing server plan ${server.planId}`).toBeDefined();
      if (client === undefined) continue;
      expect(client.amountMinor).toBe(server.amountMinor);
      expect(client.currency).toBe(server.currency);
      expect(client.intervalDays).toBe(server.intervalDays);
      expect([...client.entitlementKeys]).toEqual([...server.entitlementKeys]);
      if (server.quota === null) {
        expect(client.quota).toBeUndefined();
      } else {
        expect(client.quota?.key).toBe(server.quota.key);
        expect(client.quota?.units).toBe(server.quota.units);
      }
    }
  });

  it("exposes the same plan id tuple the server declares", () => {
    expect([...PLAN_IDS]).toEqual(serverPlans.map((plan) => plan.planId));
  });

  it("grants exactly the server keys for every canonical key", () => {
    for (const server of serverPlans) {
      for (const key of CANONICAL_ENTITLEMENT_KEYS) {
        const decision = evaluateEntitlement({
          planId: server.planId,
          key: key as CanonicalEntitlementKey,
        });
        const expected = server.entitlementKeys.includes(key);
        // A granted metered key still allows; a non-granted key never does.
        expect(decision.allowed, `${server.planId}/${key}`).toBe(expected);
      }
    }
  });
});
