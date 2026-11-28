import type { ErrorCode } from "@/lib/domain/errors";
import {
  CLOUD_CONTEXT_BUDGET_TOKENS,
  LOCAL_CONTEXT_BUDGET_TOKENS,
  type CapabilityProfile,
} from "./capabilities";

/**
 * Routing policies. The policy is a user/org preference; the decision is always
 * derived from capability + entitlement + budget + failure history, and always
 * carries a typed reason the UI can show verbatim.
 */
export const ROUTING_POLICIES = [
  "local-only",
  "cloud-only",
  "prefer-local",
  "prefer-cloud",
  "auto",
  "privacy-restricted",
  "org-controlled",
] as const;

export type RoutingPolicy = (typeof ROUTING_POLICIES)[number];
export type RouteTarget = "local" | "cloud";

export type RouteReason =
  | "policy_local_only"
  | "policy_cloud_only"
  | "privacy_restricted"
  | "org_policy_local"
  | "org_policy_cloud"
  | "prefer_local_ready"
  | "prefer_local_fallback_cloud"
  | "prefer_cloud_ready"
  | "prefer_cloud_fallback_local"
  | "auto_local_ready"
  | "auto_context_overflow"
  | "auto_local_unavailable"
  | "no_route";

export const ROUTE_REASON_LABELS: Readonly<Record<RouteReason, string>> = {
  policy_local_only: "Policy: local only",
  policy_cloud_only: "Policy: cloud only",
  privacy_restricted: "Privacy: local execution required",
  org_policy_local: "Organization policy: local first",
  org_policy_cloud: "Organization policy: cloud first",
  prefer_local_ready: "Preferred local: on-device model ready",
  prefer_local_fallback_cloud: "Preferred local unavailable: falling back to cloud",
  prefer_cloud_ready: "Preferred cloud: configured",
  prefer_cloud_fallback_local: "Preferred cloud unavailable: falling back to local",
  auto_local_ready: "Auto: on-device model ready and prompt within budget",
  auto_context_overflow: "Auto: prompt exceeds the on-device context budget",
  auto_local_unavailable: "Auto: no on-device model, routing to cloud",
  no_route: "No execution route satisfies capability, entitlement and policy",
};

export interface RouteRejection {
  readonly target: RouteTarget;
  readonly code: ErrorCode;
  readonly reason: string;
}

export interface RouteInputs {
  readonly policy: RoutingPolicy;
  readonly capability: CapabilityProfile;
  readonly entitlement: { readonly local: boolean; readonly cloud: boolean };
  readonly promptTokens: number;
  readonly localContextBudget?: number;
  readonly cloudContextBudget?: number;
  readonly failureHistory?: {
    readonly localConsecutive: number;
    readonly cloudConsecutive: number;
  };
  /** Meaningful only for `org-controlled`. */
  readonly orgPolicy?: RoutingPolicy | null;
}

export interface RouteDecision {
  readonly routable: boolean;
  /** Target that will be attempted first (or the policy's only target when blocked). */
  readonly target: RouteTarget;
  readonly policy: RoutingPolicy;
  readonly reason: RouteReason;
  readonly rejections: readonly RouteRejection[];
}

export const LOCAL_CIRCUIT_THRESHOLD = 2;
export const CLOUD_CIRCUIT_THRESHOLD = 3;

interface TargetEvaluation {
  readonly usable: boolean;
  readonly rejection: RouteRejection | null;
}

/** Exported so the fallback ladder and the tests share one definition. */
export function evaluateTarget(target: RouteTarget, inputs: RouteInputs): TargetEvaluation {
  const localBudget = inputs.localContextBudget ?? LOCAL_CONTEXT_BUDGET_TOKENS;
  const cloudBudget = inputs.cloudContextBudget ?? CLOUD_CONTEXT_BUDGET_TOKENS;
  const failures = inputs.failureHistory ?? { localConsecutive: 0, cloudConsecutive: 0 };

  if (target === "local") {
    if (!inputs.entitlement.local) {
      return {
        usable: false,
        rejection: { target, code: "ENTITLEMENT_DENIED", reason: "plan does not include local execution" },
      };
    }
    if (inputs.capability.onDevice.availability !== "available") {
      return {
        usable: false,
        rejection: {
          target,
          code: "LOCAL_MODEL_NOT_READY",
          reason: inputs.capability.onDevice.reason,
        },
      };
    }
    if (failures.localConsecutive >= LOCAL_CIRCUIT_THRESHOLD) {
      return {
        usable: false,
        rejection: {
          target,
          code: "MODEL_UNAVAILABLE",
          reason: `${failures.localConsecutive} consecutive local failures opened the circuit`,
        },
      };
    }
    if (inputs.promptTokens > localBudget) {
      return {
        usable: false,
        rejection: {
          target,
          code: "MODEL_UNAVAILABLE",
          reason: `prompt (${inputs.promptTokens} tokens) exceeds the local budget of ${localBudget}`,
        },
      };
    }
    return { usable: true, rejection: null };
  }

  if (!inputs.entitlement.cloud) {
    return {
      usable: false,
      rejection: { target, code: "ENTITLEMENT_DENIED", reason: "plan does not include cloud execution" },
    };
  }
  if (failures.cloudConsecutive >= CLOUD_CIRCUIT_THRESHOLD) {
    return {
      usable: false,
      rejection: {
        target,
        code: "MODEL_UNAVAILABLE",
        reason: `${failures.cloudConsecutive} consecutive cloud failures opened the circuit`,
      },
    };
  }
  if (inputs.promptTokens > cloudBudget) {
    return {
      usable: false,
      rejection: {
        target,
        code: "MODEL_UNAVAILABLE",
        reason: `prompt (${inputs.promptTokens} tokens) exceeds the cloud budget of ${cloudBudget}`,
      },
    };
  }
  return { usable: true, rejection: null };
}

function rejectionsFor(inputs: RouteInputs, targets: readonly RouteTarget[]): RouteRejection[] {
  return targets
    .map((target) => evaluateTarget(target, inputs).rejection)
    .filter((rejection): rejection is RouteRejection => rejection !== null);
}

function decide(
  inputs: RouteInputs,
  target: RouteTarget,
  reason: RouteReason,
  routable: boolean,
  examined: readonly RouteTarget[],
): RouteDecision {
  return {
    routable,
    target,
    policy: inputs.policy,
    reason,
    rejections: rejectionsFor(inputs, examined),
  };
}

/**
 * Pure routing decision. Order of evaluation is deliberate: policy first, then
 * capability, then budget, then the circuit breaker.
 */
export function routeInference(inputs: RouteInputs): RouteDecision {
  const local = evaluateTarget("local", inputs);
  const cloud = evaluateTarget("cloud", inputs);
  const both: readonly RouteTarget[] = ["local", "cloud"];

  if (inputs.policy === "local-only") {
    return local.usable
      ? decide(inputs, "local", "policy_local_only", true, ["local"])
      : decide(inputs, "local", "no_route", false, ["local"]);
  }

  if (inputs.policy === "privacy-restricted") {
    return local.usable
      ? decide(inputs, "local", "privacy_restricted", true, ["local"])
      : decide(inputs, "local", "no_route", false, ["local"]);
  }

  if (inputs.policy === "cloud-only") {
    return cloud.usable
      ? decide(inputs, "cloud", "policy_cloud_only", true, ["cloud"])
      : decide(inputs, "cloud", "no_route", false, ["cloud"]);
  }

  if (inputs.policy === "org-controlled") {
    const effective = inputs.orgPolicy ?? "prefer-cloud";
    if (effective === "local-only" || effective === "privacy-restricted") {
      return local.usable
        ? decide(inputs, "local", "org_policy_local", true, ["local"])
        : decide(inputs, "local", "no_route", false, ["local"]);
    }
    if (effective === "cloud-only") {
      return cloud.usable
        ? decide(inputs, "cloud", "org_policy_cloud", true, ["cloud"])
        : decide(inputs, "cloud", "no_route", false, ["cloud"]);
    }

    // prefer-local / prefer-cloud / auto from the org resolve through the same
    // rules; a nested org-controlled is treated as prefer-cloud, never recursed.
    const nested: RoutingPolicy = effective === "org-controlled" ? "prefer-cloud" : effective;
    const resolved = routeInference({ ...inputs, policy: nested });
    if (!resolved.routable) {
      return { ...resolved, policy: "org-controlled", reason: "no_route" };
    }
    return {
      ...resolved,
      policy: "org-controlled",
      reason: resolved.target === "local" ? "org_policy_local" : "org_policy_cloud",
    };
  }

  if (inputs.policy === "prefer-local") {
    if (local.usable) return decide(inputs, "local", "prefer_local_ready", true, both);
    if (cloud.usable) return decide(inputs, "cloud", "prefer_local_fallback_cloud", true, both);
    return decide(inputs, "local", "no_route", false, both);
  }

  if (inputs.policy === "prefer-cloud") {
    if (cloud.usable) return decide(inputs, "cloud", "prefer_cloud_ready", true, both);
    if (local.usable) return decide(inputs, "local", "prefer_cloud_fallback_local", true, both);
    return decide(inputs, "cloud", "no_route", false, both);
  }

  // auto
  if (local.usable) {
    const localBudget = inputs.localContextBudget ?? LOCAL_CONTEXT_BUDGET_TOKENS;
    if (inputs.promptTokens <= localBudget) {
      return decide(inputs, "local", "auto_local_ready", true, both);
    }
    if (cloud.usable) return decide(inputs, "cloud", "auto_context_overflow", true, both);
    return decide(inputs, "local", "no_route", false, both);
  }
  if (cloud.usable) {
    const budgetBlocked = local.rejection?.reason.includes("budget") === true;
    return decide(
      inputs,
      "cloud",
      budgetBlocked ? "auto_context_overflow" : "auto_local_unavailable",
      true,
      both,
    );
  }
  if (local.usable) {
    const localBudget = inputs.localContextBudget ?? LOCAL_CONTEXT_BUDGET_TOKENS;
    if (inputs.promptTokens > localBudget) {
      return decide(inputs, "local", "no_route", false, both);
    }
    return decide(inputs, "local", "auto_local_ready", true, both);
  }
  return decide(inputs, "local", "no_route", false, both);
}

/**
 * Fallback ladder. Policies that promise a single domain never silently switch
 * domains; everything else may use the other target when it is usable.
 */
export function buildFallbackLadder(inputs: RouteInputs, decision: RouteDecision): RouteTarget[] {
  if (!decision.routable) return [];
  // `org-controlled` is a wrapper, not a policy domain. Its effective policy —
  // not the wrapper — decides whether the alternate target may ever be used.
  // Without this, an org's local-only rule could silently fall back to cloud.
  const effective =
    decision.policy === "org-controlled"
      ? inputs.orgPolicy === "org-controlled"
        ? "prefer-cloud"
        : (inputs.orgPolicy ?? "prefer-cloud")
      : decision.policy;
  if (isSingleTargetPolicy(effective)) return [decision.target];

  const alternate: RouteTarget = decision.target === "local" ? "cloud" : "local";
  if (evaluateTarget(alternate, inputs).usable) return [decision.target, alternate];
  return [decision.target];
}

function isSingleTargetPolicy(policy: RoutingPolicy): boolean {
  return policy === "local-only" || policy === "cloud-only" || policy === "privacy-restricted";
}

/** Rough token estimate used for budgets and reservations: ~4 chars/token. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
