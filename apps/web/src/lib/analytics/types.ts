/** Wire contract of functions/src/analytics/aggregate.ts (aggregate fields included). */
export interface OrgAnalytics {
  readonly period: { readonly fromMs: number; readonly toMs: number; readonly granularity: "day" | "week" };
  readonly series: {
    readonly buckets: readonly string[];
    readonly inferenceRequests: readonly number[];
    readonly inferenceSucceeded: readonly number[];
    readonly inferenceFailed: readonly number[];
    readonly tokens: readonly (number | null)[];
    readonly agentRuns: readonly number[];
    readonly workflowRuns: readonly number[];
    readonly usageQuantity: readonly number[];
  };
  readonly totals: {
    readonly inference: {
      readonly requests: number | null; readonly succeeded: number | null; readonly failed: number | null;
      readonly running: number | null; readonly errorRate: number | null; readonly tokens: number | null;
      readonly latencyMs: { readonly p50: number | null; readonly p95: number | null; readonly samples: number | null };
      readonly byMode: Readonly<Record<string, number>> | null;
      readonly byProvider: Readonly<Record<string, number>> | null;
    };
    readonly runs: {
      readonly agents: RunTotals; readonly workflows: RunTotals;
    };
    readonly documents: { readonly total: number | null };
    readonly payments: { readonly settledCount: number | null };
    readonly usage: { readonly total: number | null; readonly byMetric: Readonly<Record<string, number>> | null };
  };
  readonly quota: {
    readonly period: string;
    readonly metrics: readonly { metric: string; committed: number; reserved: number; limit: number | null; utilisationBps: number | null }[];
  };
  readonly truncated: boolean;
}

export interface RunTotals {
  readonly total: number | null; readonly succeeded: number | null; readonly failed: number | null;
  readonly cancelled: number | null; readonly successRate: number | null;
  readonly meanDurationMs: number | null; readonly durationSamples: number | null;
  readonly byStatus: Readonly<Record<string, number>> | null;
  readonly byPhase: Readonly<Record<string, number>> | null;
}
