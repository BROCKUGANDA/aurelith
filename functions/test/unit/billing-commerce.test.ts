import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../../src/lib/errors";
import { StripeAdapter } from "../../src/payments/fiat/stripe";
import { buildReceipt, defaultTaxStatus } from "../../src/modules/commerce";
import { METRIC_KINDS, executionMetric, assertCreateWithinPlanLimit } from "../../src/modules/usage";
import { requireMetric } from "../../src/lib/metrics";

describe("commerce configuration", () => {
  it("fails closed without a Stripe API key before any fetch", async () => {
    const adapter = new StripeAdapter({ webhookSecret: "whsec_test" });
    await expect(adapter.createPortalSession({ customerId: "cus_1", returnUrl: "https://example.com", idempotencyKey: "portal-1" }))
      .rejects.toBeInstanceOf(ConfigurationError);
    expect(adapter.apiConfigured).toBe(false);
  });
});

describe("tax and receipts", () => {
  it("labels unconfigured tax as unknown rather than zero", () => {
    expect(defaultTaxStatus()).toEqual({ status: "unknown", provider: null });
  });
  it("generates a structured JSON receipt, never claims it is a PDF", () => {
    const receipt = buildReceipt({ invoiceId: "inv_1", number: "INV-1", orgId: "org_1", currency: "USD", subtotalMinor: 9900, taxMinor: null, totalMinor: 9900, taxStatus: { status: "unknown", provider: null }, paidAtMs: 1000, lines: [] });
    expect(receipt.format).toBe("application/json");
    expect(receipt.filename).toBe("receipt-INV-1.json");
    expect(receipt.document.taxStatus).toBe("unknown");
    expect(receipt.document.taxMinor).toBeNull();
    expect(receipt.document).not.toHaveProperty("pdf");
  });
});

describe("resource limits", () => {
  it("fails closed at the seat/resource cap and without a paid plan", () => {
    expect(() => assertCreateWithinPlanLimit({ kind: "agents", planId: "starter", activeCount: 5 })).toThrow();
    expect(() => assertCreateWithinPlanLimit({ kind: "workflows", planId: undefined, activeCount: 0 })).toThrow();
    expect(() => assertCreateWithinPlanLimit({ kind: "agents", planId: "pro", activeCount: 49 })).not.toThrow();
  });
});

describe("execution metering", () => {
  it("meters every execution class through registered canonical ledger metrics", () => {
    const expected = {
      agent: "agent.runs",
      workflow: "workflow.runs",
      voice: "voice.runs",
      document: "documents.processed",
      knowledge: "knowledge.retrievals",
    } as const;
    for (const kind of METRIC_KINDS) {
      const metric = executionMetric(kind);
      expect(metric).toBe(expected[kind]);
      expect(requireMetric(metric).authoritative).toBe("server");
    }
    expect(() => executionMetric("payments" as never)).toThrow();
  });
});
