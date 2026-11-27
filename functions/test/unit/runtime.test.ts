import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DEFAULT_RUN_LIMITS,
  PLATFORM_RUN_LIMITS,
  executeAgentPlan,
  resolveRunLimits,
  type RunLimits,
  type RuntimePorts,
} from "../../src/orchestration/runtime";
import {
  createToolRegistry,
  type ToolDefinition,
} from "../../src/orchestration/tool-registry";
import type { AuthorizeDecision } from "../../src/orchestration/authorize";

const ORG = "org-a";

function tool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    toolId: "test.echo",
    name: "Echo",
    description: "Echoes the value.",
    inputSchema: z.object({ orgId: z.string(), value: z.string() }),
    outputSchema: z.object({ echo: z.string() }),
    requiredPermissions: { roles: ["org.member"] },
    executionEnvironment: "server",
    timeoutMs: 500,
    retryPolicy: { maxAttempts: 1, backoffMs: 0 },
    idempotencyPolicy: "none",
    requiresApproval: false,
    auditPolicy: { auditInput: true, auditOutput: false },
    ...overrides,
  };
}

const echo = tool();
const gated = tool({
  toolId: "test.gated",
  requiresApproval: true,
  inputSchema: z.object({ orgId: z.string() }),
  outputSchema: z.object({ ok: z.boolean() }),
});

const REGISTRY = createToolRegistry([echo, gated]);

const LIMITS: RunLimits = { maxSteps: 10, maxWallClockMs: 60_000, maxToolCalls: 10 };

const ALLOW: AuthorizeDecision = {
  decision: "ALLOWED",
  tool: echo,
  input: { orgId: ORG },
};

function ports(overrides: Partial<RuntimePorts> = {}): RuntimePorts {
  let clock = 1_000;
  return {
    getTool: (toolId) => REGISTRY.get(toolId),
    authorize: async () => ALLOW,
    execute: async (_toolId, input) => ({
      echo: (input as { value?: string }).value ?? "ok",
    }),
    now: () => (clock += 1),
    isCancelled: async () => false,
    requestApproval: () => "appr-1",
    sleep: async () => undefined,
    ...overrides,
  };
}

const plan = [
  { toolId: "test.echo", input: { orgId: ORG, value: "a" } },
  { toolId: "test.echo", input: { orgId: ORG, value: "b" } },
];

describe("limits", () => {
  it("defaults to conservative budgets", () => {
    expect(resolveRunLimits(undefined)).toEqual(DEFAULT_RUN_LIMITS);
    expect(DEFAULT_RUN_LIMITS.maxSteps).toBeLessThanOrEqual(PLATFORM_RUN_LIMITS.maxSteps);
  });

  it("lets callers ask for less but never more", () => {
    expect(resolveRunLimits({ maxSteps: 5 }).maxSteps).toBe(5);
    expect(() => resolveRunLimits({ maxSteps: PLATFORM_RUN_LIMITS.maxSteps + 1 })).toThrow(
      expect.objectContaining({ code: "DOCUMENT_INVALID" }),
    );
    expect(() => resolveRunLimits({ maxSteps: 0 })).toThrow(
      expect.objectContaining({ code: "DOCUMENT_INVALID" }),
    );
  });

  it("caps maxSteps at the documented 200", () => {
    expect(PLATFORM_RUN_LIMITS.maxSteps).toBe(200);
  });
});

describe("happy path", () => {
  it("executes every step and completes with a verifier verdict", async () => {
    const result = await executeAgentPlan({ plan, limits: LIMITS, ports: ports(), startedAtMs: 0 });
    expect(result.state).toBe("COMPLETED");
    expect(result.toolCalls).toBe(2);
    expect(result.steps.map((step) => step.status)).toEqual(["ok", "ok"]);
    expect(result.steps.map((step) => step.index)).toEqual([0, 1]);
    expect(result.verifierVerdict).toEqual({ passed: true, reasons: [] });
    expect(result.phaseTrail).toEqual([
      "CREATED",
      "VALIDATING",
      "CLASSIFYING",
      "POLICY_CHECK",
      "PLANNING",
      "EXECUTING",
      "VERIFYING",
      "COMPLETED",
    ]);
  });

  it("hashes inputs instead of storing them", async () => {
    const result = await executeAgentPlan({
      plan: [{ toolId: "test.echo", input: { orgId: ORG, value: "secret-value" } }],
      limits: LIMITS,
      ports: ports(),
      startedAtMs: 0,
    });
    expect(result.steps[0]?.inputHash).toHaveLength(16);
    expect(JSON.stringify(result.steps)).not.toContain("secret-value");
  });

  it("summarises output rather than echoing it", async () => {
    const result = await executeAgentPlan({ plan: [plan[0]!], limits: LIMITS, ports: ports(), startedAtMs: 0 });
    expect(result.steps[0]?.outputSummary).toBe("object(1 keys)");
  });
});

describe("approval gate", () => {
  const gatedPlan = [{ toolId: "test.gated", input: { orgId: ORG } }];

  it("pauses before running an approval-gated tool and executes nothing", async () => {
    let executed = 0;
    const result = await executeAgentPlan({
      plan: gatedPlan,
      limits: LIMITS,
      ports: ports({ execute: async () => ((executed += 1), { ok: true }) }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("AWAITING_APPROVAL");
    expect(result.pendingApproval).toMatchObject({ approvalId: "appr-1", stepIndex: 0 });
    expect(executed).toBe(0);
    expect(result.steps).toEqual([]);
  });

  it("resumes and completes once the step is approved", async () => {
    const result = await executeAgentPlan({
      plan: gatedPlan,
      limits: LIMITS,
      ports: ports({ execute: async () => ({ ok: true }) }),
      startedAtMs: 0,
      startIndex: 0,
      approvedSteps: new Set([0]),
    });
    expect(result.state).toBe("COMPLETED");
    expect(result.steps[0]?.status).toBe("ok");
  });

  it("pauses again at the next gated step", async () => {
    const result = await executeAgentPlan({
      plan: [
        { toolId: "test.gated", input: { orgId: ORG } },
        { toolId: "test.gated", input: { orgId: ORG } },
      ],
      limits: LIMITS,
      ports: ports({ execute: async () => ({ ok: true }) }),
      startedAtMs: 0,
      approvedSteps: new Set([0]),
    });
    expect(result.state).toBe("AWAITING_APPROVAL");
    expect(result.pendingApproval?.stepIndex).toBe(1);
  });
});

describe("authorization", () => {
  it("rejects the whole run at POLICY_CHECK when a step is not permitted", async () => {
    let executed = 0;
    const result = await executeAgentPlan({
      plan,
      limits: LIMITS,
      ports: ports({
        authorize: async () => ({
          decision: "DENIED",
          code: "AGENT_PERMISSION_DENIED",
          reason: "missing_entitlement",
          diagnostics: {},
        }),
        execute: async () => ((executed += 1), { echo: "x" }),
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("REJECTED");
    expect(result.errorCode).toBe("AGENT_PERMISSION_DENIED");
    expect(result.steps[0]?.status).toBe("denied");
    expect(executed).toBe(0);
  });

  it("fails the run when authorization is revoked mid-flight", async () => {
    let calls = 0;
    const result = await executeAgentPlan({
      plan: [plan[0]!],
      limits: LIMITS,
      // Pre-flight (1) allows, the pre-execution check (2) denies.
      ports: ports({
        authorize: async () => {
          calls += 1;
          return calls <= 1
            ? ALLOW
            : {
                decision: "DENIED",
                code: "AGENT_PERMISSION_DENIED",
                reason: "not_a_member",
                diagnostics: {},
              };
        },
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("FAILED");
    expect(result.errorCode).toBe("AGENT_PERMISSION_DENIED");
    expect(result.steps[0]?.status).toBe("denied");
  });
});

describe("output validation", () => {
  it("fails the run on schema mismatch instead of coercing", async () => {
    const result = await executeAgentPlan({
      plan: [plan[0]!],
      limits: LIMITS,
      // Correct shape is { echo: string }; the tool returns a number.
      ports: ports({ execute: async () => ({ echo: 42 }) }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("FAILED");
    expect(result.errorCode).toBe("AGENT_EXECUTION_FAILED");
    expect(result.steps[0]).toMatchObject({ status: "error", errorCode: "AGENT_EXECUTION_FAILED" });
  });
});

describe("budgets", () => {
  it("rejects a plan longer than maxSteps before running anything", async () => {
    let executed = 0;
    const result = await executeAgentPlan({
      plan,
      limits: { ...LIMITS, maxSteps: 1 },
      ports: ports({ execute: async () => ((executed += 1), { echo: "x" }) }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("REJECTED");
    expect(executed).toBe(0);
  });

  it("stops at maxToolCalls", async () => {
    const result = await executeAgentPlan({
      plan,
      limits: { ...LIMITS, maxToolCalls: 1 },
      ports: ports(),
      startedAtMs: 0,
    });
    expect(result.state).toBe("FAILED");
    expect(result.toolCalls).toBe(1);
    expect(result.steps).toHaveLength(1);
  });

  it("times out when the wall clock is exhausted", async () => {
    let clock = 0;
    const result = await executeAgentPlan({
      plan,
      limits: { ...LIMITS, maxWallClockMs: 10 },
      ports: ports({
        now: () => (clock += 100),
        execute: async () => ({ echo: "x" }),
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("TIMED_OUT");
    expect(result.errorCode).toBe("AGENT_TIMEOUT");
  });

  it("rejects an empty plan", async () => {
    const result = await executeAgentPlan({ plan: [], limits: LIMITS, ports: ports(), startedAtMs: 0 });
    expect(result.state).toBe("REJECTED");
    expect(result.errorCode).toBe("WORKFLOW_INVALID");
  });

  it("fails on an unregistered tool id", async () => {
    const result = await executeAgentPlan({
      plan: [{ toolId: "test.nope", input: { orgId: ORG } }],
      limits: LIMITS,
      ports: ports(),
      startedAtMs: 0,
    });
    expect(result.state).toBe("FAILED");
    expect(result.steps[0]).toMatchObject({ status: "error", toolKey: "test.nope" });
  });
});

describe("cancellation", () => {
  it("stops between steps when the run is cancelled", async () => {
    let checks = 0;
    let executed = 0;
    const result = await executeAgentPlan({
      plan,
      limits: LIMITS,
      ports: ports({
        isCancelled: async () => {
          checks += 1;
          return checks > 2; // pre-loop + first iteration pass, then cancelled
        },
        execute: async () => ((executed += 1), { echo: "x" }),
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("CANCELLED");
    expect(executed).toBe(1);
  });

  it("cancels before the first step", async () => {
    const result = await executeAgentPlan({
      plan,
      limits: LIMITS,
      ports: ports({ isCancelled: async () => true }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("CANCELLED");
    expect(result.steps).toEqual([]);
  });
});

describe("tool failures and retries", () => {
  it("fails the run when a tool throws", async () => {
    const result = await executeAgentPlan({
      plan: [plan[0]!],
      limits: LIMITS,
      ports: ports({
        execute: async () => {
          throw new Error("upstream exploded");
        },
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("FAILED");
    expect(result.steps[0]?.status).toBe("error");
  });

  it("retries once when the tool declares two attempts", async () => {
    const flaky = tool({ toolId: "test.flaky", retryPolicy: { maxAttempts: 2, backoffMs: 5 } });
    const registry = createToolRegistry([flaky]);
    let attempts = 0;
    const result = await executeAgentPlan({
      plan: [{ toolId: "test.flaky", input: { orgId: ORG, value: "v" } }],
      limits: LIMITS,
      ports: ports({
        getTool: (id) => registry.get(id),
        authorize: async () => ({ decision: "ALLOWED", tool: flaky, input: { orgId: ORG } }),
        execute: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient");
          return { echo: "ok" };
        },
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("COMPLETED");
    expect(attempts).toBe(2);
    expect(result.steps[0]?.status).toBe("retried");
    expect(result.toolCalls).toBe(2);
  });

  it("aborts timed-out tool work through the execution signal", async () => {
    const slow = tool({ toolId: "test.slow", timeoutMs: 20 });
    let signal: AbortSignal | undefined;
    const result = await executeAgentPlan({
      plan: [{ toolId: "test.slow", input: { orgId: ORG, value: "v" } }],
      limits: LIMITS,
      ports: ports({
        getTool: (id) => (id === slow.toolId ? slow : undefined),
        authorize: async () => ({ decision: "ALLOWED", tool: slow, input: { orgId: ORG } }),
        execute: async (_id, _input, executionSignal) => {
          signal = executionSignal;
          return new Promise(() => undefined);
        },
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("TIMED_OUT");
    expect(signal?.aborted).toBe(true);
  });

  it("aborts in-flight tool work when persisted cancellation is observed", async () => {
    let checks = 0;
    let signal: AbortSignal | undefined;
    const result = await executeAgentPlan({
      plan: [plan[0]!],
      limits: LIMITS,
      ports: ports({
        isCancelled: async () => {
          checks += 1;
          return checks > 2;
        },
        execute: async (_id, _input, executionSignal) => {
          signal = executionSignal;
          return new Promise(() => undefined);
        },
      }),
      startedAtMs: 0,
      cancellationPollMs: 5,
    });
    expect(result.state).toBe("CANCELLED");
    expect(signal?.aborted).toBe(true);
  });

  it("propagates an already-aborted execution signal without running tools", async () => {
    const controller = new AbortController();
    controller.abort();
    let executed = 0;
    const result = await executeAgentPlan({
      plan: [plan[0]!],
      limits: LIMITS,
      ports: ports({ execute: async () => ((executed += 1), { echo: "x" }) }),
      startedAtMs: 0,
      signal: controller.signal,
    });
    expect(result.state).toBe("CANCELLED");
    expect(executed).toBe(0);
  });

  it("times out a slow tool and stops the run", async () => {
    const slow = tool({ toolId: "test.slow", timeoutMs: 20 });
    const registry = createToolRegistry([slow]);
    const result = await executeAgentPlan({
      plan: [{ toolId: "test.slow", input: { orgId: ORG, value: "v" } }],
      limits: LIMITS,
      ports: ports({
        getTool: (id) => registry.get(id),
        authorize: async () => ({ decision: "ALLOWED", tool: slow, input: { orgId: ORG } }),
        execute: async () => {
          const { promise } = Promise.withResolvers<never>();
          return promise;
        },
      }),
      startedAtMs: 0,
    });
    expect(result.state).toBe("TIMED_OUT");
    expect(result.errorCode).toBe("AGENT_TIMEOUT");
  });
});
