import { describe, expect, it } from "vitest";
import type { CapabilityProfile, OnDeviceAvailability } from "@/lib/inference/capabilities";
import {
  buildFallbackLadder,
  evaluateTarget,
  routeInference,
  ROUTING_POLICIES,
  type RouteInputs,
  type RoutingPolicy,
} from "@/lib/inference/router";

function profile(availability: OnDeviceAvailability = "available"): CapabilityProfile {
  return {
    version: 2,
    probedAt: "2026-11-26T10:00:00.000Z",
    webgpu: true,
    wasm: true,
    onDevice: {
      api: availability === "unavailable" ? "none" : "language-model",
      availability,
      reason: `availability=${availability}`,
    },
    memoryGB: 16,
    cores: 8,
    browser: "Chrome",
    platform: "Win32",
  };
}

function inputs(overrides: Partial<RouteInputs> = {}): RouteInputs {
  return {
    policy: "auto",
    capability: profile("available"),
    entitlement: { local: true, cloud: true },
    promptTokens: 120,
    ...overrides,
  };
}

interface MatrixRow {
  readonly policy: RoutingPolicy;
  readonly capability: OnDeviceAvailability;
  readonly entitlement: { readonly local: boolean; readonly cloud: boolean };
  readonly expectedTarget: "local" | "cloud";
  readonly expectedRoutable: boolean;
}

/**
 * The decision matrix: every policy against the capability/entitlement states
 * that change the answer. Prompt 120 tokens, no failure history.
 */
const MATRIX: readonly MatrixRow[] = [
  { policy: "local-only", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: true },
  { policy: "local-only", capability: "downloadable", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: false },
  { policy: "local-only", capability: "unavailable", entitlement: { local: false, cloud: true }, expectedTarget: "local", expectedRoutable: false },
  { policy: "local-only", capability: "available", entitlement: { local: false, cloud: true }, expectedTarget: "local", expectedRoutable: false },

  { policy: "cloud-only", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "cloud-only", capability: "unavailable", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "cloud-only", capability: "available", entitlement: { local: true, cloud: false }, expectedTarget: "cloud", expectedRoutable: false },

  { policy: "prefer-local", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: true },
  { policy: "prefer-local", capability: "unavailable", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "prefer-local", capability: "unavailable", entitlement: { local: true, cloud: false }, expectedTarget: "local", expectedRoutable: false },

  { policy: "prefer-cloud", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "prefer-cloud", capability: "available", entitlement: { local: true, cloud: false }, expectedTarget: "local", expectedRoutable: true },
  { policy: "prefer-cloud", capability: "unavailable", entitlement: { local: true, cloud: false }, expectedTarget: "cloud", expectedRoutable: false },

  { policy: "auto", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: true },
  { policy: "auto", capability: "downloadable", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "auto", capability: "available", entitlement: { local: false, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "auto", capability: "unavailable", entitlement: { local: true, cloud: false }, expectedTarget: "local", expectedRoutable: false },

  { policy: "privacy-restricted", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: true },
  { policy: "privacy-restricted", capability: "downloadable", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: false },
  { policy: "privacy-restricted", capability: "unavailable", entitlement: { local: true, cloud: true }, expectedTarget: "local", expectedRoutable: false },

  { policy: "org-controlled", capability: "available", entitlement: { local: true, cloud: true }, expectedTarget: "cloud", expectedRoutable: true },
  { policy: "org-controlled", capability: "available", entitlement: { local: true, cloud: false }, expectedTarget: "local", expectedRoutable: true },
  { policy: "org-controlled", capability: "unavailable", entitlement: { local: true, cloud: false }, expectedTarget: "cloud", expectedRoutable: false },
];

describe("router decision matrix", () => {
  it.each(MATRIX)(
    "$policy with $capability local and $entitlement → $expectedTarget ($expectedRoutable)",
    (row) => {
      const decision = routeInference(
        inputs({
          policy: row.policy,
          capability: profile(row.capability),
          entitlement: row.entitlement,
        }),
      );

      expect(decision.policy).toBe(row.policy);
      expect(decision.target).toBe(row.expectedTarget);
      expect(decision.routable).toBe(row.expectedRoutable);
    },
  );

  it("returns a decision for every policy with a complete reason union", () => {
    for (const policy of ROUTING_POLICIES) {
      const decision = routeInference(inputs({ policy }));
      expect(decision.reason).toBeTypeOf("string");
      expect(decision.reason.length).toBeGreaterThan(0);
    }
  });

  it("never reports routable without a target that passes evaluation", () => {
    for (const policy of ROUTING_POLICIES) {
      for (const availability of ["available", "downloadable", "unavailable"] as const) {
        for (const entitlement of [
          { local: true, cloud: true },
          { local: true, cloud: false },
          { local: false, cloud: true },
          { local: false, cloud: false },
        ]) {
          const routeInputs = inputs({
            policy,
            capability: profile(availability),
            entitlement,
          });
          const decision = routeInference(routeInputs);
          if (decision.routable) {
            expect(evaluateTarget(decision.target, routeInputs).usable).toBe(true);
          } else {
            expect(decision.rejections.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});

describe("context budget and failure history", () => {
  it("auto routes to cloud when the prompt exceeds the local budget", () => {
    const decision = routeInference(inputs({ policy: "auto", promptTokens: 9_000 }));
    expect(decision.target).toBe("cloud");
    expect(decision.reason).toBe("auto_context_overflow");
  });

  it("local-only is not routable when the prompt exceeds the local budget", () => {
    const decision = routeInference(inputs({ policy: "local-only", promptTokens: 9_000 }));
    expect(decision.routable).toBe(false);
    expect(decision.rejections.some((r) => r.reason.includes("budget"))).toBe(true);
  });

  it("an open local circuit moves auto to cloud", () => {
    const decision = routeInference(
      inputs({
        policy: "auto",
        failureHistory: { localConsecutive: 2, cloudConsecutive: 0 },
      }),
    );
    expect(decision.target).toBe("cloud");
    expect(decision.rejections.some((r) => r.target === "local" && r.reason.includes("circuit"))).toBe(
      true,
    );
  });

  it("respects a custom local budget", () => {
    const decision = routeInference(
      inputs({ policy: "auto", promptTokens: 600, localContextBudget: 500 }),
    );
    expect(decision.target).toBe("cloud");
  });
});

describe("fallback ladder", () => {
  it("never crosses domains for single-target policies", () => {
    for (const policy of ["local-only", "cloud-only", "privacy-restricted"] as const) {
      const routeInputs = inputs({ policy });
      const decision = routeInference(routeInputs);
      const ladder = buildFallbackLadder(routeInputs, decision);
      if (decision.routable) expect(ladder).toEqual([decision.target]);
      else expect(ladder).toEqual([]);
    }
  });

  it("offers the alternate target when it is usable", () => {
    const routeInputs = inputs({ policy: "auto" });
    const decision = routeInference(routeInputs);
    expect(decision.target).toBe("local");
    expect(buildFallbackLadder(routeInputs, decision)).toEqual(["local", "cloud"]);
  });

  it("does not offer an unusable alternate", () => {
    const routeInputs = inputs({
      policy: "auto",
      entitlement: { local: true, cloud: false },
      capability: profile("available"),
    });
    const decision = routeInference(routeInputs);
    expect(decision.target).toBe("local");
    expect(buildFallbackLadder(routeInputs, decision)).toEqual(["local"]);
  });

  it("never adds a cloud fallback under an org-controlled local-only policy", () => {
    const routeInputs = inputs({ policy: "org-controlled", orgPolicy: "local-only" });
    const decision = routeInference(routeInputs);
    expect(decision.target).toBe("local");
    expect(buildFallbackLadder(routeInputs, decision)).toEqual(["local"]);
  });

  it("keeps the alternate under an org-controlled prefer-local policy", () => {
    const routeInputs = inputs({ policy: "org-controlled", orgPolicy: "prefer-local" });
    const decision = routeInference(routeInputs);
    expect(decision.target).toBe("local");
    expect(buildFallbackLadder(routeInputs, decision)).toEqual(["local", "cloud"]);
  });
});
