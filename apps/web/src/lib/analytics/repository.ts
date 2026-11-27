import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import type { OrgAnalytics } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
export const ANALYTICS_MAX_DAYS = 90;

export function defaultAnalyticsRange(toMs: number, days = 30): { fromMs: number; toMs: number } {
  const boundedDays = Math.max(1, Math.min(ANALYTICS_MAX_DAYS, Math.floor(days)));
  return { fromMs: toMs - boundedDays * DAY_MS, toMs };
}

export function analyticsMetricRows(rows: readonly { label: string; value: number | null }[]) {
  return rows.map((row) => ({ ...row, display: row.value === null ? "no data" : String(row.value) }));
}

export function activeTenancyMetrics(data: { readonly active?: unknown; readonly tenancy?: { readonly activeOrgs?: number | null; readonly activeUsers?: number | null } | undefined }): { activeOrgs: number | null; activeUsers: number | null } {
  return { activeOrgs: data.tenancy?.activeOrgs ?? null, activeUsers: data.tenancy?.activeUsers ?? null };
}

export function formatPercent(value: number | null): string {
  return value === null ? "no data" : `${(value * 100).toFixed(1)}%`;
}

const runTotalsSchema = z.object({
  total: z.number().nullable(), succeeded: z.number().nullable(), failed: z.number().nullable(),
  cancelled: z.number().nullable(), successRate: z.number().nullable(), meanDurationMs: z.number().nullable(),
  durationSamples: z.number().nullable(), byStatus: z.record(z.string(), z.number()).nullable(),
  byPhase: z.record(z.string(), z.number()).nullable(),
}).passthrough();

const analyticsSchema = z.object({
  period: z.object({ fromMs: z.number(), toMs: z.number(), granularity: z.enum(["day", "week"]) }),
  series: z.object({
    buckets: z.array(z.string()), inferenceRequests: z.array(z.number()),
    inferenceSucceeded: z.array(z.number()), inferenceFailed: z.array(z.number()),
    tokens: z.array(z.number().nullable()), agentRuns: z.array(z.number()),
    workflowRuns: z.array(z.number()), usageQuantity: z.array(z.number()),
  }),
  totals: z.object({
    inference: z.object({
      requests: z.number().nullable(), succeeded: z.number().nullable(), failed: z.number().nullable(),
      running: z.number().nullable(), errorRate: z.number().nullable(), tokens: z.number().nullable(),
      latencyMs: z.object({ p50: z.number().nullable(), p95: z.number().nullable(), samples: z.number().nullable() }),
      byMode: z.record(z.string(), z.number()).nullable(), byProvider: z.record(z.string(), z.number()).nullable(),
    }),
    runs: z.object({
      agents: runTotalsSchema,
      workflows: runTotalsSchema,
    }),
    documents: z.object({ total: z.number().nullable() }),
    payments: z.object({ settledCount: z.number().nullable() }),
    usage: z.object({ total: z.number().nullable(), byMetric: z.record(z.string(), z.number()).nullable() }),
  }),
  quota: z.object({
    period: z.string(),
    metrics: z.array(z.object({ metric: z.string(), committed: z.number(), reserved: z.number(), limit: z.number().nullable(), utilisationBps: z.number().nullable() })),
  }),
  truncated: z.boolean(),
});

export async function getOrgAnalytics(orgId: string, period: { fromMs: number; toMs: number }, granularity: "day" | "week"): Promise<OrgAnalytics> {
  if (!Number.isFinite(period.fromMs) || !Number.isFinite(period.toMs) || period.toMs <= period.fromMs || period.toMs - period.fromMs > ANALYTICS_MAX_DAYS * DAY_MS) {
    throw new AurelithError("DOCUMENT_INVALID", { context: { reason: "analytics_range_invalid", operation: "getOrgAnalytics" } });
  }
  const raw = await callFunction<Record<string, unknown>, unknown>("getOrgAnalytics", { orgId, period, granularity });
  const parsed = analyticsSchema.safeParse(raw);
  if (!parsed.success) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "analytics_shape", operation: "getOrgAnalytics" } });
  return parsed.data;
}
