/**
 * Support for the scheduler and webhook: they must not import the callables
 * module (which pulls in every callable and its auth surface), so the two shared
 * pieces live here.
 */

import { AurelithError } from "../lib/errors";
import { workflowDefinitionSchema, type WorkflowDefinition } from "./types";

export function definitionFromVersionData(data: Record<string, unknown>): WorkflowDefinition {
  const graph = data["graph"];
  if (typeof graph !== "object" || graph === null) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "version_graph_missing" });
  }
  const record = graph as Record<string, unknown>;
  const parsed = workflowDefinitionSchema.safeParse({
    name: record["name"] ?? "workflow",
    description: record["description"],
    trigger: record["trigger"],
    nodes: record["nodes"],
    edges: record["edges"],
    variables: record["variables"],
    inputs: record["inputs"],
    outputs: record["outputs"],
    limits: record["limits"],
  });
  if (!parsed.success) {
    throw new AurelithError("WORKFLOW_INVALID", undefined, { reason: "version_graph_invalid" });
  }
  return parsed.data;
}
