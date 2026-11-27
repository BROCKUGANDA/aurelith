import { z } from "zod";

/**
 * Workflow draft model + pure graph reducers.
 *
 * The server owns validation and execution; these functions only edit the draft
 * the operator is authoring. Their output is what `validateWorkflow` receives, and
 * the server verdict is displayed verbatim — local checks are labelled as
 * convenience and never gate publishing on their own.
 */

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

export const EDGE_LABELS = ["true", "false", "approved", "denied", "error"] as const;
export type EdgeLabel = (typeof EDGE_LABELS)[number];

export const MAX_NODES = 40;
export const MAX_EDGES = 240;
export const MAX_STEPS = 200;
export const MAX_WALL_CLOCK_MS = 600_000;
export const MAX_PARALLEL = 8;

export interface WorkflowNodeDef {
  readonly id: string;
  readonly type: NodeType;
  readonly name?: string | undefined;
  readonly config: Record<string, unknown>;
}

export interface WorkflowEdgeDef {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label?: EdgeLabel | undefined;
}

export interface WorkflowLimits {
  readonly maxNodes: number;
  readonly maxSteps: number;
  readonly maxWallClockMs: number;
  readonly maxParallel: number;
}

export interface WorkflowDraft {
  readonly name: string;
  readonly description?: string | undefined;
  readonly trigger: "manual" | "schedule" | "webhook";
  readonly nodes: readonly WorkflowNodeDef[];
  readonly edges: readonly WorkflowEdgeDef[];
  readonly variables: Record<string, unknown>;
  readonly inputs: readonly { readonly name: string; readonly kind: "text" | "json" | "knowledge" | "any"; readonly required?: boolean }[];
  readonly outputs: readonly { readonly name: string; readonly kind: "text" | "json" | "knowledge" | "any"; readonly required?: boolean }[];
  readonly limits: WorkflowLimits;
}

export type NodePosition = { readonly x: number; readonly y: number };
export type Layout = Record<string, NodePosition>;

export interface NodeTypeMeta {
  readonly type: NodeType;
  readonly label: string;
  readonly entry: boolean;
  readonly terminal: boolean;
  readonly requiresApproval: boolean;
  readonly description: string;
}

export const NODE_TYPE_META: Readonly<Record<NodeType, NodeTypeMeta>> = {
  "trigger.manual": { type: "trigger.manual", label: "Manual trigger", entry: true, terminal: false, requiresApproval: false, description: "Starts from an operator action." },
  "trigger.schedule": { type: "trigger.schedule", label: "Schedule trigger", entry: true, terminal: false, requiresApproval: false, description: "Runs on an interval of 5–1440 minutes." },
  "trigger.webhook": { type: "trigger.webhook", label: "Webhook trigger", entry: true, terminal: false, requiresApproval: false, description: "Starts from a signed webhook." },
  "ai.generate": { type: "ai.generate", label: "Generate text", entry: false, terminal: false, requiresApproval: false, description: "Model call with a prompt template." },
  "knowledge.retrieve": { type: "knowledge.retrieve", label: "Retrieve knowledge", entry: false, terminal: false, requiresApproval: false, description: "Lexical or semantic retrieval." },
  "integration.http": { type: "integration.http", label: "HTTP request", entry: false, terminal: false, requiresApproval: false, description: "Call an approved integration." },
  "logic.branch": { type: "logic.branch", label: "Branch", entry: false, terminal: false, requiresApproval: false, description: "Two outgoing edges labelled true and false." },
  "logic.parallel": { type: "logic.parallel", label: "Parallel fan-out", entry: false, terminal: false, requiresApproval: false, description: "Runs successors concurrently." },
  "approval.human": { type: "approval.human", label: "Human approval", entry: false, terminal: false, requiresApproval: true, description: "Parks the run until an approver decides; approval follows the approved edge and denial ends the run." },
  "output.return": { type: "output.return", label: "Return output", entry: false, terminal: true, requiresApproval: false, description: "Terminal node; the graph must reach one." },
};

export const DRAFT_LIMITS: WorkflowLimits = {
  maxNodes: MAX_NODES,
  maxSteps: MAX_STEPS,
  maxWallClockMs: MAX_WALL_CLOCK_MS,
  maxParallel: MAX_PARALLEL,
};

export function createEmptyDraft(): WorkflowDraft {
  return {
    name: "Untitled workflow",
    description: "",
    trigger: "manual",
    nodes: [{ id: "node-1", type: "trigger.manual", name: "Start", config: {} }],
    edges: [],
    variables: {},
    inputs: [],
    outputs: [],
    limits: DRAFT_LIMITS,
  };
}

let idCounter = 0;
export function newNodeId(prefix = "node"): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export interface DraftChange {
  readonly draft: WorkflowDraft;
  readonly nodeId?: string;
  readonly layout?: Layout;
}

export function addNode(
  draft: WorkflowDraft,
  type: NodeType,
  position: NodePosition = { x: 80, y: 80 },
  layout: Layout = {},
): DraftChange {
  if (draft.nodes.length >= MAX_NODES) {
    throw new Error(`A workflow can hold at most ${MAX_NODES} nodes.`);
  }
  const id = newNodeId();
  const node: WorkflowNodeDef = {
    id,
    type,
    name: NODE_TYPE_META[type].label,
    config: defaultConfig(type),
  };
  return {
    draft: { ...draft, nodes: [...draft.nodes, node] },
    nodeId: id,
    layout: { ...layout, [id]: position },
  };
}

export function updateNode(
  draft: WorkflowDraft,
  nodeId: string,
  patch: { readonly name?: string; readonly config?: Record<string, unknown> },
): WorkflowDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? {
            ...node,
            ...(patch.name === undefined ? {} : { name: patch.name }),
            ...(patch.config === undefined ? {} : { config: patch.config }),
          }
        : node,
    ),
  };
}

export function deleteNode(draft: WorkflowDraft, nodeId: string): WorkflowDraft {
  return {
    ...draft,
    nodes: draft.nodes.filter((node) => node.id !== nodeId),
    edges: draft.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
  };
}

export function nodeType(draft: WorkflowDraft, nodeId: string): NodeType | null {
  return draft.nodes.find((node) => node.id === nodeId)?.type ?? null;
}

export interface ConnectResult {
  readonly ok: boolean;
  readonly draft: WorkflowDraft;
  readonly error?: string;
}

/**
 * Connection rules mirror the server's edge contract:
 * branch → exactly true/false labels; approval → approved or denied; every
 * other node → no label. Self-edges and duplicates are refused here.
 */
export function connect(
  draft: WorkflowDraft,
  from: string,
  to: string,
  label?: EdgeLabel,
): ConnectResult {
  if (from === to) return { ok: false, draft, error: "A node cannot connect to itself." };
  const fromType = nodeType(draft, from);
  const toType = nodeType(draft, to);
  if (fromType === null || toType === null) {
    return { ok: false, draft, error: "Both endpoints must exist." };
  }
  if (fromType === "output.return") {
    return { ok: false, draft, error: "A return node is terminal; it has no outgoing edges." };
  }

  const required = edgeLabelRule(fromType);
  if (required.kind === "required" && label === undefined) {
    return { ok: false, draft, error: `${NODE_TYPE_META[fromType].label} edges must be labelled ${required.labels.join(" or ")}.` };
  }
  if (required.kind === "forbidden" && label !== undefined) {
    return { ok: false, draft, error: `${NODE_TYPE_META[fromType].label} edges carry no label.` };
  }
  if (required.kind === "required" && label !== undefined && !required.labels.includes(label)) {
    return { ok: false, draft, error: `Label "${label}" is not valid from ${NODE_TYPE_META[fromType].label}.` };
  }

  const duplicate = draft.edges.some(
    (edge) => edge.from === from && edge.to === to && edge.label === label,
  );
  if (duplicate) return { ok: false, draft, error: "That edge already exists." };
  if (draft.edges.length >= MAX_EDGES) {
    return { ok: false, draft, error: `A workflow can hold at most ${MAX_EDGES} edges.` };
  }

  return {
    ok: true,
    draft: {
      ...draft,
      edges: [
        ...draft.edges,
        { id: newNodeId("edge"), from, to, ...(label === undefined ? {} : { label }) },
      ],
    },
  };
}

export function deleteEdge(draft: WorkflowDraft, edgeId: string): WorkflowDraft {
  return { ...draft, edges: draft.edges.filter((edge) => edge.id !== edgeId) };
}

export function setEdgeLabel(draft: WorkflowDraft, edgeId: string, label: EdgeLabel): WorkflowDraft {
  return {
    ...draft,
    edges: draft.edges.map((edge) => (edge.id === edgeId ? { ...edge, label } : edge)),
  };
}

export function edgeLabelRule(type: NodeType):
  | { kind: "required"; labels: readonly EdgeLabel[] }
  | { kind: "forbidden" } {
  if (type === "logic.branch") return { kind: "required", labels: ["true", "false"] };
  if (type === "approval.human") return { kind: "required", labels: ["approved"] };
  return { kind: "forbidden" };
}

/* -------------------------------------------------------------------------- */
/* Config schemas (client mirror; server re-validates every node)              */
/* -------------------------------------------------------------------------- */

const conditionValue = z.discriminatedUnion("type", [
  z.object({ type: z.literal("literal"), value: z.union([z.string(), z.number(), z.boolean()]) }).strict(),
  z.object({ type: z.literal("path"), path: z.string().trim().min(1).max(200) }).strict(),
]);

const condition = z
  .object({
    left: conditionValue,
    op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "startsWith", "exists"]),
    right: conditionValue.optional(),
  })
  .strict();

export const NODE_CONFIG_SCHEMAS: Readonly<Record<NodeType, z.ZodTypeAny>> = {
  "trigger.manual": z.object({}).strict(),
  "trigger.schedule": z.object({ intervalMinutes: z.number().int().min(5).max(1_440) }).strict(),
  "trigger.webhook": z.object({ secretRef: z.string().trim().min(1).max(128).optional() }).strict(),
  "ai.generate": z
    .object({
      modelId: z.string().trim().min(1).max(128).optional(),
      promptTemplate: z.string().trim().min(1).max(8_000),
      maxOutputTokens: z.number().int().min(1).max(8_192).optional(),
    })
    .strict(),
  "knowledge.retrieve": z
    .object({
      k: z.number().int().min(1).max(20).optional(),
      mode: z.enum(["auto", "lexical", "semantic"]).optional(),
      collectionId: z.string().trim().min(1).max(128).optional(),
    })
    .strict(),
  "integration.http": z
    .object({
      integrationId: z.string().trim().min(1).max(128),
      method: z.enum(["GET", "POST"]),
      url: z.string().url(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().max(8_000).optional(),
    })
    .strict(),
  "logic.branch": z.object({ condition }).strict(),
  "logic.parallel": z.object({}).strict(),
  "approval.human": z
    .object({
      ttlMs: z.number().int().min(60_000).max(7 * 24 * 60 * 60 * 1_000),
      instructions: z.string().trim().max(500).optional(),
    })
    .strict(),
  "output.return": z.object({ valueTemplate: z.string().max(2_000).optional() }).strict(),
};

export function defaultConfig(type: NodeType): Record<string, unknown> {
  switch (type) {
    case "trigger.schedule":
      return { intervalMinutes: 60 };
    case "trigger.webhook":
      return { secretRef: "" };
    case "ai.generate":
      return { promptTemplate: "Summarise: {{input}}", maxOutputTokens: 512 };
    case "knowledge.retrieve":
      return { k: 8, mode: "auto" };
    case "integration.http":
      return { integrationId: "", method: "GET", url: "https://" };
    case "logic.branch":
      return { condition: { left: { type: "path", path: "output.text" }, op: "exists" } };
    case "approval.human":
      return { ttlMs: 300_000, instructions: "Review the previous step output." };
    case "output.return":
      return { valueTemplate: "{{outputs}}" };
    default:
      return {};
  }
}

export function configIssues(type: NodeType, config: Record<string, unknown>): string[] {
  const parsed = NODE_CONFIG_SCHEMAS[type].safeParse(config);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`);
}

/* -------------------------------------------------------------------------- */
/* Local pre-checks (convenience only; the server verdict is authoritative)    */
/* -------------------------------------------------------------------------- */

export interface LocalPrecheck {
  readonly code: string;
  readonly message: string;
  readonly nodeId?: string;
  readonly edgeId?: string;
}

export function localPrechecks(draft: WorkflowDraft): LocalPrecheck[] {
  const issues: LocalPrecheck[] = [];

  if (draft.nodes.length === 0) {
    issues.push({ code: "empty_graph", message: "Add at least one node." });
  }
  if (draft.nodes.length > MAX_NODES) {
    issues.push({ code: "too_many_nodes", message: `At most ${MAX_NODES} nodes are allowed.` });
  }

  const triggers = draft.nodes.filter((node) => node.type.startsWith("trigger."));
  if (triggers.length !== 1) {
    issues.push({
      code: triggers.length === 0 ? "missing_entry" : "multiple_entries",
      message: "Exactly one trigger node is required.",
      ...(triggers[0] === undefined ? {} : { nodeId: triggers[0].id }),
    });
  }

  for (const node of draft.nodes) {
    const configErrors = configIssues(node.type, node.config);
    for (const message of configErrors) {
      issues.push({ code: "invalid_config", message: `${node.name ?? node.id}: ${message}`, nodeId: node.id });
    }
    if (node.type === "logic.branch") {
      const labels = new Set(draft.edges.filter((edge) => edge.from === node.id).map((edge) => edge.label));
      if (!labels.has("true") || !labels.has("false")) {
        issues.push({
          code: "branch_edges",
          message: "A branch needs one true edge and one false edge.",
          nodeId: node.id,
        });
      }
    }
    if (node.type === "approval.human") {
      const approved = draft.edges.some((edge) => edge.from === node.id && edge.label === "approved");
      if (!approved) {
        issues.push({
          code: "approval_edges",
          message: "An approval node needs an approved edge.",
          nodeId: node.id,
        });
      }
      const ttl = node.config["ttlMs"];
      if (typeof ttl !== "number" || ttl < 60_000) {
        issues.push({
          code: "approval_ttl",
          message: "Approval TTL must be at least 60 seconds.",
          nodeId: node.id,
        });
      }
    }
  }

  if (!draft.nodes.some((node) => node.type === "output.return")) {
    issues.push({ code: "no_output_node", message: "The graph must include a return output node." });
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Geometry helpers for the canvas                                            */
/* -------------------------------------------------------------------------- */

export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 84;

export function autoLayout(draft: WorkflowDraft): Layout {
  const incoming = new Map<string, number>();
  for (const node of draft.nodes) incoming.set(node.id, 0);
  for (const edge of draft.edges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);

  const roots = draft.nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0);
  const columns = new Map<string, number>();
  const queue: { id: string; depth: number }[] = roots.map((node) => ({ id: node.id, depth: 0 }));
  const seen = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (seen.has(current.id)) continue;
    seen.add(current.id);
    columns.set(current.id, Math.max(columns.get(current.id) ?? 0, current.depth));
    for (const edge of draft.edges.filter((entry) => entry.from === current.id)) {
      queue.push({ id: edge.to, depth: current.depth + 1 });
    }
  }

  const layout: Record<string, NodePosition> = {};
  const rowsByDepth = new Map<number, number>();
  for (const node of draft.nodes) {
    const depth = columns.get(node.id) ?? 0;
    const row = rowsByDepth.get(depth) ?? 0;
    rowsByDepth.set(depth, row + 1);
    layout[node.id] = { x: 48 + depth * 232, y: 48 + row * 132 };
  }
  return layout;
}
