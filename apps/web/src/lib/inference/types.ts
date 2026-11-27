import type { ErrorCode } from "@/lib/domain/errors";
import type { ExecutionMode, TokenUsage } from "@/lib/domain/schemas";

export type InferenceSourceName = "local" | "cloud";

export interface InferenceProvenance {
  readonly provider: "on-device-language-model" | "firebase-ai-logic" | "unavailable";
  readonly modelId: string;
  /** SDK or platform version, when the platform exposes one. */
  readonly sdkVersion: string | null;
}

export interface InferenceRequest {
  readonly prompt: string;
  readonly model: string;
  readonly mode: ExecutionMode;
  readonly systemInstruction?: string | undefined;
  readonly temperature?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  /** Cooperative cancellation; adapters abort the real request where the SDK allows it. */
  readonly signal?: AbortSignal | undefined;
  readonly conversationId?: string | undefined;
  readonly organizationId?: string | undefined;
  /** Estimated tokens, used for the reservation and the routing budget. */
  readonly estimatedTokens?: number | undefined;
}

export interface InferenceOutput {
  readonly text: string;
  readonly resolvedSource: InferenceSourceName;
  readonly model: string;
  readonly latencyMs: number;
  readonly tokenUsage: TokenUsage | null;
  readonly finishReason: string | null;
  readonly provenance: InferenceProvenance;
}

export interface Availability {
  readonly available: boolean;
  readonly source: InferenceSourceName;
  /** Operator-readable reason. Always truthful — never an optimistic guess. */
  readonly reason: string;
  readonly code: ErrorCode | null;
  /** True when a download/install exists but has not finished. */
  readonly installRequired?: boolean;
}

export type TokenHandler = (delta: string) => void;

export interface InferenceAdapter {
  readonly source: InferenceSourceName;
  /** Streaming is a capability of the adapter, not an assumption of the client. */
  readonly supportsStreaming: boolean;
  checkAvailability(): Availability | Promise<Availability>;
  generate(request: InferenceRequest): Promise<InferenceOutput>;
  generateStream?(request: InferenceRequest, onToken: TokenHandler): Promise<InferenceOutput>;
}
