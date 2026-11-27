import { describe, expect, it } from "vitest";
import {
  currentPeriod,
  readPeriodTotal,
  usageEventId,
} from "../../src/lib/usage-ledger";

describe("billing period", () => {
  it("is derived in UTC with zero padding", () => {
    expect(currentPeriod(Date.UTC(2026, 0, 1))).toBe("2026-01");
    expect(currentPeriod(Date.UTC(2026, 11, 31, 23, 59))).toBe("2026-12");
    expect(currentPeriod(Date.UTC(2026, 6, 15))).toBe("2026-07");
  });

  it("does not roll over by local timezone", () => {
    // 2026-03-01T00:30Z is still March regardless of the host's zone.
    expect(currentPeriod(Date.UTC(2026, 2, 1, 0, 30))).toBe("2026-03");
  });
});

describe("usage idempotency keys", () => {
  it("is deterministic for the same scope and key", () => {
    expect(usageEventId("org-a", "req-12345678")).toBe(usageEventId("org-a", "req-12345678"));
  });

  it("separates scopes and keys", () => {
    const base = usageEventId("org-a", "req-12345678");
    expect(usageEventId("org-b", "req-12345678")).not.toBe(base);
    expect(usageEventId("org-a", "req-12345679")).not.toBe(base);
  });

  it("produces a Firestore-safe id", () => {
    const id = usageEventId("org/a", "key with spaces/and/slashes");
    expect(id).toMatch(/^use_[0-9a-f]{30}$/);
    expect(id).not.toContain("/");
  });
});

describe("period totals", () => {
  it("reads flat dotted metric keys (the shape the ledger writes)", () => {
    const counters = { "2026-11": { "inference.tokens": 250, __total: 250 } };
    expect(readPeriodTotal(counters, "2026-11", "inference.tokens")).toBe(250);
    expect(readPeriodTotal(counters, "2026-11", "__total")).toBe(250);
  });

  it("treats missing periods, metrics and malformed shapes as zero", () => {
    expect(readPeriodTotal(undefined, "2026-11", "inference.tokens")).toBe(0);
    expect(readPeriodTotal({}, "2026-11", "inference.tokens")).toBe(0);
    expect(readPeriodTotal({ "2026-11": {} }, "2026-11", "inference.tokens")).toBe(0);
    expect(readPeriodTotal({ "2026-11": "nonsense" }, "2026-11", "inference.tokens")).toBe(0);
    expect(readPeriodTotal({ "2026-11": { "inference.tokens": "12" } }, "2026-11", "inference.tokens")).toBe(0);
  });

  it("does not confuse similarly named metrics", () => {
    const counters = { "2026-11": { "local.inference.tokens": 10, "inference.tokens": 99 } };
    expect(readPeriodTotal(counters, "2026-11", "inference.tokens")).toBe(99);
    expect(readPeriodTotal(counters, "2026-11", "local.inference.tokens")).toBe(10);
  });
});
