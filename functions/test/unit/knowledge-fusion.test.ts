import { describe, expect, it } from "vitest";
import { reciprocalRankFuse } from "../../src/knowledge/fusion";
import { DisabledReranker, VertexReranker, createReranker, rerankCandidates } from "../../src/knowledge/rerank";

describe("hybrid fusion", () => {
  it("fuses BM25 and cosine rankings with reciprocal rank fusion", () => {
    const fused = reciprocalRankFuse([
      [{ id: "a", score: 10 }, { id: "b", score: 8 }],
      [{ id: "b", score: 0.9 }, { id: "c", score: 0.8 }],
    ], 60);
    expect(fused.map((entry) => entry.id)).toEqual(["b", "a", "c"]);
    expect(fused[0]?.score).toBeCloseTo(2 / 61);
  });

  it("omits zero-score vector misses and is deterministic", () => {
    expect(reciprocalRankFuse([[{ id: "a", score: 1 }], [{ id: "b", score: 0 }]], 60))
      .toEqual([{ id: "a", score: 1 / 61 }]);
  });
});

describe("reranking seam", () => {
  it("uses a configured Vertex reranker and validates real provider scores", async () => {
    const client = { models: { generateContent: async (request: unknown) => {
      expect(JSON.stringify(request)).toContain("alpha");
      return { text: "[0.2,0.9]" };
    } } };
    const reranker = new VertexReranker({ projectId: "p", client: client as never });
    const result = await rerankCandidates("query", [{ id: "a", text: "alpha" }, { id: "b", text: "beta" }], reranker);
    expect(result.status).toBe("ranked");
    expect(result.provider).toBe("vertex");
    expect(result.candidates.map((candidate) => candidate.id)).toEqual(["b", "a"]);
    expect(createReranker({ AURELITH_RERANK_PROVIDER: "disabled" } as NodeJS.ProcessEnv).id).toBe("disabled");
  });

  it("is explicitly disabled rather than inventing relevance scores", async () => {
    const result = await rerankCandidates("query", [{ id: "a", text: "alpha" }], new DisabledReranker());
    expect(result).toEqual({
      status: "disabled",
      provider: "disabled",
      candidates: [{ id: "a", text: "alpha" }],
    });
  });
});
