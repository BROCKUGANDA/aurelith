import type { WorkflowDraft } from "./graph";
import type { RunNodeState, WorkflowRunRecord } from "./remote";

/**
 * Pure run projection. `workflow_runs` is server-written; this module only
 * orders and summarises what the server already decided.
 */

export type NodeRunStatus = RunNodeState["status"];

export interface ProjectedNode {
  readonly nodeId: string;
  readonly index: number;
  readonly label: string;
  readonly type: string;
  readonly status: NodeRunStatus;
  readonly attempts: number;
  readonly durationMs: number | null;
  readonly outputSummary: string | null;
  readonly errorCode: string | null;
  readonly approvalId: string | null;
}

export interface RunProjection {
  readonly nodes: readonly ProjectedNode[];
  readonly counts: Readonly<Record<NodeRunStatus, number>>;
  readonly pendingApproval: { readonly nodeId: string; readonly approvalId: string; readonly expiresAtMs: number | null } | null;
  readonly stepsUsed: number;
  readonly stepBudget: number;
  readonly elapsedMs: number | null;
  readonly wallClockBudgetMs: number;
  readonly terminal: boolean;
}

const EMPTY_COUNTS: Record<NodeRunStatus, number> = {
  pending: 0,
  running: 0,
  succeeded: 0,
  failed: 0,
  skipped: 0,
  awaiting_approval: 0,
};

function durationOf(state: RunNodeState): number | null {
  if (state.durationMs !== null) return state.durationMs;
  if (state.startedAtMs !== null && state.endedAtMs !== null) {
    return Math.max(0, state.endedAtMs - state.startedAtMs);
  }
  return null;
}

export function projectRun(input: {
  readonly run: WorkflowRunRecord;
  readonly draft: WorkflowDraft | null;
  readonly nowMs?: number;
}): RunProjection {
  const { run, draft } = input;
  const nowMs = input.nowMs ?? Date.now();
  const byId = new Map((draft?.nodes ?? []).map((node, index) => [node.id, { node, index }]));
  const ids = Object.keys(run.nodeStates);

  const nodes: ProjectedNode[] = ids
    .map((nodeId) => {
      const state = run.nodeStates[nodeId];
      if (state === undefined) return null;
      const meta = byId.get(nodeId);
      return {
        nodeId,
        index: meta?.index ?? 999,
        label: meta?.node.name ?? nodeId,
        type: meta?.node.type ?? "unknown",
        status: state.status,
        attempts: state.attempts,
        durationMs: durationOf(state),
        outputSummary: state.outputSummary,
        errorCode: state.errorCode,
        approvalId: state.approvalId,
      } satisfies ProjectedNode;
    })
    .filter((entry): entry is ProjectedNode => entry !== null)
    .sort((left, right) => left.index - right.index || left.nodeId.localeCompare(right.nodeId));

  const counts = { ...EMPTY_COUNTS };
  for (const node of nodes) counts[node.status] += 1;

  const pending = run.approvals.find((entry) => entry.status === "pending") ?? null;
  const elapsedMs =
    run.startedAtMs === null
      ? null
      : Math.max(0, (run.endedAtMs ?? nowMs) - run.startedAtMs);

  return {
    nodes,
    counts,
    pendingApproval:
      pending === null
        ? null
        : { nodeId: pending.nodeId, approvalId: pending.approvalId, expiresAtMs: pending.expiresAtMs },
    stepsUsed: run.stepCount,
    stepBudget: draft?.limits.maxSteps ?? 200,
    elapsedMs,
    wallClockBudgetMs: draft?.limits.maxWallClockMs ?? 600_000,
    terminal: ["completed", "failed", "cancelled", "timed_out", "rejected"].includes(run.status),
  };
}

export const NODE_STATUS_TONE: Readonly<Record<NodeRunStatus, "neutral" | "accent" | "success" | "warning" | "danger" | "info">> = {
  pending: "neutral",
  running: "accent",
  succeeded: "success",
  failed: "danger",
  skipped: "neutral",
  awaiting_approval: "warning",
};
