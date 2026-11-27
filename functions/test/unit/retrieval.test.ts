import { describe, expect, it } from "vitest";
import { bm25Rank, tokenize } from "../../src/knowledge/bm25";
import { cosineSimilarity } from "../../src/knowledge/embed";
import {
  CANDIDATE_LIMIT,
  assertCandidateLimit,
  resolveRetrievalMode,
} from "../../src/knowledge/retrieve";

const CORPUS = [
  {
    id: "chunk-a",
    text: "The billing policy explains how invoices are generated for each subscription period.",
    headingText: "Billing",
  },
  {
    id: "chunk-b",
    text: "Retrieval augmented generation combines a lexical index with a vector store and citations.",
    headingText: "Retrieval",
  },
  {
    id: "chunk-c",
    text: "Tenant isolation is enforced by membership checks on every read and write.",
    headingText: "Security",
  },
];

describe("tokenize", () => {
  it("lowercases, strips accents and drops single characters", () => {
    expect(tokenize("Billing, INVOICES and a Ünïcode")).toEqual([
      "billing",
      "invoices",
      "and",
      "unicode",
    ]);
  });

  it("handles punctuation-only input", () => {
    expect(tokenize("... --- !!!")).toEqual([]);
  });
});

describe("bm25 ranking", () => {
  it("ranks the document containing the term first and omits non-matches", () => {
    const hits = bm25Rank(CORPUS, "invoices");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe("chunk-a");
    expect(hits[0]?.score).toBeGreaterThan(0);
  });

  it("is deterministic, with id ascending on ties", () => {
    const first = bm25Rank(CORPUS, "the");
    const second = bm25Rank(CORPUS, "the");
    expect(first).toEqual(second);
    const scores = first.map((hit) => hit.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    for (let index = 1; index < first.length; index += 1) {
      const previous = first[index - 1];
      const current = first[index];
      if (previous !== undefined && current !== undefined && previous.score === current.score) {
        expect(previous.id.localeCompare(current.id)).toBeLessThan(0);
      }
    }
  });

  it("lets a rare term dominate a ubiquitous one (IDF)", () => {
    const documents = [
      { id: "d1", text: "alpha beta gamma" },
      { id: "d2", text: "alpha beta delta" },
      { id: "d3", text: "alpha beta epsilon" },
      { id: "d4", text: "alpha zeta unique" },
    ];
    const mixed = bm25Rank(documents, "alpha unique");
    expect(mixed[0]?.id).toBe("d4");
    expect(mixed.map((hit) => hit.id)).toContain("d1");
  });

  it("boosts heading matches above body matches", () => {
    const documents = [
      { id: "heading", text: "unrelated body content about nothing", headingText: "Payments" },
      { id: "body", text: "payments payments appear twice in this body", headingText: "" },
    ];
    expect(bm25Rank(documents, "payments")[0]?.id).toBe("heading");
  });

  it("returns nothing for an empty corpus", () => {
    expect(bm25Rank([], "billing")).toEqual([]);
  });

  it("rejects an empty query instead of ranking noise", () => {
    expect(() => bm25Rank(CORPUS, "   ")).toThrow(
      expect.objectContaining({ code: "DOCUMENT_INVALID" }),
    );
    expect(() => bm25Rank(CORPUS, "!!!")).toThrow(/searchable terms/);
  });
});

describe("cosine similarity", () => {
  it("is 1 for identical vectors and 0 for orthogonal ones", () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
  });

  it("never returns NaN for empty or mismatched vectors", () => {
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe("retrieval degradation matrix", () => {
  it("lexical is always honoured and never degraded", () => {
    for (const providerId of ["vertex", "disabled"]) {
      for (const embeddedCount of [0, 5]) {
        expect(
          resolveRetrievalMode({ requested: "lexical", providerId, embeddedCount, candidateCount: 5 }),
        ).toEqual({ mode: "lexical", degraded: false });
      }
    }
  });

  it("auto degrades to lexical when embeddings are unavailable", () => {
    for (const providerId of ["disabled", "vertex"]) {
      expect(
        resolveRetrievalMode({
          requested: "auto",
          providerId,
          embeddedCount: 0,
          candidateCount: 10,
        }),
      ).toEqual({ mode: "lexical", degraded: true, reason: "embeddings_unavailable" });
    }
  });

  it("auto uses semantic when every candidate is embedded", () => {
    expect(
      resolveRetrievalMode({
        requested: "auto",
        providerId: "vertex",
        embeddedCount: 10,
        candidateCount: 10,
      }),
    ).toEqual({ mode: "semantic", degraded: false });
  });

  it("auto reports partial embeddings rather than pretending", () => {
    expect(
      resolveRetrievalMode({
        requested: "auto",
        providerId: "vertex",
        embeddedCount: 4,
        candidateCount: 10,
      }),
    ).toEqual({ mode: "semantic", degraded: true, reason: "partial_embeddings" });
  });

  it("explicit semantic fails instead of silently downgrading", () => {
    for (const [providerId, embeddedCount] of [
      ["disabled", 0],
      ["disabled", 5],
      ["vertex", 0],
    ] as const) {
      expect(() =>
        resolveRetrievalMode({ requested: "semantic", providerId, embeddedCount, candidateCount: 5 }),
      ).toThrow(expect.objectContaining({ code: "MODEL_UNAVAILABLE" }));
    }
  });

  it("explicit semantic succeeds when embeddings exist", () => {
    expect(
      resolveRetrievalMode({
        requested: "semantic",
        providerId: "vertex",
        embeddedCount: 5,
        candidateCount: 5,
      }),
    ).toEqual({ mode: "semantic", degraded: false });
  });
});

describe("candidate limit", () => {
  it("accepts up to the documented limit", () => {
    expect(CANDIDATE_LIMIT).toBe(20_000);
    expect(() => assertCandidateLimit(0)).not.toThrow();
    expect(() => assertCandidateLimit(CANDIDATE_LIMIT)).not.toThrow();
  });

  it("refuses oversized candidate sets with narrowing guidance", () => {
    try {
      assertCandidateLimit(CANDIDATE_LIMIT + 1);
      expect.unreachable("should have thrown");
    } catch (error) {
      const typed = error as {
        code: string;
        details: { reason: string; diagnostics: Record<string, number> };
      };
      expect(typed.code).toBe("DOCUMENT_INVALID");
      expect(typed.details.reason).toBe("candidate_limit_exceeded");
      expect(typed.details.diagnostics["limit"]).toBe(CANDIDATE_LIMIT);
    }
  });
});
