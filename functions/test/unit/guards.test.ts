/** Rate-limit buckets, tier table, abuse thresholds, no-auto-ban invariant. */
import { describe, expect, it } from "vitest";
import {
  ORG_MULTIPLIER,
  RATE_TIERS,
  bucketSpecFor,
  orgBucketKey,
  refillBucket,
  userBucketKey,
} from "../../src/guards/rate-limit";
import {
  AUTH_FAILURES_PER_HOUR,
  FAILED_PAYMENTS_PER_DAY,
  RATE_LIMIT_REJECTIONS_PER_HOUR,
  abuseDecision,
} from "../../src/guards/abuse";

describe("rate-limit tiers", () => {
  it("pins the documented numbers and the 10× org multiplier", () => {
    expect(RATE_TIERS["callable.read"]).toEqual({ perMinute: 60 });
    expect(RATE_TIERS["callable.write"]).toEqual({ perMinute: 20 });
    expect(RATE_TIERS["inference.begin"]).toEqual({ perMinute: 30, perHour: 300 });
    expect(RATE_TIERS.search).toEqual({ perMinute: 30 });
    expect(RATE_TIERS["workflow.start"]).toEqual({ perMinute: 10 });
    expect(RATE_TIERS["payment.intent"]).toEqual({ perMinute: 5 });
    expect(RATE_TIERS["integration.connect"]).toEqual({ perHour: 5 });
    expect(RATE_TIERS["upload.sign"]).toEqual({ perMinute: 20 });
    expect(ORG_MULTIPLIER).toBe(10);
    expect(bucketSpecFor("payment.intent", true).capacity).toBe(50);
    expect(bucketSpecFor("integration.connect", false).capacity).toBe(5);
    expect(bucketSpecFor("integration.connect", true).capacity).toBe(50);
  });

  it("refills linearly, caps at capacity, and never goes negative", () => {
    const bucket = { windowStartMs: 0, tokens: 0, capacity: 10, refillPerMs: 10 / 60_000 };
    expect(refillBucket(bucket, 30_000)).toBeCloseTo(5, 5);
    expect(refillBucket({ ...bucket, tokens: 9 }, 60_000)).toBe(10);
    expect(refillBucket({ ...bucket, windowStartMs: 100, tokens: 5 }, 50)).toBe(5);
    expect(userBucketKey("u1", "callable.read")).toBe("u_callable.read_u1");
    expect(orgBucketKey("o1", "payment.intent")).toBe("o_payment.intent_o1");
    expect(userBucketKey("u1", "callable.read")).not.toBe(userBucketKey("u1", "callable.write"));
  });
});

describe("abuse detection", () => {
  it("flags strictly above the documented thresholds", () => {
    expect(abuseDecision({ rateLimitRejections: RATE_LIMIT_REJECTIONS_PER_HOUR, authFailures: 0, failedPayments: 0 })).toEqual({
      flagged: false,
      reasons: [],
    });
    expect(
      abuseDecision({ rateLimitRejections: RATE_LIMIT_REJECTIONS_PER_HOUR + 1, authFailures: 0, failedPayments: 0 }),
    ).toMatchObject({ flagged: true, reasons: ["rate_limit_rejections"] });
    expect(abuseDecision({ rateLimitRejections: 0, authFailures: AUTH_FAILURES_PER_HOUR, failedPayments: 0 })).toMatchObject({
      flagged: true,
      reasons: ["auth_failures"],
    });
    expect(abuseDecision({ rateLimitRejections: 0, authFailures: 0, failedPayments: FAILED_PAYMENTS_PER_DAY })).toMatchObject({
      flagged: true,
      reasons: ["failed_payments"],
    });
    expect(
      abuseDecision({
        rateLimitRejections: RATE_LIMIT_REJECTIONS_PER_HOUR + 1,
        authFailures: AUTH_FAILURES_PER_HOUR,
        failedPayments: FAILED_PAYMENTS_PER_DAY,
      }).reasons,
    ).toEqual(["rate_limit_rejections", "auth_failures", "failed_payments"]);
  });

  it("never bans: decisions carry no enforcement action", () => {
    const decision = abuseDecision({
      rateLimitRejections: 999,
      authFailures: 999,
      failedPayments: 999,
    });
    expect(decision).toEqual({
      flagged: true,
      reasons: ["rate_limit_rejections", "auth_failures", "failed_payments"],
    });
    expect(Object.keys(decision).sort()).toEqual(["flagged", "reasons"]);
  });
});
