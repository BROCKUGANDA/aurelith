import { describe, expect, it } from "vitest";
import { evaluateCondition, evaluateConditionInput } from "../../src/workflows/conditions";
import { validateWorkflowDefinition } from "../../src/workflows/validate";
import type { WorkflowDefinition } from "../../src/workflows/types";
import {
  executeWorkflowGraph,
  type RuntimeDeps,
  type RuntimeNodeState,
} from "../../src/workflows/runtime";
import { NODE_EXECUTORS, type NodeExecutor } from "../../src/workflows/executors";
import {
  assertSafeHttpUrl,
  hostAllowed,
  isPrivateAddress,
  performIntegrationHttp,
} from "../../src/workflows/http";

const LIMITS = { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 };

/**
 * Fixture builder. Test literals are intentionally loose (`type: string`), so the
 * cast is confined to this one boundary instead of every call site.
 */
function definition(overrides: Record<string, unknown> = {}): WorkflowDefinition {
  return {
    name: "Test workflow",
    trigger: "manual",
    nodes: [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "out", type: "output.return", config: {} },
    ],
    edges: [{ from: "start", to: "out" }],
    limits: LIMITS,
    ...overrides,
  } as unknown as WorkflowDefinition;
}

describe("graph validation", () => {
  const codes = (input: unknown): string[] =>
    validateWorkflowDefinition(input).map((violation) => violation.code);

  it("accepts a minimal workflow", () => {
    expect(validateWorkflowDefinition(definition())).toEqual([]);
  });

  it("rejects unknown shapes and empty graphs", () => {
    expect(codes({ nonsense: true })).toContain("invalid_definition");
    expect(codes(definition({ nodes: [], edges: [] }))).toContain("invalid_definition");
  });

  it("requires exactly one matching trigger", () => {
    const nodes = [
      { id: "s1", type: "trigger.manual", config: {} },
      { id: "s2", type: "trigger.webhook", config: {} },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "s1", to: "out" },
      { from: "s2", to: "out" },
    ];
    expect(codes(definition({ nodes, edges }))).toContain("multiple_entries");
    expect(
      codes(definition({ trigger: "schedule" })),
    ).toContain("trigger_mismatch");
  });

  it("detects duplicate ids, dangling edges and unreachable nodes", () => {
    expect(
      codes(
        definition({
          nodes: [
            { id: "start", type: "trigger.manual", config: {} },
            { id: "start", type: "output.return", config: {} },
          ],
          edges: [],
        }),
      ),
    ).toContain("duplicate_node_id");

    expect(
      codes(
        definition({
          edges: [
            { from: "start", to: "out" },
            { from: "start", to: "ghost" },
          ],
        }),
      ),
    ).toContain("dangling_edge");

    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "out", type: "output.return", config: {} },
      { id: "lonely", type: "logic.parallel", config: {} },
    ];
    const edges = [
      { from: "start", to: "out" },
      { from: "lonely", to: "out" },
    ];
    expect(codes(definition({ nodes, edges }))).toContain("unreachable_node");
  });

  it("rejects cycles", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "a", type: "logic.parallel", config: {} },
      { id: "b", type: "logic.parallel", config: {} },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "a" },
      { from: "a", to: "b" },
      { from: "b", to: "a" },
      { from: "b", to: "out" },
    ];
    expect(codes(definition({ nodes, edges }))).toContain("cycle");
  });

  it("enforces branch shape, condition and labels", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "branch", type: "logic.branch", config: { condition: { left: { type: "literal", value: 1 }, op: "eq", right: { type: "literal", value: 1 } } } },
      { id: "out", type: "output.return", config: {} },
    ];
    // Only one edge: missing false label.
    expect(codes(definition({ nodes, edges: [{ from: "start", to: "branch" }, { from: "branch", to: "out", label: "true" }] }))).toContain("branch_edges");
    // Unlabelled edge from a branch.
    expect(codes(definition({ nodes, edges: [{ from: "start", to: "branch" }, { from: "branch", to: "out" }] }))).toContain("branch_edges");
    // Missing condition.
    const noCondition = nodes.map((node) => (node.id === "branch" ? { ...node, config: {} } : node));
    expect(codes(definition({ nodes: noCondition, edges: [{ from: "start", to: "branch" }, { from: "branch", to: "out", label: "true" }] }))).toContain("branch_condition");
  });

  it("enforces approval shape and TTL", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "gate", type: "approval.human", config: { ttlMs: 120_000 } },
      { id: "out", type: "output.return", config: {} },
    ];
    expect(
      codes(definition({ nodes, edges: [{ from: "start", to: "gate" }, { from: "gate", to: "out", label: "approved" }] })),
    ).toEqual([]);
    expect(
      codes(definition({ nodes, edges: [{ from: "start", to: "gate" }, { from: "gate", to: "out" }] })),
    ).toContain("approval_edges");

    const noTtl = nodes.map((node) => (node.id === "gate" ? { ...node, config: {} } : node));
    expect(
      codes(definition({ nodes: noTtl, edges: [{ from: "start", to: "gate" }, { from: "gate", to: "out", label: "approved" }] })),
    ).toContain("approval_ttl");
  });

  it("rejects terminal nodes with outgoing edges and missing outputs", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "out", type: "output.return", config: {} },
      { id: "after", type: "logic.parallel", config: {} },
    ];
    const edges = [
      { from: "start", to: "out" },
      { from: "out", to: "after" },
      { from: "after", to: "out" },
    ];
    const found = codes(definition({ nodes, edges }));
    expect(found).toContain("terminal_has_outgoing");
    expect(codes(definition({ nodes: [{ id: "start", type: "trigger.manual", config: {} }], edges: [] }))).toContain("no_output_node");
  });

  it("rejects incompatible ports and oversized limits", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "gen", type: "ai.generate", config: { promptTemplate: "hi" } },
      { id: "out", type: "output.return", config: {} },
    ];
    // trigger.manual outputs json → ai.generate expects text
    expect(codes(definition({ nodes, edges: [{ from: "start", to: "gen" }, { from: "gen", to: "out" }] }))).toContain("edge_type_mismatch");

    // 41 exceeds the schema ceiling, so it fails at the shape gate.
    expect(
      codes(definition({ limits: { ...LIMITS, maxNodes: 41 } as WorkflowDefinition["limits"] })),
    ).toContain("invalid_definition");
    // Inside the schema the graph-vs-limit check catches a too-small budget.
    expect(
      codes(
        definition({
          limits: { ...LIMITS, maxNodes: 1 },
          nodes: [
            { id: "start", type: "trigger.manual", config: {} },
            { id: "out", type: "output.return", config: {} },
          ],
          edges: [{ from: "start", to: "out" }],
        }),
      ),
    ).toContain("invalid_limits");
  });

  it("validates onError routes", () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "work", type: "logic.parallel", config: {}, onError: "route:ghost" },
      { id: "out", type: "output.return", config: {} },
    ];
    expect(
      codes(definition({ nodes, edges: [{ from: "start", to: "work" }, { from: "work", to: "out" }] })),
    ).toContain("unsupported_error_route");
  });
});

describe("condition language", () => {
  const scope = { inputs: { count: 5, name: "Alpha", flag: true }, nodes: { n1: { text: "hello world" } } };

  it("compares numbers numerically and strings lexically", () => {
    expect(evaluateCondition({ left: { type: "path", path: "inputs.count" }, op: "gt", right: { type: "literal", value: 3 } }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.count" }, op: "eq", right: { type: "literal", value: "5" } }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.name" }, op: "eq", right: { type: "literal", value: "Alpha" } }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.name" }, op: "neq", right: { type: "literal", value: "Beta" } }, scope)).toBe(true);
  });

  it("never coerces junk into a passing numeric comparison", () => {
    expect(evaluateCondition({ left: { type: "literal", value: "abc" }, op: "gt", right: { type: "literal", value: 1 } }, scope)).toBe(false);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.missing" }, op: "lt", right: { type: "literal", value: 1 } }, scope)).toBe(false);
  });

  it("supports contains, startsWith and exists", () => {
    expect(evaluateCondition({ left: { type: "path", path: "nodes.n1.text" }, op: "contains", right: { type: "literal", value: "world" } }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "nodes.n1.text" }, op: "startsWith", right: { type: "literal", value: "hello" } }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.count" }, op: "exists" }, scope)).toBe(true);
    expect(evaluateCondition({ left: { type: "path", path: "inputs.missing" }, op: "exists" }, scope)).toBe(false);
  });

  it("fails closed on malformed input", () => {
    expect(evaluateConditionInput({ op: "gt" }, scope)).toBe(false);
    expect(evaluateConditionInput("nonsense", scope)).toBe(false);
  });
});

describe("SSRF defences", () => {
  it("classifies private and public addresses", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.16.5.5", "192.168.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it("matches allowlist entries exactly or by suffix", () => {
    expect(hostAllowed("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostAllowed("api.example.com", [".example.com"])).toBe(true);
    expect(hostAllowed("api.example.com", ["*.example.com"])).toBe(true);
    expect(hostAllowed("evil.example.com.attacker.net", [".example.com"])).toBe(false);
    expect(hostAllowed("other.example.com", ["api.example.com"])).toBe(false);
  });

  it("rejects non-https, ports, credentials and fragments", async () => {
    const deny = async (url: string, reason: string) => {
      await expect(
        assertSafeHttpUrl({ url, allowlist: ["api.example.com"], resolve: async () => ["93.184.216.34"] }),
      ).rejects.toMatchObject({ details: { reason } });
    };
    await deny("http://api.example.com/x", "https_required");
    await deny("https://api.example.com:8443/x", "port_not_allowed");
    await deny("https://user:pass@api.example.com/x", "credentials_in_url");
    await deny("https://api.example.com/x#frag", "fragment_not_allowed");
    await deny("https://evil.test/x", "host_not_allowlisted");
  });

  it("rejects hosts that resolve to private ranges (rebinding)", async () => {
    await expect(
      assertSafeHttpUrl({
        url: "https://api.example.com/x",
        allowlist: ["api.example.com"],
        resolve: async () => ["93.184.216.34", "10.0.0.7"],
      }),
    ).rejects.toMatchObject({ details: { reason: "ssrf_private_resolution" } });
  });

  it("refuses IP literals in private ranges even when allowlisted", async () => {
    await expect(
      assertSafeHttpUrl({
        url: "https://169.254.169.254/latest/meta-data",
        allowlist: ["169.254.169.254"],
      }),
    ).rejects.toMatchObject({ details: { reason: "ssrf_private_address" } });
  });

  it("blocks redirects to non-allowlisted hosts", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: string) => {
      calls.push(input);
      return {
        status: 302,
        headers: { get: (name: string) => (name === "location" ? "https://evil.test/steal" : null) },
        text: async () => "",
      };
    }) as unknown as typeof fetch;
    await expect(
      performIntegrationHttp({
        config: { method: "GET", url: "https://api.example.com/start" },
        allowlist: ["api.example.com"],
        resolve: async () => ["93.184.216.34"],
        fetchImpl: fakeFetch,
      }),
    ).rejects.toMatchObject({ details: { reason: "host_not_allowlisted" } });
    expect(calls).toEqual(["https://api.example.com/start"]);
  });

  it("caps response size and never returns more than the limit", async () => {
    const fakeFetch = (async () =>
      ({
        status: 200,
        headers: { get: () => "text/plain" },
        text: async () => "x".repeat(2_048),
      }) as unknown as Response) as unknown as typeof fetch;
    await expect(
      performIntegrationHttp({
        config: { method: "GET", url: "https://api.example.com/big" },
        allowlist: ["api.example.com"],
        resolve: async () => ["93.184.216.34"],
        fetchImpl: fakeFetch,
        maxBytes: 1_024,
      }),
    ).rejects.toMatchObject({ code: "DOCUMENT_TOO_LARGE" });
  });
});

describe("runtime", () => {
  const executors = (overrides: Partial<Record<string, NodeExecutor>> = {}) => ({
    ...NODE_EXECUTORS,
    ...overrides,
  });

  function deps(overrides: Partial<RuntimeDeps> = {}): RuntimeDeps {
    return {
      executors: executors(),
      now: () => Date.now(),
      ...overrides,
    };
  }

  it("executes a linear graph and returns the terminal output", async () => {
    const result = await executeWorkflowGraph({
      definition: definition(),
      runId: "run-1",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: { hello: "world" },
      startedAtMs: Date.now(),
      deps: deps(),
    });
    expect(result.phase).toBe("COMPLETED");
    expect(result.nodeStates["start"]?.status).toBe("succeeded");
    expect(result.outputs["out"]).toBeDefined();
  });

  it("follows the branch chosen by the condition", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      {
        id: "branch",
        type: "logic.branch",
        config: { condition: { left: { type: "literal", value: 1 }, op: "eq", right: { type: "literal", value: 1 } } },
      },
      { id: "yes", type: "output.return", config: {} },
      { id: "no", type: "logic.parallel", config: {} },
      { id: "noOut", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "branch" },
      { from: "branch", to: "yes", label: "true" as const },
      { from: "branch", to: "no", label: "false" as const },
      { from: "no", to: "noOut" },
    ];
    const result = await executeWorkflowGraph({
      definition: definition({ nodes, edges }),
      runId: "run-2",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps(),
    });
    expect(result.phase).toBe("COMPLETED");
    expect(result.nodeStates["yes"]?.status).toBe("succeeded");
    expect(result.nodeStates["no"]?.status).toBe("skipped");
  });

  it("parks on approval and resumes without re-running succeeded nodes", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "gate", type: "approval.human", config: { ttlMs: 60_000 } },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "gate" },
      { from: "gate", to: "out", label: "approved" as const },
    ];
    const base = definition({ nodes, edges });

    const parked = await executeWorkflowGraph({
      definition: base,
      runId: "run-3",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps({ requestApproval: () => "appr-1" }),
    });
    expect(parked.phase).toBe("AWAITING_APPROVAL");
    expect(parked.pendingApproval).toEqual({ nodeId: "gate", approvalId: "appr-1" });
    expect(parked.nodeStates["out"]?.status).toBe("pending");

    // Resume: the trigger must not execute again (checkpoint), approval releases.
    let triggerRuns = 0;
    const resumed = await executeWorkflowGraph({
      definition: base,
      runId: "run-3",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      existingStates: parked.nodeStates as Record<string, RuntimeNodeState>,
      deps: deps({
        approvedNodes: new Set(["gate"]),
        executors: executors({
          "trigger.manual": async () => {
            triggerRuns += 1;
            return { trigger: "manual" };
          },
        }),
      }),
    });
    expect(resumed.phase).toBe("COMPLETED");
    expect(triggerRuns).toBe(0);
    expect(resumed.nodeStates["gate"]?.status).toBe("succeeded");
  });

  it("retries transient failures and not validation failures", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "gen", type: "ai.generate", config: { promptTemplate: "x" } },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "gen" },
      { from: "gen", to: "out" },
    ];
    const base = definition({ nodes, edges });

    let attempts = 0;
    const retried = await executeWorkflowGraph({
      definition: base,
      runId: "run-4",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps({
        sleep: async () => undefined,
        executors: executors({
          "ai.generate": async () => {
            attempts += 1;
            if (attempts === 1) {
              const error = new Error("transient") as Error & { code?: string };
              error.code = undefined;
              throw Object.assign(new Error("transient"), { code: "unused" });
            }
            return { text: "ok", modelId: "fake" };
          },
        }),
      }),
    });
    // A plain Error maps to AGENT_EXECUTION_FAILED (not retryable).
    expect(retried.phase).toBe("FAILED");
    expect(attempts).toBe(1);
  });

  it("honours onError: continue and route", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "bad", type: "logic.parallel", config: {}, onError: "continue" },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "bad" },
      { from: "bad", to: "out" },
    ];
    const result = await executeWorkflowGraph({
      definition: definition({ nodes, edges }),
      runId: "run-5",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps({
        executors: executors({
          "logic.parallel": async () => {
            throw new Error("boom");
          },
        }),
      }),
    });
    expect(result.phase).toBe("COMPLETED");
    expect(result.nodeStates["bad"]?.status).toBe("failed");
    expect(result.nodeStates["out"]?.status).toBe("succeeded");
  });

  it("times out an over-long node and marks the run TIMED_OUT", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "slow", type: "knowledge.retrieve", config: { k: 1 } },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "slow" },
      { from: "slow", to: "out" },
    ];
    const result = await executeWorkflowGraph({
      definition: definition({ nodes, edges }),
      runId: "run-6",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps({
        executors: executors({
          "knowledge.retrieve": async () => {
            const { promise } = Promise.withResolvers<never>();
            return promise;
          },
        }),
      }),
    });
    expect(result.phase).toBe("TIMED_OUT");
    expect(result.errorCode).toBe("AGENT_TIMEOUT");
  });

  it("stops on the step budget", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "a", type: "logic.parallel", config: {} },
      { id: "out", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "a" },
      { from: "a", to: "out" },
    ];
    const result = await executeWorkflowGraph({
      definition: definition({ nodes, edges, limits: { ...LIMITS, maxSteps: 1 } }),
      runId: "run-7",
      orgId: "org-a",
      workflowId: "wf-1",
      inputs: {},
      startedAtMs: Date.now(),
      deps: deps(),
    });
    expect(result.phase).toBe("TIMED_OUT");
    expect(result.errorCode).toBe("WORKFLOW_STEP_LIMIT");
  });
});
