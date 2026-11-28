import { describe, expect, it } from "vitest";
import { runFallbackLadder } from "../fallback";
import type { InferenceAdapter } from "../types";

describe("inference cancellation", () => {
  it("does not retry or fall back after an abort", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const adapter: InferenceAdapter = {
      source: "local", supportsStreaming: false,
      checkAvailability: () => ({ available: true, source: "local", reason: "ready", code: null }),
      generate: async () => {
        attempts += 1;
        controller.abort();
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      },
    };
    const result = await runFallbackLadder({ signal: controller.signal, ladder: ["local", "cloud"], maxAttemptsPerTarget: 2,
      sleep: async () => undefined,
      attempt: async (target) => {
        if (target === "cloud") throw new Error("cloud must not run");
        return adapter.generate({ prompt: "x", model: "m", mode: "local", signal: controller.signal });
      },
    });
    expect(result.ok).toBe(false);
    expect(attempts).toBe(1);
  });

  it("does not start another retry when aborted during the backoff sleep", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const result = await runFallbackLadder({
      signal: controller.signal,
      ladder: ["cloud"],
      maxAttemptsPerTarget: 3,
      sleep: async () => {
        controller.abort("stopped during backoff");
      },
      attempt: async () => {
        attempts += 1;
        throw Object.assign(new Error("transient"), { code: "NETWORK_INTERRUPTED" });
      },
    });
    expect(result.ok).toBe(false);
    expect(attempts).toBe(1);
    if (!result.ok) expect(result.failures[0]?.error.context.aborted).toBe(true);
  });
});
