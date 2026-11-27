/**
 * Workflow definition contract (module H).
 *
 * A published workflow is immutable: `workflow_versions/{versionId}` holds the
 * graph and `workflows/{workflowId}` points at it. Runs pin a `versionId`, so a
 * draft edit can never change an in-flight run.
 *
 * Node types are code (like tools and system roles): each declares its config
 * schema, I/O kinds, timeout, retry policy and whether it needs approval.
 */

import { z } from "zod";

export const NODE_TYPES = [
  "trigger.manual",
  "trigger.schedule",
  "trigger.webhook",
  "ai.generate",
  "knowledge.retrieve",
  "integration.http",
  "logic.branch",
  "logic.parallel",
  "approval.human",
  "output.return",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

export type PortKind = "any" | "text" | "json" | "knowledge" | "signal";

export interface NodeTypeDefinition {
  readonly type: NodeType;
  readonly label: string;
  readonly entry: boolean;
  readonly terminal: boolean;
  readonly inputKind: PortKind;
  readonly outputKind: PortKind;
  readonly timeoutMs: number;
  readonly retry: { readonly maxAttempts: 1 | 2; readonly backoffMs: number };
  readonly requiresApproval: boolean;
  readonly configSchema: z.ZodTypeAny;
}

const emptyConfig = z.object({}).strict();

export const NODE_TYPES_REGISTRY: Readonly<Record<NodeType, NodeTypeDefinition>> = {
  "trigger.manual": {
    type: "trigger.manual",
    label: "Manual trigger",
    entry: true,
    terminal: false,
    inputKind: "any",
    outputKind: "json",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: emptyConfig,
  },
  "trigger.schedule": {
    type: "trigger.schedule",
    label: "Schedule trigger",
    entry: true,
    terminal: false,
    inputKind: "any",
    outputKind: "json",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: z
      .object({ intervalMinutes: z.number().int().min(5).max(1_440) })
      .strict(),
  },
  "trigger.webhook": {
    type: "trigger.webhook",
    label: "Webhook trigger",
    entry: true,
    terminal: false,
    inputKind: "any",
    outputKind: "json",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: z
      .object({ secretRef: z.string().trim().min(1).max(128).optional() })
      .strict(),
  },
  "ai.generate": {
    type: "ai.generate",
    label: "Generate text",
    entry: false,
    terminal: false,
    inputKind: "text",
    outputKind: "text",
    timeoutMs: 30_000,
    retry: { maxAttempts: 2, backoffMs: 500 },
    requiresApproval: false,
    configSchema: z
      .object({
        modelId: z.string().trim().min(1).max(128).optional(),
        promptTemplate: z.string().trim().min(1).max(8_000),
        maxOutputTokens: z.number().int().min(1).max(8_192).optional(),
      })
      .strict(),
  },
  "knowledge.retrieve": {
    type: "knowledge.retrieve",
    label: "Retrieve knowledge",
    entry: false,
    terminal: false,
    inputKind: "text",
    outputKind: "knowledge",
    timeoutMs: 15_000,
    retry: { maxAttempts: 2, backoffMs: 300 },
    requiresApproval: false,
    configSchema: z
      .object({
        k: z.number().int().min(1).max(20).optional(),
        mode: z.enum(["auto", "lexical", "semantic"]).optional(),
        collectionId: z.string().trim().min(1).max(128).optional(),
      })
      .strict(),
  },
  "integration.http": {
    type: "integration.http",
    label: "HTTP request",
    entry: false,
    terminal: false,
    inputKind: "any",
    outputKind: "json",
    timeoutMs: 15_000,
    retry: { maxAttempts: 2, backoffMs: 500 },
    requiresApproval: false,
    configSchema: z
      .object({
        integrationId: z.string().trim().min(1).max(128),
        method: z.enum(["GET", "POST"]),
        url: z.string().url(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.string().max(8_000).optional(),
      })
      .strict(),
  },
  "logic.branch": {
    type: "logic.branch",
    label: "Branch",
    entry: false,
    terminal: false,
    inputKind: "any",
    outputKind: "any",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: z
      .object({ condition: z.unknown() })
      .strict(),
  },
  "logic.parallel": {
    type: "logic.parallel",
    label: "Parallel fan-out",
    entry: false,
    terminal: false,
    inputKind: "any",
    outputKind: "any",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: emptyConfig,
  },
  "approval.human": {
    type: "approval.human",
    label: "Human approval",
    entry: false,
    terminal: false,
    inputKind: "any",
    outputKind: "any",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: true,
    configSchema: z
      .object({
        ttlMs: z.number().int().min(60_000).max(7 * 24 * 60 * 60 * 1000),
        instructions: z.string().trim().max(500).optional(),
      })
      .strict(),
  },
  "output.return": {
    type: "output.return",
    label: "Return output",
    entry: false,
    terminal: true,
    inputKind: "any",
    outputKind: "json",
    timeoutMs: 1_000,
    retry: { maxAttempts: 1, backoffMs: 0 },
    requiresApproval: false,
    configSchema: z.object({ valueTemplate: z.string().max(2_000).optional() }).strict(),
  },
};

export function isNodeType(value: string): value is NodeType {
  return (NODE_TYPES as readonly string[]).includes(value);
}

export const MAX_NODES = 40;
export const MAX_STEPS = 200;
export const MAX_WALL_CLOCK_MS = 10 * 60 * 1000;
export const MAX_PARALLEL = 8;

export const conditionValueSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("literal"), value: z.union([z.string(), z.number(), z.boolean()]) }).strict(),
  z.object({ type: z.literal("path"), path: z.string().trim().min(1).max(200) }).strict(),
]);

export const conditionSchema = z
  .object({
    left: conditionValueSchema,
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "startsWith", "exists"]),
    right: conditionValueSchema.optional(),
  })
  .strict();

export type Condition = z.infer<typeof conditionSchema>;
export type ConditionValue = z.infer<typeof conditionValueSchema>;

export const edgeSchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    from: z.string().trim().min(1).max(64),
    to: z.string().trim().min(1).max(64),
    label: z.enum(["true", "false", "approved", "denied", "error"]).optional(),
  })
  .strict();

export const nodeSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    type: z.enum(NODE_TYPES),
    name: z.string().trim().max(120).optional(),
    config: z.record(z.string(), z.unknown()),
    onError: z.string().trim().max(80).optional(),
  })
  .strict();

export const limitsSchema = z
  .object({
    maxNodes: z.number().int().min(1).max(MAX_NODES),
    maxSteps: z.number().int().min(1).max(MAX_STEPS),
    maxWallClockMs: z.number().int().min(1_000).max(MAX_WALL_CLOCK_MS),
    maxParallel: z.number().int().min(1).max(MAX_PARALLEL),
  })
  .strict();

export const portSpecSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    kind: z.enum(["text", "json", "knowledge", "any"]),
    required: z.boolean().optional(),
  })
  .strict();

export const workflowDefinitionSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).optional(),
    trigger: z.enum(["manual", "schedule", "webhook"]),
    nodes: z.array(nodeSchema).min(1).max(MAX_NODES),
    edges: z.array(edgeSchema).max(240),
    variables: z.record(z.string(), z.unknown()).optional(),
    inputs: z.array(portSpecSchema).max(20).optional(),
    outputs: z.array(portSpecSchema).max(20).optional(),
    limits: limitsSchema,
  })
  .strict();

export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type WorkflowEdge = z.infer<typeof edgeSchema>;

export type ViolationCode =
  | "empty_graph"
  | "too_many_nodes"
  | "duplicate_node_id"
  | "invalid_node_id"
  | "unknown_node_type"
  | "missing_entry"
  | "multiple_entries"
  | "entry_must_be_trigger"
  | "trigger_mismatch"
  | "unreachable_node"
  | "dangling_edge"
  | "duplicate_edge"
  | "cycle"
  | "invalid_config"
  | "invalid_limits"
  | "branch_edges"
  | "branch_condition"
  | "approval_edges"
  | "approval_ttl"
  | "terminal_has_outgoing"
  | "path_does_not_terminate"
  | "no_output_node"
  | "output_unreachable"
  | "edge_type_mismatch"
  | "invalid_definition"
  | "unsupported_error_route";

export interface Violation {
  readonly code: ViolationCode;
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

export const PERSISTED_WORKFLOW_STATUS = ["draft", "published", "disabled"] as const;

export const WORKFLOW_RUN_STATUS = [
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "timed_out",
  "rejected",
  "cancelled",
] as const;

export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUS)[number];

export const NODE_STATES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "awaiting_approval",
] as const;

export type NodeState = (typeof NODE_STATES)[number];
