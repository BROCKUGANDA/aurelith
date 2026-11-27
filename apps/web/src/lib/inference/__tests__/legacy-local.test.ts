import { describe, expect, it, vi } from "vitest";
import { CapabilityRegistry } from "../capabilities";
import { LocalInferenceAdapter } from "../local-adapter";

describe("legacy Prompt API adapter", () => {
  it("executes window.ai.languageModel when the probe selected that API", async () => {
    const prompt = vi.fn(async () => "legacy answer");
    const languageModel = {
      capabilities: async () => ({ available: "readily" as const }),
      create: async () => ({ prompt, promptStreaming: () => new ReadableStream(), destroy: () => undefined }),
    };
    vi.stubGlobal("ai", { languageModel });
    const registry = new CapabilityRegistry({
      global: { ai: { languageModel } },
      navigator: undefined, storage: null, now: () => new Date(),
    });
    const output = await new LocalInferenceAdapter(registry).generate({ prompt: "question", model: "m", mode: "local" });
    expect(output.text).toBe("legacy answer");
    expect(prompt).toHaveBeenCalledWith("question", undefined);
  });
});
