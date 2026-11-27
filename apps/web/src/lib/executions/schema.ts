import { z } from "zod";

/**
 * `inference_executions` as the browser may read it.
 *
 * Field names and the status enum mirror `functions/src/modules/inference.ts`
 * (begin writes RUNNING; complete writes succeeded | failed | cancelled; the
 * reconciler writes TIMED_OUT). The schema is passthrough because the server
 * owns the document and may add fields; unknown keys are ignored, never guessed.
 */
export const EXECUTION_MODES = ["local", "cloud", "hybrid"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const EXECUTION_PROVIDERS = ["local", "firebase-ai-logic"] as const;
export type ExecutionProvider = (typeof EXECUTION_PROVIDERS)[number];

export const EXECUTION_STATUSES = ["RUNNING", "succeeded", "failed", "cancelled", "TIMED_OUT"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const TERMINAL_EXECUTION_STATUSES = ["succeeded", "failed", "cancelled", "TIMED_OUT"] as const;

const tokenUsageSchema = z
  .object({
    input: z.number().int().nonnegative().nullish(),
    output: z.number().int().nonnegative().nullish(),
  })
  .passthrough();

export const executionSchema = z
  .object({
    executionId: z.string().min(1),
    uid: z.string().min(1),
    orgId: z.string().min(1).nullable().default(null),
    mode: z.enum(EXECUTION_MODES),
    provider: z.enum(EXECUTION_PROVIDERS),
    modelId: z.string().min(1),
    projectId: z.string().min(1).nullable().default(null),
    conversationId: z.string().min(1).nullable().default(null),
    status: z.enum(EXECUTION_STATUSES),
    estimatedTokens: z.number().int().nonnegative().nullable().default(null),
    reservedTokens: z.number().int().nonnegative().nullable().default(null),
    reservationPeriod: z.string().nullable().default(null),
    reservationMetric: z.string().nullable().default(null),
    entitlementKey: z.string().nullable().default(null),
    period: z.string().nullable().default(null),
    startedAtMs: z.number().int().nonnegative().nullable().default(null),
    completedAtMs: z.number().int().nonnegative().nullable().default(null),
    tokenUsage: tokenUsageSchema.nullable().default(null),
    totalTokens: z.number().int().nonnegative().nullable().default(null),
    billedTokens: z.number().int().nonnegative().nullable().default(null),
    releasedReservedTokens: z.number().int().nonnegative().nullable().default(null),
    overReserved: z.number().int().min(0).max(1).nullable().default(null),
    latencyMs: z.number().int().nonnegative().nullable().default(null),
    errorCode: z.string().max(64).nullable().default(null),
    usageEventId: z.string().nullable().default(null),
    usageMetric: z.string().nullable().default(null),
    correlationId: z.string().nullable().default(null),
  })
  .passthrough();

export type InferenceExecution = z.infer<typeof executionSchema>;

/**
 * Attribute filters only. The date range is a separate axis because it is the
 * one predicate Firestore can apply here; attribute filters run in the browser
 * (no composite index for orgId + status + startedAtMs in this deployment).
 */
export interface ExecutionFilters {
  readonly mode: ExecutionMode | null;
  readonly provider: ExecutionProvider | null;
  readonly status: ExecutionStatus | null;
}

export const EMPTY_EXECUTION_FILTERS: ExecutionFilters = {
  mode: null,
  provider: null,
  status: null,
};

export const EXECUTION_RANGES = ["24h", "7d", "30d", "all"] as const;
export type ExecutionRange = (typeof EXECUTION_RANGES)[number];

export const RANGE_LABEL: Readonly<Record<ExecutionRange, string>> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  all: "All time",
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function rangeToBounds(range: ExecutionRange, nowMs: number): { fromMs: number | null; toMs: number | null } {
  switch (range) {
    case "24h":
      return { fromMs: nowMs - DAY_MS, toMs: null };
    case "7d":
      return { fromMs: nowMs - 7 * DAY_MS, toMs: null };
    case "30d":
      return { fromMs: nowMs - 30 * DAY_MS, toMs: null };
    case "all":
      return { fromMs: null, toMs: null };
  }
}

export function isExecutionStatus(value: string): value is ExecutionStatus {
  return (EXECUTION_STATUSES as readonly string[]).includes(value);
}

export function isExecutionMode(value: string): value is ExecutionMode {
  return (EXECUTION_MODES as readonly string[]).includes(value);
}

export function isExecutionProvider(value: string): value is ExecutionProvider {
  return (EXECUTION_PROVIDERS as readonly string[]).includes(value);
}

export function isExecutionRange(value: string): value is ExecutionRange {
  return (EXECUTION_RANGES as readonly string[]).includes(value);
}
