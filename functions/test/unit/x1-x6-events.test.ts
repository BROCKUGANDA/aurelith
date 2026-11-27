/** X1 allowlists, X6 status domains, event envelope/fan-out/retry, signatures, http node. */
import { describe, expect, it } from "vitest";
import { resolveAllowedHosts, mapProviderStatus, PROVIDER_DEFAULT_HOSTS } from "../../src/integrations/types";
import {
  buildWebhookEnvelope,
  deliveryDocumentId,
  nextAttemptDelayMinutes,
  selectWebhookIntegrations,
  MAX_WEBHOOK_ATTEMPTS,
  type WebhookIntegrationRef,
} from "../../src/integrations/events";
import { canClaimDelivery, readDelivery } from "../../src/integrations/deliveries";
import { postSignedWebhook, signWebhookPayload } from "../../src/integrations/adapters";
import { verifyStripeSignature } from "../../src/payments/fiat/stripe";
import { NODE_EXECUTORS } from "../../src/workflows/executors";

describe("X1 integration allowlists", () => {
  it("refuses an empty HTTP allowlist at connect time", () => {
    expect(() => resolveAllowedHosts("http", [])).toThrow(/allowlisted host/);
    expect(() => resolveAllowedHosts("http", ["https://example.com"])).toThrow();
    expect(() => resolveAllowedHosts("http", ["example.com:443"])).toThrow();
    expect(() => resolveAllowedHosts("http", ["*"])).toThrow();
    expect(() => resolveAllowedHosts("http", ["a.*.example.com"])).toThrow();
    expect(resolveAllowedHosts("http", ["api.example.com"])).toEqual(["api.example.com"]);
  });

  it("merges adapter defaults without duplicates", () => {
    expect(resolveAllowedHosts("slack", [])).toEqual([...PROVIDER_DEFAULT_HOSTS.slack]);
    expect(resolveAllowedHosts("slack", ["*.slack.com", "hooks.example.com"])).toEqual([
      "slack.com",
      "*.slack.com",
      "hooks.example.com",
    ]);
    expect(resolveAllowedHosts("github", [])).toEqual(["api.github.com"]);
  });

  it("lets a connected http integration execute against an allowlisted host", async () => {
    const executor = NODE_EXECUTORS["integration.http"];
    const result = (await executor({
      orgId: "org-1",
      workflowId: "wf-1",
      runId: "run-1",
      nodeId: "http-1",
      nodeType: "integration.http",
      attempt: 1,
      config: { integrationId: "int-http", url: "https://api.example.com/status", method: "GET" },
      input: {},
      inputs: {},
      scope: { inputs: {}, nodes: {} },
      nowMs: Date.now(),
      loadIntegration: async () => ({
        integrationId: "int-http",
        kind: "http",
        status: "connected",
        allowedHosts: ["api.example.com"],
      }),
      resolveHost: async () => ["93.184.216.34"],
      fetchImpl: async (url) => {
        expect(String(url)).toBe("https://api.example.com/status");
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    })) as { status: number };
    expect(result.status).toBe(200);
  });
});

describe("X6 provider status mapping by domain", () => {
  it("integration domain never returns payment codes", () => {
    expect(mapProviderStatus(400, "integration")).toEqual({ code: "INTEGRATION_AUTH_FAILED", retryable: false });
    expect(mapProviderStatus(404)).toEqual({ code: "INTEGRATION_AUTH_FAILED", retryable: false });
    expect(mapProviderStatus(429, "integration")).toEqual({ code: "INTEGRATION_UNAVAILABLE", retryable: true });
    expect(mapProviderStatus(503, "integration")).toEqual({ code: "INTEGRATION_UNAVAILABLE", retryable: true });
  });
  it("payment domain keeps payment codes", () => {
    expect(mapProviderStatus(402, "payment")).toEqual({ code: "PAYMENT_REJECTED", retryable: false });
    expect(mapProviderStatus(401, "payment")).toEqual({ code: "INTEGRATION_AUTH_FAILED", retryable: false });
    expect(mapProviderStatus(500, "payment")).toEqual({ code: "INTEGRATION_UNAVAILABLE", retryable: true });
  });
});

describe("webhook events and deliveries", () => {
  it("builds a versioned envelope with a deterministic id", () => {
    const params = {
      event: "document.indexed" as const,
      orgId: "org-1",
      sourceId: "document:doc-1",
      data: { documentId: "doc-1", title: "Report" },
      nowMs: 1_700_000_000_000,
    };
    const first = buildWebhookEnvelope(params);
    expect(first).toEqual(buildWebhookEnvelope(params));
    expect(first.version).toBe("1");
    expect(first.occurredAt).toBe("2023-11-14T22:13:20.000Z");
    expect(Object.keys(first.data).sort()).toEqual(["documentId", "title"]);
  });

  it("fans out only to connected, subscribed webhook_out integrations", () => {
    const integrations: WebhookIntegrationRef[] = [
      { integrationId: "a", orgId: "o", provider: "webhook_out", status: "connected", events: ["document.indexed"] },
      { integrationId: "b", orgId: "o", provider: "webhook_out", status: "connected", events: ["payment.settled"] },
      { integrationId: "c", orgId: "o", provider: "webhook_out", status: "disconnected", events: ["document.indexed"] },
      { integrationId: "d", orgId: "o", provider: "slack", status: "connected", events: ["document.indexed"] },
    ];
    expect(selectWebhookIntegrations(integrations, "document.indexed").map((entry) => entry.integrationId)).toEqual(["a"]);
    expect(deliveryDocumentId("evt_1", "a")).toBe(deliveryDocumentId("evt_1", "a"));
  });

  it("follows the 0/1/5/25 retry ladder and gives up after four", () => {
    expect([1, 2, 3, 4].map((attempt) => nextAttemptDelayMinutes(attempt))).toEqual([1, 5, 25, null]);
    expect(MAX_WEBHOOK_ATTEMPTS).toBe(4);
  });

  it("leases prevent a second claim", () => {
    const base = {
      deliveryId: "d",
      integrationId: "i",
      orgId: "o",
      event: "document.indexed",
      status: "pending",
      attempt: 0,
      dueAtMs: 1_000,
      leaseUntilMs: 0,
      envelope: buildWebhookEnvelope({ event: "document.indexed", orgId: "o", sourceId: "s", data: {}, nowMs: 1_000 }),
    };
    expect(canClaimDelivery(base, 1_000)).toBe(true);
    expect(canClaimDelivery({ ...base, leaseUntilMs: 1_000 + 60_000 }, 1_000)).toBe(false);
    expect(canClaimDelivery({ ...base, status: "sent" }, 1_000)).toBe(false);
    expect(canClaimDelivery({ ...base, dueAtMs: 2_000 }, 1_000)).toBe(false);
    const read = readDelivery("d", {
      integrationId: "i",
      orgId: "o",
      event: "document.indexed",
      status: "pending",
      attempt: 0,
      dueAtMs: 1_000,
      leaseUntilMs: 0,
      envelope: base.envelope,
    });
    expect(read.integrationId).toBe("i");
  });

  it("signs with t=,v1= that the receiving verifier accepts, and rejects tampering", async () => {
    const body = JSON.stringify({ event: "payment.settled" });
    const captured: { current: { signature: string; body: string } | null } = { current: null };
    const result = await postSignedWebhook({
      url: "https://receiver.example.com/hook",
      allowlist: ["receiver.example.com"],
      secret: "whsec_test",
      body,
      nowMs: 1_700_000_000_000,
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        captured.current = { signature: headers.get("x-aurelith-signature") ?? "", body: String(init?.body) };
        return new Response(null, { status: 204 });
      },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(captured.current).not.toBeNull();
    const verdict = verifyStripeSignature({
      rawBody: Buffer.from(captured.current?.body ?? ""),
      header: captured.current?.signature,
      secret: "whsec_test",
      nowMs: 1_700_000_000_000,
    });
    expect(verdict.valid, JSON.stringify(verdict)).toBe(true);
    expect(signWebhookPayload("whsec_test", 1, "{}")).toMatch(/^t=1,v1=[0-9a-f]{64}$/);
    const tampered = verifyStripeSignature({
      rawBody: Buffer.from("{}"),
      header: captured.current?.signature,
      secret: "whsec_test",
      nowMs: 1_700_000_000_000,
    });
    expect(tampered.valid).toBe(false);
  });
});
