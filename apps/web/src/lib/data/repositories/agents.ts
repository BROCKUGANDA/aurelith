"use client";

import { where } from "firebase/firestore";
import { z } from "zod";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { newId } from "@/lib/utils/id";
import {
  getOrgDocument,
  listOrgDocuments,
  watchOrgDocument,
  writeOrgDocument,
  type ServerSlice,
} from "../firestore-io";
import { requireAdmin, requireContributor, type OrgContext } from "../org-context";
import { agentRunSchema, agentSchema, type CloudAgent, type CloudAgentRun } from "../schemas";
import {
  callableAgentTransport,
  type AgentTransport,
  type ApprovalAck,
  type StartAgentRunInput,
  type StartAgentRunResponse,
} from "../agent-transport";

export type CloudAgentRecord = CloudAgent & { id: string };
export type CloudRunRecord = CloudAgentRun & { id: string };

const AGENTS = "agents";
const RUNS = "agent_runs";

export async function listAgents(context: OrgContext): Promise<ServerSlice<CloudAgentRecord>> {
  const slice = await listOrgDocuments<CloudAgentRecord>({
    orgId: context.orgId,
    collectionPath: AGENTS,
    schema: agentSchema,
    cacheKey: `agents:${context.orgId}`,
    max: 100,
  });
  return {
    ...slice,
    items: [...slice.items].sort((left, right) => left.name.localeCompare(right.name)),
  };
}

export async function getAgent(
  context: OrgContext,
  agentId: string,
): Promise<CloudAgentRecord | null> {
  return getOrgDocument<CloudAgentRecord>({
    orgId: context.orgId,
    collectionPath: AGENTS,
    id: agentId,
    schema: agentSchema,
    schemaName: "agents",
  });
}

export interface CreateAgentInput {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly toolPermissions: readonly string[];
  readonly memoryScope: "none" | "run" | "conversation" | "project";
  /** Reuse this key when retrying an uncertain create outcome. */
  readonly idempotencyKey?: string;
}

const createAgentResponseSchema = z.object({
  agentId: z.string().min(1),
  duplicate: z.boolean(),
});

/**
 * Server-owned draft create: authorization, entitlement and plan caps are
 * decided atomically server-side. Creates are never queued as Firestore writes.
 */
export async function createAgent(
  context: OrgContext,
  input: CreateAgentInput,
): Promise<{ id: string; queued: false }> {
  requireContributor(context, "agent.create");
  try {
    const raw = await callFunction<unknown, unknown>("createAgentDraft", {
      orgId: context.orgId,
      idempotencyKey: input.idempotencyKey ?? newId(),
      name: input.name.trim(),
      description: input.description.trim(),
      instructions: input.instructions.trim(),
      toolPermissions: [...input.toolPermissions],
      memoryScope: input.memoryScope,
    });
    const response = createAgentResponseSchema.safeParse(raw);
    if (!response.success) {
      throw new AurelithError("INTERNAL_ERROR", {
        context: { reason: "callable_shape_mismatch", operation: "createAgentDraft" },
      });
    }
    return { id: response.data.agentId, queued: false };
  } catch (error) {
    // A failed callable has an uncertain outcome; retry with the same key rather
    // than pretending the draft was saved locally.
    throw toAurelithError(error, { context: { operation: "createAgentDraft" } });
  }
}

/** Rules allow contributors to change only name, description, config, updatedAt. */
export async function updateAgentDetails(
  context: OrgContext,
  agentId: string,
  patch: { readonly name: string; readonly description: string; readonly instructions: string },
): Promise<{ queued: boolean }> {
  requireContributor(context, "agent.update");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${AGENTS}/${agentId}`,
    operation: "update",
    idempotencyKey: newId(),
    data: {
      name: patch.name.trim(),
      description: patch.description.trim(),
      config: { instructions: patch.instructions.trim() },
      updatedAt: new Date(),
    },
  });
  return { queued: outcome.queued };
}

/** Admin-only status change; the runtime refuses anything but `active`. */
export async function setAgentStatus(
  context: OrgContext,
  agentId: string,
  status: "draft" | "active" | "disabled",
): Promise<{ queued: boolean }> {
  requireAdmin(context, "agent.status");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${AGENTS}/${agentId}`,
    operation: "update",
    idempotencyKey: newId(),
    data: { status, updatedAt: new Date() },
  });
  return { queued: outcome.queued };
}

export async function deleteAgent(
  context: OrgContext,
  agentId: string,
): Promise<{ queued: boolean }> {
  requireAdmin(context, "agent.delete");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${AGENTS}/${agentId}`,
    operation: "delete",
    idempotencyKey: newId(),
  });
  return { queued: outcome.queued };
}

export async function listRuns(context: OrgContext): Promise<ServerSlice<CloudRunRecord>> {
  const slice = await listOrgDocuments<CloudRunRecord>({
    orgId: context.orgId,
    collectionPath: RUNS,
    schema: agentRunSchema,
    cacheKey: `agentRuns:${context.orgId}`,
    max: 50,
  });
  return {
    ...slice,
    items: [...slice.items].sort((left, right) =>
      (right.startedAt ?? "").localeCompare(left.startedAt ?? ""),
    ),
  };
}

export async function getRun(
  context: OrgContext,
  runId: string,
): Promise<CloudRunRecord | null> {
  return getOrgDocument<CloudRunRecord>({
    orgId: context.orgId,
    collectionPath: RUNS,
    id: runId,
    schema: agentRunSchema,
    schemaName: "agent_runs",
  });
}

/** Live run document (phase, steps, approvals) for the run detail view. */
export function watchRun(
  context: OrgContext,
  runId: string,
  handlers: {
    readonly onData: (run: CloudRunRecord | null) => void;
    readonly onError: (error: AurelithError) => void;
  },
): () => void {
  return watchOrgDocument({
    orgId: context.orgId,
    collectionPath: RUNS,
    id: runId,
    schema: agentRunSchema,
    schemaName: "agent_runs",
    onData: (value) => handlers.onData(value as CloudRunRecord | null),
    onError: handlers.onError,
  });
}

export async function listRunsForAgent(
  context: OrgContext,
  agentId: string,
): Promise<CloudRunRecord[]> {
  const slice = await listOrgDocuments<CloudRunRecord>({
    orgId: context.orgId,
    collectionPath: RUNS,
    schema: agentRunSchema,
    cacheKey: `agentRuns:${context.orgId}:${agentId}`,
    constraints: [where("agentId", "==", agentId)],
    max: 25,
  });
  return [...slice.items].sort((left, right) =>
    (right.startedAt ?? "").localeCompare(left.startedAt ?? ""),
  );
}

/* -------------------------------------------------------------------------- */
/* Execution (callables)                                                      */
/* -------------------------------------------------------------------------- */

export interface StartRunRequest {
  readonly agentId: string;
  readonly objective: string;
  readonly plan: readonly { readonly toolId: string; readonly input: unknown }[];
  readonly planner?: {
    readonly mode: "caller" | "model";
    readonly modelId?: string;
  };
  readonly limits?: {
    readonly maxSteps?: number;
    readonly maxWallClockMs?: number;
    readonly maxToolCalls?: number;
  };
}

export interface AgentRunGateway {
  start(context: OrgContext, request: StartRunRequest): Promise<StartAgentRunResponse>;
  approve(
    context: OrgContext,
    input: { runId: string; approvalId: string; decision: "approve" | "deny"; note?: string },
  ): Promise<ApprovalAck>;
  cancel(context: OrgContext, input: { runId: string; reason?: string }): Promise<ApprovalAck>;
}

/**
 * Production gateway. Every call goes through the callable transport, so the
 * server owns entitlements, authorization and budgets.
 */
export function createAgentRunGateway(
  transport: AgentTransport = callableAgentTransport,
): AgentRunGateway {
  return {
    start: (context, request) => {
      const planner = request.planner ?? { mode: "caller" as const };
      const payload = {
        orgId: context.orgId,
        agentId: request.agentId,
        input: { objective: request.objective },
        ...(planner.mode === "caller" ? { plan: [...request.plan] } : {}),
        planner,
        ...(request.limits === undefined ? {} : { limits: request.limits }),
      };
      // The shared transport type predates planner selection; the callable accepts
      // this additive field and remains the authority for validation.
      return transport.start(payload as unknown as StartAgentRunInput);
    },
    approve: (context, input) => {
      // Approvals are admin-only server-side; fail before the round trip.
      if (!context.isAdmin) {
        return Promise.reject(
          new AurelithError("AUTH_DENIED", {
            context: { reason: "approval_requires_admin", operation: "agent.approve" },
          }),
        );
      }
      return transport.approve({
        runId: input.runId,
        approvalId: input.approvalId,
        decision: input.decision,
        ...(input.note === undefined || input.note.length === 0 ? {} : { note: input.note }),
      });
    },
    cancel: (context, input) =>
      transport.cancel({
        runId: input.runId,
        ...(input.reason === undefined || input.reason.length === 0 ? {} : { reason: input.reason }),
      }),
  };
}

export const agentRunGateway = createAgentRunGateway();
