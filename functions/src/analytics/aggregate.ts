/**
 * Organisation analytics aggregation (pure).
 *
 * Every figure is computed from rows already scanned by the callable — there is
 * no new telemetry collection and no historical rollup table. Scans are bounded
 * by the callable; this module never fetches.
 *
 * Definitions (normative for clients):
 *   - inference `succeeded` = status `"succeeded"`; `failed` = `"failed"`,
 *     `"TIMED_OUT"`, `"cancelled"`; `"RUNNING"` counts in `requests` only.
 *   - `errorRate` = failed / (succeeded + failed); `null` when the denominator
 *     is 0 (unknown, not "0%").
 *   - percentiles are nearest-rank over sorted samples:
 *     `sorted[clamp(ceil(fraction * n) - 1)]`, `null` with no samples.
 *   - runs: success = status `"completed"`; failure = `"failed"`, `"timed_out"`,
 *     `"rejected"`; `"cancelled"` is its own bucket. `successRate` =
 *     succeeded / (succeeded + failed + cancelled); `null` with no terminal runs.
 *   - `meanDurationMs` uses terminal runs with `endedAtMs >= startedAtMs`.
 *   - money is integer minor units, summed as integers; never a float.
 *   - aggregate metrics with no data are `null`; measured zero stays `0`
 *     (e.g. an empty series bucket genuinely has zero events).
 */

import { percentile } from "../admin/metrics";

export const ANALYTICS_MAX_RANGE_MS = 90 * 24 * 60 * 60 * 1000;
export const ANALYTICS_SCAN_LIMIT = 2_000;
export const AUDIT_EXPORT_MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
export const AUDIT_EXPORT_MAX_EVENTS = 10_000;

export type Granularity = "day" | "week";

export interface AnalyticsRange {
  readonly fromMs: number;
  readonly toMs: number;
}

export interface InferenceRow {
  readonly status: string | null;
  readonly mode: string | null;
  readonly provider: string | null;
  readonly latencyMs: number | null;
  readonly billedTokens: number | null;
  readonly errorCode: string | null;
  readonly startedAtMs: number | null;
}

export interface RunRow {
  readonly status: string | null;
  readonly phase: string | null;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
}

export interface DocumentRow {
  readonly kind: string | null;
  readonly status: string | null;
  readonly createdAtMs: number | null;
}

export interface PaymentRow {
  readonly chain: string | null;
  readonly currency: string | null;
  readonly amountMinor: number | null;
}

export interface UsageRow {
  readonly metric: string | null;
  readonly quantity: number | null;
  readonly occurredAtMs: number | null;
}

export interface QuotaMetricRow {
  readonly metric: string;
  readonly committed: number;
  readonly reserved: number;
  readonly limit: number | null;
}

export interface RunTotals {
  readonly total: number | null;
  readonly succeeded: number | null;
  readonly failed: number | null;
  readonly cancelled: number | null;
  readonly successRate: number | null;
  readonly meanDurationMs: number | null;
  readonly durationSamples: number | null;
  readonly byStatus: Readonly<Record<string, number>> | null;
  readonly byPhase: Readonly<Record<string, number>> | null;
}

export interface InferenceTotals {
  readonly requests: number | null;
  readonly succeeded: number | null;
  readonly failed: number | null;
  readonly running: number | null;
  readonly errorRate: number | null;
  readonly tokens: number | null;
  readonly latencyMs: {
    readonly p50: number | null;
    readonly p95: number | null;
    readonly samples: number | null;
  };
  readonly errorCodes: Readonly<Record<string, number>> | null;
  readonly byMode: Readonly<Record<string, number>> | null;
  readonly byProvider: Readonly<Record<string, number>> | null;
  readonly byStatus: Readonly<Record<string, number>> | null;
}

export interface PaymentTotals {
  readonly settledCount: number | null;
  readonly byChainCurrency: Readonly<
    Record<string, { readonly count: number; readonly amountMinor: number }>
  > | null;
}

export interface AnalyticsSeries {
  readonly buckets: readonly string[];
  readonly inferenceRequests: readonly number[];
  readonly inferenceSucceeded: readonly number[];
  readonly inferenceFailed: readonly number[];
  readonly tokens: readonly (number | null)[];
  readonly agentRuns: readonly number[];
  readonly workflowRuns: readonly number[];
  readonly usageQuantity: readonly number[];
}

export interface QuotaMetric {
  readonly metric: string;
  readonly committed: number;
  readonly reserved: number;
  readonly limit: number | null;
  /** Integer basis points: `round(10000 * (committed+reserved)/limit)`. */
  readonly utilisationBps: number | null;
}

export interface OrgAnalytics {
  readonly period: {
    readonly fromMs: number;
    readonly toMs: number;
    readonly granularity: Granularity;
  };
  readonly series: AnalyticsSeries;
  readonly totals: {
    readonly inference: InferenceTotals;
    readonly runs: {
      readonly agents: RunTotals;
      readonly workflows: RunTotals;
    };
    readonly documents: {
      readonly total: number | null;
      readonly byKind: Readonly<Record<string, number>> | null;
      readonly byStatus: Readonly<Record<string, number>> | null;
    };
    readonly payments: PaymentTotals;
    readonly usage: {
      readonly total: number | null;
      readonly byMetric: Readonly<Record<string, number>> | null;
    };
  };
  readonly quota: {
    readonly period: string;
    readonly metrics: readonly QuotaMetric[];
  };
  readonly truncated: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function bucketKey(ms: number, granularity: Granularity): string {
  if (granularity === "day") return new Date(ms).toISOString().slice(0, 10);
  const date = new Date(ms);
  const offsetDays = (date.getUTCDay() + 6) % 7; // Monday-based
  const mondayMs = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offsetDays);
  return new Date(mondayMs).toISOString().slice(0, 10);
}

function bucketStartMs(ms: number, granularity: Granularity): number {
  if (granularity === "week") {
    return Date.parse(`${bucketKey(ms, "week")}T00:00:00.000Z`);
  }
  return Date.parse(`${bucketKey(ms, "day")}T00:00:00.000Z`);
}

/** Chronological bucket keys covering `[fromMs, toMs)`, empty buckets included. */
export function bucketKeys(range: AnalyticsRange, granularity: Granularity): string[] {
  const step = granularity === "day" ? DAY_MS : 7 * DAY_MS;
  const keys: string[] = [];
  let cursor = bucketStartMs(range.fromMs, granularity);
  while (cursor < range.toMs && keys.length < 400) {
    keys.push(bucketKey(cursor, granularity));
    cursor += step;
  }
  return keys;
}

function sortedCounts(counts: ReadonlyMap<string, number>): Record<string, number> | null {
  if (counts.size === 0) return null;
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function increment(map: Map<string, number>, key: string, amount = 1): void {
  map.set(key, (map.get(key) ?? 0) + amount);
}

function runTotals(rows: readonly RunRow[]): RunTotals {
  if (rows.length === 0) {
    return {
      total: null,
      succeeded: null,
      failed: null,
      cancelled: null,
      successRate: null,
      meanDurationMs: null,
      durationSamples: null,
      byStatus: null,
      byPhase: null,
    };
  }
  const byStatus = new Map<string, number>();
  const byPhase = new Map<string, number>();
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let durationSum = 0;
  let durationSamples = 0;

  for (const row of rows) {
    const status = row.status ?? "unknown";
    increment(byStatus, status);
    if (row.phase !== null) increment(byPhase, row.phase);
    if (status === "completed") succeeded += 1;
    else if (status === "failed" || status === "timed_out" || status === "rejected") failed += 1;
    else if (status === "cancelled") cancelled += 1;

    const terminal =
      status === "completed" ||
      status === "failed" ||
      status === "timed_out" ||
      status === "rejected" ||
      status === "cancelled";
    if (terminal && row.startedAtMs !== null && row.endedAtMs !== null && row.endedAtMs >= row.startedAtMs) {
      durationSum += row.endedAtMs - row.startedAtMs;
      durationSamples += 1;
    }
  }

  const terminalCount = succeeded + failed + cancelled;
  return {
    total: rows.length,
    succeeded,
    failed,
    cancelled,
    successRate: terminalCount === 0 ? null : succeeded / terminalCount,
    meanDurationMs: durationSamples === 0 ? null : Math.round(durationSum / durationSamples),
    durationSamples: durationSamples === 0 ? null : durationSamples,
    byStatus: sortedCounts(byStatus),
    byPhase: sortedCounts(byPhase),
  };
}

export function aggregateOrgAnalytics(input: {
  readonly range: AnalyticsRange;
  readonly granularity: Granularity;
  readonly billingPeriod: string;
  readonly inference: readonly InferenceRow[];
  readonly agentRuns: readonly RunRow[];
  readonly workflowRuns: readonly RunRow[];
  readonly documents: readonly DocumentRow[];
  readonly payments: readonly PaymentRow[];
  readonly usage: readonly UsageRow[];
  readonly quotaMetrics: readonly QuotaMetricRow[];
  readonly truncated: boolean;
}): OrgAnalytics {
  const buckets = bucketKeys(input.range, input.granularity);
  const bucketIndex = new Map(buckets.map((key, index) => [key, index] as const));

  const requests = buckets.map(() => 0);
  const succeededSeries = buckets.map(() => 0);
  const failedSeries = buckets.map(() => 0);
  const tokensSeries: (number | null)[] = buckets.map(() => null);
  const agentSeries = buckets.map(() => 0);
  const workflowSeries = buckets.map(() => 0);
  const usageSeries = buckets.map(() => 0);

  const byMode = new Map<string, number>();
  const byProvider = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const errorCodes = new Map<string, number>();
  const latencies: number[] = [];
  let inferenceSucceeded = 0;
  let inferenceFailed = 0;
  let inferenceRunning = 0;
  let tokenSum = 0;
  let tokenSamples = 0;

  for (const row of input.inference) {
    const status = row.status ?? "unknown";
    increment(byStatus, status);
    if (row.mode !== null) increment(byMode, row.mode);
    if (row.provider !== null) increment(byProvider, row.provider);
    if (status === "succeeded") inferenceSucceeded += 1;
    else if (status === "failed" || status === "TIMED_OUT" || status === "cancelled") {
      inferenceFailed += 1;
      increment(errorCodes, row.errorCode ?? "UNKNOWN");
    } else if (status === "RUNNING") inferenceRunning += 1;

    if (row.latencyMs !== null) latencies.push(row.latencyMs);
    if (row.billedTokens !== null) {
      tokenSum += row.billedTokens;
      tokenSamples += 1;
    }

    if (row.startedAtMs === null) continue;
    const index = bucketIndex.get(bucketKey(row.startedAtMs, input.granularity));
    if (index === undefined) continue;
    requests[index] = (requests[index] ?? 0) + 1;
    if (status === "succeeded") succeededSeries[index] = (succeededSeries[index] ?? 0) + 1;
    if (status === "failed" || status === "TIMED_OUT" || status === "cancelled") {
      failedSeries[index] = (failedSeries[index] ?? 0) + 1;
    }
    if (row.billedTokens !== null) {
      tokensSeries[index] = (tokensSeries[index] ?? 0) + row.billedTokens;
    }
  }

  for (const row of input.agentRuns) {
    if (row.startedAtMs === null) continue;
    const index = bucketIndex.get(bucketKey(row.startedAtMs, input.granularity));
    if (index !== undefined) agentSeries[index] = (agentSeries[index] ?? 0) + 1;
  }
  for (const row of input.workflowRuns) {
    if (row.startedAtMs === null) continue;
    const index = bucketIndex.get(bucketKey(row.startedAtMs, input.granularity));
    if (index !== undefined) workflowSeries[index] = (workflowSeries[index] ?? 0) + 1;
  }

  const byMetric = new Map<string, number>();
  let usageTotal = 0;
  for (const row of input.usage) {
    if (row.quantity === null) continue;
    usageTotal += row.quantity;
    if (row.metric !== null) increment(byMetric, row.metric, row.quantity);
    if (row.occurredAtMs === null) continue;
    const index = bucketIndex.get(bucketKey(row.occurredAtMs, input.granularity));
    if (index !== undefined) usageSeries[index] = (usageSeries[index] ?? 0) + row.quantity;
  }

  const documentKinds = new Map<string, number>();
  const documentStatuses = new Map<string, number>();
  for (const row of input.documents) {
    increment(documentKinds, row.kind ?? "unspecified");
    increment(documentStatuses, row.status ?? "unknown");
  }

  const paymentBuckets = new Map<string, { count: number; amountMinor: number }>();
  for (const row of input.payments) {
    if (row.amountMinor === null) continue;
    const key = `${row.chain ?? "unknown"}:${(row.currency ?? "unknown").toUpperCase()}`;
    const current = paymentBuckets.get(key) ?? { count: 0, amountMinor: 0 };
    paymentBuckets.set(key, {
      count: current.count + 1,
      amountMinor: current.amountMinor + row.amountMinor,
    });
  }
  const paymentsByChainCurrency =
    paymentBuckets.size === 0
      ? null
      : Object.fromEntries(
          [...paymentBuckets.entries()].sort(([left], [right]) => left.localeCompare(right)),
        );

  latencies.sort((left, right) => left - right);

  return {
    period: {
      fromMs: input.range.fromMs,
      toMs: input.range.toMs,
      granularity: input.granularity,
    },
    series: {
      buckets,
      inferenceRequests: requests,
      inferenceSucceeded: succeededSeries,
      inferenceFailed: failedSeries,
      tokens: tokensSeries,
      agentRuns: agentSeries,
      workflowRuns: workflowSeries,
      usageQuantity: usageSeries,
    },
    totals: {
      inference: {
        requests: input.inference.length === 0 ? null : input.inference.length,
        succeeded: input.inference.length === 0 ? null : inferenceSucceeded,
        failed: input.inference.length === 0 ? null : inferenceFailed,
        running: input.inference.length === 0 ? null : inferenceRunning,
        errorRate:
          inferenceSucceeded + inferenceFailed === 0
            ? null
            : inferenceFailed / (inferenceSucceeded + inferenceFailed),
        tokens: tokenSamples === 0 ? null : tokenSum,
        latencyMs: {
          p50: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
          samples: latencies.length === 0 ? null : latencies.length,
        },
        errorCodes: sortedCounts(errorCodes),
        byMode: sortedCounts(byMode),
        byProvider: sortedCounts(byProvider),
        byStatus: sortedCounts(byStatus),
      },
      runs: {
        agents: runTotals(input.agentRuns),
        workflows: runTotals(input.workflowRuns),
      },
      documents: {
        total: input.documents.length === 0 ? null : input.documents.length,
        byKind: sortedCounts(documentKinds),
        byStatus: sortedCounts(documentStatuses),
      },
      payments: {
        settledCount: input.payments.length === 0 ? null : input.payments.length,
        byChainCurrency: paymentsByChainCurrency,
      },
      usage: {
        total: input.usage.length === 0 ? null : usageTotal,
        byMetric: sortedCounts(byMetric),
      },
    },
    quota: {
      period: input.billingPeriod,
      metrics: input.quotaMetrics
        .map((metric) => ({
          metric: metric.metric,
          committed: metric.committed,
          reserved: metric.reserved,
          limit: metric.limit,
          utilisationBps:
            metric.limit === null || metric.limit <= 0
              ? null
              : Math.round(((metric.committed + metric.reserved) / metric.limit) * 10_000),
        }))
        .sort((left, right) => left.metric.localeCompare(right.metric)),
    },
    truncated: input.truncated,
  };
}
