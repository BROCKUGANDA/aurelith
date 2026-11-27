import { describe, expect, it } from "vitest";
import { percentile, summarizeSample } from "../statistics";

describe("evaluation statistics", () => {
  it("computes sample size, mean, median and nearest-rank percentiles without interpolation", () => {
    expect(summarizeSample([1, 2, 3, 4, 5])).toMatchObject({
      sampleSize: 5,
      mean: 3,
      median: 3,
      p95: 5,
      p99: 5,
    });
  });

  it("uses the conventional midpoint for an even median and nearest-rank upper percentiles", () => {
    expect(summarizeSample([1, 2, 3, 4])).toMatchObject({
      median: 2.5,
      p95: 4,
      p99: 4,
    });
  });

  it("does not invent a confidence interval for fewer than two observations", () => {
    expect(summarizeSample([0.5])).toMatchObject({ sampleSize: 1, meanConfidenceInterval: null });
    expect(summarizeSample([])).toMatchObject({
      sampleSize: 0,
      mean: null,
      meanConfidenceInterval: null,
    });
  });

  it("returns a deterministic 95% bootstrap interval for a mean when n >= 2", () => {
    const first = summarizeSample([0, 1, 0, 1], { confidence: 0.95, bootstrapResamples: 200 });
    expect(first.meanConfidenceInterval).toEqual([0, 1]);
    expect(summarizeSample([0, 1, 0, 1], { confidence: 0.95, bootstrapResamples: 200 })).toEqual(
      first,
    );
  });

  it("rejects non-finite values rather than silently dropping them from the denominator", () => {
    expect(() => summarizeSample([0, Number.NaN])).toThrow(
      "Evaluation samples must be finite numbers",
    );
    expect(() => percentile([1, Number.POSITIVE_INFINITY], 0.95)).toThrow(
      "Evaluation samples must be finite numbers",
    );
  });

  it("computes percentile using nearest rank for fractions", () => {
    expect(percentile([10, 20, 30], 0.95)).toBe(30);
    expect(percentile([10, 20, 30], 0.5)).toBe(20);
  });
});
