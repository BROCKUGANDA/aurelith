import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Agent-run callables: start, approve, cancel.
 *
 * Contract: docs/DATABASE.md §3.10 — `agent_runs/{runId}` with `status`, `steps`
 * (array, capped at 200), `approvals` (array, capped at 20), `stepCount`,
 * `toolCallCount`, `verifierVerdict`, `triggeredBy`, timestamps.
 *
 * Fields added beyond the contract (see report): `phase` (internal state
 * machine), `plan` (the executable step list), `input` (objective), `limits`
 * (snapshot). Without them a run cannot be resumed or metered deterministically.
 *
 * Trust: membership + `agents.execute` entitlement gate entry; every tool call is
 * authorized by `authorizeToolCall`, and the runtime re-checks cancellation,
 * budgets and output schemas. No model output is trusted.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import {
  ADMIN_ROLE_KEYS,
  ANY_MEMBER_ROLE_KEYS,
  CONTRIBUTOR_ROLE_KEYS,
  findActiveEntitlement,
  requireAnyRole,
  type AuthzDataSource,
  type Caller,
} from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { readMillis, readNumber, readString } from "../lib/values";
import { notifyOrgAdmins, notifyUser } from "../notifications/create";
import { TOOL_EXECUTORS, TOOL_REGISTRY } from "../orchestration/tools";
import { authorizeToolCall } from "../orchestration/authorize";
import {
  executeAgentPlan,
  resolveRunLimits,
  type RunExecution,
  type RunLimits,
  type RunPlanStep,
  type RuntimePorts,
  type StepLog,
} from "../orchestration/runtime";
import {
  isPersistedTerminal,
  persistedStatusFor,
  type RunState,
} from "../orchestration/state-machine";
import { createAgentPlanner } from "./agent-planner";
import { recordExecutionUsage } from "./usage";
import { createModelProvider, DisabledModelProvider } from "../workflows/ai";
import { createGovernedModelProvider } from "./server-inference";

export const AGENTS_EXECUTE_ENTITLEMENT = "agents.execute";
export const APPROVAL_TTL_MS = 15 * 60 * 1000;
export const MAX_APPROVALS_PER_RUN = 20;

const planStepSchema = z
  .object({
    toolId: z.string().trim().min(1).max(64),
    input: z.unknown(),
  })
  .strict();

const limitsSchema = z
  .object({
    maxSteps: z.number().int().min(1).max(200).optional(),
    maxWallClockMs: z.number().int().min(1).max(600_000).optional(),
    maxToolCalls: z.number().int().min(1).max(200).optional(),
  })
  .strict();

const startSchema = z
  .object({
    orgId: documentIdSchema(),
    agentId: documentIdSchema(),
    projectId: documentIdSchema().optional(),
    input: z
      .object({
        objective: z.string().trim().min(1).max(2_000),
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    plan: z.array(planStepSchema).min(1).max(200).optional(),
    planner: z.object({
      mode: z.enum(["caller", "model"]),
      modelId: z.string().trim().min(1).max(128).optional(),
    }).strict(),
    limits: limitsSchema.optional(),
  })
  .strict();

const approveSchema = z
  .object({
    runId: documentIdSchema(),
    approvalId: documentIdSchema(),
    decision: z.enum(["approve", "deny"]),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const cancelSchema = z
  .object({
    runId: documentIdSchema(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

interface RunRecord {
  readonly runId: string;
  readonly orgId: string;
  readonly status: string;
  readonly phase: string | undefined;
  readonly plan: readonly RunPlanStep[];
  readonly limits: RunLimits;
  readonly startedAtMs: number;
}

function readRun(runId: string, data: Record<string, unknown>): RunRecord {
  const orgId = readString(data["orgId"]);
  const status = readString(data["status"]);
  const planRaw = data["plan"];
  const limitsRaw = data["limits"];
  if (orgId === undefined || status === undefined || !Array.isArray(planRaw)) {
    throw new AurelithError("INTERNAL_ERROR", undefined, {
      reason: "agent_run_malformed",
      diagnostics: { runId },
    });
  }
  const plan: RunPlanStep[] = planRaw.map((entry): RunPlanStep => {
    const step = entry as { toolId?: unknown; input?: unknown };
    return {
      toolId: typeof step.toolId === "string" ? step.toolId : "",
      input: step.input,
    };
  });
  const limits: RunLimits = {
    maxSteps: readNumber((limitsRaw as Record<string, unknown> | undefined)?.["maxSteps"]) ?? 20,
    maxWallClockMs:
      readNumber((limitsRaw as Record<string, unknown> | undefined)?.["maxWallClockMs"]) ??
      Number.MAX_SAFE_INTEGER,
    maxToolCalls:
      readNumber((limitsRaw as Record<string, unknown> | undefined)?.["maxToolCalls"]) ?? 20,
  };
  return {
    runId,
    orgId,
    status,
    phase: readString(data["phase"]),
    plan,
    limits,
    startedAtMs: readMillis(data["startedAt"]) ?? readNumber(data["startedAtMs"]) ?? Date.now(),
  };
}

function readSteps(value: unknown): unknown[] {
  return Array.isArray(value) ? [...value] : [];
}

function readApprovals(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
  );
}

/** `agents.execute` is the gate for every run mutation. */
async function requireAgentsExecute(
  authz: AuthzDataSource,
  orgId: string,
  nowMs: number,
): Promise<void> {
  const records = await authz.getEntitlementsForOrg(orgId);
  const entitlement = findActiveEntitlement(
    records,
    { key: AGENTS_EXECUTE_ENTITLEMENT, units: 1 },
    nowMs,
  );
  if (entitlement === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_agents_execute",
      diagnostics: { key: AGENTS_EXECUTE_ENTITLEMENT },
    });
  }
}

/** Agent must exist, belong to this org, and be runnable. */
async function loadRunnableAgent(orgId: string, agentId: string): Promise<readonly string[]> {
  const snap = await getDb().collection(Collections.agents).doc(agentId).get();
  if (!snap.exists) {
    throw new AurelithError("AGENT_PERMISSION_DENIED", "Agent not found.", {
      reason: "agent_missing",
    });
  }
  if (readString(snap.get("orgId")) !== orgId) {
    // Cross-tenant pairing attempt: same answer as a missing agent would be
    // worse, so deny explicitly.
    throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "agent_org_mismatch" });
  }
  if (readString(snap.get("status")) !== "active") {
    throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "agent_not_active" });
  }
  const config = snap.get("config");
  const permissions = typeof config === "object" && config !== null
    ? (config as Record<string, unknown>)["toolPermissions"]
    : undefined;
  if (!Array.isArray(permissions)) {
    throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "agent_tool_grant_missing" });
  }
  return permissions.filter((entry): entry is string => typeof entry === "string");
}

interface RequestedApproval {
  readonly approvalId: string;
  readonly stepIndex: number;
  readonly toolId: string;
  readonly requestedAt: Date;
  readonly expiresAt: Date;
}

interface PassParams {
  readonly runId: string;
  readonly orgId: string;
  readonly caller: Caller;
  readonly plan: readonly RunPlanStep[];
  readonly limits: RunLimits;
  readonly startedAtMs: number;
  readonly startIndex: number;
  readonly approvedSteps: ReadonlySet<number>;
  readonly correlationId: string;
  readonly ip: string | undefined;
  readonly actorRoleIds: readonly string[];
  readonly signal?: AbortSignal;
}

interface PassOutcome {
  readonly status: string;
  readonly phase: RunState;
  readonly stepCount: number;
  readonly toolCallCount: number;
  readonly pendingApproval?: { readonly approvalId: string; readonly stepIndex: number };
  readonly errorCode?: string;
  readonly cancelled: boolean;
}

function toDocStep(step: StepLog): Record<string, unknown> {
  return {
    index: step.index,
    kind: step.kind,
    ...(step.toolKey === undefined ? {} : { toolKey: step.toolKey }),
    ...(step.inputHash === undefined ? {} : { inputHash: step.inputHash }),
    ...(step.outputSummary === undefined ? {} : { outputSummary: step.outputSummary }),
    status: step.status,
    startedAt: new Date(step.startedAtMs),
    durationMs: step.durationMs,
    ...(step.errorCode === undefined ? {} : { errorCode: step.errorCode }),
    ...(step.approvalId === undefined ? {} : { approvalId: step.approvalId }),
  };
}

/**
 * Runs one execution pass and persists its outcome. A pass may end in
 * AWAITING_APPROVAL (returns to the caller), a terminal state, or be ignored if
 * the run was cancelled concurrently.
 */
async function runPass(params: PassParams): Promise<PassOutcome> {
  const db = getDb();
  const runRef = db.collection(Collections.agentRuns).doc(params.runId);
  const authz = createFirestoreAuthzSource();
  const requested: RequestedApproval[] = [];

  const ports: RuntimePorts = {
    getTool: (toolId) => TOOL_REGISTRY.get(toolId),
    authorize: (toolId, input) =>
      authorizeToolCall({ registry: TOOL_REGISTRY, authz }, params.caller, toolId, input, Date.now()),
    execute: async (toolId, input, signal) => {
      const executor = TOOL_EXECUTORS.get(toolId);
      if (executor === undefined) {
        throw new AurelithError("AGENT_EXECUTION_FAILED", undefined, { reason: "no_executor" });
      }
      return executor.execute(input, {
        caller: params.caller,
        orgId: params.orgId,
        nowMs: Date.now(),
        signal,
      });
    },
    now: () => Date.now(),
    isCancelled: async () => {
      const snap = await runRef.get();
      return readString(snap.get("status")) === "cancelled";
    },
    requestApproval: (stepIndex, toolId) => {
      const approvalId = db.collection(Collections.agentRuns).doc().id;
      const requestedAt = new Date();
      requested.push({
        approvalId,
        stepIndex,
        toolId,
        requestedAt,
        expiresAt: new Date(requestedAt.getTime() + APPROVAL_TTL_MS),
      });
      return approvalId;
    },
  };

  const execution: RunExecution = await executeAgentPlan({
    plan: params.plan,
    limits: params.limits,
    ports,
    startedAtMs: params.startedAtMs,
    startIndex: params.startIndex,
    approvedSteps: params.approvedSteps,
    ...(params.signal === undefined ? {} : { signal: params.signal }),
    cancellationPollMs: 1_000,
  });

  const outcome: PassOutcome = await db.runTransaction(async (tx): Promise<PassOutcome> => {
    const snap = await tx.get(runRef);
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Agent run not found.", { reason: "run_missing" });
    }
    const currentStatus = readString(snap.get("status")) ?? "queued";
    if (currentStatus === "cancelled") {
      // Cancellation wins over a concurrently finishing pass.
      return {
        status: "cancelled",
        phase: "CANCELLED" as RunState,
        stepCount: readSteps(snap.get("steps")).length,
        toolCallCount: readNumber(snap.get("toolCallCount")) ?? 0,
        cancelled: true,
      };
    }

    const mergedSteps = new Map<number, unknown>();
    for (const existing of readSteps(snap.get("steps"))) {
      const index = readNumber((existing as { index?: unknown }).index);
      if (index !== undefined) mergedSteps.set(index, existing);
    }
    for (const step of execution.steps) {
      mergedSteps.set(step.index, toDocStep(step));
    }
    const steps = [...mergedSteps.entries()].sort((a, b) => a[0] - b[0]).map(([, step]) => step);

    const approvals = readApprovals(snap.get("approvals"));
    for (const approval of requested) {
      approvals.push({
        approvalId: approval.approvalId,
        stepIndex: approval.stepIndex,
        toolId: approval.toolId,
        requestedAt: approval.requestedAt,
        expiresAt: approval.expiresAt,
        status: "pending",
      });
    }
    const approvedSet = params.approvedSteps;
    const decided = approvals.map((approval) => {
      const stepIndex = readNumber(approval["stepIndex"]);
      if (
        stepIndex !== undefined &&
        approvedSet.has(stepIndex) &&
        readString(approval["status"]) !== "approved"
      ) {
        return {
          ...approval,
          status: "approved",
          decidedBy: params.caller.uid,
          decidedAt: new Date(),
        };
      }
      return approval;
    });

    const terminal = execution.state === "COMPLETED"
      || execution.state === "FAILED"
      || execution.state === "CANCELLED"
      || execution.state === "REJECTED"
      || execution.state === "TIMED_OUT";
    const now = new Date();

    tx.update(runRef, {
      status: persistedStatusFor(execution.state),
      phase: execution.state,
      steps,
      stepCount: steps.length,
      toolCallCount: (readNumber(snap.get("toolCallCount")) ?? 0) + execution.toolCalls,
      approvals: decided.slice(0, MAX_APPROVALS_PER_RUN),
      verifierVerdict: execution.verifierVerdict ?? null,
      errorCode: execution.errorCode ?? null,
      endedAt: terminal ? now : null,
      updatedAt: now,
    });

    return {
      status: persistedStatusFor(execution.state),
      phase: execution.state,
      stepCount: steps.length,
      toolCallCount: (readNumber(snap.get("toolCallCount")) ?? 0) + execution.toolCalls,
      ...(execution.pendingApproval === undefined
        ? {}
        : {
            pendingApproval: {
              approvalId: execution.pendingApproval.approvalId,
              stepIndex: execution.pendingApproval.stepIndex,
            },
          }),
      ...(execution.errorCode === undefined ? {} : { errorCode: execution.errorCode }),
      cancelled: false,
    } satisfies PassOutcome;
  });

  // Approval requests notify the people who can decide them; run failures notify
  // the runner. Both are best-effort and idempotent on the approval/run id.
  if (outcome.pendingApproval !== undefined) {
    await notifyOrgAdmins({
      orgId: params.orgId,
      kind: "approval_requested",
      data: {
        runId: params.runId,
        agentId: readString((await runRef.get()).get("agentId")) ?? "unknown",
        approvalId: outcome.pendingApproval.approvalId,
        stepIndex: outcome.pendingApproval.stepIndex,
        expiresAtMs: Date.now() + APPROVAL_TTL_MS,
      },
      idempotencyKey: `approval:${params.runId}:${outcome.pendingApproval.approvalId}`,
      nowMs: Date.now(),
      correlationId: params.correlationId,
    }).catch(() => undefined);
  }
  if (
    outcome.phase === "FAILED" ||
    outcome.phase === "REJECTED" ||
    outcome.phase === "TIMED_OUT"
  ) {
    await notifyUser({
      uid: params.caller.uid,
      orgId: params.orgId,
      kind: "agent_run_failed",
      data: {
        runId: params.runId,
        agentId: readString((await runRef.get()).get("agentId")) ?? "unknown",
        errorCode: outcome.errorCode ?? "AGENT_EXECUTION_FAILED",
      },
      idempotencyKey: `run_failed:${params.runId}:${outcome.phase}`,
      nowMs: Date.now(),
      correlationId: params.correlationId,
    }).catch(() => undefined);
  }

  // Per-step audit, outside the run transaction: the audit log is append-only and
  // must never block or roll back execution state.
  for (const step of execution.steps) {
    await appendAuditEvent({
      orgId: params.orgId,
      actor: { uid: params.caller.uid, type: "user", roleIds: params.actorRoleIds },
      action: "agent.run.step",
      targetPath: `${Collections.agentRuns}/${params.runId}`,
      targetId: params.runId,
      after: {
        index: step.index,
        kind: step.kind,
        toolKey: step.toolKey ?? null,
        status: step.status,
        errorCode: step.errorCode ?? null,
      },
      correlationId: params.correlationId,
      ...(params.ip === undefined ? {} : { ip: params.ip }),
    });
  }

  return outcome;
}

export const startAgentRun = defineCallable(
  { timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true },
  startSchema,
  async ({ caller, data, authz, correlationId, ip, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    const actor = requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
    await requireAgentsExecute(authz, data.orgId, nowMs);
    const allowedToolIds = await loadRunnableAgent(data.orgId, data.agentId);
    const configuredModelId = process.env["AURELITH_MODEL_ID"]?.trim() || "gemini-3.8-flash";
    if (data.planner.mode === "model" && data.planner.modelId !== undefined &&
        data.planner.modelId !== configuredModelId) {
      throw new AurelithError("DOCUMENT_INVALID", "Planner model is not enabled for this server.", {
        reason: "planner_model_not_allowed",
        diagnostics: { configuredModelId },
      });
    }
    const limits = resolveRunLimits(data.limits);
    const planner = createAgentPlanner({
      registry: TOOL_REGISTRY,
      limits,
      provider: data.planner.mode === "model"
        ? createGovernedModelProvider(createModelProvider(), { orgId: data.orgId, uid: caller.uid })
        : new DisabledModelProvider(),
      timeoutMs: Math.min(20_000, limits.maxWallClockMs),
    });
    const planned = await planner.plan({
      mode: data.planner.mode,
      orgId: data.orgId,
      objective: data.input.objective,
      allowedToolIds,
      ...(data.planner.modelId === undefined ? {} : { modelId: data.planner.modelId }),
      ...(data.plan === undefined ? {} : {
        callerPlan: data.plan.map((step): RunPlanStep => ({ toolId: step.toolId, input: step.input })),
      }),
    });
    const plan: RunPlanStep[] = planned.plan.map((step) => ({ ...step }));
    if (plan.length > limits.maxSteps) {
      throw new AurelithError("DOCUMENT_INVALID", "Plan exceeds the step budget.", {
        reason: "plan_exceeds_max_steps",
        diagnostics: { planSteps: plan.length, maxSteps: limits.maxSteps },
      });
    }

    // Every approval-gated step must fit the contract's approvals cap.
    const gatedSteps = plan.filter((step) => TOOL_REGISTRY.get(step.toolId)?.requiresApproval);
    if (gatedSteps.length > MAX_APPROVALS_PER_RUN) {
      throw new AurelithError("DOCUMENT_INVALID", "Too many approval-gated steps.", {
        reason: "approvals_cap_exceeded",
        diagnostics: { gatedSteps: gatedSteps.length, cap: MAX_APPROVALS_PER_RUN },
      });
    }

    const db = getDb();
    const runRef = db.collection(Collections.agentRuns).doc();
    const now = new Date(nowMs);

    await db.runTransaction(async (tx) => {
      await recordExecutionUsage(tx, {
        orgId: data.orgId,
        uid: caller.uid,
        kind: "agent",
        executionId: runRef.id,
        occurredAt: now,
      });
      tx.create(runRef, {
      orgId: data.orgId,
      projectId: data.projectId ?? null,
      agentId: data.agentId,
      agentVersionId: null,
      triggeredBy: { type: "user", id: caller.uid },
      status: "queued",
      phase: "CREATED" satisfies RunState,
      domain: "server",
      stepCount: 0,
      toolCallCount: 0,
      costMinor: 0,
      tokenTotal: 0,
      startedAt: now,
      endedAt: null,
      errorCode: null,
      verifierVerdict: null,
      steps: [],
      approvals: [],
      // Contract additions required to resume and meter a run deterministically.
      plan,
      planner: {
        mode: planned.mode,
        provider: planned.provider,
        modelId: planned.modelId,
      },
      input: data.input,
      limits,
      createdBy: caller.uid,
      correlationId,
      createdAt: now,
      updatedAt: now,
      });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "agent.run.started",
      targetPath: `${Collections.agentRuns}/${runRef.id}`,
      targetId: runRef.id,
      after: {
        agentId: data.agentId,
        planSteps: plan.length,
        plannerMode: planned.mode,
        plannerProvider: planned.provider,
        plannerModelId: planned.modelId,
        maxSteps: limits.maxSteps,
        maxToolCalls: limits.maxToolCalls,
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    const outcome = await runPass({
      runId: runRef.id,
      orgId: data.orgId,
      caller,
      plan,
      limits,
      startedAtMs: nowMs,
      startIndex: 0,
      approvedSteps: new Set<number>(),
      correlationId,
      ip,
      actorRoleIds: actor.roleIds,
    });

    return {
      runId: runRef.id,
      planner: { mode: planned.mode, provider: planned.provider, modelId: planned.modelId },
      ...outcome,
    };
  },
);

export const approveAgentRunStep = defineCallable(
  { timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true },
  approveSchema,
  async ({ caller, data, authz, correlationId, ip, nowMs }) => {
    const db = getDb();
    const runRef = db.collection(Collections.agentRuns).doc(data.runId);
    const snap = await runRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Agent run not found.", { reason: "run_missing" });
    }
    const run = readRun(data.runId, snap.data() ?? {});

    // Approvals require an admin. A plain-member runner therefore cannot approve
    // their own gated step; an admin who starts an admin-only plan can.
    const actor = requireAnyRole(caller, run.orgId, ADMIN_ROLE_KEYS);
    await requireAgentsExecute(authz, run.orgId, nowMs);

    const approvals = readApprovals(snap.get("approvals"));
    const approval = approvals.find((entry) => readString(entry["approvalId"]) === data.approvalId);
    if (approval === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "Approval request not found.", {
        reason: "approval_missing",
      });
    }
    const approvalStatus = readString(approval["status"]);

    if (approvalStatus !== "pending") {
      // Retried decision: report the existing verdict instead of erroring.
      return {
        runId: data.runId,
        status: run.status,
        phase: run.phase ?? "UNKNOWN",
        alreadyDecided: true,
        approvalStatus: approvalStatus ?? "unknown",
      };
    }

    if (isPersistedTerminal(run.status)) {
      // Terminal with a pending approval is inconsistent state, not a retry.
      throw new AurelithError("SYNC_CONFLICT", "Run already finished.", {
        reason: "run_already_finished",
        diagnostics: { status: run.status },
      });
    }

    const expiresAtMs = readMillis(approval["expiresAt"]);
    const stepIndex = readNumber(approval["stepIndex"]);
    if (stepIndex === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "approval_malformed" });
    }

    if (expiresAtMs !== undefined && expiresAtMs <= nowMs) {
      await db.runTransaction(async (tx) => {
        const fresh = await tx.get(runRef);
        if (!fresh.exists) return;
        tx.update(runRef, {
          status: "failed",
          phase: "TIMED_OUT" satisfies RunState,
          errorCode: "AGENT_TIMEOUT",
          endedAt: new Date(nowMs),
          updatedAt: new Date(nowMs),
          approvals: readApprovals(fresh.get("approvals")).map((entry) =>
            readString(entry["approvalId"]) === data.approvalId
              ? { ...entry, status: "expired", decidedAt: new Date(nowMs) }
              : entry,
          ),
        });
      });
      await appendAuditEvent({
        orgId: run.orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "agent.run.approval_expired",
        targetPath: `${Collections.agentRuns}/${data.runId}`,
        targetId: data.runId,
        after: { approvalId: data.approvalId, stepIndex },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      });
      throw new AurelithError("AGENT_TIMEOUT", "Approval request expired.", {
        reason: "approval_expired",
      });
    }

    if (data.decision === "deny") {
      const claimed = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(runRef);
        if (!fresh.exists) return false;
        const freshApprovals = readApprovals(fresh.get("approvals"));
        const target = freshApprovals.find((entry) => readString(entry["approvalId"]) === data.approvalId);
        if (target === undefined || readString(target["status"]) !== "pending" || isPersistedTerminal(readString(fresh.get("status")) ?? "")) {
          return false;
        }
        tx.update(runRef, {
          status: "failed",
          phase: "REJECTED" satisfies RunState,
          errorCode: "AGENT_PERMISSION_DENIED",
          endedAt: new Date(nowMs),
          updatedAt: new Date(nowMs),
          approvals: freshApprovals.map((entry) =>
            readString(entry["approvalId"]) === data.approvalId
              ? {
                  ...entry,
                  status: "denied",
                  decidedBy: caller.uid,
                  decidedAt: new Date(nowMs),
                  ...(data.note === undefined ? {} : { note: data.note }),
                }
              : entry,
          ),
        });
        return true;
      });
      if (!claimed) {
        return {
          runId: data.runId,
          status: run.status,
          phase: run.phase ?? "UNKNOWN",
          alreadyDecided: true,
          approvalStatus: "denied",
        };
      }
      await appendAuditEvent({
        orgId: run.orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "agent.run.approval_denied",
        targetPath: `${Collections.agentRuns}/${data.runId}`,
        targetId: data.runId,
        after: { approvalId: data.approvalId, stepIndex },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      });
      return {
        runId: data.runId,
        status: "failed",
        phase: "REJECTED",
        alreadyDecided: false,
        errorCode: "AGENT_PERMISSION_DENIED",
      };
    }

    // Record the decision, then resume from the gated step.
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(runRef);
      if (!fresh.exists) return false;
      const freshApprovals = readApprovals(fresh.get("approvals"));
      const target = freshApprovals.find((entry) => readString(entry["approvalId"]) === data.approvalId);
      if (target === undefined || readString(target["status"]) !== "pending" || isPersistedTerminal(readString(fresh.get("status")) ?? "")) {
        return false;
      }
      tx.update(runRef, {
        updatedAt: new Date(nowMs),
        approvals: freshApprovals.map((entry) =>
          readString(entry["approvalId"]) === data.approvalId
            ? {
                ...entry,
                status: "approved",
                decidedBy: caller.uid,
                decidedAt: new Date(nowMs),
                ...(data.note === undefined ? {} : { note: data.note }),
              }
            : entry,
        ),
      });
      return true;
    });
    if (!claimed) {
      return {
        runId: data.runId,
        status: run.status,
        phase: run.phase ?? "UNKNOWN",
        alreadyDecided: true,
        approvalStatus: "approved",
      };
    }

    const approvedSteps = new Set<number>();
    for (const entry of approvals) {
      if (readString(entry["status"]) === "approved") {
        const index = readNumber(entry["stepIndex"]);
        if (index !== undefined) approvedSteps.add(index);
      }
    }
    approvedSteps.add(stepIndex);

    const outcome = await runPass({
      runId: data.runId,
      orgId: run.orgId,
      caller,
      plan: run.plan,
      limits: run.limits,
      startedAtMs: run.startedAtMs,
      startIndex: stepIndex,
      approvedSteps,
      correlationId,
      ip,
      actorRoleIds: actor.roleIds,
    });

    await appendAuditEvent({
      orgId: run.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "agent.run.approval_granted",
      targetPath: `${Collections.agentRuns}/${data.runId}`,
      targetId: data.runId,
      after: { approvalId: data.approvalId, stepIndex, resumedPhase: outcome.phase },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { runId: data.runId, alreadyDecided: false, ...outcome };
  },
);

export const cancelAgentRun = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  cancelSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const runRef = db.collection(Collections.agentRuns).doc(data.runId);
    const snap = await runRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Agent run not found.", { reason: "run_missing" });
    }
    const run = readRun(data.runId, snap.data() ?? {});
    const actor = requireAnyRole(caller, run.orgId, ANY_MEMBER_ROLE_KEYS);

    if (isPersistedTerminal(run.status)) {
      return { runId: data.runId, status: run.status, alreadyTerminal: true };
    }

    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(runRef);
      if (!fresh.exists) return;
      if (isPersistedTerminal(readString(fresh.get("status")) ?? "")) return;
      tx.update(runRef, {
        status: "cancelled",
        phase: "CANCELLED" satisfies RunState,
        endedAt: new Date(nowMs),
        cancelledBy: caller.uid,
        cancelReason: data.reason ?? null,
        updatedAt: new Date(nowMs),
      });
    });

    await appendAuditEvent({
      orgId: run.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "agent.run.cancelled",
      targetPath: `${Collections.agentRuns}/${data.runId}`,
      targetId: data.runId,
      after: { status: "cancelled", reason: data.reason ?? null },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { runId: data.runId, status: "cancelled", alreadyTerminal: false };
  },
);
