/**
 * The builtin tool set.
 *
 * Five tools, all executed server-side:
 *   usage.summary              — committed period counters
 *   org.members.list           — approval-gated member directory
 *   knowledge.retrieve         — ACL-preserving knowledge retrieval
 *   documents.summarize        — bounded extractive document summary
 *   integration.webhook.deliver — approval-gated idempotent webhook enqueue
 *
 * Boot invariants enforced here:
 *   - registry definitions are valid and unique (see tool-registry);
 *   - every definition has an executor and every executor has a definition.
 * A mismatch throws at import time, so a tool can never be listed but unrunnable
 * (or runnable but invisible to authorization).
 */

import { createToolRegistry, type ToolDefinition, type ToolExecutor } from "../tool-registry";
import { executeOrgMembersList, orgMembersListTool } from "./org-members";
import { executeUsageSummary, usageSummaryTool } from "./usage-summary";
import { executeKnowledgeRetrieve, knowledgeRetrieveTool } from "./knowledge-retrieve";
import { executeDocumentSummary, documentSummaryTool } from "./document-summary";
import { executeWebhookDeliver, webhookDeliverTool } from "./webhook-deliver";

export const BUILTIN_TOOLS: readonly ToolDefinition[] = [
  usageSummaryTool,
  orgMembersListTool,
  knowledgeRetrieveTool,
  documentSummaryTool,
  webhookDeliverTool,
];

export const TOOL_REGISTRY: ReadonlyMap<string, ToolDefinition> = createToolRegistry(BUILTIN_TOOLS);

export const TOOL_EXECUTORS: ReadonlyMap<string, ToolExecutor> = new Map<string, ToolExecutor>([
  [usageSummaryTool.toolId, executeUsageSummary],
  [orgMembersListTool.toolId, executeOrgMembersList],
  [knowledgeRetrieveTool.toolId, executeKnowledgeRetrieve],
  [documentSummaryTool.toolId, executeDocumentSummary],
  [webhookDeliverTool.toolId, executeWebhookDeliver],
]);

export class ToolWiringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolWiringError";
  }
}

function assertWiring(
  registry: ReadonlyMap<string, ToolDefinition>,
  executors: ReadonlyMap<string, ToolExecutor>,
): void {
  for (const toolId of registry.keys()) {
    if (!executors.has(toolId)) {
      throw new ToolWiringError(`registered tool "${toolId}" has no executor`);
    }
  }
  for (const toolId of executors.keys()) {
    if (!registry.has(toolId)) {
      throw new ToolWiringError(`executor "${toolId}" has no registry definition`);
    }
  }
}

assertWiring(TOOL_REGISTRY, TOOL_EXECUTORS);

export const TOOL_IDS: readonly string[] = [...TOOL_REGISTRY.keys()];
