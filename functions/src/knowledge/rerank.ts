import { GoogleGenAI } from "@google/genai";
import { AurelithError, ConfigurationError } from "../lib/errors";

export interface RerankCandidate {
  readonly id: string;
  readonly text: string;
}
export interface Reranker {
  readonly id: "vertex" | "disabled";
  readonly configured: boolean;
  rerank(query: string, candidates: readonly RerankCandidate[]): Promise<readonly number[]>;
}
export class DisabledReranker implements Reranker {
  readonly id = "disabled" as const;
  readonly configured = false;
  async rerank(): Promise<readonly number[]> {
    throw new ConfigurationError("AURELITH_RERANK_PROVIDER", "reranking is disabled");
  }
}
export class VertexReranker implements Reranker {
  readonly id = "vertex" as const;
  readonly configured = true;
  readonly #client: GoogleGenAI;
  readonly #model: string;
  constructor(options: { projectId: string; location?: string; model?: string; client?: GoogleGenAI }) {
    this.#client = options.client ?? new GoogleGenAI({ vertexai: true, project: options.projectId, location: options.location ?? "us-central1" });
    this.#model = options.model ?? "gemini-3.8-flash";
  }
  async rerank(query: string, candidates: readonly RerankCandidate[]): Promise<readonly number[]> {
    const response = await this.#client.models.generateContent({
      model: this.#model,
      contents: [`Rate each passage's relevance to the query from 0 to 1. Return only a JSON array of numbers in input order.\nQuery: ${query}\nPassages: ${JSON.stringify(candidates.map((candidate) => candidate.text))}`],
      config: { temperature: 0, maxOutputTokens: 256 },
    });
    let parsed: unknown;
    try { parsed = JSON.parse(response.text ?? ""); } catch {
      throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "rerank_invalid_response" });
    }
    if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "rerank_invalid_response" });
    }
    return parsed as number[];
  }
}

export function createReranker(env: NodeJS.ProcessEnv = process.env): Reranker {
  const choice = (env["AURELITH_RERANK_PROVIDER"] ?? "disabled").trim().toLowerCase();
  if (choice === "" || choice === "disabled") return new DisabledReranker();
  if (choice !== "vertex") throw new ConfigurationError("AURELITH_RERANK_PROVIDER", `unknown provider ${choice}`);
  const projectId = env["AURELITH_PROJECT_ID"] ?? env["GCLOUD_PROJECT"] ?? env["GOOGLE_CLOUD_PROJECT"];
  if (projectId === undefined || projectId.trim() === "") throw new ConfigurationError("AURELITH_PROJECT_ID", "required by vertex reranker");
  return new VertexReranker({ projectId, location: env["AURELITH_VERTEX_LOCATION"], model: env["AURELITH_RERANK_MODEL"] });
}

export type RerankResult =
  | { readonly status: "disabled"; readonly provider: "disabled"; readonly candidates: readonly RerankCandidate[] }
  | { readonly status: "ranked"; readonly provider: string; readonly candidates: readonly RerankCandidate[]; readonly scores: readonly number[] };

export async function rerankCandidates(
  query: string,
  candidates: readonly RerankCandidate[],
  reranker: Reranker,
): Promise<RerankResult> {
  if (!reranker.configured) return { status: "disabled", provider: "disabled", candidates };
  const scores = await reranker.rerank(query, candidates);
  if (scores.length !== candidates.length || scores.some((score) => !Number.isFinite(score))) {
    throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "rerank_shape_mismatch" });
  }
  const order = candidates.map((candidate, index) => ({ candidate, score: scores[index] ?? 0, index }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  return {
    status: "ranked", provider: reranker.id, candidates: order.map(({ candidate }) => candidate),
    scores: order.map(({ score }) => score),
  };
}
