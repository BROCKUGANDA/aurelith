import { z } from "zod";

/**
 * Firestore read shapes, per docs/DATABASE.md §3.6–3.19 and the write paths in
 * functions/src/knowledge/store.ts and modules/agent-runs.ts.
 *
 * These schemas describe what the server wrote. A read that does not match is a
 * contract breach and surfaces as a typed error — never coerced, never cast.
 */

const isoDateTime = z.string().min(1);

/* -------------------------------------------------------------------------- */
/* Knowledge                                                                  */
/* -------------------------------------------------------------------------- */

export const FIRESTORE_COLLECTION_STATUSES = ["indexing", "queryable", "stale", "failed"] as const;
/** The one spelling of collection egress: `collections/{id}.egressPolicy`. */
export const COLLECTION_EGRESS_POLICIES = ["local-only", "allow-cloud"] as const;
export type CollectionEgressPolicy = (typeof COLLECTION_EGRESS_POLICIES)[number];
export const cloudCollectionSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(2_000).default(""),
  scope: z.enum(["org", "project"]).default("org"),
  egressPolicy: z.enum(COLLECTION_EGRESS_POLICIES).default("allow-cloud"),
  status: z.enum(FIRESTORE_COLLECTION_STATUSES).default("queryable"),
  chunkCount: z.number().int().nonnegative().default(0),
  createdAt: isoDateTime.nullable().default(null),
  updatedAt: isoDateTime.nullable().default(null),
});
export type CloudCollection = z.infer<typeof cloudCollectionSchema>;

/**
 * Statuses the backend actually writes: `uploaded` (metadata record), `processing`
 * (ingest running), `indexed` (chunks written), `metadata_only` (multimodal file
 * with no extracted text), `entitlement_limited` (plan refused extraction) and
 * `failed` (with `failureCode`). The list mirrors functions/src/knowledge/ingest.ts
 * and functions/src/multimodal/ingest.ts.
 */
export const DOCUMENT_STATUSES = [
  "uploaded",
  "processing",
  "indexed",
  "metadata_only",
  "entitlement_limited",
  "failed",
] as const;
export type CloudDocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const cloudDocumentSchema = z.object({
  orgId: z.string().min(1),
  collectionId: z.string().min(1),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().nonnegative(),
  status: z.enum(DOCUMENT_STATUSES),
  storagePath: z.string().min(1).optional(),
  checksum: z.string().min(16).max(128).nullable().default(null),
  chunkCount: z.number().int().nonnegative().nullable().default(null),
  pageCount: z.number().int().nonnegative().nullable().default(null),
  failureCode: z.string().max(64).nullable().default(null),
  indexedAt: isoDateTime.nullable().default(null),
  uploadedBy: z.string().min(1).nullable().default(null),
  createdAt: isoDateTime.nullable().default(null),
  updatedAt: isoDateTime.nullable().default(null),
});
export type CloudDocument = z.infer<typeof cloudDocumentSchema>;

export const knowledgeChunkSchema = z.object({
  orgId: z.string().min(1),
  documentId: z.string().min(1),
  collectionId: z.string().min(1),
  text: z.string().min(1).max(4_000),
  ordinal: z.number().int().nonnegative().nullable().default(null),
  charStart: z.number().int().nonnegative().nullable().default(null),
  charEnd: z.number().int().nonnegative().nullable().default(null),
  page: z.number().int().nonnegative().nullable().default(null),
});
export type KnowledgeChunk = z.infer<typeof knowledgeChunkSchema>;

/* -------------------------------------------------------------------------- */
/* Agents                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Runtime gate (modules/agent-runs.ts) requires `status === "active"`; the task
 * contract uses draft|active|disabled. docs/DATABASE.md §3.9 still says
 * published|deprecated — the executing code wins, and the mismatch is reported.
 */
export const AGENT_STATUSES = ["draft", "active", "disabled"] as const;
export const agentSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(2_000).default(""),
  status: z.enum(AGENT_STATUSES),
  createdBy: z.string().min(1),
  config: z.record(z.string(), z.unknown()).default({}),
  createdAt: isoDateTime.nullable().default(null),
  updatedAt: isoDateTime.nullable().default(null),
});
export type CloudAgent = z.infer<typeof agentSchema>;

export const RUN_PHASES = [
  "CREATED",
  "VALIDATING",
  "CLASSIFYING",
  "POLICY_CHECK",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
  "TIMED_OUT",
  "PAUSED",
  "REQUIRES_REAUTH",
] as const;
export const runPhaseSchema = z.enum(RUN_PHASES);
export type RunPhase = z.infer<typeof runPhaseSchema>;

export const RUN_STATUSES = [
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const runStepSchema = z.object({
  index: z.number().int().nonnegative(),
  kind: z.enum(["plan", "tool", "observe", "verify"]),
  toolKey: z.string().max(64).nullable().default(null),
  status: z.enum(["ok", "denied", "retried", "skipped", "error"]),
  durationMs: z.number().int().nonnegative().default(0),
  errorCode: z.string().max(64).nullable().default(null),
  approvalId: z.string().max(64).nullable().default(null),
  outputSummary: z.string().max(2_000).nullable().default(null),
  startedAt: isoDateTime.nullable().default(null),
});
export type RunStep = z.infer<typeof runStepSchema>;

export const runApprovalSchema = z.object({
  approvalId: z.string().min(1),
  stepIndex: z.number().int().nonnegative(),
  toolId: z.string().min(1).max(64),
  status: z.enum(["pending", "approved", "denied", "expired"]),
  requestedAt: isoDateTime.nullable().default(null),
  expiresAt: isoDateTime.nullable().default(null),
  decidedBy: z.string().nullable().default(null),
  decidedAt: isoDateTime.nullable().default(null),
  note: z.string().max(500).nullable().default(null),
});
export type RunApproval = z.infer<typeof runApprovalSchema>;

export const agentRunSchema = z.object({
  orgId: z.string().min(1),
  agentId: z.string().min(1),
  status: runStatusSchema,
  phase: runPhaseSchema,
  stepCount: z.number().int().nonnegative().default(0),
  toolCallCount: z.number().int().nonnegative().default(0),
  errorCode: z.string().max(64).nullable().default(null),
  steps: z.array(runStepSchema).max(200).default([]),
  approvals: z.array(runApprovalSchema).max(20).default([]),
  limits: z
    .object({
      maxSteps: z.number().int().positive().default(20),
      maxWallClockMs: z.number().int().positive().default(60_000),
      maxToolCalls: z.number().int().positive().default(20),
    })
    .default({ maxSteps: 20, maxWallClockMs: 60_000, maxToolCalls: 20 }),
  tokenTotal: z.number().int().nonnegative().default(0),
  startedAt: isoDateTime.nullable().default(null),
  endedAt: isoDateTime.nullable().default(null),
  cancelReason: z.string().max(500).nullable().default(null),
});
export type CloudAgentRun = z.infer<typeof agentRunSchema>;

/* -------------------------------------------------------------------------- */
/* Notifications, tasks, entitlements, usage                                  */
/* -------------------------------------------------------------------------- */

export const notificationSchema = z.object({
  uid: z.string().min(1),
  orgId: z.string().nullable().default(null),
  kind: z.string().min(1).max(40),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(2_000),
  readAt: isoDateTime.nullable().default(null),
  createdAt: isoDateTime.nullable().default(null),
});
export type CloudNotification = z.infer<typeof notificationSchema>;

export const taskSchema = z.object({
  orgId: z.string().min(1),
  title: z.string().min(1).max(300),
  description: z.string().max(4_000).default(""),
  status: z.enum(["todo", "doing", "blocked", "done"]),
  assigneeUid: z.string().nullable().default(null),
  createdBy: z.string().min(1),
  dueAt: isoDateTime.nullable().default(null),
  createdAt: isoDateTime.nullable().default(null),
  updatedAt: isoDateTime.nullable().default(null),
});
export type CloudTask = z.infer<typeof taskSchema>;

export const entitlementSchema = z.object({
  orgId: z.string().min(1),
  scope: z.enum(["org", "user"]),
  featureKey: z.string().min(1).max(120),
  source: z.string().min(1).max(40),
  value: z.record(z.string(), z.unknown()).default({}),
  grantedAt: isoDateTime.nullable().default(null),
  expiresAt: isoDateTime.nullable().default(null),
  revokedAt: isoDateTime.nullable().default(null),
});
export type CloudEntitlement = z.infer<typeof entitlementSchema>;

/** Usage lives as a map on the org document: `usageCounters[period][metric]`. */
export const usageSnapshotSchema = z.object({
  orgId: z.string().min(1),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  metrics: z.record(z.string(), z.number().nonnegative()),
});
export type UsageSnapshot = z.infer<typeof usageSnapshotSchema>;

/* -------------------------------------------------------------------------- */
/* Retrieval (callable response)                                              */
/* -------------------------------------------------------------------------- */

export const retrievalResultSchema = z.object({
  chunkId: z.string().min(1),
  documentId: z.string().min(1),
  text: z.string(),
  score: z.number(),
  page: z.number().int().nonnegative().optional(),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().nonnegative(),
  headingPath: z.array(z.string()).optional(),
  /**
   * Optional on the wire: the callable may tag each chunk with the collection's
   * egress policy. Absence is NOT permission — `resolveRetrievalEgress` must
   * resolve it from the collection document before the chunk may ground an
   * answer, and refuses when it cannot.
   */
  collectionId: z.string().min(1).optional(),
  egress: z.enum(COLLECTION_EGRESS_POLICIES).optional(),
});
export type RetrievalResult = z.infer<typeof retrievalResultSchema>;

export const retrievalResponseSchema = z.object({
  mode: z.enum(["lexical", "semantic"]),
  degraded: z.boolean(),
  reason: z.enum(["embeddings_unavailable", "partial_embeddings"]).optional(),
  candidateCount: z.number().int().nonnegative(),
  embeddedCount: z.number().int().nonnegative(),
  retrievedAtMs: z.number().int().nonnegative(),
  results: z.array(retrievalResultSchema),
  citations: z.array(
    z.object({
      documentId: z.string().min(1),
      chunkId: z.string().min(1),
      page: z.number().int().nonnegative().optional(),
      charStart: z.number().int().nonnegative(),
      charEnd: z.number().int().nonnegative(),
    }),
  ),
});
export type RetrievalResponse = z.infer<typeof retrievalResponseSchema>;
