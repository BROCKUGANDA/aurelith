import { describe, expect, it } from "vitest";
import { defaultAnalyticsRange, analyticsMetricRows, formatPercent } from "../repository";

describe("organization analytics projection", () => {
  it("builds a bounded UTC range ending exclusively", () => {
    expect(defaultAnalyticsRange(Date.parse("2026-03-15T12:00:00Z"), 30)).toEqual({
      fromMs: Date.parse("2026-02-13T12:00:00Z"),
      toMs: Date.parse("2026-03-15T12:00:00Z"),
    });
  });

  it("keeps no-data values null and distinguishes measured zero", () => {
    expect(analyticsMetricRows([
      { label: "requests", value: null },
      { label: "failed", value: 0 },
    ])).toEqual([{ label: "requests", value: null, display: "no data" }, { label: "failed", value: 0, display: "0" }]);
    expect(formatPercent(0.125)).toBe("12.5%");
    expect(formatPercent(null)).toBe("no data");
  });
});
