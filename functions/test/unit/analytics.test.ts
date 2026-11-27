/**
 * Analytics aggregation unit tests: maths, bucket boundaries, null-vs-zero,
 * truncation passthrough, no-PII and audit-row sanitization.
 */

import { describe, expect, it } from "vitest";
import {
  ANALYTICS_MAX_RANGE_MS,
  aggregateOrgAnalytics,
  bucketKey,
  bucketKeys,
  type DocumentRow,
  type InferenceRow,
  type PaymentRow,
  type QuotaMetricRow,
  type RunRow,
  type UsageRow,
} from "../../src/analytics/aggregate";
import {
  auditRowsToJsonl,
  quotaMetricKeys,
  sanitizeAuditRow,
} from "../../src/analytics/callables";

const FROM = Date.parse("2026-01-01T00:00:00.000Z");
const TO = Date.parse("2026-01-04T00:00:00.000Z");

function inference(overrides: Partial<InferenceRow> = {}): InferenceRow {
  return {
    status: "succeeded",
    mode: "cloud",
    provider: "firebase-ai-logic",
    latencyMs: 100,
    billedTokens: 10,
    errorCode: null,
    startedAtMs: FROM + 60 * 60 * 1000,
    ...overrides,
  };
}

function run(overrides: Partial<RunRow> = {}): RunRow {
  return {
    status: "completed",
    phase: "COMPLETED",
    startedAtMs: FROM + 60 * 60 * 1000,
    endedAtMs: FROM + 60 * 60 * 1000 + 1_000,
    ...overrides,
  };
}

function documentRow(overrides: Partial<DocumentRow> = {}): DocumentRow {
  return { kind: "image", status: "indexed", createdAtMs: FROM + 1_000, ...overrides };
}

function payment(overrides: Partial<PaymentRow> = {}): PaymentRow {
  return { chain: "evm", currency: "USD", amountMinor: 1_000, ...overrides };
}

function usage(overrides: Partial<UsageRow> = {}): UsageRow {
  return { metric: "inference.tokens", quantity: 100, occurredAtMs: FROM + 1_000, ...overrides };
}

function quota(overrides: Partial<QuotaMetricRow> = {}): QuotaMetricRow {
  return { metric: "inference.tokens", committed: 800, reserved: 100, limit: 1_000, ...overrides };
}

function emptyInput() {
  return {
    range: { fromMs: FROM, toMs: TO },
    granularity: "day" as const,
    billingPeriod: "2026-01",
    inference: [] as readonly InferenceRow[],
    agentRuns: [] as readonly RunRow[],
    workflowRuns: [] as readonly RunRow[],
    documents: [] as readonly DocumentRow[],
    payments: [] as readonly PaymentRow[],
    usage: [] as readonly UsageRow[],
    quotaMetrics: [] as readonly QuotaMetricRow[],
    truncated: false,
  };
}

describe("analytics aggregation", () => {
  it("computes inference totals, percentiles and distributions", () => {
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      inference: [
        inference({ latencyMs: 100, billedTokens: 10 }),
        inference({ latencyMs: 300, billedTokens: 20 }),
        inference({ status: "failed", latencyMs: 200, billedTokens: null, errorCode: "MODEL_UNAVAILABLE" }),
        inference({ status: "TIMED_OUT", latencyMs: null, billedTokens: null, errorCode: "AGENT_TIMEOUT" }),
        inference({ status: "RUNNING", mode: "local", provider: "local", latencyMs: null, billedTokens: null }),
      ],
    });

    expect(result.totals.inference).toEqual({
      requests: 5,
      succeeded: 2,
      failed: 2,
      running: 1,
      errorRate: 0.5,
      tokens: 30,
      latencyMs: { p50: 200, p95: 300, samples: 3 },
      errorCodes: { AGENT_TIMEOUT: 1, MODEL_UNAVAILABLE: 1 },
      byMode: { cloud: 4, local: 1 },
      byProvider: { "firebase-ai-logic": 4, local: 1 },
      byStatus: { RUNNING: 1, TIMED_OUT: 1, failed: 1, succeeded: 2 },
    });
    expect(result.series.buckets).toEqual(["2026-01-01", "2026-01-02", "2026-01-03"]);
    expect(result.series.inferenceRequests).toEqual([5, 0, 0]);
    expect(result.series.inferenceSucceeded).toEqual([2, 0, 0]);
    expect(result.series.inferenceFailed).toEqual([2, 0, 0]);
    expect(result.series.tokens).toEqual([30, null, null]);
  });

  it("computes run success rates and mean terminal durations", () => {
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      agentRuns: [
        run({ startedAtMs: FROM + 1_000, endedAtMs: FROM + 2_000 }),
        run({ startedAtMs: FROM + 1_000, endedAtMs: FROM + 4_000 }),
        run({ status: "failed", phase: "FAILED", startedAtMs: FROM + 1_000, endedAtMs: FROM + 1_500 }),
        run({ status: "running", phase: "EXECUTING", startedAtMs: FROM + 1_000, endedAtMs: null }),
      ],
      workflowRuns: [
        run({ status: "completed" }),
        run({ status: "timed_out", phase: "TIMED_OUT" }),
      ],
    });

    expect(result.totals.runs.agents).toEqual({
      total: 4,
      succeeded: 2,
      failed: 1,
      cancelled: 0,
      successRate: 2 / 3,
      meanDurationMs: 1_500,
      durationSamples: 3,
      byStatus: { completed: 2, failed: 1, running: 1 },
      byPhase: { COMPLETED: 2, EXECUTING: 1, FAILED: 1 },
    });
    expect(result.totals.runs.workflows.successRate).toBe(0.5);
    expect(result.totals.runs.workflows.failed).toBe(1);
    expect(result.series.agentRuns).toEqual([4, 0, 0]);
    expect(result.series.workflowRuns).toEqual([2, 0, 0]);
  });

  it("aggregates documents, payments (minor units) and usage by metric", () => {
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      documents: [
        documentRow(),
        documentRow({ kind: "video", status: "metadata_only" }),
        documentRow({ kind: null, status: "failed" }),
      ],
      payments: [
        payment({ amountMinor: 1_000 }),
        payment({ amountMinor: 500 }),
        payment({ chain: "solana", currency: "usdc", amountMinor: 2_500 }),
        payment({ amountMinor: null }),
      ],
      usage: [
        usage({ quantity: 100 }),
        usage({ metric: "documents.uploaded", quantity: 2 }),
      ],
    });

    expect(result.totals.documents).toEqual({
      total: 3,
      byKind: { image: 1, unspecified: 1, video: 1 },
      byStatus: { failed: 1, indexed: 1, metadata_only: 1 },
    });
    expect(result.totals.payments).toEqual({
      settledCount: 4,
      byChainCurrency: {
        "evm:USD": { count: 2, amountMinor: 1_500 },
        "solana:USDC": { count: 1, amountMinor: 2_500 },
      },
    });
    expect(result.totals.usage).toEqual({
      total: 102,
      byMetric: { "documents.uploaded": 2, "inference.tokens": 100 },
    });
    expect(result.series.usageQuantity).toEqual([102, 0, 0]);
  });

  it("reports quota utilisation in integer basis points", () => {
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      quotaMetrics: [
        quota(),
        quota({ metric: "local.inference.tokens", committed: 0, reserved: 0, limit: null }),
        quota({ metric: "documents.uploaded", committed: 5, reserved: 0, limit: 0 }),
      ],
    });
    expect(result.quota).toEqual({
      period: "2026-01",
      metrics: [
        { metric: "documents.uploaded", committed: 5, reserved: 0, limit: 0, utilisationBps: null },
        { metric: "inference.tokens", committed: 800, reserved: 100, limit: 1_000, utilisationBps: 9_000 },
        { metric: "local.inference.tokens", committed: 0, reserved: 0, limit: null, utilisationBps: null },
      ],
    });
  });

  it("returns null (not 0) for aggregate metrics with no data", () => {
    const result = aggregateOrgAnalytics(emptyInput());
    expect(result.totals.inference).toEqual({
      requests: null,
      succeeded: null,
      failed: null,
      running: null,
      errorRate: null,
      tokens: null,
      latencyMs: { p50: null, p95: null, samples: null },
      errorCodes: null,
      byMode: null,
      byProvider: null,
      byStatus: null,
    });
    expect(result.totals.runs.agents.total).toBeNull();
    expect(result.totals.runs.workflows.successRate).toBeNull();
    expect(result.totals.documents).toEqual({ total: null, byKind: null, byStatus: null });
    expect(result.totals.payments).toEqual({ settledCount: null, byChainCurrency: null });
    expect(result.totals.usage).toEqual({ total: null, byMetric: null });
    expect(result.quota.metrics).toEqual([]);
    // Empty buckets are measured zero, not unknown.
    expect(result.series.buckets).toEqual(["2026-01-01", "2026-01-02", "2026-01-03"]);
    expect(result.series.inferenceRequests).toEqual([0, 0, 0]);
    expect(result.series.tokens).toEqual([null, null, null]);
    expect(result.truncated).toBe(false);
  });

  it("aligns day buckets to UTC boundaries", () => {
    const range = {
      fromMs: Date.parse("2026-01-01T23:00:00.000Z"),
      toMs: Date.parse("2026-01-03T01:00:00.000Z"),
    };
    const at = (iso: string): number => Date.parse(iso);
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      range,
      inference: [
        inference({ startedAtMs: at("2026-01-01T23:30:00.000Z") }),
        inference({ startedAtMs: at("2026-01-02T00:30:00.000Z") }),
        inference({ startedAtMs: at("2026-01-03T00:30:00.000Z") }),
      ],
    });
    expect(result.series.buckets).toEqual(["2026-01-01", "2026-01-02", "2026-01-03"]);
    expect(result.series.inferenceRequests).toEqual([1, 1, 1]);
    expect(result.period).toEqual({ ...range, granularity: "day" });
  });

  it("buckets weeks by their UTC Monday", () => {
    const range = {
      fromMs: Date.parse("2026-01-05T00:00:00.000Z"),
      toMs: Date.parse("2026-01-12T00:00:00.000Z"),
    };
    expect(bucketKey(Date.parse("2026-01-07T12:00:00.000Z"), "week")).toBe("2026-01-05");
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      range,
      granularity: "week",
      inference: [inference({ startedAtMs: Date.parse("2026-01-07T12:00:00.000Z") })],
    });
    expect(result.series.buckets).toEqual(["2026-01-05"]);
    expect(result.series.inferenceRequests).toEqual([1]);
  });

  it("covers a full 90-day range without exceeding the bucket cap", () => {
    const fromMs = Date.parse("2026-01-01T00:00:00.000Z");
    const keys = bucketKeys({ fromMs, toMs: fromMs + ANALYTICS_MAX_RANGE_MS }, "day");
    expect(keys.length).toBe(90);
    expect(keys[0]).toBe("2026-01-01");
    expect(keys[89]).toBe("2026-03-31");
  });

  it("passes the scan truncation flag through", () => {
    const result = aggregateOrgAnalytics({ ...emptyInput(), truncated: true });
    expect(result.truncated).toBe(true);
  });

  it("never emits PII or document text", () => {
    const result = aggregateOrgAnalytics({
      ...emptyInput(),
      inference: [inference()],
      agentRuns: [run()],
      documents: [documentRow()],
      payments: [payment()],
      usage: [usage()],
      quotaMetrics: [quota()],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("@");
    for (const forbidden of ['"text"', '"prompt"', '"email"', '"title"', '"storagePath"', '"uid"']) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

describe("audit export rows", () => {
  const auditDoc = {
    seq: 5,
    action: "organization.member.invited",
    targetPath: "organizations/org-a/invitations/inv-1",
    targetId: "inv-1",
    actorUid: "user-1",
    actorType: "user",
    occurredAtIso: "2026-01-01T00:00:00.000Z",
    correlationId: "corr-1",
    metadata: { email: "person@example.com", count: 2, ok: true, nested: { leak: "x" } },
    ip: "203.0.113.9",
    hash: "a".repeat(64),
    prevHash: "b".repeat(64),
    actorRoleIds: ["org.owner"],
  };

  it("allow-lists fields and redacts metadata strings", () => {
    const row = sanitizeAuditRow(auditDoc);
    expect(Object.keys(row)).toEqual([
      "seq",
      "action",
      "targetPath",
      "targetId",
      "actorUid",
      "actorType",
      "occurredAtIso",
      "correlationId",
      "metadata",
    ]);
    expect(row.metadata).toEqual({
      count: 2,
      email: "[redacted-email]",
      ok: true,
    });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain("203.0.113.9");
    expect(serialized).not.toContain('"hash"');
    expect(serialized).not.toContain("person@example.com");
  });

  it("serialises one JSON object per line with a trailing newline", () => {
    const lines = auditRowsToJsonl([sanitizeAuditRow(auditDoc), sanitizeAuditRow(auditDoc)]);
    expect(lines.endsWith("\n")).toBe(true);
    expect(lines.trimEnd().split("\n")).toHaveLength(2);
    expect(auditRowsToJsonl([])).toBe("");
  });

  it("unions committed and reserved metric keys", () => {
    expect(
      quotaMetricKeys(
        {
          "2026-01": {
            __total: 5,
            "inference.tokens": 3,
            "reserved.inference.tokens": 1,
            "documents.uploaded": 2,
          },
        },
        "2026-01",
      ),
    ).toEqual(["documents.uploaded", "inference.tokens"]);
    expect(quotaMetricKeys(undefined, "2026-01")).toEqual([]);
    expect(quotaMetricKeys({ "2026-01": {} }, "2026-01")).toEqual([]);
  });
});
