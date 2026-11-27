/** Bounded extractive document summary over the existing authorized retrieval service. */
import { z } from "zod";
import { AurelithError } from "../../lib/errors";
import { documentIdSchema } from "../../lib/validation";
import { searchKnowledge } from "../../knowledge/retrieve";
import type { ToolDefinition, ToolExecutor } from "../tool-registry";

const inputSchema = z.object({
  orgId: documentIdSchema(),
  documentId: documentIdSchema(),
  maxChars: z.number().int().min(200).max(4_000).default(1_200),
}).strict();

const outputSchema = z.object({
  orgId: z.string(),
  documentId: z.string(),
  summary: z.string(),
  truncated: z.boolean(),
  citations: z.array(z.object({
    documentId: z.string(),
    chunkId: z.string(),
    page: z.number().optional(),
    charStart: z.number(),
    charEnd: z.number(),
  }).strict()).max(50),
}).strict();

export const documentSummaryTool: ToolDefinition = {
  toolId: "documents.summarize",
  name: "Summarize document",
  description: "Produces a bounded extractive summary from current, caller-readable document chunks; no model generation.",
  inputSchema,
  outputSchema,
  requiredPermissions: {
    entitlements: ["knowledge.read"],
    roles: ["org.owner", "org.admin", "org.member", "project.editor", "project.viewer"],
  },
  executionEnvironment: "server",
  timeoutMs: 20_000,
  retryPolicy: { maxAttempts: 2, backoffMs: 100 },
  idempotencyPolicy: "none",
  requiresApproval: false,
  auditPolicy: { auditInput: true, auditOutput: false },
};

export const executeDocumentSummary: ToolExecutor = {
  async execute(rawInput, context) {
    context.signal.throwIfAborted();
    const input = inputSchema.parse(rawInput);
    if (input.orgId !== context.orgId) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "org_scope_mismatch" });
    }
    // The broad query selects the requested document; retrieval enforces tenant,
    // document/collection ACL and current-version checks before returning text.
    const result = await searchKnowledge({
      orgId: input.orgId,
      documentIds: [input.documentId],
      query: "document summary",
      k: 50,
      mode: "lexical",
      caller: context.caller,
    }, context.nowMs);
    context.signal.throwIfAborted();
    if (result.results.length === 0) {
      throw new AurelithError("DOCUMENT_INVALID", "No readable document content is available.", {
        reason: "document_empty_or_unreadable",
      });
    }
    const text = result.results.map((entry) => entry.text.trim()).filter(Boolean).join("\n");
    const summary = text.slice(0, input.maxChars);
    return {
      orgId: input.orgId,
      documentId: input.documentId,
      summary,
      truncated: text.length > summary.length,
      citations: result.citations.map((entry) => ({ ...entry })),
    };
  },
};
