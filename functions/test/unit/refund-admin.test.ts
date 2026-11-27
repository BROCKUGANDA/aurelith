import { describe, expect, it } from "vitest";
import { listRefundRequests, sanitizeRefundRequest } from "../../src/modules/commerce";

describe("admin refund projection", () => {
  it("exports the platform-admin list callable", () => {
    expect(typeof listRefundRequests).toBe("function");
  });

  it("returns only the administrative allowlist and never provider secrets", () => {
    const row = sanitizeRefundRequest("refund-1", {
      requestId: "refund-1",
      kind: "crypto",
      orgId: "org-1",
      paymentId: "payment-1",
      amountMinor: 1250,
      currency: "USD",
      reason: "Duplicate charge",
      destination: "treasury-address",
      status: "approved_for_treasury",
      requestedBy: "owner-1",
      decidedBy: "platform-1",
      decision: "approve",
      note: "Reviewed",
      providerRefundId: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
      decidedAt: new Date("2026-01-02T00:00:00.000Z"),
      apiKey: "sk_live_do_not_return",
      providerSecret: "webhook-secret",
      internalMetadata: { token: "secret-token" },
    });

    expect(row).toEqual({
      requestId: "refund-1",
      kind: "crypto",
      orgId: "org-1",
      paymentId: "payment-1",
      amountMinor: 1250,
      currency: "USD",
      reason: "Duplicate charge",
      destination: "treasury-address",
      status: "approved_for_treasury",
      requestedBy: "owner-1",
      decidedBy: "platform-1",
      decision: "approve",
      note: "Reviewed",
      providerRefundId: null,
      createdAtMs: 1767225600000,
      updatedAtMs: 1767312000000,
      decidedAtMs: 1767312000000,
    });
    expect(JSON.stringify(row)).not.toContain("sk_live_do_not_return");
    expect(JSON.stringify(row)).not.toContain("webhook-secret");
    expect(JSON.stringify(row)).not.toContain("secret-token");
  });

  it("uses explicit nulls for missing optional values and ignores malformed scalars", () => {
    expect(
      sanitizeRefundRequest("refund-2", {
        kind: "fiat",
        orgId: "org-2",
        paymentId: "payment-2",
        amountMinor: "1000",
        reason: 42,
        status: "requested",
        requestedBy: "owner-2",
        destination: { address: "not-a-string" },
        createdAt: "not-a-date",
      }),
    ).toEqual({
      requestId: "refund-2",
      kind: "fiat",
      orgId: "org-2",
      paymentId: "payment-2",
      amountMinor: null,
      currency: null,
      reason: null,
      destination: null,
      status: "requested",
      requestedBy: "owner-2",
      decidedBy: null,
      decision: null,
      note: null,
      providerRefundId: null,
      createdAtMs: null,
      updatedAtMs: null,
      decidedAtMs: null,
    });
  });
});
