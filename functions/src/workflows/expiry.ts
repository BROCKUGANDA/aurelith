/**
 * Approval TTL sweep (every 5 minutes).
 *
 * Human approvals are lazily evaluated by the decision callable, so an abandoned
 * run would sit `paused` forever. This sweep closes the gap: expired pending
 * approvals move the run to TIMED_OUT/AGENT_TIMEOUT (never REJECTED — a timeout
 * is a timeout), record the expiry and notify the requester.
 */
import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { appendAuditEvent } from "../lib/audit";
import { FUNCTIONS_REGION } from "../config";
import { readNumber, readString } from "../lib/values";
import { notifyPlatformAdmins, notifyUser } from "../notifications/create";
import { isSaturated } from "../guards/saturation";

export const APPROVAL_SWEEP_LIMIT = 100;

interface ApprovalEntry {
  readonly approvalId: string;
  readonly nodeId: string;
  readonly status: string;
  readonly expiresAtMs: number;
  readonly raw: Record<string, unknown>;
}

function readExpiryMs(record: Record<string, unknown>): number {
  const explicit = readNumber(record["expiresAtMs"]);
  if (explicit !== undefined) return explicit;
  const value = record["expiresAt"];
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value !== null) {
    const timestamp = value as Record<string, unknown>;
    const seconds = readNumber(timestamp["seconds"]);
    if (seconds !== undefined) return seconds * 1_000;
    const toDate = timestamp["toDate"];
    if (typeof toDate === "function") {
      const date: unknown = toDate.call(value);
      if (date instanceof Date) return date.getTime();
    }
  }
  return Number.POSITIVE_INFINITY;
}

function readApprovals(value: unknown): ApprovalEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: ApprovalEntry[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    entries.push({
      approvalId: readString(record["approvalId"]) ?? "",
      nodeId: readString(record["nodeId"]) ?? "",
      status: readString(record["status"]) ?? "pending",
      expiresAtMs: readExpiryMs(record),
      raw: record,
    });
  }
  return entries;
}

export function expiredPendingApprovals(approvals: readonly ApprovalEntry[], nowMs: number): ApprovalEntry[] {
  return approvals.filter((entry) => entry.status === "pending" && entry.expiresAtMs <= nowMs);
}

export interface ApprovalSweepSummary {
  readonly inspected: number;
  readonly expiredWorkflowRuns: number;
  readonly expiredAgentRuns: number;
}

export async function runApprovalExpirySweep(params: { nowMs: number; limit?: number }): Promise<ApprovalSweepSummary> {
  const db = getDb();
  const limit = params.limit ?? APPROVAL_SWEEP_LIMIT;
  let inspected = 0;
  let expiredWorkflowRuns = 0;
  let expiredAgentRuns = 0;

  const runs = await db
    .collection(Collections.workflowRuns)
    .where("status", "==", "paused")
    .limit(limit)
    .get();
  if (isSaturated(runs.size, limit)) {
    console.warn(JSON.stringify({ severity: "WARNING", message: "approval_sweep_saturated", collection: "workflow_runs", cap: limit }));
    await notifyPlatformAdmins({
      kind: "operations_alert",
      data: { job: "approval-sweep", message: `workflow_runs backlog ≥ ${limit} paused runs`, atMs: params.nowMs },
      idempotencyKey: `approval_saturated:wf:${Math.floor(params.nowMs / 1_800_000)}`,
      nowMs: params.nowMs,
      correlationId: "approval:saturation",
    }).catch(() => undefined);
  }
  for (const doc of runs.docs) {
    inspected += 1;
    const approvals = readApprovals(doc.get("approvals"));
    const expired = expiredPendingApprovals(approvals, params.nowMs);
    if (expired.length === 0) continue;
    const orgId = readString(doc.get("orgId"));
    if (orgId === undefined) continue;
    const applied = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists || readString(fresh.get("status")) !== "paused") return [];
      const freshApprovals = readApprovals(fresh.get("approvals"));
      const stillExpired = expiredPendingApprovals(freshApprovals, params.nowMs);
      if (stillExpired.length === 0) return [];
      tx.update(doc.ref, {
        status: "timed_out",
        phase: "TIMED_OUT",
        errorCode: "AGENT_TIMEOUT",
        endedAt: new Date(params.nowMs),
        updatedAt: new Date(params.nowMs),
        approvals: freshApprovals.map((entry) =>
          entry.status === "pending" && entry.expiresAtMs <= params.nowMs
            ? { ...entry.raw, status: "expired", decidedAt: new Date(params.nowMs) }
            : entry.raw,
        ),
      });
      return stillExpired;
    });
    if (applied.length === 0) continue;
    expiredWorkflowRuns += 1;
    await appendAuditEvent({
      orgId,
      actor: { uid: "system:approval-expiry", type: "system" },
      action: "workflow.run.approval_expired",
      targetPath: `${Collections.workflowRuns}/${doc.id}`,
      targetId: doc.id,
      after: { nodeIds: applied.map((entry) => entry.nodeId), errorCode: "AGENT_TIMEOUT" },
      correlationId: `sweep:${doc.id}`,
    });
    const requester = readString(doc.get("createdBy"));
    if (requester !== undefined) {
      await notifyUser({
        uid: requester,
        orgId,
        kind: "approval_expired",
        data: { runId: doc.id, nodeId: applied[0]?.nodeId ?? "", atMs: params.nowMs },
        idempotencyKey: `approval_expired:${doc.id}:${applied[0]?.approvalId ?? ""}`,
        nowMs: params.nowMs,
        correlationId: `sweep:${doc.id}`,
      }).catch(() => undefined);
    }
  }

  const agentRuns = await db
    .collection(Collections.agentRuns)
    .where("status", "==", "paused")
    .limit(limit)
    .get();
  if (isSaturated(agentRuns.size, limit)) {
    console.warn(JSON.stringify({ severity: "WARNING", message: "approval_sweep_saturated", collection: "agent_runs", cap: limit }));
    await notifyPlatformAdmins({
      kind: "operations_alert",
      data: { job: "approval-sweep", message: `agent_runs backlog ≥ ${limit} paused runs`, atMs: params.nowMs },
      idempotencyKey: `approval_saturated:agent:${Math.floor(params.nowMs / 1_800_000)}`,
      nowMs: params.nowMs,
      correlationId: "approval:saturation",
    }).catch(() => undefined);
  }
  for (const doc of agentRuns.docs) {
    inspected += 1;
    const approvals = readApprovals(doc.get("approvals"));
    const expired = expiredPendingApprovals(approvals, params.nowMs);
    if (expired.length === 0) continue;
    const orgId = readString(doc.get("orgId"));
    if (orgId === undefined) continue;
    const applied = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists || readString(fresh.get("status")) !== "paused") return [];
      const freshApprovals = readApprovals(fresh.get("approvals"));
      const stillExpired = expiredPendingApprovals(freshApprovals, params.nowMs);
      if (stillExpired.length === 0) return [];
      tx.update(doc.ref, {
        status: "failed",
        phase: "TIMED_OUT",
        errorCode: "AGENT_TIMEOUT",
        endedAt: new Date(params.nowMs),
        updatedAt: new Date(params.nowMs),
        approvals: freshApprovals.map((entry) =>
          entry.status === "pending" && entry.expiresAtMs <= params.nowMs
            ? { ...entry.raw, status: "expired", decidedAt: new Date(params.nowMs) }
            : entry.raw,
        ),
      });
      return stillExpired;
    });
    if (applied.length === 0) continue;
    expiredAgentRuns += 1;
    await appendAuditEvent({
      orgId,
      actor: { uid: "system:approval-expiry", type: "system" },
      action: "agent.run.approval_expired",
      targetPath: `${Collections.agentRuns}/${doc.id}`,
      targetId: doc.id,
      after: { nodeIds: applied.map((entry) => entry.nodeId), errorCode: "AGENT_TIMEOUT" },
      correlationId: `sweep:${doc.id}`,
    });
    const triggeredBy = doc.get("triggeredBy");
    const requester =
      typeof triggeredBy === "object" && triggeredBy !== null
        ? readString((triggeredBy as Record<string, unknown>)["id"])
        : undefined;
    if (requester !== undefined) {
      await notifyUser({
        uid: requester,
        orgId,
        kind: "approval_expired",
        data: { runId: doc.id, nodeId: applied[0]?.nodeId ?? "", atMs: params.nowMs },
        idempotencyKey: `approval_expired:${doc.id}:${applied[0]?.approvalId ?? ""}`,
        nowMs: params.nowMs,
        correlationId: `sweep:${doc.id}`,
      }).catch(() => undefined);
    }
  }

  return { inspected, expiredWorkflowRuns, expiredAgentRuns };
}

export const expireWorkflowApprovals = onSchedule(
  {
    schedule: "every 5 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "256MiB",
    retryCount: 0,
  },
  async () => {
    const summary = await runApprovalExpirySweep({ nowMs: Date.now() });
    console.log(JSON.stringify({ severity: "INFO", message: "expire_workflow_approvals", ...summary }));
  },
);
