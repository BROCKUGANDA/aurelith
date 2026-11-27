/** Workflow webhook signatures bind every routing input, not just the body. */
import { describe, expect, it } from "vitest";
import {
  computeWorkflowWebhookSignature,
  verifyWorkflowWebhookSignature,
  workflowWebhookSignaturePayload,
} from "../../src/workflows/webhook";

const SECRET = "whsec_workflow_unit_000000000000000";
const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);
const NOW_S = Math.floor(NOW_MS / 1000);
const RAW = Buffer.from(JSON.stringify({ orderId: "o-1" }), "utf8");

function header(timestamp: number, signature: string): string {
  return `t=${timestamp},v1=${signature}`;
}

function sign(overrides: Partial<Parameters<typeof computeWorkflowWebhookSignature>[1]> = {}): string {
  return computeWorkflowWebhookSignature(SECRET, {
    timestampSeconds: NOW_S,
    method: "POST",
    path: "/workflowWebhook",
    workflowId: "wf-1",
    idempotencyKey: "idem-key-0001",
    rawBody: RAW,
    ...overrides,
  });
}

function verify(signature: string, overrides: Record<string, unknown> = {}) {
  return verifyWorkflowWebhookSignature({
    secret: SECRET,
    header: header(NOW_S, signature),
    method: "POST",
    path: "/workflowWebhook",
    workflowId: "wf-1",
    idempotencyKey: "idem-key-0001",
    rawBody: RAW,
    nowMs: NOW_MS,
    ...overrides,
  });
}

describe("workflowWebhookSignaturePayload", () => {
  it("covers method, path, workflow, idempotency key and body", () => {
    expect(
      workflowWebhookSignaturePayload({
        timestampSeconds: NOW_S,
        method: "post",
        path: "/workflowWebhook",
        workflowId: "wf-1",
        idempotencyKey: "idem-key-0001",
        rawBody: RAW,
      }),
    ).toBe(`${NOW_S}.POST\n/workflowWebhook\nwf-1\nidem-key-0001\n${RAW.toString("utf8")}`);
  });
});

describe("verifyWorkflowWebhookSignature", () => {
  it("accepts a correctly signed request", () => {
    expect(verify(sign())).toMatchObject({ valid: true, timestamp: NOW_S });
  });

  it("rejects a replay against a different workflow id", () => {
    expect(verify(sign(), { workflowId: "wf-2" })).toEqual({
      valid: false,
      reason: "signature_mismatch",
      timestamp: NOW_S,
    });
  });

  it("rejects a replay with a different idempotency key", () => {
    expect(verify(sign(), { idempotencyKey: "idem-key-0002" })).toMatchObject({
      valid: false,
      reason: "signature_mismatch",
    });
  });

  it("rejects a different path or method", () => {
    expect(verify(sign(), { path: "/other" })).toMatchObject({ valid: false, reason: "signature_mismatch" });
    expect(verify(sign(), { method: "PUT" })).toMatchObject({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects a tampered body", () => {
    expect(
      verify(sign(), { rawBody: Buffer.from(JSON.stringify({ orderId: "o-2" }), "utf8") }),
    ).toMatchObject({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects a stale timestamp and a missing signature", () => {
    expect(verify(sign(), { nowMs: NOW_MS + 301_000 })).toMatchObject({
      valid: false,
      reason: "signature_timestamp_too_old",
    });
    expect(verify(sign(), { header: undefined })).toEqual({
      valid: false,
      reason: "missing_signature_header",
    });
  });
});
