/**
 * Workflow runtime.
 *
 * Deterministic walk over a validated DAG:
 *   - topological order (validation guarantees acyclicity; a cycle here is a
 *     hard failure, never a loop);
 *   - activation set drives branching: a branch activates only the edge whose
 *     label matches its condition result; an approval node activates its
 *     `approved` edge once approved;
 *   - `logic.parallel` with two or more successors fans out for real: each
 *     successor's exclusive region runs concurrently in chunks of
 *     `min(limits.maxParallel ?? 4, 8)`; join nodes (reachable from more than
 *     one branch) stay in the sequential walk so their inputs are complete;
 *   - per-node state is checkpointed as each node completes (optional
 *     `checkpointNode`), serialized through one queue so writes never interleave;
 *   - budgets (steps, wall clock, node timeout) end the run as TIMED_OUT;
 *   - transient failures retry per the node type (max 2); approval and invalid
 *     input never retry;
 *   - `onError` supports fail_run | continue | route:<nodeId>. Inside a parallel
 *     group `fail_run` cancels in-flight siblings (their results are discarded
 *     and never checkpointed); `continue` lets siblings finish.
 *
 * Persistence is the caller's job: the result contains the full `nodeStates`
 * map, which the callable writes in one transaction (checkpoint writes are an
 * incremental optimisation and must be keyed per node).
 */

import { AurelithError, isAurelithError } from "../lib/errors";
import { evaluateConditionInput } from "./conditions";
import type { NodeExecutor, NodeExecutionContext } from "./executors";
import {
  NODE_TYPES_REGISTRY,
  type NodeState,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
} from "./types";

const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "NETWORK_UNAVAILABLE",
  "INTEGRATION_UNAVAILABLE",
  "DATABASE_UNAVAILABLE",
  "INFERENCE_TIMEOUT",
  "AGENT_TIMEOUT",
  "STORAGE_UNAVAILABLE",
]);

export const DEFAULT_MAX_PARALLEL = 4;
export const HARD_MAX_PARALLEL = 8;

export interface RuntimeNodeState {
  status: NodeState;
  startedAtMs?: number;
  endedAtMs?: number;
  attempts: number;
  outputSummary?: string;
  errorCode?: string;
  /** Bounded copy of the output so a resumed run can continue downstream. */
  output?: unknown;
  approvalId?: string;
}

export interface PendingApproval {
  readonly nodeId: string;
  readonly approvalId: string;
}

export type RuntimePhase =
  | "COMPLETED"
  | "FAILED"
  | "AWAITING_APPROVAL"
  | "TIMED_OUT"
  | "CANCELLED"
  | "REJECTED";

export interface WorkflowRunResult {
  readonly phase: RuntimePhase;
  readonly nodeStates: Record<string, RuntimeNodeState>;
  readonly outputs: Record<string, unknown>;
  readonly steps: number;
  readonly errorCode?: string;
  readonly pendingApproval?: PendingApproval;
}

export interface RuntimeDeps {
  readonly executors: Readonly<Record<string, NodeExecutor>>;
  readonly now: () => number;
  readonly isCancelled?: () => Promise<boolean>;
  /** Nodes already approved by a human (resume path). */
  readonly approvedNodes?: ReadonlySet<string>;
  /** Creates the approval record and returns its id. */
  readonly requestApproval?: (node: WorkflowNode) => string;
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Durable per-node checkpoint. Calls are serialized by the runtime; a node's
   * write is complete before the next one starts.
   */
  readonly checkpointNode?: (nodeId: string, state: RuntimeNodeState) => Promise<void>;
  /**
   * Lease heartbeat (D4). Called after every node completion; a rejection ends
   * the run as FAILED/SYNC_FAILED rather than risking an overlap.
   */
  readonly renewLease?: () => Promise<void>;
}

export interface ExecuteWorkflowParams {
  readonly definition: WorkflowDefinition;
  readonly runId: string;
  readonly orgId: string;
  readonly workflowId: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly startedAtMs: number;
  readonly existingStates?: Readonly<Record<string, RuntimeNodeState>>;
  readonly deps: RuntimeDeps;
  readonly executorContext?: Partial<
    Pick<NodeExecutionContext, "modelProvider" | "knowledgeCaller" | "fetchImpl" | "resolveHost" | "loadIntegration">
  >;
}

const MAX_PERSISTED_OUTPUT_BYTES = 8 * 1024;

function serialiseOutput(value: unknown): { output?: unknown; summary: string } {
  let serialised: string;
  try {
    serialised = JSON.stringify(value) ?? "";
  } catch {
    return { summary: typeof value };
  }
  if (serialised.length > MAX_PERSISTED_OUTPUT_BYTES) {
    // Too large to checkpoint safely: keep a summary, drop the payload.
    return { summary: `${serialised.length} bytes (not checkpointed)` };
  }
  return { output: value, summary: `${serialised.length} bytes` };
}

function topologicalOrder(definition: WorkflowDefinition): string[] {
  const indegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of definition.nodes) {
    indegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }
  for (const edge of definition.edges) {
    adjacency.get(edge.from)?.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const queue = definition.nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).map((node) => node.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const remaining = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  if (order.length !== definition.nodes.length) {
    throw new AurelithError("WORKFLOW_INVALID", "Graph has a cycle.", { reason: "cycle" });
  }
  return order;
}

type NodeOutcome =
  | { kind: "ok" }
  | { kind: "not_activated" }
  | { kind: "discarded" }
  | { kind: "failed"; code: string; onError: "continue" | "route" | "fail_run"; route?: string }
  | { kind: "end"; result: WorkflowRunResult };

type GroupOutcome =
  | { kind: "ok" }
  | { kind: "failed"; code: string }
  | { kind: "end"; result: WorkflowRunResult };

export async function executeWorkflowGraph(params: ExecuteWorkflowParams): Promise<WorkflowRunResult> {
  const { definition, deps } = params;
  const order = topologicalOrder(definition);
  const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const edge of definition.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }

  const states: Record<string, RuntimeNodeState> = { ...(params.existingStates ?? {}) };
  for (const node of definition.nodes) {
    states[node.id] = states[node.id] ?? { status: "pending", attempts: 0 };
  }

  const entry = definition.nodes.find((node) => NODE_TYPES_REGISTRY[node.type]?.entry === true);
  if (entry === undefined) {
    return { phase: "FAILED", nodeStates: states, outputs: {}, steps: 0, errorCode: "WORKFLOW_INVALID" };
  }

  const activated = new Set<string>([entry.id]);
  const outputs: Record<string, unknown> = {};
  const approvedNodes = deps.approvedNodes ?? new Set<string>();
  const handled = new Set<string>();
  let steps = 0;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // Serialized checkpoint queue: per-node writes happen one at a time and never
  // interleave, so a crash mid-group leaves a consistent prefix.
  let checkpointChain: Promise<void> = Promise.resolve();
  const checkpoint = (nodeId: string, state: RuntimeNodeState): Promise<void> => {
    if (deps.checkpointNode === undefined) return Promise.resolve();
    const write = checkpointChain.then(() => deps.checkpointNode?.(nodeId, { ...state }));
    checkpointChain = write.catch(() => undefined);
    return write;
  };

  const failureResult = (code: string): WorkflowRunResult => ({
    phase: "FAILED",
    nodeStates: states,
    outputs,
    steps,
    errorCode: code,
  });

  const activateSuccessors = (node: WorkflowNode, branchResult?: boolean): void => {
    for (const edge of outgoing.get(node.id) ?? []) {
      if (edge.label === "true" || edge.label === "false") {
        const expected = branchResult === true ? "true" : "false";
        if (edge.label !== expected) continue;
      }
      // Reaching a successful approval node means the human approved it, so the
      // `approved` edge activates exactly like an unlabelled one.
      activated.add(edge.to);
    }
  };

  /** Propagates a succeeded node reached on the resume path. */
  const propagateSucceeded = (node: WorkflowNode, state: RuntimeNodeState): void => {
    outputs[node.id] = state.output;
    if (!activated.has(node.id)) return;
    if (node.type === "logic.branch") {
      const branch = state.output as { result?: unknown } | undefined;
      activateSuccessors(node, branch?.result === true);
    } else {
      activateSuccessors(node);
    }
  };

  /** Checkpoint + lease heartbeat; returns an end result if persistence failed. */
  const afterNode = async (nodeId: string): Promise<WorkflowRunResult | null> => {
    try {
      const state = states[nodeId];
      if (state !== undefined) await checkpoint(nodeId, state);
      if (deps.renewLease !== undefined) await deps.renewLease();
      return null;
    } catch {
      return failureResult("SYNC_FAILED");
    }
  };

  const runOneNode = async (nodeId: string, shouldDiscard?: () => boolean): Promise<NodeOutcome> => {
    const node = nodeById.get(nodeId);
    if (node === undefined) return { kind: "ok" };
    const state = states[nodeId] ?? { status: "pending", attempts: 0 };
    states[nodeId] = state;

    if (state.status === "succeeded") {
      propagateSucceeded(node, state);
      handled.add(nodeId);
      return { kind: "ok" };
    }
    if (state.status === "failed" || state.status === "skipped") return { kind: "ok" };
    if (!activated.has(nodeId)) return { kind: "not_activated" };

    if (deps.isCancelled !== undefined && (await deps.isCancelled())) {
      return { kind: "end", result: { phase: "CANCELLED", nodeStates: states, outputs, steps, errorCode: undefined } };
    }
    if (steps >= definition.limits.maxSteps) {
      return {
        kind: "end",
        result: { phase: "TIMED_OUT", nodeStates: states, outputs, steps, errorCode: "WORKFLOW_STEP_LIMIT" },
      };
    }
    if (deps.now() - params.startedAtMs > definition.limits.maxWallClockMs) {
      return {
        kind: "end",
        result: { phase: "TIMED_OUT", nodeStates: states, outputs, steps, errorCode: "AGENT_TIMEOUT" },
      };
    }

    const definitionForType = NODE_TYPES_REGISTRY[node.type];
    if (definitionForType === undefined) {
      states[nodeId] = { ...state, status: "failed", errorCode: "WORKFLOW_INVALID" };
      handled.add(nodeId);
      return { kind: "end", result: failureResult("WORKFLOW_INVALID") };
    }

    // ---- human approval parks the run before the node executes ----
    if (node.type === "approval.human" && !approvedNodes.has(nodeId)) {
      const approvalId = deps.requestApproval === undefined ? `appr_${nodeId}` : deps.requestApproval(node);
      states[nodeId] = {
        ...state,
        status: "awaiting_approval",
        approvalId,
        startedAtMs: deps.now(),
        attempts: state.attempts,
      };
      handled.add(nodeId);
      const persisted = await afterNode(nodeId);
      if (persisted !== null) return { kind: "end", result: persisted };
      return {
        kind: "end",
        result: {
          phase: "AWAITING_APPROVAL",
          nodeStates: states,
          outputs,
          steps,
          pendingApproval: { nodeId, approvalId },
        },
      };
    }

    // ---- input assembly: run inputs + predecessor outputs ----
    const predecessorIds = definition.edges
      .filter((edge) => edge.to === nodeId)
      .map((edge) => edge.from);
    const upstream: Record<string, unknown> = {};
    for (const predecessorId of predecessorIds) upstream[predecessorId] = outputs[predecessorId];
    const mergedInput =
      predecessorIds.length === 0
        ? { ...params.inputs }
        : predecessorIds.length === 1
          ? outputs[predecessorIds[0] as string]
          : upstream;
    const scope = { inputs: params.inputs, nodes: outputs };

    const executor = deps.executors[node.type];
    if (executor === undefined) {
      states[nodeId] = { ...state, status: "failed", errorCode: "WORKFLOW_INVALID" };
      handled.add(nodeId);
      return { kind: "end", result: failureResult("WORKFLOW_INVALID") };
    }

    const startedAtMs = deps.now();
    let attempt = 0;
    let lastError: unknown;
    let succeeded = false;
    let result: unknown;

    while (attempt < definitionForType.retry.maxAttempts) {
      if (shouldDiscard?.() === true) return { kind: "discarded" };
      attempt += 1;
      steps += 1;
      const context: NodeExecutionContext = {
        orgId: params.orgId,
        workflowId: params.workflowId,
        runId: params.runId,
        nodeId,
        nodeType: node.type,
        attempt,
        config: node.config,
        input: mergedInput,
        inputs: params.inputs,
        scope,
        nowMs: deps.now(),
        ...(params.executorContext ?? {}),
      };
      try {
        result = await withTimeout(executor(context), definitionForType.timeoutMs, nodeId);
        succeeded = true;
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        const code = isAurelithError(error) ? error.code : "AGENT_EXECUTION_FAILED";
        const retryable = TRANSIENT_CODES.has(code);
        if (!retryable || attempt >= definitionForType.retry.maxAttempts) break;
        await sleep(definitionForType.retry.backoffMs);
      }
    }

    // fail_run sibling cancellation: discard this node's result, write nothing.
    if (shouldDiscard?.() === true) return { kind: "discarded" };

    const endedAtMs = deps.now();
    if (succeeded) {
      const serialised = serialiseOutput(result);
      states[nodeId] = {
        ...state,
        status: "succeeded",
        startedAtMs,
        endedAtMs,
        attempts: state.attempts + attempt,
        outputSummary: serialised.summary,
        ...(serialised.output === undefined ? {} : { output: serialised.output }),
      };
      outputs[nodeId] = result;
      handled.add(nodeId);
      if (node.type === "logic.branch") {
        const branch = result as { result?: unknown };
        activateSuccessors(node, branch.result === true);
      } else {
        activateSuccessors(node);
      }
      const persisted = await afterNode(nodeId);
      if (persisted !== null) return { kind: "end", result: persisted };
      return { kind: "ok" };
    }

    const code = lastError instanceof AurelithError
      ? lastError.code
      : lastError instanceof NodeTimeoutError
        ? "AGENT_TIMEOUT"
        : "AGENT_EXECUTION_FAILED";
    states[nodeId] = {
      ...state,
      status: "failed",
      startedAtMs,
      endedAtMs,
      attempts: state.attempts + attempt,
      errorCode: code,
    };
    handled.add(nodeId);

    if (code === "AGENT_TIMEOUT" && lastError instanceof NodeTimeoutError) {
      const persisted = await afterNode(nodeId);
      if (persisted !== null) return { kind: "end", result: persisted };
      return {
        kind: "end",
        result: { phase: "TIMED_OUT", nodeStates: states, outputs, steps, errorCode: "AGENT_TIMEOUT" },
      };
    }

    const onError = node.onError ?? "fail_run";
    if (onError === "continue") {
      activateSuccessors(node);
      const persisted = await afterNode(nodeId);
      if (persisted !== null) return { kind: "end", result: persisted };
      return { kind: "failed", code, onError: "continue" };
    }
    if (onError.startsWith("route:")) {
      const target = onError.slice("route:".length);
      activated.add(target);
      const persisted = await afterNode(nodeId);
      if (persisted !== null) return { kind: "end", result: persisted };
      return { kind: "failed", code, onError: "route", route: target };
    }
    const persisted = await afterNode(nodeId);
    if (persisted !== null) return { kind: "end", result: persisted };
    return { kind: "failed", code, onError: "fail_run" };
  };

  const reachableFrom = (startId: string): Set<string> => {
    const seen = new Set<string>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      for (const edge of outgoing.get(current) ?? []) {
        if (seen.has(edge.to)) continue;
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
    return seen;
  };

  /**
   * Fan-out execution for a successful `logic.parallel` node with ≥2 successors.
   * Each successor's exclusive region runs in topological order; shared join
   * nodes are excluded so the sequential walk executes them exactly once.
   */
  const runParallelGroup = async (parallelNode: WorkflowNode): Promise<GroupOutcome> => {
    const successors = (outgoing.get(parallelNode.id) ?? []).map((edge) => edge.to);
    if (new Set(successors).size < 2) return { kind: "ok" };

    const reachSets = successors.map((successor) => reachableFrom(successor));
    const regions = successors.map((_, index) =>
      order.filter(
        (nodeId) =>
          reachSets[index]?.has(nodeId) === true &&
          !reachSets.some((other, otherIndex) => otherIndex !== index && other.has(nodeId)),
      ),
    ).filter((region) => region.length > 0);
    if (regions.length < 2) return { kind: "ok" };

    const limit = Math.min(
      Math.max(definition.limits.maxParallel ?? DEFAULT_MAX_PARALLEL, 1),
      HARD_MAX_PARALLEL,
    );
    let aborted = false;
    const abort = Promise.withResolvers<void>();
    const abortNow = (): void => {
      if (aborted) return;
      aborted = true;
      abort.resolve();
    };

    const runRegion = async (region: readonly string[]): Promise<GroupOutcome> => {
      for (const nodeId of region) {
        if (aborted) return { kind: "ok" };
        if (handled.has(nodeId)) continue;
        const node = nodeById.get(nodeId);
        if (node === undefined) continue;
        const state = states[nodeId];
        if (state === undefined) continue;
        if (state.status === "failed" || state.status === "skipped" || state.status === "awaiting_approval") continue;
        if (state.status === "pending" && !activated.has(nodeId)) continue;

        const execution = runOneNode(nodeId, () => aborted);
        const raced = await Promise.race([
          execution.then((outcome) => ({ outcome })),
          abort.promise.then(() => null),
        ]);
        if (raced === null) return { kind: "ok" };
        const outcome = raced.outcome;

        if (outcome.kind === "end") {
          abortNow();
          return { kind: "end", result: outcome.result };
        }
        if (outcome.kind === "failed" && outcome.onError === "fail_run") {
          abortNow();
          return { kind: "failed", code: outcome.code };
        }
        if (outcome.kind === "discarded") return { kind: "ok" };

        // Nested fan-out stays inside the branch.
        if (node.type === "logic.parallel" && states[nodeId]?.status === "succeeded") {
          const nested = await runParallelGroup(node);
          if (nested.kind !== "ok") {
            abortNow();
            return nested;
          }
        }
      }
      return { kind: "ok" };
    };

    // Bounded concurrency: chunks of `limit` branches, each chunk awaited fully.
    for (let index = 0; index < regions.length; index += limit) {
      const chunk = regions.slice(index, index + limit);
      const results = await Promise.all(chunk.map((region) => runRegion(region)));
      const stop = results.find((result) => result.kind !== "ok");
      if (stop !== undefined) return stop;
      if (aborted) return { kind: "ok" };
    }
    return { kind: "ok" };
  };

  for (const nodeId of order) {
    if (handled.has(nodeId)) continue;
    const node = nodeById.get(nodeId);
    if (node === undefined) continue;
    let state = states[nodeId] ?? { status: "pending", attempts: 0 };
    states[nodeId] = state;

    if (state.status === "succeeded") {
      propagateSucceeded(node, state);
      handled.add(nodeId);
      continue;
    }
    if (state.status === "failed" || state.status === "skipped") continue;

    if (!activated.has(nodeId)) {
      states[nodeId] = { ...state, status: "skipped" };
      continue;
    }

    const outcome = await runOneNode(nodeId);
    if (outcome.kind === "end") return outcome.result;
    if (outcome.kind === "failed" && outcome.onError === "fail_run") {
      return failureResult(outcome.code);
    }

    state = states[nodeId] ?? state;
    if (node.type === "logic.parallel" && state.status === "succeeded") {
      const group = await runParallelGroup(node);
      if (group.kind === "end") return group.result;
      if (group.kind === "failed") return failureResult(group.code);
    }
  }

  // Collect terminal output nodes.
  const terminalOutputs: Record<string, unknown> = {};
  for (const node of definition.nodes) {
    const state = states[node.id];
    if (node.type === "output.return" && state?.status === "succeeded") {
      terminalOutputs[node.id] = outputs[node.id];
    }
  }

  return { phase: "COMPLETED", nodeStates: states, outputs: terminalOutputs, steps };
}

class NodeTimeoutError extends Error {
  constructor(readonly nodeId: string, readonly timeoutMs: number) {
    super(`node ${nodeId} exceeded ${timeoutMs}ms`);
    this.name = "NodeTimeoutError";
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, nodeId: string): Promise<T> {
  const timer = Promise.withResolvers<never>();
  const handle = setTimeout(
    () => timer.reject(new NodeTimeoutError(nodeId, timeoutMs)),
    timeoutMs,
  );
  try {
    return await Promise.race([promise, timer.promise]);
  } finally {
    clearTimeout(handle);
  }
}

/** Evaluates a branch condition for tests/tools without running the graph. */
export function previewBranch(condition: unknown, scope: Record<string, unknown>): boolean {
  return evaluateConditionInput(condition, scope);
}
