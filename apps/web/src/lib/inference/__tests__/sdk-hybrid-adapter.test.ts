import { describe, expect, it, vi } from "vitest";
import { sdkModeForAttempt } from "../hybrid-client";
import { SdkHybridAdapter, type SdkHybridModel } from "../sdk-hybrid-adapter";
import type { Availability, InferenceRequest } from "../types";

const request: InferenceRequest = {
  prompt: "hello",
  model: "gemini-3.8-flash",
  mode: "hybrid",
  systemInstruction: "be brief",
};

function testModel(source: string, text = "Hello world"): SdkHybridModel {
  return {
    generateContentStream: vi.fn(async () => ({
      stream: (async function* () {
        yield { text: () => text.slice(0, 5) };
        yield { text: () => text.slice(5) };
      })(),
      response: Promise.resolve({
        text: () => text,
        inferenceSource: source,
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
        candidates: [{ finishReason: "STOP" }],
      }),
    })),
  };
}

class TestAdapter extends SdkHybridAdapter {
  override checkAvailability(): Availability {
    return { available: true, source: "cloud", reason: "test", code: null };
  }
}

describe("Firebase AI Logic hybrid SDK adapter", () => {
  it("reports ON_DEVICE responses truthfully and never invents token counts", async () => {
    let capturedMode: string | null = null;
    const adapter = new TestAdapter({
      createModel: (params) => {
        capturedMode = params.mode;
        return testModel("on_device");
      },
    });
    const tokens: string[] = [];
    const result = await adapter.generateStream(
      { ...request, sdkMode: "prefer_on_device" },
      (delta) => tokens.push(delta),
    );

    expect(result.resolvedSource).toBe("local");
    expect(result.model).toBe("on-device");
    expect(result.provenance.provider).toBe("firebase-ai-logic-hybrid");
    expect(result.tokenUsage).toBeNull();
    expect(result.finishReason).toBe("STOP");
    expect(tokens.join("")).toBe("Hello world");
    expect(capturedMode).toBe("prefer_on_device");
  });

  it("uses provider usage metadata for IN_CLOUD responses", async () => {
    let capturedMode: string | null = null;
    let capturedSystem: unknown = null;
    const adapter = new TestAdapter({
      createModel: (params) => {
        capturedMode = params.mode;
        capturedSystem = params.onDeviceParams?.createOptions?.initialPrompts?.[0]?.content;
        return testModel("in_cloud");
      },
    });
    const result = await adapter.generate({ ...request, sdkMode: "only_in_cloud" });

    expect(result.resolvedSource).toBe("cloud");
    expect(result.model).toBe("gemini-3.8-flash");
    expect(result.tokenUsage).toEqual({ promptTokens: 3, completionTokens: 2, totalTokens: 5 });
    expect(capturedMode).toBe("only_in_cloud");
    expect(capturedSystem).toEqual([{ type: "text", value: "be brief" }]);
  });

  it("refuses empty output instead of emitting a fabricated answer", async () => {
    const adapter = new TestAdapter({ createModel: () => testModel("in_cloud", "   ") });
    await expect(adapter.generate(request)).rejects.toMatchObject({ code: "INFERENCE_INVALID_OUTPUT" });
  });

  it("deduplicates device initialization and forwards progress", async () => {
    const init = vi.fn(async (_progress?: (progress: number) => void) => undefined);
    const adapter = new TestAdapter({
      createModel: () => ({ initializeDeviceModel: init, generateContentStream: vi.fn() }),
    });
    const progress = vi.fn();
    await Promise.all([adapter.initializeDeviceModel(progress), adapter.initializeDeviceModel(progress)]);
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0]?.[0]).toBe(progress);
  });

  it("retries device initialization after a failure", async () => {
    const init = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("download failed"))
      .mockResolvedValueOnce(undefined);
    const adapter = new TestAdapter({
      createModel: () => ({ initializeDeviceModel: init, generateContentStream: vi.fn() }),
    });
    await expect(adapter.initializeDeviceModel()).rejects.toBeDefined();
    await expect(adapter.initializeDeviceModel()).resolves.toBeUndefined();
    expect(init).toHaveBeenCalledTimes(2);
  });
});

describe("router → SDK mode mapping", () => {
  it("pins fallback attempts to their own target", () => {
    expect(sdkModeForAttempt("local", ["local", "cloud"])).toBe("prefer_on_device");
    expect(sdkModeForAttempt("cloud", ["local", "cloud"])).toBe("only_in_cloud");
    expect(sdkModeForAttempt("cloud", ["cloud", "local"])).toBe("prefer_in_cloud");
    expect(sdkModeForAttempt("local", ["cloud", "local"])).toBe("only_on_device");
    expect(sdkModeForAttempt("cloud", ["cloud"])).toBe("only_in_cloud");
  });
});
