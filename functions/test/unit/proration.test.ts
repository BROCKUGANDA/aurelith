import { describe, expect, it } from "vitest";
import { computeProration } from "../../src/billing/proration";

const DAY = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;
const END = START + 30 * DAY;

describe("integer proration", () => {
  it("charges the full delta at the start of the period", () => {
    const result = computeProration({
      fromPriceMinor: 2_900,
      toPriceMinor: 9_900,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: START,
    });
    expect(result.prorationMinor).toBe(7_000);
    expect(result.deltaMinor).toBe(7_000);
    expect(result.remainingBasisPoints).toBe(10_000);
  });

  it("charges half at the midpoint", () => {
    const result = computeProration({
      fromPriceMinor: 2_900,
      toPriceMinor: 9_900,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: START + 15 * DAY,
    });
    expect(result.prorationMinor).toBe(3_500);
    expect(result.remainingBasisPoints).toBe(5_000);
  });

  it("charges nothing when no time remains", () => {
    const result = computeProration({
      fromPriceMinor: 2_900,
      toPriceMinor: 9_900,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: END,
    });
    expect(result.prorationMinor).toBe(0);
    expect(result.remainingMs).toBe(0);
  });

  it("returns a credit (negative) for a downgrade", () => {
    const result = computeProration({
      fromPriceMinor: 9_900,
      toPriceMinor: 2_900,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: START + 15 * DAY,
    });
    expect(result.prorationMinor).toBe(-3_500);
    expect(result.deltaMinor).toBe(-7_000);
  });

  it("never produces fractional minor units", () => {
    // 2 of 3 ms remaining on a 1000-cent delta = 666.67 → 667 (half-up).
    const result = computeProration({
      fromPriceMinor: 0,
      toPriceMinor: 1_000,
      periodStartMs: START,
      periodEndMs: START + 3,
      nowMs: START + 1,
    });
    expect(Number.isInteger(result.prorationMinor)).toBe(true);
    expect(result.prorationMinor).toBe(667);
  });

  it("rounds half up deterministically", () => {
    // 1 of 2 units → exactly 0.5 → half-up = 1.
    const half = computeProration({
      fromPriceMinor: 0,
      toPriceMinor: 1,
      periodStartMs: START,
      periodEndMs: START + 2,
      nowMs: START,
    });
    expect(half.prorationMinor).toBe(1);
  });

  it("is exact for large amounts (no float drift)", () => {
    const result = computeProration({
      fromPriceMinor: 0,
      toPriceMinor: 2_000_000_000,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: START + 15 * DAY,
    });
    expect(result.prorationMinor).toBe(1_000_000_000);
  });

  it("clamps `now` outside the period", () => {
    const before = computeProration({
      fromPriceMinor: 0,
      toPriceMinor: 1_000,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: START - 10 * DAY,
    });
    expect(before.remainingMs).toBe(30 * DAY);
    expect(before.prorationMinor).toBe(1_000);

    const after = computeProration({
      fromPriceMinor: 0,
      toPriceMinor: 1_000,
      periodStartMs: START,
      periodEndMs: END,
      nowMs: END + 10 * DAY,
    });
    expect(after.remainingMs).toBe(0);
    expect(after.prorationMinor).toBe(0);
  });

  it("rejects non-integer prices and invalid periods", () => {
    expect(() =>
      computeProration({
        fromPriceMinor: 29.5,
        toPriceMinor: 99,
        periodStartMs: START,
        periodEndMs: END,
        nowMs: START,
      }),
    ).toThrow(expect.objectContaining({ code: "DOCUMENT_INVALID" }));
    expect(() =>
      computeProration({
        fromPriceMinor: 1,
        toPriceMinor: 2,
        periodStartMs: END,
        periodEndMs: START,
        nowMs: START,
      }),
    ).toThrow(expect.objectContaining({ code: "DOCUMENT_INVALID" }));
  });

  it("rejects results beyond the safe integer range", () => {
    expect(() =>
      computeProration({
        fromPriceMinor: 0,
        toPriceMinor: Number.MAX_SAFE_INTEGER,
        periodStartMs: START,
        periodEndMs: END,
        nowMs: START,
      }),
    ).not.toThrow();
    expect(() =>
      computeProration({
        fromPriceMinor: -Number.MAX_SAFE_INTEGER,
        toPriceMinor: Number.MAX_SAFE_INTEGER,
        periodStartMs: START,
        periodEndMs: END,
        nowMs: START,
      }),
    ).toThrow(expect.objectContaining({ code: "DOCUMENT_INVALID" }));
  });
});
