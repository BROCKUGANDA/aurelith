import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Usage callables.
 *
 * Client-supplied usage is restricted to metrics the client can actually
 * observe (see `lib/metrics.ts`), and is capped per period. Server-authoritative
 * metrics (cloud tokens, agent steps, storage) are rejected with AUTH_DENIED
 * even for org owners: the browser never sees those numbers, so accepting them
 * would be accepting fiction.
 */

import { z } from "zod";
import { getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { documentIdSchema } from "../lib/validation";
import { requireMember } from "../lib/authz";
import {
  assertClientMayReport,
  assertQuantityWithinEventLimit,
  requireMetric,
} from "../lib/metrics";
import { currentPeriod, recordUsageInTx } from "../lib/usage-ledger";
import { computeUsageSummary } from "../lib/usage-summary";
import { AurelithError } from "../lib/errors";
import { resolvePlan } from "../billing/plans";

export const METRIC_KINDS = ["agent", "workflow", "voice", "document", "knowledge"] as const;
export type ExecutionMetricKind = (typeof METRIC_KINDS)[number];

/** Server-authoritative meter names. Never accept these from the browser. */
export function executionMetric(kind: ExecutionMetricKind): string {
  if (!(METRIC_KINDS as readonly string[]).includes(kind)) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "unknown_execution_kind" });
  }
  const metrics = {
    agent: "agent.runs",
    workflow: "workflow.runs",
    voice: "voice.runs",
    document: "documents.processed",
    knowledge: "knowledge.retrievals",
  } as const satisfies Readonly<Record<ExecutionMetricKind, string>>;
  return metrics[kind];
}

const recordUsageSchema = z
  .object({
    orgId: documentIdSchema().optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
    metric: z.string().trim().min(1).max(64),
    quantity: z.number().int().min(1),
    metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .strict();

const usageSummarySchema = z
  .object({
    orgId: documentIdSchema().optional(),
    // UTC month, validated by pattern; the server refuses future periods.
    period: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "must be YYYY-MM")
      .optional(),
  })
  .strict();

export const recordUsageEvent = defineCallable(
  { timeoutSeconds: 30 },
  recordUsageSchema,
  async ({ caller, data, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    if (data.orgId !== undefined) {
      requireMember(caller, data.orgId);
    }

    const metric = requireMetric(data.metric);
    // Ownership of the observation, not of the org, decides this.
    assertClientMayReport(metric);
    assertQuantityWithinEventLimit(data.quantity);

    const scope = { uid: caller.uid, ...(data.orgId === undefined ? {} : { orgId: data.orgId }) };
    const period = currentPeriod(nowMs);
    const occurredAt = new Date(nowMs);

    const outcome = await getDb().runTransaction((tx) =>
      recordUsageInTx(tx, {
        scope,
        metric: metric.key,
        quantity: data.quantity,
        idempotencyKey: data.idempotencyKey,
        period,
        occurredAt,
        ...(data.metadata === undefined ? {} : { metadata: data.metadata }),
        enforceCap: metric,
      }),
    );

    return {
      recorded: outcome.recorded,
      duplicate: outcome.duplicate,
      eventId: outcome.eventId,
      period,
      metric: metric.key,
      quantity: data.quantity,
      periodTotal: outcome.periodTotal,
    };
  },
);

/** Trusted execution paths call this inside their existing state transaction. */
export async function recordExecutionUsage(tx: Parameters<typeof recordUsageInTx>[0], input: {
  readonly orgId: string; readonly uid: string; readonly kind: ExecutionMetricKind;
  readonly executionId: string; readonly occurredAt: Date;
}): Promise<Awaited<ReturnType<typeof recordUsageInTx>>> {
  return recordUsageInTx(tx, { scope: { orgId: input.orgId, uid: input.uid }, metric: executionMetric(input.kind), quantity: 1, idempotencyKey: `execution:${input.kind}:${input.executionId}`, period: currentPeriod(input.occurredAt.getTime()), occurredAt: input.occurredAt, metadata: { executionId: input.executionId } });
}

/** Fail-closed resource limit decision; call inside the create transaction. */
export function assertCreateWithinPlanLimit(params: {
  readonly kind: "agents" | "workflows";
  readonly planId: string | undefined;
  readonly activeCount: number;
}): void {
  const limit = params.planId === undefined ? (params.kind === "agents" ? 5 : 0) : resolvePlan(params.planId).resourceLimits?.[params.kind] ?? 0;
  if (!Number.isSafeInteger(params.activeCount) || params.activeCount < 0 || params.activeCount >= limit) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, { reason: "plan_resource_limit", diagnostics: { kind: params.kind, limit, activeCount: params.activeCount } });
  }
}

export const getUsageSummary = defineCallable(
  { timeoutSeconds: 20 },
  usageSummarySchema,
  async ({ caller, data, nowMs }) => {
    if (data.orgId !== undefined) {
      requireMember(caller, data.orgId);
    }

    return computeUsageSummary({
      uid: caller.uid,
      ...(data.orgId === undefined ? {} : { orgId: data.orgId }),
      ...(data.period === undefined ? {} : { period: data.period }),
      nowMs,
    });
  },
);
