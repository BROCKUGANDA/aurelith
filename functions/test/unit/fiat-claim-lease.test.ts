/** Fiat webhook claim lease: a crashed RECEIVED row must not be a permanent duplicate. */
import { describe, expect, it } from "vitest";
import { FIAT_EVENT_LEASE_MS, classifyExistingClaim } from "../../src/payments/fiat/webhook";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

describe("classifyExistingClaim", () => {
  it("treats a RECEIVED claim inside the lease as a duplicate", () => {
    expect(
      classifyExistingClaim({ status: "RECEIVED", claimedAtMs: NOW - 60_000, nowMs: NOW }),
    ).toBe("duplicate");
  });

  it("reclaims a RECEIVED claim older than the 5-minute lease", () => {
    expect(
      classifyExistingClaim({
        status: "RECEIVED",
        claimedAtMs: NOW - FIAT_EVENT_LEASE_MS - 1,
        nowMs: NOW,
      }),
    ).toBe("retry");
  });

  it("treats a legacy RECEIVED row without a lease timestamp as retryable", () => {
    expect(classifyExistingClaim({ status: "RECEIVED", claimedAtMs: undefined, nowMs: NOW })).toBe("retry");
  });

  it("keeps terminal rows and retries only FAILED", () => {
    for (const status of ["PROCESSED", "IGNORED"]) {
      expect(classifyExistingClaim({ status, claimedAtMs: NOW, nowMs: NOW })).toBe("duplicate");
    }
    expect(classifyExistingClaim({ status: "FAILED", claimedAtMs: NOW, nowMs: NOW })).toBe("retry");
    expect(classifyExistingClaim({ status: "SOMETHING_ELSE", claimedAtMs: NOW, nowMs: NOW })).toBe("duplicate");
  });
});
