/**
 * Graph validation (pure).
 *
 * A run is never started on an invalid graph. Every check returns a typed
 * `Violation` with the offending node/edge id, so the editor can point at it.
 *
 * Rule list (all enforced by `validateWorkflowDefinition`):
 *   1. 1..40 nodes; ids unique and `[A-Za-z0-9_-]{1,64}`.
 *   2. Every node type is registered.
 *   3. Exactly one entry node, and it is a `trigger.*` matching `definition.trigger`.
 *   4. Every non-entry node is reachable from the entry.
 *   5. Edges reference existing nodes (no dangling), and `(from,label)` is unique.
 *   6. No cycles (loops are not part of v1).
 *   7. Per-type config validates against its schema.
 *   8. Limits are within platform bounds (maxNodes ≤ 40, steps/wall/parallel capped).
 *   9. `logic.branch` has exactly two labelled edges (true/false) and a valid condition.
 *   10. `approval.human` has exactly one outgoing edge labelled `approved` and a TTL config.
 *   11. Only trigger/branch/approval edges may carry labels.
 *   12. Terminal nodes have no outgoing edges; every terminal path ends at `output.return`.
 *   13. At least one `output.return`, reachable, and no terminal node is anything else.
 *   14. Edge port kinds are compatible (output kind → input kind, `any` compatible).
 *   15. `onError: route:<nodeId>` points at an existing node (not itself).
 */

import { AurelithError } from "../lib/errors";
import {
  MAX_NODES,
  MAX_PARALLEL,
  MAX_STEPS,
  MAX_WALL_CLOCK_MS,
  NODE_TYPES_REGISTRY,
  conditionSchema,
  isNodeType,
  limitsSchema,
  nodeSchema,
  workflowDefinitionSchema,
  type NodeTypeDefinition,
  type PortKind,
  type Violation,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
} from "./types";

const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const LABELLED_EDGE_OWNERS = new Set(["logic.branch", "approval.human", "trigger.manual"]);

function kindsCompatible(output: PortKind, input: PortKind): boolean {
  if (output === "any" || input === "any") return true;
  return output === input;
}

function outgoing(edges: readonly WorkflowEdge[], nodeId: string): readonly WorkflowEdge[] {
  return edges.filter((edge) => edge.from === nodeId);
}

function incoming(edges: readonly WorkflowEdge[], nodeId: string): readonly WorkflowEdge[] {
  return edges.filter((edge) => edge.to === nodeId);
}

/** Depth-first cycle detection; returns the first cycle path found. */
function findCycle(nodes: readonly WorkflowNode[], edges: readonly WorkflowEdge[]): string[] | null {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) adjacency.get(edge.from)?.push(edge.to);

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (nodeId: string): string[] | null => {
    if (visiting.has(nodeId)) {
      const start = stack.indexOf(nodeId);
      return [...stack.slice(start), nodeId];
    }
    if (visited.has(nodeId)) return null;
    visiting.add(nodeId);
    stack.push(nodeId);
    for (const next of adjacency.get(nodeId) ?? []) {
      const cycle = visit(next);
      if (cycle !== null) return cycle;
    }
    stack.pop();
    visiting.delete(nodeId);
    visited.add(nodeId);
    return null;
  };

  for (const node of nodes) {
    const cycle = visit(node.id);
    if (cycle !== null) return cycle;
  }
  return null;
}

function reachableFrom(entryId: string, edges: readonly WorkflowEdge[]): Set<string> {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }
  const seen = new Set<string>([entryId]);
  const queue = [entryId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const next of adjacency.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/** Validates the raw definition shape first, then the graph semantics. */
export function validateWorkflowDefinition(raw: unknown): Violation[] {
  const violations: Violation[] = [];
  const parsed = workflowDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 20)) {
      violations.push({
        code: "invalid_definition",
        message: `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      });
    }
    return violations;
  }
  const definition: WorkflowDefinition = parsed.data;

  // ---- structural ----
  if (definition.nodes.length === 0) {
    violations.push({ code: "empty_graph", message: "A workflow needs at least one node." });
  }
  if (definition.nodes.length > MAX_NODES) {
    violations.push({
      code: "too_many_nodes",
      message: `At most ${MAX_NODES} nodes are allowed (got ${definition.nodes.length}).`,
    });
  }

  const seenIds = new Set<string>();
  for (const node of definition.nodes) {
    if (!NODE_ID_PATTERN.test(node.id)) {
      violations.push({
        code: "invalid_node_id",
        message: "Node ids must match [A-Za-z0-9_-]{1,64}.",
        nodeId: node.id,
      });
    }
    if (seenIds.has(node.id)) {
      violations.push({ code: "duplicate_node_id", message: "Duplicate node id.", nodeId: node.id });
    }
    seenIds.add(node.id);
    if (!isNodeType(node.type)) {
      violations.push({
        code: "unknown_node_type",
        message: `Unknown node type "${node.type}".`,
        nodeId: node.id,
      });
    }
  }

  const limits = limitsSchema.safeParse(definition.limits);
  if (!limits.success) {
    violations.push({ code: "invalid_limits", message: "Workflow limits are invalid." });
  } else {
    if (definition.limits.maxNodes > MAX_NODES) {
      violations.push({ code: "invalid_limits", message: `maxNodes must be ≤ ${MAX_NODES}.` });
    }
    if (definition.limits.maxSteps > MAX_STEPS) {
      violations.push({ code: "invalid_limits", message: `maxSteps must be ≤ ${MAX_STEPS}.` });
    }
    if (definition.limits.maxWallClockMs > MAX_WALL_CLOCK_MS) {
      violations.push({ code: "invalid_limits", message: "maxWallClockMs exceeds the platform cap." });
    }
    if (definition.limits.maxParallel > MAX_PARALLEL) {
      violations.push({ code: "invalid_limits", message: `maxParallel must be ≤ ${MAX_PARALLEL}.` });
    }
    if (definition.limits.maxNodes < definition.nodes.length) {
      violations.push({
        code: "invalid_limits",
        message: "maxNodes is smaller than the graph.",
      });
    }
  }

  // ---- entries ----
  const entries = definition.nodes.filter((node) => NODE_TYPES_REGISTRY[node.type]?.entry === true);
  if (entries.length === 0) {
    violations.push({ code: "missing_entry", message: "A trigger node is required." });
  } else if (entries.length > 1) {
    violations.push({
      code: "multiple_entries",
      message: "Exactly one trigger node is allowed.",
      nodeId: entries[1]?.id,
    });
  }
  const entry = entries[0];
  if (entry !== undefined) {
    const expectedType = `trigger.${definition.trigger}`;
    if (entry.type !== expectedType) {
      violations.push({
        code: "trigger_mismatch",
        message: `Trigger "${definition.trigger}" requires a ${expectedType} node.`,
        nodeId: entry.id,
      });
    }
  }

  // ---- config per node ----
  for (const node of definition.nodes) {
    const typeDef = NODE_TYPES_REGISTRY[node.type];
    if (typeDef === undefined) continue;
    const config = typeDef.configSchema.safeParse(node.config);
    if (!config.success) {
      const first = config.error.issues[0];
      violations.push({
        code: "invalid_config",
        message: `${node.type} config invalid: ${first?.path.join(".") || "(root)"} ${first?.message ?? ""}`.trim(),
        nodeId: node.id,
      });
    }
    if (node.type === "logic.branch") {
      const condition = node.config["condition"];
      if (!conditionSchema.safeParse(condition).success) {
        violations.push({
          code: "branch_condition",
          message: "Branch needs a valid {left, op, right} condition.",
          nodeId: node.id,
        });
      }
    }
    if (node.type === "approval.human") {
      const ttl = node.config["ttlMs"];
      if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 60_000) {
        violations.push({
          code: "approval_ttl",
          message: "Approval nodes need ttlMs ≥ 60000.",
          nodeId: node.id,
        });
      }
    }
    if (node.onError !== undefined) {
      if (
        node.onError !== "fail_run" &&
        node.onError !== "continue" &&
        !node.onError.startsWith("route:")
      ) {
        violations.push({
          code: "unsupported_error_route",
          message: "onError must be fail_run, continue, or route:<nodeId>.",
          nodeId: node.id,
        });
      }
      if (node.onError.startsWith("route:")) {
        const target = node.onError.slice("route:".length);
        if (target === "" || target === node.id || !seenIds.has(target)) {
          violations.push({
            code: "unsupported_error_route",
            message: `onError route target "${target}" does not exist.`,
            nodeId: node.id,
          });
        }
      }
    }
  }

  // ---- edges ----
  const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
  const seenEdges = new Set<string>();
  for (const [index, edge] of definition.edges.entries()) {
    const edgeId = edge.id ?? `edge-${index}`;
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
      violations.push({
        code: "dangling_edge",
        message: `Edge ${edgeId} references a missing node.`,
        edgeId,
      });
    }
    const key = `${edge.from}->${edge.label ?? ""}`;
    if (seenEdges.has(key)) {
      violations.push({
        code: "duplicate_edge",
        message: `Duplicate outgoing edge from "${edge.from}" with label "${edge.label ?? ""}".`,
        edgeId,
      });
    }
    seenEdges.add(key);

    const fromType = nodeById.get(edge.from)?.type;
    if (edge.label !== undefined && fromType !== undefined && !LABELLED_EDGE_OWNERS.has(fromType)) {
      violations.push({
        code: "branch_edges",
        message: `Node type ${fromType} may not use labelled edges.`,
        nodeId: edge.from,
      });
    }

    if (fromType !== undefined) {
      const toType = nodeById.get(edge.to)?.type;
      if (toType !== undefined) {
        const from: NodeTypeDefinition = NODE_TYPES_REGISTRY[fromType];
        const to: NodeTypeDefinition = NODE_TYPES_REGISTRY[toType];
        if (!kindsCompatible(from.outputKind, to.inputKind)) {
          violations.push({
            code: "edge_type_mismatch",
            message: `Cannot connect ${fromType} (${from.outputKind}) to ${toType} (${to.inputKind}).`,
            nodeId: edge.to,
            edgeId,
          });
        }
      }
    }
  }

  // ---- cycles ----
  const cycle = findCycle(definition.nodes, definition.edges);
  if (cycle !== null) {
    violations.push({
      code: "cycle",
      message: `Cycle detected: ${cycle.join(" → ")}.`,
      nodeId: cycle[0],
    });
  }

  // ---- reachability ----
  if (entry !== undefined) {
    const reachable = reachableFrom(entry.id, definition.edges);
    for (const node of definition.nodes) {
      if (!reachable.has(node.id)) {
        violations.push({
          code: "unreachable_node",
          message: `Node "${node.id}" is not reachable from the entry.`,
          nodeId: node.id,
        });
      }
    }
    const outputs = definition.nodes.filter((node) => node.type === "output.return");
    if (outputs.length === 0) {
      violations.push({ code: "no_output_node", message: "An output.return node is required." });
    }
    for (const output of outputs) {
      if (!reachable.has(output.id)) {
        violations.push({
          code: "output_unreachable",
          message: "Output node is not reachable from the entry.",
          nodeId: output.id,
        });
      }
    }
  }

  // ---- shape per node type ----
  for (const node of definition.nodes) {
    const out = outgoing(definition.edges, node.id);
    const inEdges = incoming(definition.edges, node.id);
    const typeDef = NODE_TYPES_REGISTRY[node.type];
    if (typeDef === undefined) continue;

    if (node.type === "logic.branch") {
      const labels = out.map((edge) => edge.label);
      const hasTrue = labels.filter((label) => label === "true").length === 1;
      const hasFalse = labels.filter((label) => label === "false").length === 1;
      if (out.length !== 2 || !hasTrue || !hasFalse) {
        violations.push({
          code: "branch_edges",
          message: "Branch nodes need exactly two edges labelled true and false.",
          nodeId: node.id,
        });
      }
    }

    if (node.type === "approval.human") {
      if (out.length !== 1 || out[0]?.label !== "approved") {
        violations.push({
          code: "approval_edges",
          message: "Approval nodes need exactly one outgoing edge labelled approved.",
          nodeId: node.id,
        });
      }
      if (inEdges.length === 0) {
        violations.push({
          code: "path_does_not_terminate",
          message: "Approval nodes cannot be the entry.",
          nodeId: node.id,
        });
      }
    }

    if (typeDef.entry && inEdges.length > 0) {
      violations.push({
        code: "path_does_not_terminate",
        message: "Trigger nodes cannot have incoming edges.",
        nodeId: node.id,
      });
    }

    if (typeDef.terminal) {
      if (out.length > 0) {
        violations.push({
          code: "terminal_has_outgoing",
          message: "Output nodes cannot have outgoing edges.",
          nodeId: node.id,
        });
      }
      continue;
    }

    // Non-terminal nodes must continue somewhere, otherwise a run can stall.
    if (out.length === 0) {
      violations.push({
        code: "path_does_not_terminate",
        message: "Non-terminal node has no outgoing edge.",
        nodeId: node.id,
      });
    }
  }

  return violations;
}

/** Throws WORKFLOW_INVALID with the violations attached. */
export function assertValidWorkflow(raw: unknown): WorkflowDefinition {
  const violations = validateWorkflowDefinition(raw);
  if (violations.length > 0) {
    throw new AurelithError("WORKFLOW_INVALID", undefined, {
      reason: "workflow_invalid",
      diagnostics: {
        violations: violations.length,
        first: violations[0]?.message ?? "invalid",
        codes: violations.map((violation) => violation.code).join(","),
      },
    });
  }
  return workflowDefinitionSchema.parse(raw);
}

/** Re-exported for callables that want the normalized node shape. */
export { nodeSchema };
