/**
 * Integration framework pure logic: breaker, token guard, webhook signing/retry,
 * OAuth-state predicates and the disabled secret store.
 */
import { describe, expect, it } from "vitest";
import {
  BREAKER_OPEN_MS,
  BREAKER_THRESHOLD,
  breakerDecision,
  breakerFromDoc,
  recordFailure,
  recordSuccess,
} from "../../src/integrations/circuit";
 import {
   WEBHOOK_RETRY_MINUTES,
   deliverWebhook,
  postSignedWebhook,
   signWebhookPayload,
 } from "../../src/integrations/adapters";
import { assertNoTokenMaterial, isProviderId, mapProviderStatus } from "../../src/integrations/types";
import { isStateUsable, stateDocumentId } from "../../src/integrations/state";
import { createSecretStore, DisabledSecretStore } from "../../src/integrations/secrets";

describe("integration circuit breaker", () => {
  it("opens after 3 failures for 60 s and probes half-open", () => {
    let state = recordSuccess();
    expect(breakerDecision(state, 0)).toBe("closed");
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) state = recordFailure(state, 1_000);
    expect(state.failures).toBe(3);
    expect(state.openUntilMs).toBe(1_000 + BREAKER_OPEN_MS);
    expect(breakerDecision(state, 1_000 + BREAKER_OPEN_MS - 1)).toBe("open");
    expect(breakerDecision(state, 1_000 + BREAKER_OPEN_MS)).toBe("half-open");
    expect(recordSuccess()).toEqual({ failures: 0, openUntilMs: null, halfOpen: false });
    expect(breakerFromDoc({ consecutiveFailures: 2, circuitOpenUntilMs: 5_000 })).toEqual({
      failures: 2,
      openUntilMs: 5_000,
      halfOpen: true,
    });
  });
});

describe("credential material guard", () => {
  it("refuses tokens in Firestore-bound payloads", () => {
    expect(() => assertNoTokenMaterial({ config: { url: "https://example.com" } })).not.toThrow();
    expect(() => assertNoTokenMaterial({ token: "xoxb-1234567890" })).toThrow();
    expect(() => assertNoTokenMaterial({ nested: { apiKey: "abcdef1234" } })).toThrow();
    expect(() => assertNoTokenMaterial({ value: "ghp_abcdefghijklmnop" })).toThrow();
    // A Secret Manager resource name is a reference, not a secret.
    expect(() =>
      assertNoTokenMaterial({ secretRef: "projects/p/secrets/s/versions/1" }),
    ).not.toThrow();
  });

  it("maps provider statuses to the taxonomy", () => {
    expect(mapProviderStatus(401)).toEqual({ code: "INTEGRATION_AUTH_FAILED", retryable: false });
    expect(mapProviderStatus(429)).toEqual({ code: "INTEGRATION_UNAVAILABLE", retryable: true });
    expect(mapProviderStatus(503)).toEqual({ code: "INTEGRATION_UNAVAILABLE", retryable: true });
    expect(isProviderId("slack")).toBe(true);
    expect(isProviderId("ftp")).toBe(false);
  });
});

describe("outbound webhooks", () => {
  it("signs with t=,v1= and stops at the first 2xx", async () => {
    const seen: string[] = [];
    const attempts = await deliverWebhook({
      url: "https://example.com/hook",
      allowlist: ["example.com"],
      secret: "whsec_test",
      payload: { hello: "world" },
      nowMs: 1_700_000_000_000,
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        const signature = headers.get("x-aurelith-signature") ?? "";
        seen.push(signature);
        return new Response("", { status: seen.length < 2 ? 500 : 200 });
      },
      sleep: async () => undefined,
    });
    expect(attempts.map((attempt) => attempt.status)).toEqual([500, 200]);
    expect(attempts[1]?.delayMinutes).toBe(WEBHOOK_RETRY_MINUTES[1]);
    expect(seen[0]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(signWebhookPayload("whsec_test", 1, "{}")).toMatch(/^t=1,v1=[0-9a-f]{64}$/);
  });

  it("records a transport error and keeps the retry schedule", async () => {
    const attempts = await deliverWebhook({
      url: "https://example.com/hook",
      allowlist: ["example.com"],
      secret: "whsec_test",
      payload: {},
      nowMs: 0,
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      sleep: async () => undefined,
    });
    expect(attempts).toHaveLength(WEBHOOK_RETRY_MINUTES.length);
    expect(attempts.every((attempt) => !attempt.ok)).toBe(true);
    expect(attempts[0]?.errorCode).toBe("INTEGRATION_UNAVAILABLE");
  });

  it("rejects redirects to private or unapproved hosts before forwarding the signed body", async () => {
    let calls = 0;
    const result = await postSignedWebhook({
      url: "https://example.com/hook",
      allowlist: ["example.com"],
      secret: "whsec_test",
      body: '{"sensitive":true}',
      nowMs: 1_700_000_000_000,
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async () => {
        calls += 1;
        return new Response(null, {
          status: 307,
          headers: { location: "https://169.254.169.254/latest/meta-data" },
        });
      },
    });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("WORKFLOW_INVALID");
    expect(calls).toBe(1);
  });

  it("follows only revalidated allowlisted redirects", async () => {
    const seen: string[] = [];
    const result = await postSignedWebhook({
      url: "https://example.com/hook",
      allowlist: ["example.com"],
      secret: "whsec_test",
      body: "{}",
      nowMs: 1_700_000_000_000,
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async (url) => {
        seen.push(String(url));
        return seen.length === 1
          ? new Response(null, { status: 307, headers: { location: "/next" } })
          : new Response(null, { status: 204 });
      },
    });
    expect(result).toEqual({ ok: true, status: 204 });
    expect(seen).toEqual(["https://example.com/hook", "https://example.com/next"]);
  });
});

describe("OAuth state predicates and secret store matrix", () => {
  it("hashes the state deterministically and rejects used/expired records", () => {
    const id = stateDocumentId("state-abc");
    expect(id).toBe(stateDocumentId("state-abc"));
    expect(id.startsWith("st_")).toBe(true);
    const base = { stateId: id, uid: "u", orgId: "o", providerId: "slack", redirectUri: "https://x/cb" };
    expect(isStateUsable({ ...base, expiresAtMs: 10, usedAtMs: null }, 10)).toBe(true);
    expect(isStateUsable({ ...base, expiresAtMs: 10, usedAtMs: 5 }, 10)).toBe(false);
    expect(isStateUsable({ ...base, expiresAtMs: 9, usedAtMs: null }, 10)).toBe(false);
  });

  it("refuses all secret operations when no project is configured", async () => {
    const store = createSecretStore({});
    expect(store).toBeInstanceOf(DisabledSecretStore);
    expect(store.available).toBe(false);
    await expect(store.put("a", "b")).rejects.toThrow(/AURELITH_SECRET_PROJECT/);
    await expect(store.get("projects/p/secrets/s/versions/1")).rejects.toThrow(/AURELITH_SECRET_PROJECT/);
    await expect(store.delete("projects/p/secrets/s/versions/1")).rejects.toThrow(/AURELITH_SECRET_PROJECT/);
  });
});
