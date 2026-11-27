/**
 * Platform metrics, aggregated from stored documents only.
 *
 * There is no new telemetry collection: every figure is computed from
 * `inference_executions`, `usage_events`, `payment_transactions`,
 * `workflow_runs`, `agent_runs`, `organizations` and `users`.
 *
 * Contract: a metric with **no data** returns `null`, never `0` — "zero" and
 * "unknown" are different answers, and dashboards must not confuse them.
 * Scans are bounded; when a scan saturates, the response says `truncated: true`.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { readMillis, readNumber, readString } from "../lib/values";

export const METRICS_SCAN_LIMIT = 2_000;

const metricsSchema = z
  .object({
    period: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "must be YYYY-MM")
      .optional(),
    granularity: z.enum(["hour", "day"]).default("day"),
  })
  .strict();

/** Nearest-rank percentile over already-sorted values (pure). */
export function percentile(sorted: readonly number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  const value = sorted[index];
  return value === undefined ? null : value;
}

export function periodRange(period: string): { startMs: number; endMs: number } {
  const [yearRaw, monthRaw] = period.split("-");
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const startMs = Date.UTC(year, month - 1, 1);
  const endMs = Date.UTC(year, month, 1);
  return { startMs, endMs };
}

type Bucket = Record<string, number>;

export const getPlatformMetrics = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 60, memory: "512MiB" },
  metricsSchema,
  async ({ data, nowMs }) => {
    const db = getDb();
    const now = new Date(nowMs);
    const period =
      data.period ?? `${now.getUTCFullYear()}-${`${now.getUTCMonth() + 1}`.padStart(2, "0")}`;
    const { startMs, endMs } = periodRange(period);

    const [executions, payments, usage, workflows, agents, orgsActive, usersActive] =
      await Promise.all([
        db
          .collection(Collections.inferenceExecutions)
          .where("startedAtMs", ">=", startMs)
          .where("startedAtMs", "<", endMs)
          .limit(METRICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.paymentTransactions)
          .where("status", "==", "SETTLED")
          .where("settledAtMs", ">=", startMs)
          .where("settledAtMs", "<", endMs)
          .limit(METRICS_SCAN_LIMIT)
          .get(),
        db.collection(Collections.usageEvents).where("period", "==", period).limit(METRICS_SCAN_LIMIT).get(),
        db
          .collection(Collections.workflowRuns)
          .where("startedAtMs", ">=", startMs)
          .where("startedAtMs", "<", endMs)
          .limit(METRICS_SCAN_LIMIT)
          .get()
          .catch(() => null),
        db
          .collection(Collections.agentRuns)
          .where("startedAtMs", ">=", startMs)
          .where("startedAtMs", "<", endMs)
          .limit(METRICS_SCAN_LIMIT)
          .get()
          .catch(() => null),
        db.collection(Collections.organizations).where("status", "==", "active").count().get(),
        db.collection(Collections.users).where("status", "==", "active").count().get(),
      ]);

    // ---- inference ----
    const latencies: number[] = [];
    const errorCodes: Bucket = {};
    const byDay: Bucket = {};
    let tokens: number | null = null;
    let succeeded = 0;
    let failed = 0;
    for (const doc of executions.docs) {
      const latency = readNumber(doc.get("latencyMs"));
      if (latency !== undefined) latencies.push(latency);
      const status = readString(doc.get("status"));
      if (status === "succeeded") succeeded += 1;
      else if (status === "failed" || status === "TIMED_OUT" || status === "cancelled") {
        failed += 1;
        const code = readString(doc.get("errorCode")) ?? "UNKNOWN";
        errorCodes[code] = (errorCodes[code] ?? 0) + 1;
      }
      const billed = readNumber(doc.get("billedTokens"));
      if (billed !== undefined) tokens = (tokens ?? 0) + billed;
      const startedAt = readMillis(doc.get("startedAt"));
      if (startedAt !== undefined) {
        const bucket = bucketKey(startedAt, data.granularity);
        byDay[bucket] = (byDay[bucket] ?? 0) + 1;
      }
    }
    latencies.sort((left, right) => left - right);
    const inferenceRequests = executions.size === 0 ? null : succeeded + failed;
    const errorRate =
      inferenceRequests === null || inferenceRequests === 0 ? null : failed / inferenceRequests;

    // ---- revenue (minor units, by chain + currency) ----
    const revenue: Record<string, number> = {};
    let settledCount = 0;
    for (const doc of payments.docs) {
      const amount = readNumber(doc.get("amountMinor"));
      const currency = readString(doc.get("currency")) ?? "unknown";
      const chain = readString(doc.get("chain")) ?? "unknown";
      if (amount === undefined) continue;
      const key = `${chain}:${currency.toUpperCase()}`;
      revenue[key] = (revenue[key] ?? 0) + amount;
      settledCount += 1;
    }

    // ---- workflow / agent runs ----
    const runStats = (snap: typeof workflows): { completed: number | null; failed: number | null } => {
      if (snap === null || snap.size === 0) return { completed: null, failed: null };
      let completed = 0;
      let failedCount = 0;
      for (const doc of snap.docs) {
        const status = readString(doc.get("status"));
        if (status === "completed") completed += 1;
        else if (status === "failed" || status === "cancelled") failedCount += 1;
      }
      return { completed, failed: failedCount };
    };

    return {
      period,
      granularity: data.granularity,
      truncated:
        executions.size >= METRICS_SCAN_LIMIT ||
        payments.size >= METRICS_SCAN_LIMIT ||
        usage.size >= METRICS_SCAN_LIMIT,
      requests: {
        inference: inferenceRequests,
        usageEvents: usage.size === 0 ? null : usage.size,
        workflows: workflows === null || workflows.size === 0 ? null : workflows.size,
        agents: agents === null || agents.size === 0 ? null : agents.size,
      },
      tokens: { billed: tokens },
      reliability: {
        succeeded: executions.size === 0 ? null : succeeded,
        failed: executions.size === 0 ? null : failed,
        errorRate,
        errorCodes: Object.keys(errorCodes).length === 0 ? null : errorCodes,
      },
      latencyMs: {
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        samples: latencies.length === 0 ? null : latencies.length,
      },
      revenue: {
        settledTransactions: settledCount === 0 ? null : settledCount,
        byChainCurrency: Object.keys(revenue).length === 0 ? null : revenue,
      },
      runs: {
        workflows: runStats(workflows),
        agents: runStats(agents),
      },
      tenancy: {
        activeOrgs: orgsActive.data().count,
        activeUsers: usersActive.data().count,
      },
      inferenceSeries: Object.keys(byDay).length === 0 ? null : byDay,
    };
  },
);

function bucketKey(ms: number, granularity: "hour" | "day"): string {
  const date = new Date(ms);
  const day = date.toISOString().slice(0, 10);
  if (granularity === "day") return day;
  return `${day}T${`${date.getUTCHours()}`.padStart(2, "0")}`;
}
