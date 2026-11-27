import type { StartAgentRunResponse } from "@/lib/data/agent-transport";
import type { CloudRunRecord } from "@/lib/data/repositories/agents";
import type { AurelithError } from "@/lib/domain/errors";

/**
 * Run view state machine.
 *
 * `startAgentRun` returns an ack, not the run document. The real run (limits,
 * steps, approvals, tool ids) only exists in the snapshot subscription. Between
 * those two moments the UI must say "pending sync" and must not invent limits,
 * an `unknown` tool id, or approval controls: a guessed limit is not a server
 * fact and an operator could act on it.
 */
export interface PendingRunProjection {
  readonly runId: string;
  readonly status: StartAgentRunResponse["status"];
  readonly phase: StartAgentRunResponse["phase"];
  readonly stepCount: number;
  readonly toolCallCount: number;
  /** Present when the server asked for an approval; the tool id is unknown. */
  readonly pendingApprovalId: string | null;
  readonly startedAt: string;
}

export interface RunViewState {
  /** The run being followed; survives the pending → snapshot transition. */
  readonly runId: string | null;
  /** Non-null only before the first snapshot (never contains limits). */
  readonly pending: PendingRunProjection | null;
  /** Server snapshot; the only source of limits, steps and approvals. */
  readonly run: CloudRunRecord | null;
  readonly pendingSync: boolean;
  readonly error: AurelithError | null;
}

export const EMPTY_RUN_VIEW: RunViewState = {
  runId: null,
  pending: null,
  run: null,
  pendingSync: false,
  error: null,
};

export function startRunView(response: StartAgentRunResponse, nowIso: string): RunViewState {
  return {
    runId: response.runId,
    pending: {
      runId: response.runId,
      status: response.status,
      phase: response.phase,
      stepCount: response.stepCount,
      toolCallCount: response.toolCallCount,
      pendingApprovalId: response.pendingApproval?.approvalId ?? null,
      startedAt: nowIso,
    },
    run: null,
    pendingSync: true,
    error: null,
  };
}

export function applyRunSnapshot(state: RunViewState, run: CloudRunRecord): RunViewState {
  return {
    runId: run.id,
    pending: null,
    run,
    pendingSync: false,
    error: null,
  };
}

export function applyRunSubscriptionError(
  state: RunViewState,
  error: AurelithError,
): RunViewState {
  return { ...state, runId: null, pending: null, run: null, pendingSync: false, error };
}

/** True only when a real snapshot carries an actionable pending approval. */
export function approvalAvailable(state: RunViewState): boolean {
  if (state.pendingSync || state.run === null) return false;
  return state.run.approvals.some((approval) => approval.status === "pending");
}
