/**
 * D1 fan-out timing/semantics, D2 phase↔status bijection, D4 lease heartbeat.
 */
import { describe, expect, it } from "vitest";
import {
  executeWorkflowGraph,
  type RuntimeDeps,
  type RuntimeNodeState,
  type RuntimePhase,
} from "../../src/workflows/runtime";
import { NODE_EXECUTORS, type NodeExecutor } from "../../src/workflows/executors";
import type { WorkflowDefinition } from "../../src/workflows/types";
import { PHASE_STATUS, STATUS_PHASE, phaseForStatus, statusForPhase } from "../../src/workflows/status";
import { computeLeaseTarget, shouldStartScheduledRun } from "../../src/workflows/lease";

// ---------- D2: compile-time exhaustiveness (fails `tsc` if a phase is unmapped)
type Assert<T extends true> = T;
type _EveryPhaseMapped = Assert<Exclude<RuntimePhase, keyof typeof PHASE_STATUS> extends never ? true : false>;
type _EveryMappedStatusInverse = Assert<
  Exclude<(typeof PHASE_STATUS)[keyof typeof PHASE_STATUS], keyof typeof STATUS_PHASE> extends never ? true : false
>;

const LIMITS = { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 };

function parallelDefinition(maxParallel: number, failedBranchOnError?: "continue" | "fail_run"): WorkflowDefinition {
  const branchNode = (id: string) => ({
    id,
    type: "knowledge.retrieve" as const,
    config: { k: 1 },
    ...(id === "b" && failedBranchOnError !== undefined ? { onError: failedBranchOnError } : {}),
  });
  return {
    name: "Parallel fan-out",
    trigger: "manual",
    nodes: [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "fan", type: "logic.parallel", config: {} },
      branchNode("a"),
      branchNode("b"),
      branchNode("c"),
      { id: "join", type: "output.return", config: {} },
    ],
    edges: [
      { from: "start", to: "fan" },
      { from: "fan", to: "a" },
      { from: "fan", to: "b" },
      { from: "fan", to: "c" },
      { from: "a", to: "join" },
      { from: "b", to: "join" },
      { from: "c", to: "join" },
    ],
    limits: { ...LIMITS, maxParallel },
  } as WorkflowDefinition;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function runParallel(params: {
  maxParallel: number;
  branchDelayMs: number;
  bDelayMs?: number;
  onError?: "continue" | "fail_run";
  checkpointed?: string[];
  renewLease?: () => Promise<void>;
  now?: () => number;
  startedAtMs?: number;
  maxWallClockMs?: number;
}): Promise<{ phase: string; elapsedMs: number; states: Record<string, RuntimeNodeState>; errorCode?: string }> {
  const executor: NodeExecutor = async (context) => {
    if (context.nodeId === "b" && params.bDelayMs !== undefined) {
      await sleep(params.bDelayMs);
      if (params.onError !== undefined) throw new Error("branch b failed");
      return { branch: "b" };
    }
    await sleep(params.branchDelayMs);
    if (context.nodeId === "b" && params.onError !== undefined) throw new Error("branch b failed");
    return { branch: context.nodeId };
  };
  const deps: RuntimeDeps = {
    executors: { ...NODE_EXECUTORS, "knowledge.retrieve": executor },
    now: params.now ?? Date.now,
    ...(params.renewLease === undefined ? {} : { renewLease: params.renewLease }),
    ...(params.checkpointed === undefined
      ? {}
      : {
          checkpointNode: async (nodeId: string, state: RuntimeNodeState) => {
            params.checkpointed?.push(`${nodeId}:${state.status}`);
          },
        }),
  };
  const definition = parallelDefinition(params.maxParallel, params.onError);
  if (params.maxWallClockMs !== undefined) definition.limits.maxWallClockMs = params.maxWallClockMs;
  const startedAt = performance.now();
  const result = await executeWorkflowGraph({
    definition,
    runId: "run-parallel",
    orgId: "org-a",
    workflowId: "wf-1",
    inputs: {},
    startedAtMs: params.startedAtMs ?? Date.now(),
    deps,
  });
  return {
    phase: result.phase,
    elapsedMs: performance.now() - startedAt,
    states: result.nodeStates,
    ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
  };
}

describe("D1 logic.parallel fan-out", () => {
  it("runs three 100ms branches in ≈1× delay with maxParallel ≥ 3", async () => {
    const result = await runParallel({ maxParallel: 3, branchDelayMs: 100 });
    expect(result.phase).toBe("COMPLETED");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(90);
    expect(result.elapsedMs).toBeLessThan(230);
    for (const id of ["a", "b", "c", "join"]) {
      expect(result.states[id]?.status).toBe("succeeded");
    }
  });

  it("runs the same branches in ≈3× delay with maxParallel = 1", async () => {
    const result = await runParallel({ maxParallel: 1, branchDelayMs: 100 });
    expect(result.phase).toBe("COMPLETED");
    expect(result.elapsedMs).toBeGreaterThanOrEqual(280);
    expect(result.elapsedMs).toBeLessThan(600);
  });

  it("onError: continue lets sibling branches finish and the run complete", async () => {
    const checkpointed: string[] = [];
    const result = await runParallel({
      maxParallel: 3,
      branchDelayMs: 100,
      bDelayMs: 10,
      onError: "continue",
      checkpointed,
    });
    expect(result.phase).toBe("COMPLETED");
    expect(result.states["b"]?.status).toBe("failed");
    expect(result.states["a"]?.status).toBe("succeeded");
    expect(result.states["c"]?.status).toBe("succeeded");
    expect(result.states["join"]?.status).toBe("succeeded");
    expect(checkpointed).toContain("a:succeeded");
    expect(checkpointed).toContain("c:succeeded");
  });

  it("onError: fail_run cancels in-flight siblings without checkpointing them", async () => {
    const checkpointed: string[] = [];
    const result = await runParallel({
      maxParallel: 3,
      branchDelayMs: 300,
      bDelayMs: 10,
      onError: "fail_run",
      checkpointed,
    });
    expect(result.phase).toBe("FAILED");
    expect(result.errorCode).toBe("AGENT_EXECUTION_FAILED");
    // Returned as soon as b failed, not after the 300ms siblings.
    expect(result.elapsedMs).toBeLessThan(250);
    expect(checkpointed).not.toContain("a:succeeded");
    expect(checkpointed).not.toContain("c:succeeded");
  });
});

describe("D2 phase ↔ persisted status", () => {
  it("maps every phase to exactly one status and back", () => {
    const statuses = Object.values(PHASE_STATUS);
    expect(new Set(statuses).size).toBe(statuses.length);
    for (const phase of Object.keys(PHASE_STATUS) as RuntimePhase[]) {
      const status = statusForPhase(phase);
      expect(phaseForStatus(status)).toBe(phase);
    }
    // Every persisted phase-status has a phase; queued/running are lifecycle-only.
    expect(Object.keys(STATUS_PHASE).sort()).toEqual([...statuses].sort());
    expect(phaseForStatus("running")).toBeNull();
    expect(PHASE_STATUS.TIMED_OUT).toBe("timed_out");
    expect(PHASE_STATUS.REJECTED).toBe("rejected");
  });
});

describe("D4 scheduler lease heartbeat", () => {
  it("renews through a 6-minute run and keeps the next 5-minute tick out", async () => {
    // Simulated clock: each node completion advances 120 s.
    let clock = 1_000;
    const targets: Array<number | null> = [];
    const result = await executeWorkflowGraph({
      definition: {
        name: "Slow sequential",
        trigger: "manual",
        nodes: [
          { id: "start", type: "trigger.manual", config: {} },
          { id: "mid", type: "logic.parallel", config: {} },
          { id: "out", type: "output.return", config: {} },
        ],
        edges: [
          { from: "start", to: "mid" },
          { from: "mid", to: "out" },
        ],
        limits: { ...LIMITS, maxWallClockMs: 6 * 60_000 },
      } as WorkflowDefinition,
      runId: "run-lease",
      orgId: "org-a",
      workflowId: "wf-lease",
      inputs: {},
      startedAtMs: 0,
      deps: {
        executors: NODE_EXECUTORS,
        now: () => clock,
        renewLease: async () => {
          targets.push(computeLeaseTarget({ nowMs: clock, startedAtMs: 0, maxWallClockMs: 6 * 60_000 }));
          clock += 120_000;
        },
      },
    });

    expect(result.phase).toBe("COMPLETED");
    expect(targets).toHaveLength(3); // one heartbeat per executed node
    const lastLease = targets.at(-1) ?? 0;
    expect(lastLease).toBe(6 * 60_000);
    // Tick at 5 minutes: the renewed lease (6 min) is still live → skip.
    expect(shouldStartScheduledRun({ nextRunAtMs: 0, lockedUntilMs: lastLease ?? 0, nowMs: 5 * 60_000 })).toBe(false);
    // A crashed run that stopped renewing at 4 min cannot block the 5-min tick.
    expect(shouldStartScheduledRun({ nextRunAtMs: 0, lockedUntilMs: 4 * 60_000, nowMs: 5 * 60_000 })).toBe(true);
  });

  it("never extends the lease past the run's own wall-clock budget", () => {
    expect(computeLeaseTarget({ nowMs: 0, startedAtMs: 0, maxWallClockMs: 120_000 })).toBe(120_000);
    expect(computeLeaseTarget({ nowMs: 120_000, startedAtMs: 0, maxWallClockMs: 120_000 })).toBeNull();
  });
});
