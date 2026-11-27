import { describe, expect, it } from "vitest";
import {
  CLOUD_ENTITLEMENT_KEYS,
  DEFAULT_ESTIMATE_TOKENS,
  ENTITLEMENT_KEY_BY_MODE,
   EXECUTION_TIMEOUT_MS,
  billableTokensFor,
  canAccessExecution,
  classifyCompletion,
  evaluateQuota,
  reservationOutcome,
  selectActiveEntitlement,
  totalTokensFor,
  usageMetricForMode,
} from "../../src/modules/inference";
import { selectExpired } from "../../src/modules/inference-reconcile";
import { CANONICAL_ENTITLEMENT_KEYS } from "../../src/billing/plans";
import type { EntitlementRecord } from "../../src/lib/authz";

const NOW = 1_800_000_000_000;
const ORG = "org-a";

function grant(overrides: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    id: "ent-1",
    key: "intelligence.cloud",
    scope: "org",
    orgId: ORG,
    status: "active",
    ...overrides,
  };
}

describe("canonical entitlement keys", () => {
  it("keeps the cloud key single-valued", () => {
    expect(CLOUD_ENTITLEMENT_KEYS).toEqual(["intelligence.cloud"]);
  });

  it("maps every mode to a canonical key", () => {
    for (const key of Object.values(ENTITLEMENT_KEY_BY_MODE)) {
      expect(CANONICAL_ENTITLEMENT_KEYS).toContain(key);
      expect(key.startsWith("inference.")).toBe(false);
    }
  });

  it("no longer accepts the retired inference.cloud alias", () => {
    const legacyOnly = [grant({ key: "inference.cloud" })];
    expect(selectActiveEntitlement(legacyOnly, CLOUD_ENTITLEMENT_KEYS, NOW)).toBeUndefined();
  });

  it("selects the canonical grant", () => {
    expect(selectActiveEntitlement([grant()], CLOUD_ENTITLEMENT_KEYS, NOW)?.key).toBe(
      "intelligence.cloud",
    );
  });

  it("ignores expired, revoked and exhausted grants", () => {
    expect(
      selectActiveEntitlement([grant({ expiresAtMs: NOW - 1 })], CLOUD_ENTITLEMENT_KEYS, NOW),
    ).toBeUndefined();
    expect(
      selectActiveEntitlement([grant({ status: "revoked" })], CLOUD_ENTITLEMENT_KEYS, NOW),
    ).toBeUndefined();
    expect(
      selectActiveEntitlement([grant({ quotaRemaining: 0 })], CLOUD_ENTITLEMENT_KEYS, NOW),
    ).toBeUndefined();
  });
});

describe("mode -> billing metric and estimates", () => {
  it("bills local runs separately from cloud/hybrid runs", () => {
    expect(usageMetricForMode("local")).toBe("local.inference.tokens");
    expect(usageMetricForMode("cloud")).toBe("inference.tokens");
    expect(usageMetricForMode("hybrid")).toBe("inference.tokens");
  });

  it("documented estimates are conservative but non-zero", () => {
    for (const mode of ["local", "cloud", "hybrid"] as const) {
      expect(DEFAULT_ESTIMATE_TOKENS[mode]).toBeGreaterThan(0);
      expect(DEFAULT_ESTIMATE_TOKENS[mode]).toBeLessThan(100_000);
    }
    expect(DEFAULT_ESTIMATE_TOKENS.hybrid).toBeGreaterThan(DEFAULT_ESTIMATE_TOKENS.cloud);
  });

  it("timeouts increase with the work a mode implies", () => {
    expect(EXECUTION_TIMEOUT_MS.local).toBeLessThanOrEqual(EXECUTION_TIMEOUT_MS.cloud);
    expect(EXECUTION_TIMEOUT_MS.cloud).toBeLessThanOrEqual(EXECUTION_TIMEOUT_MS.hybrid);
    for (const mode of ["local", "cloud", "hybrid"] as const) {
      expect(EXECUTION_TIMEOUT_MS[mode]).toBeGreaterThan(60_000);
    }
  });
});

describe("token totals", () => {
  it("is zero when the caller reports no usage (never fabricated)", () => {
    expect(totalTokensFor(undefined)).toBe(0);
  });

  it("sums input and output", () => {
    expect(totalTokensFor({ input: 120, output: 380 })).toBe(500);
  });
});

describe("server billing floor", () => {
  it("never bills a successful browser run below its authorized reservation", () => {
    expect(billableTokensFor(0, 8_000)).toBe(8_000);
    expect(billableTokensFor(250, 8_000)).toBe(8_000);
    expect(billableTokensFor(9_000, 8_000)).toBe(9_000);
  });
});
describe("quota gate (limit - committed - reserved)", () => {
  it("allows a run that fits (happy path)", () => {
    expect(
      evaluateQuota({ limit: 10_000, committed: 2_000, reserved: 0, requested: 1_500 }),
    ).toEqual({ allowed: true, remaining: 8_000 });
  });

  it("subtracts outstanding reservations from availability", () => {
    // 8_000 physically free, but 6_000 already promised to in-flight runs.
    const verdict = evaluateQuota({ limit: 10_000, committed: 2_000, reserved: 6_000, requested: 3_000 });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.reason).toBe("insufficient_token_budget");
      expect(verdict.remaining).toBe(2_000);
    }
  });

  it("allows a run exactly at availability", () => {
    expect(
      evaluateQuota({ limit: 1_000, committed: 400, reserved: 0, requested: 600 }),
    ).toEqual({ allowed: true, remaining: 600 });
  });

  it("rejects when committed alone exhausts the limit", () => {
    const verdict = evaluateQuota({ limit: 1_000, committed: 1_000, reserved: 0, requested: 1 });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) expect(verdict.reason).toBe("period_quota_exhausted");
  });

  it("rejects when reservations alone exhaust the limit", () => {
    const verdict = evaluateQuota({ limit: 1_000, committed: 0, reserved: 1_000, requested: 1 });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) expect(verdict.reason).toBe("period_quota_exhausted");
  });

  it("treats an unmetered entitlement as unlimited", () => {
    expect(
      evaluateQuota({ limit: undefined, committed: 999_999, reserved: 5, requested: 10 }),
    ).toEqual({ allowed: true, remaining: null });
  });

  it("never returns a negative remaining", () => {
    const verdict = evaluateQuota({ limit: 100, committed: 500, reserved: 0, requested: 0 });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) expect(verdict.remaining).toBe(0);
  });

  it("two sequential begins cannot exceed the limit", () => {
    // Pure simulation of the transaction math: begin #1 reserves, begin #2 sees
    // the reservation and is refused. This is the overshoot guarantee.
    const limit = 10_000;
    let committed = 0;
    let reserved = 0;

    const first = evaluateQuota({ limit, committed, reserved, requested: 8_000 });
    expect(first.allowed).toBe(true);
    if (first.allowed) reserved += 8_000;

    const second = evaluateQuota({ limit, committed, reserved, requested: 4_000 });
    expect(second.allowed).toBe(false);
    if (!second.allowed) expect(second.remaining).toBe(2_000);

    // A smaller second run still fits in what is left.
    expect(evaluateQuota({ limit, committed, reserved, requested: 2_000 }).allowed).toBe(true);

    // After completion commits 8_000, the meter reflects reality.
    reserved -= 8_000;
    committed += 8_000;
    expect(evaluateQuota({ limit, committed, reserved, requested: 2_001 }).allowed).toBe(false);
  });
});

describe("reservation outcome", () => {
  it("commits actual usage and releases the hold on success", () => {
    expect(
      reservationOutcome({ status: "succeeded", reservedTokens: 8_000, heldInPeriod: 8_000, actualTokens: 5_000 }),
    ).toEqual({ releaseTokens: 8_000, committedTokens: 5_000, overReserved: false });
  });

  it("flags over-reservation when actual exceeds the hold but still bills", () => {
    expect(
      reservationOutcome({ status: "succeeded", reservedTokens: 1_000, heldInPeriod: 1_000, actualTokens: 4_000 }),
    ).toEqual({ releaseTokens: 1_000, committedTokens: 4_000, overReserved: true });
  });

  it("bills nothing for failed or cancelled runs, only releasing", () => {
    for (const status of ["failed", "cancelled", "TIMED_OUT"] as const) {
      expect(
        reservationOutcome({ status, reservedTokens: 8_000, heldInPeriod: 8_000, actualTokens: 5_000 }),
      ).toEqual({ releaseTokens: 8_000, committedTokens: 0, overReserved: false });
    }
  });

  it("never releases more than is actually held (double-release defence)", () => {
    expect(
      reservationOutcome({ status: "succeeded", reservedTokens: 5_000, heldInPeriod: 1_200, actualTokens: 0 }),
    ).toEqual({ releaseTokens: 1_200, committedTokens: 0, overReserved: false });
  });

  it("releases nothing when unmetered runs reserved nothing", () => {
    expect(
      reservationOutcome({ status: "succeeded", reservedTokens: 0, heldInPeriod: 0, actualTokens: 900 }),
    ).toEqual({ releaseTokens: 0, committedTokens: 900, overReserved: true });
  });
});

describe("execution access", () => {
  const base = {
    callerUid: "u1",
    callerPlatformAdmin: false,
    callerOrgRoleIds: undefined as readonly string[] | undefined,
    execution: { uid: "u1", orgId: ORG as string | null },
  };

  it("lets the user who started it complete it (happy path)", () => {
    expect(canAccessExecution(base)).toEqual({ allowed: true, roleIds: ["self"] });
  });

  it("rejects a different user in the same org (wrong owner)", () => {
    expect(canAccessExecution({ ...base, callerUid: "u2", callerOrgRoleIds: ["org.member"] })).toEqual({
      allowed: false,
      reason: "not_execution_owner",
    });
  });

  it("lets an org admin or owner complete on behalf of the user", () => {
    expect(canAccessExecution({ ...base, callerUid: "admin-1", callerOrgRoleIds: ["org.admin"] })).toEqual({
      allowed: true,
      roleIds: ["org.admin"],
    });
  });

  it("does not let org privileges cross into user-scoped executions", () => {
    expect(
      canAccessExecution({
        ...base,
        callerUid: "admin-1",
        callerOrgRoleIds: ["org.admin"],
        execution: { uid: "u1", orgId: null },
      }).allowed,
    ).toBe(false);
  });

  it("lets a platform admin complete any execution", () => {
    expect(
      canAccessExecution({
        ...base,
        callerUid: "ops-1",
        callerPlatformAdmin: true,
        execution: { uid: "u9", orgId: null },
      }),
    ).toEqual({ allowed: true, roleIds: ["platform_admin"] });
  });
});

describe("completion state machine", () => {
  it("transitions a running execution once", () => {
    for (const status of ["succeeded", "failed", "cancelled", "TIMED_OUT"]) {
      expect(classifyCompletion("RUNNING", status)).toEqual({ kind: "transition" });
    }
  });

  it("is idempotent for a repeated identical completion", () => {
    expect(classifyCompletion("succeeded", "succeeded")).toEqual({ kind: "idempotent" });
    expect(classifyCompletion("TIMED_OUT", "TIMED_OUT")).toEqual({ kind: "idempotent" });
  });

  it("refuses to rewrite a terminal state", () => {
    expect(classifyCompletion("succeeded", "failed")).toEqual({
      kind: "conflict",
      existingStatus: "succeeded",
    });
    expect(classifyCompletion("TIMED_OUT", "succeeded")).toMatchObject({ kind: "conflict" });
  });
});

describe("stale execution selection", () => {
  const timeouts = { local: 1_000, cloud: 5_000, hybrid: 10_000 } as const;

  it("selects only executions past their own mode timeout", () => {
    const expired = selectExpired(
      [
        { executionId: "a", startedAtMs: NOW - 2_000, mode: "local" },
        { executionId: "b", startedAtMs: NOW - 2_000, mode: "cloud" },
        { executionId: "c", startedAtMs: NOW - 20_000, mode: "hybrid" },
      ],
      NOW,
      timeouts,
    );
    expect(expired.map((entry) => entry.executionId)).toEqual(["a", "c"]);
  });

  it("ignores malformed candidates instead of guessing a timeout", () => {
    const expired = selectExpired(
      [
        { executionId: "no-time", startedAtMs: undefined, mode: "local" },
        { executionId: "no-mode", startedAtMs: NOW - 999_999, mode: undefined },
        { executionId: "bad-mode", startedAtMs: NOW - 999_999, mode: "quantum" },
        { executionId: "fresh", startedAtMs: NOW - 1, mode: "local" },
      ],
      NOW,
      timeouts,
    );
    expect(expired).toEqual([]);
  });

  it("reports elapsed time for observability", () => {
    const [first] = selectExpired(
      [{ executionId: "a", startedAtMs: NOW - 12_000, mode: "local" }],
      NOW,
      timeouts,
    );
    expect(first?.elapsedMs).toBe(12_000);
  });
});
