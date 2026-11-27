import { describe, expect, it } from "vitest";
import {
  MAX_QUANTITY_PER_EVENT,
  METRICS,
  assertClientMayReport,
  assertQuantityWithinEventLimit,
  capExceededError,
  checkPeriodCap,
  findMetric,
  isClientWritable,
  requireMetric,
} from "../../src/lib/metrics";

describe("metric registry invariants", () => {
  it("has unique, well-formed keys", () => {
    const keys = [...METRICS.keys()];
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key).toMatch(/^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/);
    }
  });

  it("classifies every metric as server or client, never both", () => {
    for (const metric of METRICS.values()) {
      expect(["server", "client"]).toContain(metric.authoritative);
      expect(metric.description.length).toBeGreaterThan(0);
    }
  });

  it("requires a positive cap on every client metric", () => {
    for (const metric of METRICS.values()) {
      if (metric.authoritative === "client") {
        expect(metric.capPerPeriod).toBeGreaterThan(0);
      } else {
        // A cap on a server-authoritative metric would be a silent data cap.
        expect(metric.capPerPeriod).toBeUndefined();
      }
    }
  });

  it("marks cloud/agent/workflow/storage usage server-authoritative", () => {
    for (const key of [
      "inference.tokens",
      "agent.runs",
      "agent.steps",
      "workflow.runs",
      "storage.bytes",
    ]) {
      expect(findMetric(key)?.authoritative).toBe("server");
    }
    for (const key of ["local.inference.tokens", "documents.uploaded", "sync.operations"]) {
      expect(findMetric(key)?.authoritative).toBe("client");
    }
  });
});

describe("client write gate", () => {
  it("rejects unknown metrics instead of creating them", () => {
    expect(() => requireMetric("made.up.metric")).toThrow(
      expect.objectContaining({ code: "DOCUMENT_INVALID" }),
    );
  });

  it("refuses client writes for server-authoritative metrics, regardless of role", () => {
    // The gate is intentionally role-free: an org owner cannot report cloud
    // tokens either, because the browser never observes them.
    expect(() => assertClientMayReport(requireMetric("inference.tokens"))).toThrow(
      expect.objectContaining({
        code: "AUTH_DENIED",
        details: expect.objectContaining({ reason: "server_authoritative_metric" }),
      }),
    );
    expect(() => assertClientMayReport(requireMetric("agent.runs"))).toThrow(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
  });

  it("accepts client-authoritative metrics", () => {
    for (const key of ["local.inference.tokens", "documents.uploaded", "sync.operations"]) {
      expect(isClientWritable(requireMetric(key))).toBe(true);
      expect(() => assertClientMayReport(requireMetric(key))).not.toThrow();
    }
  });
});

describe("period caps", () => {
  const local = requireMetric("local.inference.tokens");

  it("allows usage up to and including the cap", () => {
    expect(checkPeriodCap(local, 0, 100).withinCap).toBe(true);
    expect(checkPeriodCap(local, 4_999_900, 100).withinCap).toBe(true);
  });

  it("rejects usage that would exceed the cap", () => {
    const verdict = checkPeriodCap(local, 4_999_901, 100);
    expect(verdict.withinCap).toBe(false);
    if (!verdict.withinCap) {
      expect(verdict.cap).toBe(5_000_000);
      expect(verdict.recorded).toBe(4_999_901);
      expect(verdict.requested).toBe(100);
    }
  });

  it("treats an already-exhausted period as blocking any new usage", () => {
    expect(checkPeriodCap(local, 5_000_000, 1).withinCap).toBe(false);
  });

  it("reports quota-shaped codes for inference and entitlement codes otherwise", () => {
    const inferenceVerdict = checkPeriodCap(local, 5_000_000, 1);
    expect(inferenceVerdict.withinCap).toBe(false);
    if (!inferenceVerdict.withinCap) {
      expect(capExceededError(local, inferenceVerdict).code).toBe("INFERENCE_QUOTA_EXCEEDED");
    }

    const docs = requireMetric("documents.uploaded");
    const docsVerdict = checkPeriodCap(docs, 1_000, 1);
    expect(docsVerdict.withinCap).toBe(false);
    if (!docsVerdict.withinCap) {
      const error = capExceededError(docs, docsVerdict);
      expect(error.code).toBe("ENTITLEMENT_DENIED");
      expect(error.details.reason).toBe("metric_cap_exceeded");
    }
  });
});

describe("per-event limits", () => {
  it("accepts sane quantities", () => {
    expect(() => assertQuantityWithinEventLimit(0)).not.toThrow();
    expect(() => assertQuantityWithinEventLimit(MAX_QUANTITY_PER_EVENT)).not.toThrow();
  });

  it("rejects negative, fractional and oversized quantities", () => {
    for (const bad of [-1, 1.5, Number.NaN, MAX_QUANTITY_PER_EVENT + 1]) {
      expect(() => assertQuantityWithinEventLimit(bad)).toThrow(
        expect.objectContaining({ code: "DOCUMENT_INVALID" }),
      );
    }
  });
});
