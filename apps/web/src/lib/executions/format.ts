import {
  EMPTY_EXECUTION_FILTERS,
  EXECUTION_MODES,
  EXECUTION_PROVIDERS,
  EXECUTION_STATUSES,
  isExecutionMode,
  isExecutionProvider,
  isExecutionRange,
  isExecutionStatus,
  type ExecutionFilters,
  type ExecutionMode,
  type ExecutionProvider,
  type ExecutionRange,
  type ExecutionStatus,
  type InferenceExecution,
} from "./schema";

/**
 * URL ⇄ filter projection and the human formatting for execution rows.
 *
 * Mode, provider and status are applied in the browser because this deployment
 * has no composite index for `orgId + status + startedAtMs`; the date range is
 * the only server-side predicate besides the tenant. The list states that.
 */
export interface ExecutionQuery {
  readonly range: ExecutionRange;
  readonly filters: ExecutionFilters;
}

export const DEFAULT_EXECUTION_QUERY: ExecutionQuery = {
  range: "30d",
  filters: EMPTY_EXECUTION_FILTERS,
};

/** Unknown values are dropped, never coerced into a different filter. */
export function parseExecutionQuery(params: URLSearchParams): ExecutionQuery {
  const rangeParam = params.get("range");
  const range: ExecutionRange = rangeParam !== null && isExecutionRange(rangeParam) ? rangeParam : "30d";
  const mode = params.get("mode");
  const provider = params.get("provider");
  const status = params.get("status");
  return {
    range,
    filters: {
      mode: mode !== null && isExecutionMode(mode) ? mode : null,
      provider: provider !== null && isExecutionProvider(provider) ? provider : null,
      status: status !== null && isExecutionStatus(status) ? status : null,
    },
  };
}

/** Stable order so two equivalent queries share one cache key. */
export function serialiseExecutionQuery(query: ExecutionQuery): string {
  const params = new URLSearchParams();
  if (query.range !== "30d") params.set("range", query.range);
  if (query.filters.mode !== null) params.set("mode", query.filters.mode);
  if (query.filters.provider !== null) params.set("provider", query.filters.provider);
  if (query.filters.status !== null) params.set("status", query.filters.status);
  const serialised = params.toString();
  return serialised.length === 0 ? "" : `?${serialised}`;
}

export function matchesExecutionFilters(
  execution: Pick<InferenceExecution, "mode" | "provider" | "status">,
  filters: ExecutionFilters,
): boolean {
  if (filters.mode !== null && execution.mode !== filters.mode) return false;
  if (filters.provider !== null && execution.provider !== filters.provider) return false;
  if (filters.status !== null && execution.status !== filters.status) return false;
  return true;
}

export function filterExecutions(
  executions: readonly InferenceExecution[],
  filters: ExecutionFilters,
): readonly InferenceExecution[] {
  return executions.filter((execution) => matchesExecutionFilters(execution, filters));
}

export const NOT_REPORTED = "not reported";

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return NOT_REPORTED;
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return NOT_REPORTED;
  if (ms < 1_000) return `${ms} ms`;
  return `${(ms / 1_000).toFixed(2)} s`;
}

export function formatTimestamp(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return NOT_REPORTED;
  return new Date(ms).toISOString().replace("T", " ").replace(".000Z", "Z");
}

export interface TokenBreakdown {
  readonly input: string;
  readonly output: string;
  readonly total: string;
  readonly billed: string;
  readonly observed: boolean;
}

export function tokenBreakdown(execution: InferenceExecution): TokenBreakdown {
  const usage = execution.tokenUsage;
  return {
    input: formatTokens(usage?.input),
    output: formatTokens(usage?.output),
    total: formatTokens(execution.totalTokens),
    billed: formatTokens(execution.billedTokens),
    observed: usage !== null || execution.totalTokens !== null,
  };
}

export interface ReservationExplanation {
  readonly headline: string;
  readonly detail: string;
}

/** Plain-language reservation state; never implies a hold is still active when it is not. */
export function reservationExplanation(execution: InferenceExecution): ReservationExplanation {
  const period = execution.reservationPeriod ?? execution.period ?? "unknown period";
  const metric = execution.reservationMetric ?? execution.usageMetric ?? "unknown metric";

  if (execution.status === "RUNNING") {
    return {
      headline: `${formatTokens(execution.reservedTokens)} tokens held for ${period}`,
      detail: `A hold against ${metric} is active while the execution runs. It is committed or released by completeInferenceExecution.`,
    };
  }

  const reserved = formatTokens(execution.estimatedTokens);
  const released = formatTokens(execution.releasedReservedTokens);
  const committed = formatTokens(execution.billedTokens);
  const over = execution.overReserved === 1;
  return {
    headline: over ? "Actual usage exceeded the hold" : "Hold settled",
    detail: `Estimated ${reserved} tokens, released ${released} back to ${period}, committed ${committed} to ${metric}.${
      over
        ? " overReserved = 1 records that the estimate was too low; the difference is still committed, so the meter never loses usage. It is an alerting signal, not a failure."
        : ""
    }`,
  };
}

/** Option lists for the filter controls, sourced from the real enums. */
export const MODE_OPTIONS: readonly { value: ExecutionMode; label: string }[] = EXECUTION_MODES.map((mode) => ({
  value: mode,
  label: mode,
}));

export const PROVIDER_OPTIONS: readonly { value: ExecutionProvider; label: string }[] =
  EXECUTION_PROVIDERS.map((provider) => ({ value: provider, label: provider }));

export const STATUS_OPTIONS: readonly { value: ExecutionStatus; label: string }[] =
  EXECUTION_STATUSES.map((status) => ({ value: status, label: status }));
