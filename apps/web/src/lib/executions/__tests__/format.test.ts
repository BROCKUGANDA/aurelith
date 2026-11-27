import { describe, expect, it } from "vitest";
import {
  EMPTY_EXECUTION_FILTERS,
  rangeToBounds,
  type InferenceExecution,
} from "@/lib/executions/schema";
import {
  formatLatency,
  formatTimestamp,
  formatTokens,
  matchesExecutionFilters,
  parseExecutionQuery,
  reservationExplanation,
  serialiseExecutionQuery,
  tokenBreakdown,
} from "@/lib/executions/format";

const NOW = 1_765_000_000_000;

function execution(overrides: Partial<InferenceExecution> = {}): InferenceExecution {
  return {
    executionId: "x_1",
    uid: "u_1",
    orgId: "o_1",
    mode: "cloud",
    provider: "firebase-ai-logic",
    modelId: "gemini-2.5-flash",
    projectId: null,
    conversationId: null,
    status: "succeeded",
    estimatedTokens: 8000,
    reservedTokens: 0,
    reservationPeriod: "2026-11",
    reservationMetric: "inference.tokens",
    entitlementKey: "intelligence.cloud",
    period: "2026-11",
    startedAtMs: NOW - 1000,
    completedAtMs: NOW,
    tokenUsage: { input: 100, output: 50 },
    totalTokens: 150,
    billedTokens: 150,
    releasedReservedTokens: 7850,
    overReserved: 0,
    latencyMs: 1840,
    errorCode: null,
    usageEventId: "ue_1",
    usageMetric: "inference.tokens",
    correlationId: "tr_1",
    ...overrides,
  };
}

describe("execution query parsing and serialisation", () => {
  it("defaults to 30 days with no attribute filters", () => {
    const parsed = parseExecutionQuery(new URLSearchParams());
    expect(parsed.range).toBe("30d");
    expect(parsed.filters).toEqual(EMPTY_EXECUTION_FILTERS);
  });

  it("drops unknown filter values instead of coercing them", () => {
    const parsed = parseExecutionQuery(
      new URLSearchParams("mode=telepathy&provider=oracle&status=MAYBE&range=forever"),
    );
    expect(parsed.range).toBe("30d");
    expect(parsed.filters.mode).toBeNull();
    expect(parsed.filters.provider).toBeNull();
    expect(parsed.filters.status).toBeNull();
  });

  it("keeps valid filters and range", () => {
    const parsed = parseExecutionQuery(
      new URLSearchParams("mode=hybrid&provider=local&status=TIMED_OUT&range=7d"),
    );
    expect(parsed.range).toBe("7d");
    expect(parsed.filters.mode).toBe("hybrid");
    expect(parsed.filters.provider).toBe("local");
    expect(parsed.filters.status).toBe("TIMED_OUT");
  });

  it("omits defaults when serialising and round-trips the rest", () => {
    expect(serialiseExecutionQuery({ range: "30d", filters: EMPTY_EXECUTION_FILTERS })).toBe("");
    const query = {
      range: "24h" as const,
      filters: { mode: "local" as const, provider: null, status: "failed" as const },
    };
    expect(serialiseExecutionQuery(query)).toBe("?range=24h&mode=local&status=failed");
    const reparsed = parseExecutionQuery(new URLSearchParams(serialiseExecutionQuery(query)));
    expect(reparsed.range).toBe("24h");
    expect(reparsed.filters.mode).toBe("local");
    expect(reparsed.filters.status).toBe("failed");
  });

  it("maps ranges to bounds", () => {
    expect(rangeToBounds("all", NOW)).toEqual({ fromMs: null, toMs: null });
    expect(rangeToBounds("24h", NOW).fromMs).toBe(NOW - 24 * 60 * 60 * 1000);
  });
});

describe("execution filters", () => {
  it("matches only the selected attributes", () => {
    const row = execution({ mode: "local", provider: "local", status: "failed" });
    expect(matchesExecutionFilters(row, { ...EMPTY_EXECUTION_FILTERS, mode: "local" })).toBe(true);
    expect(matchesExecutionFilters(row, { ...EMPTY_EXECUTION_FILTERS, mode: "cloud" })).toBe(false);
    expect(matchesExecutionFilters(row, { ...EMPTY_EXECUTION_FILTERS, provider: "firebase-ai-logic" })).toBe(false);
    expect(matchesExecutionFilters(row, { ...EMPTY_EXECUTION_FILTERS, status: "failed" })).toBe(true);
  });
});

describe("execution formatting", () => {
  it("renders a missing token figure as not reported, never as zero", () => {
    expect(formatTokens(null)).toBe("not reported");
    expect(formatTokens(undefined)).toBe("not reported");
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(1_048_576)).toBe("1,048,576");
  });

  it("renders a missing latency as not reported", () => {
    expect(formatLatency(null)).toBe("not reported");
    expect(formatLatency(850)).toBe("850 ms");
    expect(formatLatency(1840)).toBe("1.84 s");
  });

  it("renders a missing timestamp as not reported", () => {
    expect(formatTimestamp(null)).toBe("not reported");
    expect(formatTimestamp(NOW)).toBe("2025-12-06 05:46:40Z");
  });

  it("reports an execution with no token usage as unobserved", () => {
    const breakdown = tokenBreakdown(execution({ tokenUsage: null, totalTokens: null, billedTokens: null }));
    expect(breakdown).toEqual({
      input: "not reported",
      output: "not reported",
      total: "not reported",
      billed: "not reported",
      observed: false,
    });
  });

  it("reports observed usage when the provider supplied it", () => {
    const breakdown = tokenBreakdown(execution());
    expect(breakdown.input).toBe("100");
    expect(breakdown.output).toBe("50");
    expect(breakdown.observed).toBe(true);
  });

  it("describes an active hold for a running execution", () => {
    const explanation = reservationExplanation(execution({ status: "RUNNING", reservedTokens: 8000 }));
    expect(explanation.headline).toContain("held");
    expect(explanation.detail).toContain("active");
  });

  it("describes the settled hold with released and committed units", () => {
    const explanation = reservationExplanation(execution());
    expect(explanation.headline).toBe("Hold settled");
    expect(explanation.detail).toContain("released 7,850");
    expect(explanation.detail).toContain("committed 150");
    expect(explanation.detail).not.toContain("overReserved = 1");
  });

  it("flags an over-reserved execution as an alert, not a failure", () => {
    const explanation = reservationExplanation(execution({ overReserved: 1 }));
    expect(explanation.headline).toBe("Actual usage exceeded the hold");
    expect(explanation.detail).toContain("not a failure");
  });
});
