/** Organization-scoped knowledge retrieval with the existing ACL and ranking pipeline. */
import { z } from "zod";
import { AurelithError } from "../../lib/errors";
import { documentIdSchema } from "../../lib/validation";
import { searchKnowledge } from "../../knowledge/retrieve";
import type { ToolDefinition, ToolExecutor } from "../tool-registry";

const inputSchema = z.object({
  orgId: documentIdSchema(),
  query: z.string().trim().min(2).max(1_000),
  collectionId: documentIdSchema().optional(),
  documentIds: z.array(documentIdSchema()).min(1).max(10).optional(),
  k: z.number().int().min(1).max(50).default(8),
  mode: z.enum(["auto", "lexical", "semantic"]).default("auto"),
}).strict();

const outputSchema = z.object({
  mode: z.enum(["lexical", "semantic"]),
  degraded: z.boolean(),
  egress: z.enum(["local-only", "allow-cloud"]),
  results: z.array(z.object({
    documentId: z.string(),
    chunkId: z.string(),
    text: z.string(),
    score: z.number(),
    page: z.number().optional(),
    charStart: z.number(),
    charEnd: z.number(),
  }).strict()).max(50),
  citations: z.array(z.object({
    documentId: z.string(),
    chunkId: z.string(),
    page: z.number().optional(),
    charStart: z.number(),
    charEnd: z.number(),
  }).strict()).max(50),
}).strict();

export const knowledgeRetrieveTool: ToolDefinition = {
  toolId: "knowledge.retrieve",
  name: "Retrieve knowledge",
  description: "Retrieves authorized chunks from organization knowledge with lexical or semantic ranking.",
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

export const executeKnowledgeRetrieve: ToolExecutor = {
  async execute(rawInput, context) {
    context.signal.throwIfAborted();
    const input = inputSchema.parse(rawInput);
    if (input.orgId !== context.orgId) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "org_scope_mismatch" });
    }
    const result = await searchKnowledge({
      orgId: input.orgId,
      query: input.query,
      k: input.k,
      mode: input.mode,
      caller: context.caller,
      ...(input.collectionId === undefined ? {} : { collectionId: input.collectionId }),
      ...(input.documentIds === undefined ? {} : { documentIds: input.documentIds }),
    }, context.nowMs);
    context.signal.throwIfAborted();
    return {
      mode: result.mode,
      degraded: result.degraded,
      egress: result.egress,
      results: result.results.map((entry) => ({
        documentId: entry.documentId,
        chunkId: entry.chunkId,
        text: entry.text,
        score: entry.score,
        ...(entry.page === undefined ? {} : { page: entry.page }),
        charStart: entry.charStart,
        charEnd: entry.charEnd,
      })),
      citations: result.citations.map((entry) => ({ ...entry })),
    };
  },
};
