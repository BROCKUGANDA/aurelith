import { SDK_VERSION } from "firebase/app";
import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  type HybridParams,
  type LanguageModelCreateOptions,
  type RequestOptions,
} from "firebase/ai";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import type { TokenUsage } from "@/lib/domain/schemas";
import { getFirebaseAI } from "@/lib/firebase/client";
import { isFirebaseConfigured, MISSING_FIREBASE_ENV_KEYS } from "@/lib/firebase/config";
import type { SdkInferenceMode } from "./types";
import type {
  Availability,
  InferenceAdapter,
  InferenceOutput,
  InferenceRequest,
  TokenHandler,
} from "./types";

const REQUEST_TIMEOUT_MS = 90_000;

/**
 * The slice of `GenerativeModel` this adapter uses. Declaring it structurally
 * keeps the model factory injectable in unit tests without mocking the SDK.
 */
export interface SdkHybridModel {
  initializeDeviceModel?(onDownloadProgress?: (progress: number) => void): Promise<void>;
  generateContentStream(
    prompt: string,
    options?: { readonly signal?: AbortSignal; readonly timeout?: number },
  ): Promise<{
    readonly stream: AsyncIterable<{ text(): string }>;
    readonly response: Promise<{
      text: () => string;
      readonly inferenceSource?: string;
      readonly usageMetadata?: {
        readonly promptTokenCount: number;
        readonly candidatesTokenCount: number;
        readonly totalTokenCount: number;
      };
      readonly candidates?: readonly { readonly finishReason?: unknown }[];
    }>;
  }>;
}

export interface SdkHybridAdapterOptions {
  /** Injectable seam; production uses Firebase AI Logic's `getGenerativeModel`. */
  readonly createModel?: (params: HybridParams) => SdkHybridModel;
}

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

function toSdkMode(mode: SdkInferenceMode | undefined, request: InferenceRequest): InferenceMode {
  switch (mode) {
    case "prefer_on_device":
      return InferenceMode.PREFER_ON_DEVICE;
    case "only_on_device":
      return InferenceMode.ONLY_ON_DEVICE;
    case "prefer_in_cloud":
      return InferenceMode.PREFER_IN_CLOUD;
    case "only_in_cloud":
      return InferenceMode.ONLY_IN_CLOUD;
    default:
      // Derive a safe default when the router did not supply an explicit mode.
      // Hybrid stays local-first; the SDK only falls back inside that decision.
      if (request.mode === "local") return InferenceMode.ONLY_ON_DEVICE;
      if (request.mode === "cloud") return InferenceMode.ONLY_IN_CLOUD;
      return InferenceMode.PREFER_ON_DEVICE;
  }
}

/**
 * Firebase AI Logic **hybrid inference SDK** adapter.
 *
 * Unlike `FirebaseCloudAdapter`, a single `GenerativeModel` is created with an
 * `InferenceMode`; the SDK itself decides on-device vs in-cloud and reports the
 * outcome through `response.inferenceSource`. This is the path required by the
 * #BuildHybridAI brief. The AURELITH router still owns policy, entitlement and
 * budget decisions — the SDK only chooses *within* the ladder the router allowed.
 *
 * `initializeDeviceModel()` must run on a user gesture. The app calls it from
 * the send handler; this adapter also deduplicates concurrent calls.
 */
export class SdkHybridAdapter implements InferenceAdapter {
  readonly source = "cloud" as const;
  readonly supportsStreaming = true;

  private readonly createModel: (params: HybridParams) => SdkHybridModel;
  private initialization: Promise<void> | null = null;

  constructor(options: SdkHybridAdapterOptions = {}) {
    this.createModel =
      options.createModel ??
      ((params) =>
        getGenerativeModel(getFirebaseAI(), params, {
          timeout: REQUEST_TIMEOUT_MS,
        } satisfies RequestOptions) as unknown as SdkHybridModel);
  }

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
      reason: "Firebase AI Logic hybrid inference is configured for this build.",
      code: null,
    };
  }

  /** Call on user activation, before the first prompt, to prepare Gemini Nano. */
  initializeDeviceModel(onDownloadProgress?: (progress: number) => void): Promise<void> {
    if (this.initialization !== null) return this.initialization;
    const model = this.createModel({ mode: InferenceMode.PREFER_ON_DEVICE });
    const initialize = model.initializeDeviceModel;
    if (initialize === undefined) {
      return Promise.reject(
        new AurelithError("LOCAL_MODEL_NOT_READY", {
          context: { reason: "initialize_device_model_unsupported" },
        }),
      );
    }
    this.initialization = initialize.call(model, onDownloadProgress).catch((error: unknown) => {
      this.initialization = null; // allow a retry on the next user gesture
      throw toAurelithError(error, { context: { adapter: "sdk-hybrid", phase: "initialize" } });
    });
    return this.initialization;
  }

  async generate(request: InferenceRequest): Promise<InferenceOutput> {
    return this.run(request, null);
  }

  async generateStream(request: InferenceRequest, onToken: TokenHandler): Promise<InferenceOutput> {
    return this.run(request, onToken);
  }

  private paramsFor(request: InferenceRequest): HybridParams {
    const generationConfig: NonNullable<NonNullable<HybridParams["inCloudParams"]>["generationConfig"]> = {
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
    };
    const onDeviceParams: HybridParams["onDeviceParams"] =
      request.systemInstruction === undefined
        ? undefined
        : {
            createOptions: {
              initialPrompts: [
                {
                  role: "system",
                  content: [{ type: "text", value: request.systemInstruction }],
                },
              ],
            } satisfies LanguageModelCreateOptions,
          };
    return {
      mode: toSdkMode(request.sdkMode, request),
      inCloudParams: {
        model: request.model,
        generationConfig,
      },
      ...(onDeviceParams === undefined ? {} : { onDeviceParams }),
    };
  }

  private async run(
    request: InferenceRequest,
    onToken: TokenHandler | null,
  ): Promise<InferenceOutput> {
    const availability = this.checkAvailability();
    if (!availability.available) {
      throw new AurelithError(availability.code ?? "CLOUD_MODEL_UNAVAILABLE", {
        context: { reason: "adapter_unavailable", detail: availability.reason },
      });
    }

    const startedAt = performance.now();
    const mode = toSdkMode(request.sdkMode, request);
    try {
      const model = this.createModel(this.paramsFor(request));
      const result = await model.generateContentStream(request.prompt, {
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        timeout: REQUEST_TIMEOUT_MS,
      });

      let text = "";
      for await (const chunk of result.stream) {
        const delta = chunk.text();
        if (delta.length === 0) continue;
        text += delta;
        onToken?.(delta);
      }
      const response = await result.response;
      if (text.trim().length === 0) {
        throw new AurelithError("INFERENCE_INVALID_OUTPUT", {
          context: { reason: "empty_text_response", adapter: "sdk-hybrid", mode },
        });
      }

      const onDevice = response.inferenceSource === InferenceSource.ON_DEVICE;
      return {
        text,
        resolvedSource: onDevice ? "local" : "cloud",
        // The Prompt API does not expose an on-device model id; do not invent one.
        model: onDevice ? "on-device" : request.model,
        latencyMs: Math.round(performance.now() - startedAt),
        // On-device inference reports no token counts. null is honest, 0 is not.
        tokenUsage: onDevice ? null : readUsage(response),
        finishReason: response.candidates?.[0]?.finishReason === undefined
          ? null
          : String(response.candidates[0].finishReason),
        provenance: {
          provider: "firebase-ai-logic-hybrid",
          modelId: onDevice ? "on-device" : request.model,
          sdkVersion: SDK_VERSION,
        },
      };
    } catch (error) {
      throw toAurelithError(error, {
        context: { adapter: "sdk-hybrid", mode, model: request.model },
      });
    }
  }
}

/** Default singleton used by `HybridInferenceClient`. */
export const sdkHybridAdapter = new SdkHybridAdapter();
