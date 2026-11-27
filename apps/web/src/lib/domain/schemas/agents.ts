import { z } from "zod";
import { idSchema, metadataSchema, opaqueIdSchema, timestampSchema } from "./common";
import { executionModeSchema } from "./intelligence";

/* -------------------------------------------------------------------------- */
/* Task                                                                       */
/* -------------------------------------------------------------------------- */

export const TASK_STATUSES = [
  "queued",
  "running",
  "blocked",
  "done",
  "failed",
  "cancelled",
] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);

export const taskSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  title: z.string().trim().min(2).max(160),
  description: z.string().max(2000).default(""),
  status: taskStatusSchema.default("queued"),
  priority: taskPrioritySchema.default("normal"),
  agentId: idSchema.nullish(),
  workflowId: idSchema.nullish(),
  dueAt: timestampSchema.nullish(),
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Task = z.infer<typeof taskSchema>;

/* -------------------------------------------------------------------------- */
/* Agent                                                                      */
/* -------------------------------------------------------------------------- */

export const AGENT_STATUSES = ["draft", "active", "paused", "archived"] as const;
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const AGENT_CAPABILITIES = [
  "knowledge.read",
  "knowledge.write",
  "inference.invoke",
  "workflow.trigger",
  "integration.call",
  "payment.initiate",
  "file.write",
] as const;
export const agentCapabilitySchema = z.enum(AGENT_CAPABILITIES);
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;

export const agentSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  name: z.string().trim().min(2).max(80),
  role: z.string().trim().min(2).max(80),
  description: z.string().max(1200).default(""),
  model: z.string().trim().min(1).max(80),
  executionMode: executionModeSchema.default("hybrid"),
  status: agentStatusSchema.default("draft"),
  capabilities: z.array(agentCapabilitySchema).max(12).default([]),
  currentVersion: z.number().int().min(1).default(1),
  createdBy: opaqueIdSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Agent = z.infer<typeof agentSchema>;

export const agentVersionSchema = z.object({
  id: idSchema,
  agentId: idSchema,
  organizationId: idSchema,
  version: z.number().int().min(1),
  systemPrompt: z.string().trim().min(1).max(8000),
  model: z.string().trim().min(1).max(80),
  tools: z.array(z.string().trim().min(1).max(80)).max(24).default([]),
  changelog: z.string().max(500).default(""),
  createdBy: opaqueIdSchema,
  createdAt: timestampSchema,
});
export type AgentVersion = z.infer<typeof agentVersionSchema>;

export const createAgentInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  role: z.string().trim().min(2).max(80),
  description: z.string().max(1200).default(""),
  model: z.string().trim().min(1).max(80),
  executionMode: executionModeSchema,
  capabilities: z.array(agentCapabilitySchema).max(12).default([]),
  systemPrompt: z.string().trim().min(1).max(8000),
});
export type CreateAgentInput = z.infer<typeof createAgentInputSchema>;

/* -------------------------------------------------------------------------- */
/* Workflow                                                                   */
/* -------------------------------------------------------------------------- */

export const WORKFLOW_STATUSES = ["draft", "active", "paused", "archived"] as const;
export const workflowStatusSchema = z.enum(WORKFLOW_STATUSES);
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>;

export const WORKFLOW_TRIGGERS = ["manual", "schedule", "webhook", "event"] as const;
export const workflowTriggerSchema = z.enum(WORKFLOW_TRIGGERS);

export const WORKFLOW_STEP_KINDS = [
  "inference",
  "tool",
  "condition",
  "transform",
  "approval",
] as const;
export const workflowStepKindSchema = z.enum(WORKFLOW_STEP_KINDS);
export type WorkflowStepKind = z.infer<typeof workflowStepKindSchema>;

export const WORKFLOW_STEP_ON_ERROR = ["retry", "fail", "continue"] as const;
export const workflowStepOnErrorSchema = z.enum(WORKFLOW_STEP_ON_ERROR);
export type WorkflowStepOnError = z.infer<typeof workflowStepOnErrorSchema>;

export const workflowStepSchema = z.object({
  id: z.string().min(1).max(48),
  kind: workflowStepKindSchema,
  label: z.string().trim().min(1).max(80),
  agentId: idSchema.nullish(),
  timeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(15 * 60_000)
    .default(60_000),
  onError: workflowStepOnErrorSchema.default("fail"),
});
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export const MAX_WORKFLOW_STEPS = 32;

export const workflowSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  name: z.string().trim().min(2).max(80),
  description: z.string().max(800).default(""),
  trigger: workflowTriggerSchema.default("manual"),
  schedule: z.string().max(80).nullish(),
  status: workflowStatusSchema.default("draft"),
  stepCount: z.number().int().min(0).max(MAX_WORKFLOW_STEPS).default(0),
  currentVersion: z.number().int().min(1).default(1),
  createdBy: opaqueIdSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Workflow = z.infer<typeof workflowSchema>;

export const workflowVersionSchema = z.object({
  id: idSchema,
  workflowId: idSchema,
  organizationId: idSchema,
  version: z.number().int().min(1),
  steps: z.array(workflowStepSchema).min(1).max(MAX_WORKFLOW_STEPS),
  changelog: z.string().max(500).default(""),
  createdBy: opaqueIdSchema,
  createdAt: timestampSchema,
});
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;

export const createWorkflowInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().max(800).default(""),
  trigger: workflowTriggerSchema,
  steps: z.array(workflowStepSchema).min(1).max(MAX_WORKFLOW_STEPS),
});
export type CreateWorkflowInput = z.infer<typeof createWorkflowInputSchema>;

/** Validation used before publishing: a workflow must be executable. */
export const publishWorkflowInputSchema = z
  .object({
    steps: z.array(workflowStepSchema).min(1).max(MAX_WORKFLOW_STEPS),
    schedule: z.string().max(80).nullish(),
  })
  .refine(
    (value) =>
      value.steps.every(
        (step, index) => step.kind !== "approval" || index < value.steps.length - 1,
      ),
    { message: "An approval step must be followed by at least one step", path: ["steps"] },
  );
