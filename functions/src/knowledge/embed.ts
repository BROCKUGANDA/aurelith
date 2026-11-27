/**
 * Embedding provider boundary.
 *
 * Two implementations only:
 *   - `vertex`: Google Vertex AI text embeddings through the official
 *     `@google/genai` SDK, authenticated with application default credentials
 *     (the Cloud Functions service account). Requires a project id and location.
 *   - `disabled`: present so "no embeddings" is a *configuration*, not a crash or
 *     a fake vector. Ingestion then stores `embedding: null` and marks the index
 *     `pending_embeddings`; retrieval degrades to lexical and says so.
 *
 * There is no mock provider and no random-vector fallback anywhere in this file:
 * an unavailable embedding backend must be visible to the caller.
 */

import { GoogleGenAI } from "@google/genai";
import { ConfigurationError } from "../lib/errors";

export interface EmbeddingProvider {
  readonly id: string;
  readonly dimensions: number;
  embedBatch(texts: readonly string[]): Promise<number[][]>;
}

export class DisabledEmbeddingProvider implements EmbeddingProvider {
  readonly id = "disabled";
  readonly dimensions = 0;

  async embedBatch(): Promise<number[][]> {
    throw new ConfigurationError(
      "AURELITH_EMBEDDING_PROVIDER",
      "embeddings are disabled for this deployment",
    );
  }
}

export interface VertexEmbeddingOptions {
  readonly projectId: string;
  readonly location: string;
  readonly model: string;
  /** Kept small: the API is per-request, so concurrency is bounded by design. */
  readonly batchSize?: number;
}

export class VertexEmbeddingProvider implements EmbeddingProvider {
  readonly id = "vertex";
  readonly dimensions = 768;
  readonly #client: GoogleGenAI;
  readonly #model: string;
  readonly #batchSize: number;

  constructor(options: VertexEmbeddingOptions) {
    this.#client = new GoogleGenAI({
      vertexai: true,
      project: options.projectId,
      location: options.location,
    });
    this.#model = options.model;
    this.#batchSize = Math.max(1, Math.min(options.batchSize ?? 16, 64));
  }

  async embedBatch(texts: readonly string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += this.#batchSize) {
      const slice = texts.slice(offset, offset + this.#batchSize);
      const response = await this.#client.models.embedContent({
        model: this.#model,
        contents: [...slice],
      });
      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== slice.length) {
        // A partial response is a failure, not something to pad with zeros.
        throw new ConfigurationError(
          "AURELITH_EMBEDDING_PROVIDER",
          `embedding response size mismatch: expected ${slice.length}, got ${embeddings.length}`,
        );
      }
      for (const embedding of embeddings) {
        const values = embedding.values ?? [];
        if (values.length === 0) {
          throw new ConfigurationError("AURELITH_EMBEDDING_PROVIDER", "empty embedding vector");
        }
        vectors.push(values);
      }
    }
    return vectors;
  }
}

export type EmbeddingProviderId = "vertex" | "disabled";

export interface EmbeddingEnv {
  readonly AURELITH_EMBEDDING_PROVIDER?: string;
  readonly AURELITH_EMBEDDING_MODEL?: string;
  readonly AURELITH_VERTEX_LOCATION?: string;
  readonly AURELITH_PROJECT_ID?: string;
  readonly GCLOUD_PROJECT?: string;
  readonly GOOGLE_CLOUD_PROJECT?: string;
}

/**
 * Resolves the configured provider id without constructing a client (cheap enough
 * for a per-request degradation check).
 */
export function configuredEmbeddingProviderId(
  env: EmbeddingEnv = process.env as EmbeddingEnv,
): EmbeddingProviderId {
  const configured = (env.AURELITH_EMBEDDING_PROVIDER ?? "").trim().toLowerCase();
  if (configured === "" || configured === "disabled") return "disabled";
  if (configured === "vertex") return "vertex";
  throw new ConfigurationError(
    "AURELITH_EMBEDDING_PROVIDER",
    `unknown provider "${configured}" (expected "vertex" or "disabled")`,
  );
}

/**
 * Provider selection is explicit: an unset or unknown value means "disabled",
 * never an implicit network call.
 */
export function createEmbeddingProvider(env: EmbeddingEnv = process.env as EmbeddingEnv): EmbeddingProvider {
  const configured = (env.AURELITH_EMBEDDING_PROVIDER ?? "").trim().toLowerCase();
  if (configured === "" || configured === "disabled") return new DisabledEmbeddingProvider();
  if (configured !== "vertex") {
    throw new ConfigurationError(
      "AURELITH_EMBEDDING_PROVIDER",
      `unknown provider "${configured}" (expected "vertex" or "disabled")`,
    );
  }

  const projectId = env.AURELITH_PROJECT_ID ?? env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT;
  if (projectId === undefined || projectId.trim() === "") {
    throw new ConfigurationError(
      "AURELITH_PROJECT_ID",
      "required by the vertex embedding provider",
    );
  }
  const location = env.AURELITH_VERTEX_LOCATION ?? "us-central1";
  const model = env.AURELITH_EMBEDDING_MODEL ?? "text-embedding-004";
  return new VertexEmbeddingProvider({ projectId, location, model });
}

/** Cosine similarity; 0 for mismatched or empty vectors (never NaN). */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
