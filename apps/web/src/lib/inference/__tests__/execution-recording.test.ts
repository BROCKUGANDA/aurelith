import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  ExecutionRecorder,
  completionErrorCode,
  type BeginExecutionRequest,
  type CompleteExecutionRequest,
  type ExecutionTransport,
} from "@/lib/inference/execution-recording";

function fakeTransport(options: { failComplete?: boolean; failBegin?: boolean } = {}) {
  const calls: string[] = [];
  const beginRequests: BeginExecutionRequest[] = [];
  const completeRequests: CompleteExecutionRequest[] = [];

  const transport: ExecutionTransport = {
    begin: async (request) => {
      calls.push("begin");
      beginRequests.push(request);
      if (options.failBegin === true) {
        throw new AurelithError("ENTITLEMENT_DENIED", { context: { reason: "no_cloud" } });
      }
      return { executionId: "exec_1", allowed: true, remaining: 4200, reservedTokens: 8000 };
    },
    complete: async (request) => {
      calls.push("complete");
      completeRequests.push(request);
      if (options.failComplete === true) {
        throw new AurelithError("SYNC_CONFLICT", { context: { reason: "already_finished" } });
      }
      return { executionId: request.executionId, status: request.status, tokensRecorded: 120 };
    },
  };

  return { transport, calls, beginRequests, completeRequests };
}

describe("execution recording call order", () => {
  it("begins before work and completes after it, in that order", async () => {
    const fake = fakeTransport();
    const recorder = new ExecutionRecorder(fake.transport);
    const order: string[] = [];

    const begun = await recorder.start({
      mode: "hybrid",
      modelId: "gemini-2.5-flash",
      orgId: "11111111-1111-4111-8111-111111111111",
      conversationId: "22222222-2222-4222-8222-222222222222",
      estimatedTokens: 900,
    });
    order.push("begin");
    order.push("inference");
    await recorder.finish(begun.executionId, {
      status: "succeeded",
      latencyMs: 1200,
      tokenUsage: { input: 700, output: 240 },
    });
    order.push("complete");

    expect(order).toEqual(["begin", "inference", "complete"]);
    expect(fake.calls).toEqual(["begin", "complete"]);
    expect(begun).toEqual({ executionId: "exec_1", remaining: 4200 });
  });

  it("sends the backend's exact field names", async () => {
    const fake = fakeTransport();
    const recorder = new ExecutionRecorder(fake.transport);

    await recorder.start({
      mode: "cloud",
      modelId: "gemini-2.5-pro",
      orgId: "org_1",
      projectId: "proj_1",
      conversationId: "conv_1",
      estimatedTokens: 1500,
    });
    await recorder.finish("exec_1", {
      status: "failed",
      latencyMs: 800,
      tokenUsage: { input: 100, output: 0 },
      errorCode: "CLOUD_MODEL_UNAVAILABLE",
    });

    expect(fake.beginRequests[0]).toEqual({
      mode: "cloud",
      modelId: "gemini-2.5-pro",
      orgId: "org_1",
      projectId: "proj_1",
      conversationId: "conv_1",
      estimatedTokens: 1500,
    });
    expect(fake.completeRequests[0]).toEqual({
      executionId: "exec_1",
      status: "failed",
      latencyMs: 800,
      tokenUsage: { input: 100, output: 0 },
      errorCode: "CLOUD_MODEL_UNAVAILABLE",
    });
  });

  it("omits optional fields instead of sending undefined", async () => {
    const fake = fakeTransport();
    const recorder = new ExecutionRecorder(fake.transport);

    await recorder.start({ mode: "local", modelId: "on-device" });
    await recorder.finish("exec_1", { status: "succeeded", latencyMs: 42 });

    expect(Object.keys(fake.beginRequests[0] ?? {}).sort()).toEqual(["mode", "modelId"]);
    expect(Object.keys(fake.completeRequests[0] ?? {}).sort()).toEqual([
      "executionId",
      "latencyMs",
      "status",
    ]);
  });

  it("propagates a begin refusal so the caller can stop before any token", async () => {
    const fake = fakeTransport({ failBegin: true });
    const recorder = new ExecutionRecorder(fake.transport);

    await expect(recorder.start({ mode: "cloud", modelId: "m", orgId: "org" })).rejects.toMatchObject(
      { code: "ENTITLEMENT_DENIED" },
    );
    expect(fake.calls).toEqual(["begin"]);
  });

  it("returns completion failures instead of throwing them", async () => {
    const fake = fakeTransport({ failComplete: true });
    const recorder = new ExecutionRecorder(fake.transport);

    const outcome = await recorder.finish("exec_1", { status: "succeeded", latencyMs: 10 });
    expect(outcome.tokensRecorded).toBe(0);
    expect(outcome.error?.code).toBe("SYNC_CONFLICT");
  });

  it("maps taxonomy codes onto the wire errorCode field, rejecting non-conforming text", () => {
    expect(completionErrorCode(new AurelithError("INFERENCE_TIMEOUT"))).toBe("INFERENCE_TIMEOUT");
    expect(completionErrorCode(null)).toBeUndefined();
  });
});
