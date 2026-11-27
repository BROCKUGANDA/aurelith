import { SDK_VERSION } from "firebase/app";
import { getGenerativeModel, type GenerationConfig } from "firebase/ai";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import type { TokenUsage } from "@/lib/domain/schemas";
import { getFirebaseAI } from "@/lib/firebase/client";
import { isFirebaseConfigured, MISSING_FIREBASE_ENV_KEYS } from "@/lib/firebase/config";
import type {
  Availability,
  InferenceAdapter,
  InferenceOutput,
  InferenceRequest,
  TokenHandler,
} from "./types";

const REQUEST_TIMEOUT_MS = 90_000;

function readUsage(response: {
  readonly usageMetadata?: {
    readonly promptTokenCount: number;
    readonly candidatesTokenCount: number;
    readonly totalTokenCount: number;
  };
}): TokenUsage | null {
  const usage = response.usageMetadata;
  if (usage === undefined) return null;
  return {
    promptTokens: usage.promptTokenCount,
    completionTokens: usage.candidatesTokenCount,
    totalTokens: usage.totalTokenCount,
  };
}

/**
 * Cloud adapter over Firebase AI Logic.
 *
 * Streaming uses `generateContentStream`; cancellation passes a real
 * `AbortSignal` through the SDK's single-request options, so the HTTP request is
 * aborted rather than merely ignored. Token counts come from the provider's usage
 * metadata — never estimated.
 */
export class FirebaseCloudAdapter implements InferenceAdapter {
  readonly source = "cloud" as const;
  readonly supportsStreaming = true;

  checkAvailability(): Availability {
    if (!isFirebaseConfigured) {
      return {
        available: false,
        source: "cloud",
        reason: `Firebase is not configured. Missing ${MISSING_FIREBASE_ENV_KEYS.length} env value(s): ${MISSING_FIREBASE_ENV_KEYS.join(", ")}.`,
        code: "CLOUD_MODEL_UNAVAILABLE",
      };
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return {
        available: false,
        source: "cloud",
        reason: "This device reports no network connection.",
        code: "NETWORK_UNAVAILABLE",
      };
    }

    return {
      available: true,
      source: "cloud",
      reason: "Firebase AI Logic is configured for this build.",
      code: null,
    };
  }

  async generate(request: InferenceRequest): Promise<InferenceOutput> {
    this.assertAvailable();
    const startedAt = performance.now();

    try {
      const model = this.model(request);
      const single = {
        timeout: REQUEST_TIMEOUT_MS,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      };
      const result = await model.generateContent(request.prompt, single);
      const text = result.response.text();

      return this.buildOutput({
        request,
        text,
        tokenUsage: readUsage(result.response),
        finishReason: result.response.candidates?.[0]?.finishReason,
        startedAt,
      });
    } catch (error) {
      throw toAurelithError(error, {
        context: { model: request.model, adapter: "firebase-cloud" },
      });
    }
  }

  async generateStream(request: InferenceRequest, onToken: TokenHandler): Promise<InferenceOutput> {
    this.assertAvailable();
    const startedAt = performance.now();

    try {
      const model = this.model(request);
      const single = {
        timeout: REQUEST_TIMEOUT_MS,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      };

      const result = await model.generateContentStream(request.prompt, single);
      let text = "";

      for await (const chunk of result.stream) {
        const delta = chunk.text();
        if (delta.length === 0) continue;
        text += delta;
        onToken(delta);
      }

      const aggregated = await result.response;
      return this.buildOutput({
        request,
        text,
        tokenUsage: readUsage(aggregated),
        finishReason: aggregated.candidates?.[0]?.finishReason,
        startedAt,
      });
    } catch (error) {
      throw toAurelithError(error, {
        context: { model: request.model, adapter: "firebase-cloud", streaming: true },
      });
    }
  }

  private assertAvailable(): void {
    const availability = this.checkAvailability();
    if (!availability.available) {
      throw new AurelithError(availability.code ?? "CLOUD_MODEL_UNAVAILABLE", {
        context: { reason: "adapter_unavailable", detail: availability.reason },
      });
    }
  }

  private model(request: InferenceRequest) {
    const generationConfig: GenerationConfig = {
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: request.maxOutputTokens }),
    };

    return getGenerativeModel(
      getFirebaseAI(),
      {
        model: request.model,
        ...(request.systemInstruction === undefined
          ? {}
          : { systemInstruction: request.systemInstruction }),
        generationConfig,
      },
      { timeout: REQUEST_TIMEOUT_MS },
    );
  }

  private buildOutput(input: {
    request: InferenceRequest;
    text: string;
    tokenUsage: TokenUsage | null;
    finishReason: unknown;
    startedAt: number;
  }): InferenceOutput {
    if (input.text.trim().length === 0) {
      throw new AurelithError("INFERENCE_INVALID_OUTPUT", {
        context: { reason: "empty_text_response", model: input.request.model },
      });
    }

    return {
      text: input.text,
      resolvedSource: "cloud",
      model: input.request.model,
      latencyMs: Math.round(performance.now() - input.startedAt),
      tokenUsage: input.tokenUsage,
      finishReason: input.finishReason === undefined ? null : String(input.finishReason),
      provenance: {
        provider: "firebase-ai-logic",
        modelId: input.request.model,
        sdkVersion: SDK_VERSION,
      },
    };
  }
}
