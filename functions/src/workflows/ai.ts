/**
 * Model provider boundary for `ai.generate`.
 *
 * `vertex` uses `@google/genai` with Vertex AI + application default credentials
 * (project/location from env) — server-side only, never a client key.
 * `disabled` is a real provider: it raises `ConfigurationError`, so the node fails
 * with MODEL_UNAVAILABLE and the run records it. No fake text is ever produced.
 */

import { GoogleGenAI } from "@google/genai";
import { ConfigurationError, AurelithError } from "../lib/errors";

export interface GenerateParams {
  readonly prompt: string;
  readonly modelId?: string;
  readonly maxOutputTokens?: number;
}

 export interface GenerateResult {
   readonly text: string;
   readonly modelId: string;
  readonly usage?: { readonly input: number; readonly output: number };
 }

export interface ModelProvider {
  readonly id: "vertex" | "disabled";
  readonly configured: boolean;
  generate(params: GenerateParams): Promise<GenerateResult>;
}

export class DisabledModelProvider implements ModelProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async generate(): Promise<GenerateResult> {
    throw new ConfigurationError(
      "AURELITH_MODEL_PROVIDER",
      "required for ai.generate workflow nodes (set to \"vertex\" and configure project/location)",
    );
  }
}

export interface VertexModelProviderOptions {
  readonly projectId: string;
  readonly location: string;
  readonly defaultModel: string;
}

export class VertexModelProvider implements ModelProvider {
  readonly id = "vertex" as const;
  readonly configured = true;
  readonly #client: GoogleGenAI;
  readonly #defaultModel: string;

  constructor(options: VertexModelProviderOptions) {
    this.#client = new GoogleGenAI({
      vertexai: true,
      project: options.projectId,
      location: options.location,
    });
    this.#defaultModel = options.defaultModel;
  }

  async generate(params: GenerateParams): Promise<GenerateResult> {
    const modelId = params.modelId ?? this.#defaultModel;
    const response = await this.#client.models.generateContent({
      model: modelId,
      contents: params.prompt,
      ...(params.maxOutputTokens === undefined
        ? {}
        : { config: { maxOutputTokens: params.maxOutputTokens } }),
    });
     const text = response.text;
     if (typeof text !== "string" || text.trim() === "") {
       // An empty completion is a provider failure, not an empty answer.
       throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "empty_completion" });
     }
    const input = response.usageMetadata?.promptTokenCount;
    const output = response.usageMetadata?.candidatesTokenCount;
    return {
      text,
      modelId,
      ...(typeof input === "number" && typeof output === "number"
        ? { usage: { input, output } }
        : {}),
    };
   }
}

export interface ModelEnv {
  readonly AURELITH_MODEL_PROVIDER?: string;
  readonly AURELITH_MODEL_ID?: string;
  readonly AURELITH_VERTEX_LOCATION?: string;
  readonly AURELITH_PROJECT_ID?: string;
  readonly GCLOUD_PROJECT?: string;
  readonly GOOGLE_CLOUD_PROJECT?: string;
}

export function createModelProvider(env: ModelEnv = process.env as ModelEnv): ModelProvider {
  const configured = (env.AURELITH_MODEL_PROVIDER ?? "").trim().toLowerCase();
  if (configured === "" || configured === "disabled") return new DisabledModelProvider();
  if (configured !== "vertex") {
    throw new ConfigurationError(
      "AURELITH_MODEL_PROVIDER",
      `unknown provider "${configured}" (expected "vertex" or "disabled")`,
    );
  }
  const projectId = env.AURELITH_PROJECT_ID ?? env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT;
  if (projectId === undefined || projectId.trim() === "") {
    throw new ConfigurationError("AURELITH_PROJECT_ID", "required by the vertex model provider");
  }
  return new VertexModelProvider({
    projectId,
    location: env.AURELITH_VERTEX_LOCATION ?? "us-central1",
    defaultModel: env.AURELITH_MODEL_ID ?? "gemini-3.8-flash",
  });
}
