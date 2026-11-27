import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Workflow callables: validate, publish, start, approve, cancel.
 *
 * Publishing writes an immutable version and moves the workflow pointer; a run
 * always pins `workflowVersionId`, so drafts cannot affect an in-flight run.
 *
 * Executables are gated by membership + the `workflows.execute` entitlement, and
 * every node still runs through the node registry — a definition is data, never
 * code.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError, newCorrelationId } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
 import {
   ADMIN_ROLE_KEYS,
   CONTRIBUTOR_ROLE_KEYS,
   findActiveEntitlement,
  resolveCaller,
   requireAnyRole,
   requireMember,
 } from "../lib/authz";
 import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { readNumber, readString } from "../lib/values";
import { notifyOrgAdmins } from "../notifications/create";
import { recordExecutionUsage } from "../modules/usage";
import { createGovernedModelProvider } from "../modules/server-inference";
import { createModelProvider } from "./ai";
import { NODE_EXECUTORS } from "./executors";
import { executeWorkflowGraph, type RuntimeNodeState, type WorkflowRunResult } from "./runtime";
import { statusForPhase } from "./status";
import { computeLeaseTarget } from "./lease";
import {
  workflowDefinitionSchema,
  type WorkflowDefinition,
} from "./types";
import { validateWorkflowDefinition } from "./validate";
import { definitionFromVersionData } from "./schedule-support";

export const WORKFLOWS_EXECUTE_ENTITLEMENT = "workflows.execute";
const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkflowDoc {
  readonly workflowId: string;
  readonly orgId: string;
  readonly status: string;
  readonly publishedVersionId: string | undefined;
  readonly draft: unknown;
  readonly scheduleIntervalMinutes: number | undefined;
}

export function readWorkflow(workflowId: string, data: Record<string, unknown>): WorkflowDoc {
  const orgId = readString(data["orgId"]);
  const status = readString(data["status"]);
  if (orgId === undefined || status === undefined) {
    throw new AurelithError("INTERNAL_ERROR", undefined, {
      reason: "workflow_malformed",
      diagnostics: { workflowId },
    });
  }
  const scheduleRaw = data["schedule"];
  const interval =
    typeof scheduleRaw === "object" && scheduleRaw !== null
      ? readNumber((scheduleRaw as Record<string, unknown>)["intervalMinutes"])
      : undefined;
  return {
    workflowId,
    orgId,
    status,
    publishedVersionId: readString(data["publishedVersionId"]),
    draft: data["draft"],
    scheduleIntervalMinutes: interval,
  };
}

const validateSchema = z
  .object({
    orgId: documentIdSchema(),
    definition: z.unknown(),
  })
  .strict();

const publishSchema = z.object({ workflowId: documentIdSchema() }).strict();

const startSchema = z
  .object({
    workflowId: documentIdSchema(),
    inputs: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const approveSchema = z
  .object({
    runId: documentIdSchema(),
    nodeId: documentIdSchema(),
    decision: z.enum(["approve", "deny"]),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const cancelSchema = z
  .object({ runId: documentIdSchema(), reason: z.string().trim().max(500).optional() })
  .strict();

export const validateWorkflow = defineCallable(
  { timeoutSeconds: 20 },
  validateSchema,
  async ({ caller, data }) => {
    requireMember(caller, data.orgId);
    const violations = validateWorkflowDefinition(data.definition);
    return { valid: violations.length === 0, violations };
  },
);

export const publishWorkflow = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  publishSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const workflowRef = db.collection(Collections.workflows).doc(data.workflowId);
    const snap = await workflowRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Workflow not found.", { reason: "workflow_missing" });
    }
    const workflow = readWorkflow(data.workflowId, snap.data() ?? {});
    const actor = requireAnyRole(caller, workflow.orgId, ADMIN_ROLE_KEYS);

    const violations = validateWorkflowDefinition(workflow.draft);
    if (violations.length > 0) {
      throw new AurelithError("WORKFLOW_INVALID", undefined, {
        reason: "workflow_invalid",
        diagnostics: {
          violations: violations.length,
          first: violations[0]?.message ?? "invalid",
        },
      });
    }
    const definition = workflowDefinitionSchema.parse(workflow.draft);
    const version = (readNumber(snap.get("publishedVersion")) ?? 0) + 1;
    const versionRef = db.collection(Collections.workflowVersions).doc();
    const now = new Date(nowMs);

    await db.runTransaction(async (tx) => {
      tx.create(versionRef, {
        versionId: versionRef.id,
        orgId: workflow.orgId,
        workflowId: data.workflowId,
        version,
        graph: {
          name: definition.name,
          // Omit absent optional fields; a stored `null` fails strict re-parsing.
          ...(definition.description === undefined ? {} : { description: definition.description }),
          trigger: definition.trigger,
          nodes: definition.nodes,
          edges: definition.edges,
          variables: definition.variables ?? {},
          inputs: definition.inputs ?? [],
          outputs: definition.outputs ?? [],
          limits: definition.limits,
        },
        validation: { valid: true, errors: [] },
        immutable: true,
        createdBy: caller.uid,
        createdAt: now,
      });
      tx.update(workflowRef, {
        publishedVersionId: versionRef.id,
        currentVersionId: versionRef.id,
        publishedVersion: version,
        status: "published",
        publishedAt: now,
        secretRef:
          definition.trigger === "webhook"
            ? readString(
                definition.nodes.find((node) => node.type === "trigger.webhook")?.config["secretRef"],
              ) ?? null
            : null,
        ...(definition.trigger === "schedule"
          ? {
              schedule: {
                intervalMinutes:
                  definition.nodes.find((node) => node.type === "trigger.schedule")?.config[
                    "intervalMinutes"
                  ] ?? 60,
                nextRunAt: new Date(nowMs + 60_000),
                lockedUntil: null,
              },
            }
          : {}),
        updatedAt: now,
      });
    });

    await appendAuditEvent({
      orgId: workflow.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "workflow.published",
      targetPath: `${Collections.workflows}/${data.workflowId}`,
      targetId: data.workflowId,
      after: { versionId: versionRef.id, version, trigger: definition.trigger },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      workflowId: data.workflowId,
      versionId: versionRef.id,
      version,
      trigger: definition.trigger,
    };
  },
);

async function requireWorkflowsExecute(orgId: string, nowMs: number): Promise<void> {
  const source = createFirestoreAuthzSource();
  const records = await source.getEntitlementsForOrg(orgId);
  const entitlement = findActiveEntitlement(records, { key: WORKFLOWS_EXECUTE_ENTITLEMENT }, nowMs);
  if (entitlement === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_workflows_execute",
      diagnostics: { key: WORKFLOWS_EXECUTE_ENTITLEMENT },
    });
  }
}

interface StartRunParams {
  readonly orgId: string;
  readonly workflowId: string;
  readonly workflowVersionId: string;
  readonly definition: WorkflowDefinition;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly trigger: { readonly type: "manual" | "schedule" | "webhook"; readonly id: string };
  readonly actorUid: string;
  readonly actorRoleIds: readonly string[];
  readonly correlationId: string;
  readonly nowMs: number;
  readonly runId?: string;
  readonly existingStates?: Readonly<Record<string, RuntimeNodeState>>;
  readonly approvedNodes?: ReadonlySet<string>;
  /** When set, node completions renew the scheduler lease on this workflow. */
  readonly lease?: { readonly workflowId: string };
}

/** Shared by the callable, the scheduler and the webhook. */
 export async function startRun(params: StartRunParams): Promise<WorkflowRunResult & { runId: string }> {
   const db = getDb();
  const [workflowSnap, versionSnap, orgSnap] = await Promise.all([
    db.collection(Collections.workflows).doc(params.workflowId).get(),
    db.collection(Collections.workflowVersions).doc(params.workflowVersionId).get(),
    db.collection(Collections.organizations).doc(params.orgId).get(),
  ]);
  if (!workflowSnap.exists || readString(workflowSnap.get("orgId")) !== params.orgId ||
      readString(workflowSnap.get("status")) !== "published") {
    throw new AurelithError("WORKFLOW_INVALID", "Workflow is not published in this organization.", {
      reason: "workflow_not_published",
    });
  }
  if (!versionSnap.exists || readString(versionSnap.get("orgId")) !== params.orgId ||
      readString(versionSnap.get("workflowId")) !== params.workflowId) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "version_binding_mismatch" });
  }
  if (!orgSnap.exists || readString(orgSnap.get("status")) !== "active") {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "organization_not_active" });
  }
  await requireWorkflowsExecute(params.orgId, params.nowMs);
  const knowledgeUid = params.actorUid.startsWith("system:")
    ? readString(workflowSnap.get("createdBy"))
    : params.actorUid;
  if (knowledgeUid === undefined) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "workflow_owner_missing" });
  }
  const knowledgeCaller = await resolveCaller(
    { uid: knowledgeUid, emailVerified: true },
    createFirestoreAuthzSource(),
  );
  const actorMembership = knowledgeCaller.memberships.get(params.orgId);
  if (actorMembership === undefined ||
      !actorMembership.roleIds.some((role) => CONTRIBUTOR_ROLE_KEYS.includes(role as typeof CONTRIBUTOR_ROLE_KEYS[number]))) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "workflow_actor_not_authorized" });
  }
   const runRef = params.runId === undefined
     ? db.collection(Collections.workflowRuns).doc()
     : db.collection(Collections.workflowRuns).doc(params.runId);
   const now = new Date(params.nowMs);
   const approvals: unknown[] = [];
  const resuming = params.runId !== undefined && (params.existingStates !== undefined || params.trigger.type !== "webhook");
 
   // A new run gets its document up front so every node checkpoint has a home and
   // a crash mid-run leaves a resumable, inspectable record (status "running").
  if (!resuming) {
     const initialStates: Record<string, RuntimeNodeState> = {};
     for (const node of params.definition.nodes) {
       initialStates[node.id] = { status: "pending", attempts: 0 };
     }
    await db.runTransaction(async (tx) => {
      const existing = await tx.get(runRef);
      if (existing.exists) throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "workflow_run_exists" });
      tx.create(runRef, {
        orgId: params.orgId,
        workflowId: params.workflowId,
        workflowVersionId: params.workflowVersionId,
        projectId: null,
        status: "running",
        phase: null,
        trigger: params.trigger,
        inputs: params.inputs,
        nodeStates: initialStates,
        stepCount: 0,
        outputs: {},
        errorCode: null,
        approvals: [],
        endedAt: null,
        startedAt: now,
        createdAt: now,
        createdBy: params.actorUid,
        correlationId: params.correlationId,
        updatedAt: now,
      });
    });
   }

  const result = await executeWorkflowGraph({
    definition: params.definition,
    runId: runRef.id,
    orgId: params.orgId,
    workflowId: params.workflowId,
    inputs: params.inputs,
    startedAtMs: params.nowMs,
    ...(params.existingStates === undefined ? {} : { existingStates: params.existingStates }),
    deps: {
      executors: NODE_EXECUTORS,
      now: () => Date.now(),
      isCancelled: async () => {
        const snap = await runRef.get();
        return readString(snap.get("status")) === "cancelled";
      },
      ...(params.approvedNodes === undefined ? {} : { approvedNodes: params.approvedNodes }),
      // The run document exists before the graph starts (created above for new
      // runs), so every completion can be persisted immediately.
      checkpointNode: async (nodeId: string, nodeState: RuntimeNodeState) => {
        await runRef.set(
          { nodeStates: { [nodeId]: nodeState }, updatedAt: new Date() },
          { merge: true },
        );
      },
      ...(params.lease === undefined
        ? {}
        : {
            renewLease: async () => {
              const target = computeLeaseTarget({
                nowMs: Date.now(),
                startedAtMs: params.nowMs,
                maxWallClockMs: params.definition.limits.maxWallClockMs,
              });
              if (target === null) return;
              const workflowRef = db.collection(Collections.workflows).doc(params.lease?.workflowId ?? "");
              await db.runTransaction(async (tx) => {
                const fresh = await tx.get(workflowRef);
                if (!fresh.exists) return;
                const current = fresh.get("schedule");
                if (typeof current !== "object" || current === null) return;
                const existing = readNumber((current as Record<string, unknown>)["lockedUntilMs"]) ?? 0;
                if (target <= existing) return;
                tx.update(workflowRef, {
                  schedule: {
                    ...(current as Record<string, unknown>),
                    lockedUntil: new Date(target),
                    lockedUntilMs: target,
                  },
                });
              });
            },
          }),
      requestApproval: (node) => {
        const approvalId = db.collection(Collections.workflowRuns).doc().id;
        const ttl = readNumber((node.config as Record<string, unknown>)["ttlMs"]) ?? 24 * 60 * 60 * 1000;
        approvals.push({
          approvalId,
          nodeId: node.id,
          requestedAt: now,
          expiresAtMs: params.nowMs + ttl,
          status: "pending",
        });
        return approvalId;
      },
    },
     executorContext: {
       modelProvider: createGovernedModelProvider(createModelProvider(), {
         orgId: params.orgId,
         uid: params.actorUid,
       }),
      knowledgeCaller,
     },
  });

  const status = statusForPhase(result.phase);
  const terminal = status !== "paused";
  const nodeStates = result.nodeStates;

  let returnedPhase = result.phase;
   await db.runTransaction(async (tx) => {
     const snap = await tx.get(runRef);
     const nowRun = new Date();
    const persistedStatus = snap.exists ? readString(snap.get("status")) : null;
    const finalStatus = persistedStatus === "cancelled" ? "cancelled" : status;
    const finalPhase = persistedStatus === "cancelled" ? "CANCELLED" : result.phase;
    returnedPhase = finalPhase;
    const finalTerminal = finalStatus !== "paused";
     const payload = {
       orgId: params.orgId,
       workflowId: params.workflowId,
       workflowVersionId: params.workflowVersionId,
       projectId: snap.exists ? (snap.get("projectId") ?? null) : null,
      status: finalStatus,
      phase: finalPhase,
       trigger: params.trigger,
       inputs: params.inputs,
       nodeStates,
       stepCount: result.steps,
       outputs: result.outputs,
       errorCode: result.errorCode ?? null,
       approvals: [...(snap.exists && Array.isArray(snap.get("approvals")) ? snap.get("approvals") as unknown[] : []), ...approvals],
      endedAt: finalTerminal ? nowRun : null,
       updatedAt: nowRun,
      ...(snap.exists
        ? {}
        : { startedAt: now, createdAt: now, createdBy: params.actorUid, correlationId: params.correlationId }),
    };
    if (params.runId === undefined) {
      await recordExecutionUsage(tx, {
        orgId: params.orgId,
        uid: params.actorUid,
        kind: "workflow",
        executionId: runRef.id,
        occurredAt: nowRun,
      });
    }
    if (snap.exists) tx.update(runRef, payload);
    else tx.create(runRef, payload);
  });

  if (result.pendingApproval !== undefined) {
    const node = params.definition.nodes.find((entry) => entry.id === result.pendingApproval?.nodeId);
    await notifyOrgAdmins({
      orgId: params.orgId,
      kind: "approval_requested",
      data: {
        runId: runRef.id,
        agentId: params.workflowId,
        approvalId: result.pendingApproval.approvalId,
        stepIndex: params.definition.nodes.findIndex((entry) => entry.id === result.pendingApproval?.nodeId),
        expiresAtMs: Date.now() + (readNumber((node?.config as Record<string, unknown> | undefined)?.["ttlMs"]) ?? DAY_MS),
      },
      idempotencyKey: `workflow_approval:${runRef.id}:${result.pendingApproval.nodeId}`,
      nowMs: Date.now(),
      correlationId: params.correlationId,
    }).catch(() => undefined);
  }

  if (terminal) {
    await appendAuditEvent({
      orgId: params.orgId,
      actor: { uid: params.actorUid, type: "user", roleIds: params.actorRoleIds },
      action: "workflow.run.finished",
      targetPath: `${Collections.workflowRuns}/${runRef.id}`,
      targetId: runRef.id,
      after: { status, phase: result.phase, steps: result.steps },
      correlationId: params.correlationId,
    });
  }

  return { ...result, phase: returnedPhase, runId: runRef.id };
}

export const startWorkflowRun = defineCallable(
  { timeoutSeconds: 300, memory: "512MiB", consumeAppCheckToken: true },
  startSchema,
  async ({ caller, data, correlationId, nowMs }) => {
    const db = getDb();
    const snap = await db.collection(Collections.workflows).doc(data.workflowId).get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Workflow not found.", { reason: "workflow_missing" });
    }
    const workflow = readWorkflow(data.workflowId, snap.data() ?? {});
    // V0: both buckets are charged before any version/definition work.
    await consumeRateLimit({
      tier: "workflow.start",
      uid: caller.uid,
      orgId: workflow.orgId,
      nowMs: Date.now(),
    });
    const membership = requireAnyRole(caller, workflow.orgId, CONTRIBUTOR_ROLE_KEYS.concat("org.owner"));
    if (workflow.status !== "published" || workflow.publishedVersionId === undefined) {
      throw new AurelithError("WORKFLOW_INVALID", "Workflow is not published.", {
        reason: "workflow_not_published",
      });
    }
    await requireWorkflowsExecute(workflow.orgId, nowMs);

    const versionSnap = await db
      .collection(Collections.workflowVersions)
      .doc(workflow.publishedVersionId)
      .get();
    if (!versionSnap.exists) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "version_missing" });
    }
    const versionOrg = readString(versionSnap.get("orgId"));
    if (versionOrg !== undefined && versionOrg !== workflow.orgId) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "version_org_mismatch" });
    }
    const definition = definitionFromVersionData(versionSnap.data() ?? {});

    const result = await startRun({
      orgId: workflow.orgId,
      workflowId: data.workflowId,
      workflowVersionId: workflow.publishedVersionId,
      definition,
      inputs: data.inputs,
      trigger: { type: "manual", id: caller.uid },
      actorUid: caller.uid,
      actorRoleIds: membership.roleIds,
      correlationId,
      nowMs,
    });

    return {
      runId: result.runId,
      status: statusForPhase(result.phase),
      phase: result.phase,
      steps: result.steps,
      ...(result.pendingApproval === undefined ? {} : { pendingApproval: result.pendingApproval }),
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    };
  },
);

export const approveWorkflowStep = defineCallable(
  { timeoutSeconds: 300, memory: "512MiB", consumeAppCheckToken: true },
  approveSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const runRef = db.collection(Collections.workflowRuns).doc(data.runId);
    const snap = await runRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Run not found.", { reason: "run_missing" });
    }
    const orgId = readString(snap.get("orgId"));
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "run_malformed" });
    }
    const actor = requireAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
    const runStatus = readString(snap.get("status"));

    const approvals = Array.isArray(snap.get("approvals")) ? (snap.get("approvals") as unknown[]) : [];
    const approvalForNode = approvals.find((entry): entry is Record<string, unknown> =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>)["nodeId"] === data.nodeId,
    );
    if (approvalForNode === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "No approval for that node.", {
        reason: "approval_missing",
      });
    }

    // Repeat decision: idempotent read-back, matching agent-run semantics.
    const decidedStatus = readString(approvalForNode["status"]);
    if (decidedStatus !== undefined && decidedStatus !== "pending") {
      return {
        runId: data.runId,
        status: runStatus ?? "failed",
        phase: readString(snap.get("phase")) ?? null,
        decision: decidedStatus,
        duplicate: true,
      };
    }

    if (runStatus !== "paused") {
      throw new AurelithError("SYNC_CONFLICT", "Run is not waiting for approval.", {
        reason: "run_not_paused",
      });
    }
    await requireWorkflowsExecute(orgId, nowMs);
    const approval = approvalForNode;
    const expiresAtMs = readNumber(approval["expiresAtMs"]);
    if (expiresAtMs !== undefined && expiresAtMs <= nowMs) {
      await runRef.update({
        status: "timed_out",
        phase: "TIMED_OUT",
        errorCode: "AGENT_TIMEOUT",
        endedAt: new Date(nowMs),
        updatedAt: new Date(nowMs),
        approvals: approvals.map((entry) =>
          typeof entry === "object" && entry !== null && (entry as Record<string, unknown>)["approvalId"] === approval["approvalId"]
            ? { ...(entry as Record<string, unknown>), status: "expired", decidedAt: new Date(nowMs) }
            : entry,
        ),
      });
      await appendAuditEvent({
        orgId,
        actor: { uid: "system:approval-expiry", type: "system" },
        action: "workflow.run.approval_expired",
        targetPath: `${Collections.workflowRuns}/${data.runId}`,
        targetId: data.runId,
        after: { nodeId: data.nodeId, errorCode: "AGENT_TIMEOUT" },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      });
      throw new AurelithError("AGENT_TIMEOUT", "Approval expired.", { reason: "approval_expired" });
    }

    const approving = data.decision === "approve";
    const decisionStatus = approving ? "approved" : "denied";
    const claim = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(runRef);
      const freshApprovals = fresh.exists && Array.isArray(fresh.get("approvals"))
        ? fresh.get("approvals") as unknown[]
        : [];
      const target = freshApprovals.find((entry) =>
        typeof entry === "object" && entry !== null &&
        (entry as Record<string, unknown>)["approvalId"] === approval["approvalId"]);
      const targetStatus = typeof target === "object" && target !== null
        ? readString((target as Record<string, unknown>)["status"])
        : undefined;
      if (!fresh.exists || readString(fresh.get("status")) !== "paused" || targetStatus !== "pending") {
        return {
          duplicate: true as const,
          status: fresh.exists ? readString(fresh.get("status")) ?? "failed" : "failed",
          phase: fresh.exists ? readString(fresh.get("phase")) ?? null : null,
          decision: targetStatus ?? decisionStatus,
        };
      }
      tx.update(runRef, {
        status: approving ? "running" : "rejected",
        phase: approving ? null : "REJECTED",
        errorCode: approving ? null : "AGENT_PERMISSION_DENIED",
        endedAt: approving ? null : new Date(nowMs),
        updatedAt: new Date(nowMs),
        approvals: freshApprovals.map((entry) =>
          typeof entry === "object" && entry !== null && (entry as Record<string, unknown>)["approvalId"] === approval["approvalId"]
            ? {
                ...(entry as Record<string, unknown>),
                status: decisionStatus,
                decidedBy: caller.uid,
                decidedAt: new Date(nowMs),
                ...(data.note === undefined ? {} : { note: data.note }),
              }
            : entry,
        ),
      });
      return { duplicate: false as const };
    });

    if (claim.duplicate) {
      return {
        runId: data.runId,
        status: claim.status,
        phase: claim.phase,
        decision: claim.decision,
        duplicate: true,
      };
    }

    if (!approving) {
      await appendAuditEvent({
        orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "workflow.run.approval_denied",
        targetPath: `${Collections.workflowRuns}/${data.runId}`,
        targetId: data.runId,
        after: { nodeId: data.nodeId },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      });
      return { runId: data.runId, status: "rejected", phase: "REJECTED", duplicate: false };
    }

    const workflowId = readString(snap.get("workflowId"));
    const versionId = readString(snap.get("workflowVersionId"));
    if (workflowId === undefined || versionId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "run_malformed" });
    }
    const versionSnap = await db.collection(Collections.workflowVersions).doc(versionId).get();
    if (!versionSnap.exists) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "version_missing" });
    }
    const definition = definitionFromVersionData(versionSnap.data() ?? {});
    const existingStates =
      typeof snap.get("nodeStates") === "object" && snap.get("nodeStates") !== null
        ? (snap.get("nodeStates") as Record<string, RuntimeNodeState>)
        : {};
    const inputs =
      typeof snap.get("inputs") === "object" && snap.get("inputs") !== null
        ? (snap.get("inputs") as Record<string, unknown>)
        : {};
    const startedAtMs = readNumber(snap.get("startedAtMs")) ?? nowMs;

    const result = await startRun({
      orgId,
      workflowId,
      workflowVersionId: versionId,
      definition,
      inputs,
      trigger: { type: "manual", id: caller.uid },
      actorUid: caller.uid,
      actorRoleIds: actor.roleIds,
      correlationId,
      nowMs: startedAtMs,
      runId: data.runId,
      existingStates,
      approvedNodes: new Set([data.nodeId]),
    });

    return {
      runId: data.runId,
      status: statusForPhase(result.phase),
      phase: result.phase,
      steps: result.steps,
      ...(result.pendingApproval === undefined ? {} : { pendingApproval: result.pendingApproval }),
    };
  },
);

export const cancelWorkflowRun = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  cancelSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const runRef = db.collection(Collections.workflowRuns).doc(data.runId);
    const snap = await runRef.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Run not found.", { reason: "run_missing" });
    }
    const orgId = readString(snap.get("orgId"));
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "run_malformed" });
    }
    const actor = requireMember(caller, orgId);
    const status = readString(snap.get("status"));
    if (
      status === "completed" ||
      status === "failed" ||
      status === "timed_out" ||
      status === "rejected" ||
      status === "cancelled"
    ) {
      return { runId: data.runId, status, alreadyTerminal: true };
    }
    await runRef.update({
      status: "cancelled",
      phase: "CANCELLED",
      endedAt: new Date(nowMs),
      cancelledBy: caller.uid,
      cancelReason: data.reason ?? null,
      updatedAt: new Date(nowMs),
    });
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "workflow.run.cancelled",
      targetPath: `${Collections.workflowRuns}/${data.runId}`,
      targetId: data.runId,
      after: { reason: data.reason ?? null },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { runId: data.runId, status: "cancelled", alreadyTerminal: false };
  },
);

/** Exported for the scheduler/webhook (system actor). */
export { newCorrelationId };
