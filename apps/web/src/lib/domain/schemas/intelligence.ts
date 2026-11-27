import { z } from "zod";
import { idSchema, metadataSchema, opaqueIdSchema, timestampSchema } from "./common";

/* -------------------------------------------------------------------------- */
/* Execution mode                                                             */
/* -------------------------------------------------------------------------- */

export const EXECUTION_MODES = ["local", "cloud", "hybrid"] as const;
export const executionModeSchema = z.enum(EXECUTION_MODES);
export type ExecutionMode = z.infer<typeof executionModeSchema>;

export const inferenceSourceSchema = z.enum(["local", "cloud"]).nullish();
export type InferenceSource = z.infer<typeof inferenceSourceSchema>;

/* -------------------------------------------------------------------------- */
/* Project                                                                    */
/* -------------------------------------------------------------------------- */

export const PROJECT_STATUSES = ["active", "archived"] as const;
export const projectStatusSchema = z.enum(PROJECT_STATUSES);

export const executionPolicySchema = z.enum([
  "local-preferred",
  "cloud-preferred",
  "local-only",
  "cloud-only",
]);
export type ExecutionPolicy = z.infer<typeof executionPolicySchema>;

export const projectSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  name: z.string().trim().min(2).max(80),
  description: z.string().max(400).default(""),
  status: projectStatusSchema.default("active"),
  executionPolicy: executionPolicySchema.default("local-preferred"),
  modelAllowlist: z.array(z.string().min(1).max(80)).default([]),
  createdBy: opaqueIdSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Project = z.infer<typeof projectSchema>;

export const createProjectInputSchema = projectSchema.pick({
  name: true,
  description: true,
  executionPolicy: true,
});
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;

/* -------------------------------------------------------------------------- */
/* Conversation & message                                                     */
/* -------------------------------------------------------------------------- */

export const MESSAGE_ROLES = ["system", "user", "assistant", "tool"] as const;
export const messageRoleSchema = z.enum(MESSAGE_ROLES);
export type MessageRole = z.infer<typeof messageRoleSchema>;

export const MESSAGE_STATUSES = ["pending", "streaming", "complete", "failed"] as const;
export const messageStatusSchema = z.enum(MESSAGE_STATUSES);
export type MessageStatus = z.infer<typeof messageStatusSchema>;

export const MAX_MESSAGE_CHARS = 60_000;

export const conversationSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  projectId: idSchema.nullish(),
  title: z.string().trim().min(1).max(140),
  model: z.string().trim().min(1).max(80),
  executionMode: executionModeSchema.default("hybrid"),
  createdBy: opaqueIdSchema,
  messageCount: z.number().int().nonnegative().default(0),
  archived: z.boolean().default(false),
  pinned: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1).max(24)).max(12).default([]),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Conversation = z.infer<typeof conversationSchema>;

export const messageSchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  organizationId: idSchema,
  role: messageRoleSchema,
  content: z.string().min(1).max(MAX_MESSAGE_CHARS),
  status: messageStatusSchema.default("complete"),
  model: z.string().max(80).nullish(),
  executionId: idSchema.nullish(),
  tokenCount: z.number().int().nonnegative().nullish(),
  errorCode: z.string().max(64).nullish(),
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
});
export type Message = z.infer<typeof messageSchema>;

export const createConversationInputSchema = z.object({
  title: z.string().trim().min(1).max(140),
  model: z.string().trim().min(1).max(80),
  executionMode: executionModeSchema,
  projectId: idSchema.nullish(),
});
export type CreateConversationInput = z.infer<typeof createConversationInputSchema>;

export const sendMessageInputSchema = z.object({
  conversationId: idSchema,
  content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  model: z.string().trim().min(1).max(80),
  executionMode: executionModeSchema,
});
export type SendMessageInput = z.infer<typeof sendMessageInputSchema>;

/* -------------------------------------------------------------------------- */
/* Inference execution                                                        */
/* -------------------------------------------------------------------------- */

export const EXECUTION_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export const executionStatusSchema = z.enum(EXECUTION_STATUSES);
export type ExecutionStatus = z.infer<typeof executionStatusSchema>;

export const tokenUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export const inferenceExecutionSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  conversationId: idSchema.nullish(),
  agentId: idSchema.nullish(),
  workflowRunId: idSchema.nullish(),
  model: z.string().max(80),
  requestedMode: executionModeSchema,
  resolvedSource: z.enum(["local", "cloud"]).nullish(),
  status: executionStatusSchema,
  errorCode: z.string().max(64).nullish(),
  tokenUsage: tokenUsageSchema.nullish(),
  latencyMs: z.number().int().nonnegative().nullish(),
  costMicros: z.number().int().nonnegative().nullish(),
  startedAt: timestampSchema,
  completedAt: timestampSchema.nullish(),
});
export type InferenceExecution = z.infer<typeof inferenceExecutionSchema>;

/* -------------------------------------------------------------------------- */
/* Usage events                                                               */
/* -------------------------------------------------------------------------- */

export const USAGE_KINDS = [
  "inference",
  "document.process",
  "agent.run",
  "workflow.run",
  "storage",
] as const;
export const usageKindSchema = z.enum(USAGE_KINDS);

export const USAGE_UNITS = ["tokens", "pages", "runs", "bytes"] as const;
export const usageUnitSchema = z.enum(USAGE_UNITS);

export const usageEventSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  executionId: idSchema.nullish(),
  kind: usageKindSchema,
  quantity: z.number().nonnegative(),
  unit: usageUnitSchema,
  billable: z.boolean().default(true),
  occurredAt: timestampSchema,
  metadata: metadataSchema.default({}),
});
export type UsageEvent = z.infer<typeof usageEventSchema>;
