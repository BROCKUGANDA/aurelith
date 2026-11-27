import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { capabilityRegistry, type CapabilityRegistry } from "./capabilities";
import type { OnDeviceLanguageModelSession } from "./on-device-types";
import type {
  Availability,
  InferenceAdapter,
  InferenceOutput,
  InferenceRequest,
  TokenHandler,
} from "./types";

/**
 * On-device adapter over the browser's built-in Prompt API.
 *
 * `globalThis.LanguageModel` (Chrome 138+) and the origin-trial `window.ai`
 * shape are both handled by the capability probe; this adapter only runs when the
 * probe reports `available`. When it does not, the adapter refuses with
 * LOCAL_MODEL_NOT_READY and the probe's reason — it never emits placeholder text.
 */
export class LocalInferenceAdapter implements InferenceAdapter {
  readonly source = "local" as const;
  readonly supportsStreaming = true;

  private readonly registry: CapabilityRegistry;

  constructor(registry: CapabilityRegistry = capabilityRegistry) {
    this.registry = registry;
  }

  async checkAvailability(): Promise<Availability> {
    const profile = await this.registry.load();
    const { api, availability, reason } = profile.onDevice;

    if (api === "none") {
      return { available: false, source: "local", reason, code: "LOCAL_MODEL_NOT_READY" };
    }
    if (availability === "available") {
      return { available: true, source: "local", reason, code: null };
    }
    if (availability === "downloadable" || availability === "downloading") {
      return {
        available: false,
        source: "local",
        reason,
        code: "LOCAL_MODEL_NOT_READY",
        installRequired: true,
      };
    }
    return { available: false, source: "local", reason, code: "LOCAL_MODEL_NOT_READY" };
  }

  async generate(request: InferenceRequest): Promise<InferenceOutput> {
    return this.run(request, null);
  }

  async generateStream(request: InferenceRequest, onToken: TokenHandler): Promise<InferenceOutput> {
    return this.run(request, onToken);
  }

  private async run(
    request: InferenceRequest,
    onToken: TokenHandler | null,
  ): Promise<InferenceOutput> {
    const availability = await this.checkAvailability();
    if (!availability.available) {
      throw new AurelithError(availability.code ?? "LOCAL_MODEL_NOT_READY", {
        context: {
          reason: "adapter_unavailable",
          detail: availability.reason,
          installRequired: availability.installRequired ?? false,
        },
      });
    }

    const profile = await this.registry.load();
    const legacyFactory = (globalThis as typeof globalThis & {
      ai?: { languageModel?: { create: (options?: { signal?: AbortSignal; temperature?: number; initialPrompts?: readonly { role: "system"; content: string }[] }) => Promise<OnDeviceLanguageModelSession> } };
    }).ai?.languageModel;
    const factory = profile.onDevice.api === "window-ai"
      ? legacyFactory
      : globalThis.LanguageModel;
    if (factory === undefined) {
      throw new AurelithError("LOCAL_MODEL_NOT_READY", {
        context: { reason: "language_model_api_missing_after_probe" },
      });
    }

    const startedAt = performance.now();
    let session: OnDeviceLanguageModelSession | null = null;

    try {
      session = await factory.create({
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
        ...(request.systemInstruction === undefined
          ? {}
          : {
              initialPrompts: [{ role: "system" as const, content: request.systemInstruction }],
            }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });

      let text = "";
      if (onToken === null) {
        text = await session.prompt(
          request.prompt,
          request.signal === undefined ? undefined : { signal: request.signal },
        );
      } else {
        const stream = session.promptStreaming(
          request.prompt,
          request.signal === undefined ? undefined : { signal: request.signal },
        );
        const reader = stream.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (typeof value !== "string" || value.length === 0) continue;
          text += value;
          onToken(value);
        }
      }

      if (text.trim().length === 0) {
        throw new AurelithError("INFERENCE_INVALID_OUTPUT", {
          context: { reason: "empty_text_response", adapter: "on-device" },
        });
      }

      return {
        text,
        resolvedSource: "local",
        model: request.model,
        latencyMs: Math.round(performance.now() - startedAt),
        // The Prompt API reports no token counts; null is honest, 0 is not.
        tokenUsage: null,
        finishReason: "stop",
        provenance: {
          provider: "on-device-language-model",
          modelId: request.model,
          sdkVersion: profile.browser,
        },
      };
    } catch (error) {
      throw toAurelithError(error, {
        context: { adapter: "on-device", api: profile.onDevice.api },
      });
    } finally {
      session?.destroy?.();
    }
  }
}
