/**
 * Agent run runtime.
 *
 * Executes a plan step by step through the state machine with:
 *   - hard budgets (maxSteps / maxToolCalls / maxWallClockMs),
 *   - authorization *before* every execution (and a pre-flight pass at
 *     POLICY_CHECK so a doomed plan is rejected rather than half-run),
 *   - a human approval gate for tools that declare `requiresApproval`,
 *   - cancellation checks between steps and abort signals for in-flight work,
 *   - output validation against the tool's `outputSchema` (a mismatch fails the
 *     run; output is never coerced or truncated into shape),
 *   - a per-step log in the shape documented for `agent_runs.steps`.
 *
 * All I/O is injected (`RuntimePorts`), so the decision logic is unit-testable
 * without Firestore, while the callable supplies real ports.
 *
 * A model may propose plan data upstream; every step is still re-authorized here.
 */

import { canonicalize, sha256Hex } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import type { AuthorizeDecision } from "./authorize";
import {
  assertTransition,
  canTransition,
  isTerminal,
  type RunState,
} from "./state-machine";
import type { ToolDefinition } from "./tool-registry";

export interface RunPlanStep {
  readonly toolId: string;
  readonly input: unknown;
}

export interface RunLimits {
  readonly maxSteps: number;
  readonly maxWallClockMs: number;
  readonly maxToolCalls: number;
}

/** Absolute ceilings; a caller may ask for less, never more. */
export const PLATFORM_RUN_LIMITS: RunLimits = {
  maxSteps: 200,
  maxWallClockMs: 10 * 60 * 1000,
  maxToolCalls: 200,
};

export const DEFAULT_RUN_LIMITS: RunLimits = {
  maxSteps: 20,
  maxWallClockMs: 60_000,
  maxToolCalls: 20,
};

export function resolveRunLimits(requested: Partial<RunLimits> | undefined): RunLimits {
  const limits: RunLimits = {
    maxSteps: requested?.maxSteps ?? DEFAULT_RUN_LIMITS.maxSteps,
    maxWallClockMs: requested?.maxWallClockMs ?? DEFAULT_RUN_LIMITS.maxWallClockMs,
    maxToolCalls: requested?.maxToolCalls ?? DEFAULT_RUN_LIMITS.maxToolCalls,
  };
  for (const key of ["maxSteps", "maxWallClockMs", "maxToolCalls"] as const) {
    const value = limits[key];
    if (!Number.isInteger(value) || value < 1) {
      throw new AurelithError("DOCUMENT_INVALID", undefined, {
        reason: "invalid_run_limit",
        diagnostics: { limit: key },
      });
    }
    if (value > PLATFORM_RUN_LIMITS[key]) {
      throw new AurelithError("DOCUMENT_INVALID", undefined, {
        reason: "run_limit_above_platform_cap",
        diagnostics: { limit: key, requested: value, cap: PLATFORM_RUN_LIMITS[key] },
      });
    }
  }
  return limits;
}

/** `agent_runs.steps[]` shape (docs/DATABASE.md §3.10). */
export interface StepLog {
  readonly index: number;
  readonly kind: "plan" | "tool" | "observe" | "verify";
  readonly toolKey?: string;
  readonly inputHash?: string;
  readonly outputSummary?: string;
  readonly status: "ok" | "denied" | "retried" | "skipped" | "error";
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly approvalId?: string;
}

export interface PendingApproval {
  readonly approvalId: string;
  readonly stepIndex: number;
  readonly toolId: string;
}

export interface RunExecution {
  readonly state: RunState;
  readonly steps: readonly StepLog[];
  readonly toolCalls: number;
  readonly pendingApproval?: PendingApproval;
  readonly errorCode?: string;
  readonly verifierVerdict?: { readonly passed: boolean; readonly reasons: readonly string[] };
  readonly phaseTrail: readonly RunState[];
}

export interface RuntimePorts {
  readonly getTool: (toolId: string) => ToolDefinition | undefined;
  readonly authorize: (toolId: string, input: unknown) => Promise<AuthorizeDecision>;
  readonly execute: (toolId: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly now: () => number;
  readonly isCancelled: () => Promise<boolean>;
  /** Persists a pending approval and returns its id. */
  readonly requestApproval: (stepIndex: number, toolId: string) => string;
  readonly sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function summarizeOutput(value: unknown): string {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object" && value !== null) {
    return `object(${Object.keys(value).length} keys)`;
  }
  return typeof value;
}

function hashInput(input: unknown): string {
  try {
    return sha256Hex(canonicalize(input)).slice(0, 16);
  } catch {
    // Unhashable input is already suspect; mark it rather than crash the run.
    return "unhashable";
  }
}

export interface ExecutePlanParams {
  readonly plan: readonly RunPlanStep[];
  readonly limits: RunLimits;
  readonly ports: RuntimePorts;
  readonly startedAtMs: number;
  readonly startIndex?: number;
  readonly approvedSteps?: ReadonlySet<number>;
  readonly signal?: AbortSignal;
  readonly cancellationPollMs?: number;
}

export async function executeAgentPlan(params: ExecutePlanParams): Promise<RunExecution> {
  const { plan, limits, ports } = params;
  const startedAtMs = params.startedAtMs;
  const startIndex = params.startIndex ?? 0;
  const approvedSteps = params.approvedSteps ?? new Set<number>();

  const steps: StepLog[] = [];
  const phaseTrail: RunState[] = ["CREATED"];
  let state: RunState = "CREATED";
  let toolCalls = 0;

  const move = (to: RunState, context: { verifierPassed?: boolean } = {}): void => {
    state = assertTransition(state, to, context);
    phaseTrail.push(state);
  };

  const finish = (terminal: RunState, errorCode?: string): RunExecution => ({
    state: terminal,
    steps,
    toolCalls,
    ...(errorCode === undefined ? {} : { errorCode }),
    phaseTrail,
  });

  if (params.signal?.aborted) {
    move("CANCELLED");
    return finish("CANCELLED");
  }

  // ---- pre-flight ----
  move("VALIDATING");
  if (plan.length === 0) {
    move("REJECTED");
    return finish("REJECTED", "WORKFLOW_INVALID");
  }
  if (plan.length > limits.maxSteps) {
    move("REJECTED");
    return finish("REJECTED", "AGENT_PERMISSION_DENIED");
  }

  move("CLASSIFYING");
  // No model in the trust path: classification is a structural pass-through.
  move("POLICY_CHECK");

  // Pre-flight authorization: reject a doomed plan before any tool runs.
  for (const [index, step] of plan.entries()) {
    const verdict = await ports.authorize(step.toolId, step.input);
    if (verdict.decision === "DENIED") {
      steps.push({
        index,
        kind: "tool",
        toolKey: step.toolId,
        inputHash: hashInput(step.input),
        status: "denied",
        startedAtMs: ports.now(),
        durationMs: 0,
        errorCode: "AGENT_PERMISSION_DENIED",
      });
      move("REJECTED");
      return finish("REJECTED", "AGENT_PERMISSION_DENIED");
    }
  }

  move("PLANNING");

  if (startIndex === 0) {
    if (await ports.isCancelled()) {
      move("CANCELLED");
      return finish("CANCELLED");
    }
    move("EXECUTING");
  } else {
    // Resuming an approved run re-enters execution directly.
    move("EXECUTING");
  }

  // ---- step loop ----
  for (let index = startIndex; index < plan.length; index += 1) {
    const step = plan[index];
    if (step === undefined) break;

    // Cancellation is checked between steps and propagated to abortable work.
    if (params.signal?.aborted || await ports.isCancelled()) {
      move("CANCELLED");
      return finish("CANCELLED");
    }

    const elapsed = ports.now() - startedAtMs;
    if (elapsed > limits.maxWallClockMs) {
      move("TIMED_OUT");
      return finish("TIMED_OUT", "AGENT_TIMEOUT");
    }
    if (steps.length >= limits.maxSteps || toolCalls >= limits.maxToolCalls) {
      move("FAILED");
      return finish("FAILED", "AGENT_EXECUTION_FAILED");
    }

    const tool = ports.getTool(step.toolId);
    if (tool === undefined) {
      steps.push({
        index,
        kind: "tool",
        toolKey: step.toolId,
        inputHash: hashInput(step.input),
        status: "error",
        startedAtMs: ports.now(),
        durationMs: 0,
        errorCode: "AGENT_EXECUTION_FAILED",
      });
      move("FAILED");
      return finish("FAILED", "AGENT_EXECUTION_FAILED");
    }

    if (tool.requiresApproval && !approvedSteps.has(index)) {
      move("AWAITING_APPROVAL");
      const approvalId = ports.requestApproval(index, tool.toolId);
      return {
        state: "AWAITING_APPROVAL",
        steps,
        toolCalls,
        pendingApproval: { approvalId, stepIndex: index, toolId: tool.toolId },
        phaseTrail,
      };
    }

    // Re-authorize immediately before executing: state may have changed since
    // the pre-flight pass (role revoked, entitlement expired).
    const verdict = await ports.authorize(step.toolId, step.input);
    if (verdict.decision === "DENIED") {
      steps.push({
        index,
        kind: "tool",
        toolKey: step.toolId,
        inputHash: hashInput(step.input),
        status: "denied",
        startedAtMs: ports.now(),
        durationMs: 0,
        errorCode: "AGENT_PERMISSION_DENIED",
      });
      move("FAILED");
      return finish("FAILED", "AGENT_PERMISSION_DENIED");
    }

    const stepStartedAt = ports.now();
    let attempt = 0;
    let retried = false;
    let output: unknown;
    let failure: { errorCode: string; timedOut: boolean } | undefined;

    while (attempt < tool.retryPolicy.maxAttempts) {
      attempt += 1;
      toolCalls += 1;
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      params.signal?.addEventListener("abort", onAbort, { once: true });
      let cancelledInFlight = false;
      let polling: ReturnType<typeof setInterval> | undefined;
      if (params.cancellationPollMs !== undefined) {
        polling = setInterval(() => {
          void ports.isCancelled().then((cancelled) => {
            if (cancelled) {
              cancelledInFlight = true;
              controller.abort(new ToolCancelled());
            }
          }).catch(() => undefined);
        }, params.cancellationPollMs);
        polling.unref();
      }
      try {
        output = await withTimeout(
          ports.execute(step.toolId, step.input, controller.signal),
          tool.timeoutMs,
          controller,
        );
        failure = undefined;
        break;
      } catch (error) {
        if (cancelledInFlight) {
          steps.push({
            index,
            kind: "tool",
            toolKey: tool.toolId,
            inputHash: hashInput(step.input),
            status: "skipped",
            startedAtMs: stepStartedAt,
            durationMs: ports.now() - stepStartedAt,
          });
          move("CANCELLED");
          return finish("CANCELLED");
        }
        if (params.signal?.aborted) {
          move("CANCELLED");
          return finish("CANCELLED");
        }
        if (error instanceof ToolTimeout) {
          failure = { errorCode: "AGENT_TIMEOUT", timedOut: true };
          break; // never retry a timeout inside a wall-clock budget
        }
        failure = {
          errorCode: error instanceof AurelithError ? error.code : "AGENT_EXECUTION_FAILED",
          timedOut: false,
        };
        if (attempt >= tool.retryPolicy.maxAttempts) break;
        retried = true;
        await (ports.sleep ?? defaultSleep)(tool.retryPolicy.backoffMs);
      } finally {
        if (polling !== undefined) clearInterval(polling);
        params.signal?.removeEventListener("abort", onAbort);
      }
    }

    if (failure !== undefined) {
      steps.push({
        index,
        kind: "tool",
        toolKey: tool.toolId,
        inputHash: hashInput(step.input),
        status: "error",
        startedAtMs: stepStartedAt,
        durationMs: ports.now() - stepStartedAt,
        errorCode: failure.errorCode,
      });
      if (failure.timedOut) {
        move("TIMED_OUT");
        return finish("TIMED_OUT", "AGENT_TIMEOUT");
      }
      move("FAILED");
      return finish("FAILED", failure.errorCode);
    }

    // Never coerce: a payload that does not match the declared output schema is
    // a defect, not something to repair silently.
    const validated = tool.outputSchema.safeParse(output);
    if (!validated.success) {
      steps.push({
        index,
        kind: "tool",
        toolKey: tool.toolId,
        inputHash: hashInput(step.input),
        status: "error",
        startedAtMs: stepStartedAt,
        durationMs: ports.now() - stepStartedAt,
        errorCode: "AGENT_EXECUTION_FAILED",
      });
      move("FAILED");
      return finish("FAILED", "AGENT_EXECUTION_FAILED");
    }

    steps.push({
      index,
      kind: "tool",
      toolKey: tool.toolId,
      inputHash: hashInput(step.input),
      outputSummary: summarizeOutput(validated.data),
      status: retried ? "retried" : "ok",
      startedAtMs: stepStartedAt,
      durationMs: ports.now() - stepStartedAt,
    });
  }

  // ---- verify ----
  move("VERIFYING");
  const failedSteps = steps.filter((step) => step.status === "error" || step.status === "denied");
  const passed = failedSteps.length === 0;
  if (!passed) {
    move("FAILED");
    return finish("FAILED", "AGENT_EXECUTION_FAILED");
  }
  if (!canTransition("VERIFYING", "COMPLETED", { verifierPassed: true })) {
    move("FAILED");
    return finish("FAILED", "AGENT_EXECUTION_FAILED");
  }
  move("COMPLETED", { verifierPassed: true });
  return {
    state: state,
    steps,
    toolCalls,
    verifierVerdict: { passed: true, reasons: [] },
    phaseTrail,
  };
}

class ToolTimeout extends Error {
  constructor(readonly timeoutMs: number) {
    super(`tool exceeded ${timeoutMs}ms`);
    this.name = "ToolTimeout";
  }
}

class ToolCancelled extends Error {
  constructor() {
    super("tool cancelled");
    this.name = "ToolCancelled";
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  controller: AbortController,
): Promise<T> {
  const timer = Promise.withResolvers<never>();
  const handle = setTimeout(() => {
    controller.abort(new ToolTimeout(timeoutMs));
    timer.reject(new ToolTimeout(timeoutMs));
  }, timeoutMs);
  const aborted = Promise.withResolvers<never>();
  const onAbort = (): void => aborted.reject(controller.signal.reason ?? new ToolCancelled());
  controller.signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, timer.promise, aborted.promise]);
  } finally {
    clearTimeout(handle);
    controller.signal.removeEventListener("abort", onAbort);
  }
}

/** Exported for tests: terminal check used by persistence paths. */
export function isTerminalRunState(state: RunState): boolean {
  return isTerminal(state);
}
