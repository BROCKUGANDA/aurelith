"use client";

import { z } from "zod";
import { where } from "firebase/firestore";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import type { OrgContext } from "@/lib/data/org-context";
import { requireAdmin, requireContributor } from "@/lib/data/org-context";
import { getOrgDocument, listOrgDocuments, watchOrgDocument, writeOrgDocument } from "@/lib/data/firestore-io";
import { newId } from "@/lib/utils/id";
import type { WorkflowDraft } from "./graph";

/* -------------------------------------------------------------------------- */
/* Firestore shapes                                                           */
/* -------------------------------------------------------------------------- */

export const workflowDocSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(""),
  status: z.enum(["draft", "published", "disabled"]),
  draft: z.unknown(),
  publishedVersion: z.number().int().nonnegative().nullable().default(null),
  publishedVersionId: z.string().nullable().default(null),
  currentVersionId: z.string().nullable().default(null),
  createdBy: z.string().min(1),
  createdAt: z.string().nullable().default(null),
  updatedAt: z.string().nullable().default(null),
});
export type WorkflowRecord = z.infer<typeof workflowDocSchema> & { id: string };

export const nodeStateSchema = z.object({
  status: z.enum(["pending", "running", "succeeded", "failed", "skipped", "awaiting_approval"]),
  attempts: z.number().int().nonnegative().default(0),
  startedAtMs: z.number().int().nullable().default(null),
  endedAtMs: z.number().int().nullable().default(null),
  durationMs: z.number().int().nonnegative().nullable().default(null),
  outputSummary: z.string().max(2_000).nullable().default(null),
  errorCode: z.string().max(64).nullable().default(null),
  approvalId: z.string().nullable().default(null),
});
export type RunNodeState = z.infer<typeof nodeStateSchema>;

export const workflowRunSchema = z.object({
  orgId: z.string().min(1),
  workflowId: z.string().min(1),
  workflowVersionId: z.string().min(1),
  status: z.enum(["queued", "running", "paused", "completed", "failed", "timed_out", "rejected", "cancelled"]),
  phase: z.string().min(1).max(40),
  inputs: z.record(z.string(), z.unknown()).default({}),
  nodeStates: z.record(z.string(), nodeStateSchema).default({}),
  stepCount: z.number().int().nonnegative().default(0),
  errorCode: z.string().max(64).nullable().default(null),
  approvals: z
    .array(
      z.object({
        approvalId: z.string().min(1),
        nodeId: z.string().min(1),
        status: z.enum(["pending", "approved", "denied", "expired"]),
        requestedAt: z.unknown().nullable().default(null),
        expiresAtMs: z.number().int().nullable().default(null),
        decidedBy: z.string().nullable().default(null),
        note: z.string().max(500).nullable().default(null),
      }),
    )
    .max(20)
    .default([]),
  startedAtMs: z.number().int().nullable().default(null),
  endedAtMs: z.number().int().nullable().default(null),
  errorMessage: z.string().max(500).nullable().default(null),
});
export type WorkflowRunRecord = z.infer<typeof workflowRunSchema> & { id: string };

/* -------------------------------------------------------------------------- */
/* Callables                                                                  */
/* -------------------------------------------------------------------------- */

export const violationSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(500),
  nodeId: z.string().max(64).optional(),
  edgeId: z.string().max(64).optional(),
});
export type Violation = z.infer<typeof violationSchema>;

export const validateResponseSchema = z.object({
  valid: z.boolean(),
  violations: z.array(violationSchema).max(200),
});
export type ValidateResponse = z.infer<typeof validateResponseSchema>;

export const publishResponseSchema = z.object({
  workflowId: z.string().min(1),
  versionId: z.string().min(1),
  version: z.number().int().positive(),
  trigger: z.enum(["manual", "schedule", "webhook"]),
});

export const startRunResponseSchema = z.object({
  runId: z.string().min(1),
  status: z.enum(["queued", "running", "paused", "completed", "failed", "timed_out", "rejected", "cancelled"]),
  phase: z.string().min(1).max(40),
  steps: z.number().int().nonnegative(),
  pendingApproval: z.object({ nodeId: z.string().min(1), approvalId: z.string().min(1) }).optional(),
  errorCode: z.string().max(64).optional(),
});

export const decisionAckSchema = z.object({
  runId: z.string().min(1),
  status: z.string().min(1).max(40),
  /** The callable returns `null` when the run has no phase after a duplicate decision. */
  phase: z.string().min(1).max(40).nullable().optional(),
  decision: z.string().max(20).optional(),
  duplicate: z.boolean().optional(),
  alreadyTerminal: z.boolean().optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, operation: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "callable_shape_mismatch",
        operation,
        fields: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 6).join(","),
      },
    });
  }
  return parsed.data;
}

export interface WorkflowGateway {
  validate(orgId: string, definition: WorkflowDraft): Promise<ValidateResponse>;
  publish(workflowId: string): Promise<z.infer<typeof publishResponseSchema>>;
  start(
    workflowId: string,
    inputs: Record<string, unknown>,
  ): Promise<z.infer<typeof startRunResponseSchema>>;
  approve(input: {
    runId: string;
    nodeId: string;
    decision: "approve" | "deny";
    note?: string;
  }): Promise<z.infer<typeof decisionAckSchema>>;
  cancel(input: { runId: string; reason?: string }): Promise<z.infer<typeof decisionAckSchema>>;
}

export const callableWorkflowGateway: WorkflowGateway = {
  async validate(orgId, definition) {
    const raw = await callFunction<{ orgId: string; definition: unknown }, unknown>(
      "validateWorkflow",
      { orgId, definition },
    );
    return parseOrThrow(validateResponseSchema, raw, "validateWorkflow");
  },
  async publish(workflowId) {
    const raw = await callFunction<{ workflowId: string }, unknown>("publishWorkflow", { workflowId });
    return parseOrThrow(publishResponseSchema, raw, "publishWorkflow");
  },
  async start(workflowId, inputs) {
    const raw = await callFunction<{ workflowId: string; inputs: Record<string, unknown> }, unknown>(
      "startWorkflowRun",
      { workflowId, inputs },
    );
    return parseOrThrow(startRunResponseSchema, raw, "startWorkflowRun");
  },
  async approve(input) {
    const raw = await callFunction<typeof input, unknown>("approveWorkflowStep", input);
    return parseOrThrow(decisionAckSchema, raw, "approveWorkflowStep");
  },
  async cancel(input) {
    const raw = await callFunction<typeof input, unknown>("cancelWorkflowRun", input);
    return parseOrThrow(decisionAckSchema, raw, "cancelWorkflowRun");
  },
};

/* -------------------------------------------------------------------------- */
/* Firestore repository                                                       */
/* -------------------------------------------------------------------------- */

export async function listWorkflows(
  context: OrgContext,
): Promise<WorkflowRecord[]> {
  const slice = await listOrgDocuments<WorkflowRecord>({
    orgId: context.orgId,
    collectionPath: "workflows",
    schema: workflowDocSchema,
    cacheKey: `workflows:${context.orgId}`,
    max: 100,
  });
  return [...slice.items].sort((left, right) => left.name.localeCompare(right.name));
}

export async function getWorkflow(
  context: OrgContext,
  workflowId: string,
): Promise<WorkflowRecord | null> {
  return getOrgDocument<WorkflowRecord>({
    orgId: context.orgId,
    collectionPath: "workflows",
    id: workflowId,
    schema: workflowDocSchema,
    schemaName: "workflows",
  });
}

export interface SaveDraftInput {
  readonly workflowId: string | null;
  readonly draft: WorkflowDraft;
  /** Reuse this key when retrying an uncertain create outcome. */
  readonly idempotencyKey?: string;
}

const createWorkflowResponseSchema = z.object({
  workflowId: z.string().min(1),
  duplicate: z.boolean(),
});

/**
 * New drafts are created by a server-only callable. Existing-draft saves remain
 * admin-only direct updates; creation is contributor-authorized server-side.
 */
export async function saveWorkflowDraft(
  context: OrgContext,
  input: SaveDraftInput,
): Promise<{ workflowId: string }> {
  if (input.workflowId === null) {
    requireContributor(context, "workflow.create");
    try {
      const raw = await callFunction<unknown, unknown>("createWorkflowDraft", {
        orgId: context.orgId,
        idempotencyKey: input.idempotencyKey ?? newId(),
        draft: input.draft,
      });
      const response = createWorkflowResponseSchema.safeParse(raw);
      if (!response.success) {
        throw new AurelithError("INTERNAL_ERROR", {
          context: { reason: "callable_shape_mismatch", operation: "createWorkflowDraft" },
        });
      }
      return { workflowId: response.data.workflowId };
    } catch (error) {
      throw toAurelithError(error, { context: { operation: "createWorkflowDraft" } });
    }
  }

  requireAdmin(context, "workflow.saveDraft");
  const workflowId = input.workflowId;
  await writeOrgDocument({
    orgId: context.orgId,
    path: `workflows/${workflowId}`,
    operation: "update",
    idempotencyKey: input.idempotencyKey ?? `${workflowId}:${Date.now()}`,
    data: {
      orgId: context.orgId,
      name: input.draft.name,
      description: input.draft.description ?? "",
      status: "draft",
      draft: input.draft,
      createdBy: context.actorUid,
      updatedAt: new Date(),
    },
  });
  return { workflowId };
}

export function newWorkflowId(): string {
  return `wf_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export async function listWorkflowRuns(
  context: OrgContext,
  workflowId: string,
): Promise<WorkflowRunRecord[]> {
  const slice = await listOrgDocuments<WorkflowRunRecord>({
    orgId: context.orgId,
    collectionPath: "workflow_runs",
    schema: workflowRunSchema,
    cacheKey: `workflowRuns:${context.orgId}:${workflowId}`,
    constraints: [where("workflowId", "==", workflowId)],
    max: 25,
  });
  return [...slice.items].sort(
    (left, right) => (right.startedAtMs ?? 0) - (left.startedAtMs ?? 0),
  );
}

export async function getWorkflowRun(
  context: OrgContext,
  runId: string,
): Promise<WorkflowRunRecord | null> {
  return getOrgDocument<WorkflowRunRecord>({
    orgId: context.orgId,
    collectionPath: "workflow_runs",
    id: runId,
    schema: workflowRunSchema,
    schemaName: "workflow_runs",
  });
}

export function watchWorkflowRun(
  context: OrgContext,
  runId: string,
  handlers: {
    readonly onData: (run: WorkflowRunRecord | null) => void;
    readonly onError: (error: AurelithError) => void;
  },
): () => void {
  return watchOrgDocument({
    orgId: context.orgId,
    collectionPath: "workflow_runs",
    id: runId,
    schema: workflowRunSchema,
    schemaName: "workflow_runs",
    onData: (value) => handlers.onData(value as WorkflowRunRecord | null),
    onError: handlers.onError,
  });
}
