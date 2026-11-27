import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MIN_CHARS,
  DEFAULT_OVERLAP_CHARS,
  chunkDocument,
  chunkDocumentId,
  coverageRatio,
  flattenPages,
  type KnowledgeChunk,
  type SourcePage,
} from "../../src/knowledge/chunk";

/** Deterministic PRNG so property cases are reproducible. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const WORDS = [
  "retrieval", "augmented", "generation", "chunk", "overlap", "sentence", "boundary",
  "tenant", "embedding", "vector", "index", "ingest", "parse", "summary", "policy",
];

function sentence(random: () => number, words = 8): string {
  const parts: string[] = [];
  for (let index = 0; index < words; index += 1) {
    parts.push(WORDS[Math.floor(random() * WORDS.length)] ?? "word");
  }
  return `${parts.join(" ")}.`;
}

function generateDocument(seed: number): string {
  const random = lcg(seed);
  const paragraphs: string[] = [];
  const paragraphCount = 1 + Math.floor(random() * 8);
  for (let index = 0; index < paragraphCount; index += 1) {
    const roll = random();
    if (roll < 0.15) {
      const level = 1 + Math.floor(random() * 3);
      paragraphs.push(`${"#".repeat(level)} Section ${index}`);
      continue;
    }
    const sentenceCount = roll < 0.3 ? 40 : 1 + Math.floor(random() * 6);
    const sentences: string[] = [];
    for (let j = 0; j < sentenceCount; j += 1) sentences.push(sentence(random));
    paragraphs.push(sentences.join(" "));
  }
  return paragraphs.join("\n\n");
}

describe("basic behaviour", () => {
  it("returns nothing for an empty document", () => {
    expect(chunkDocument([{ text: "   \n\n  " }], "doc-1")).toEqual([]);
  });

  it("indexes chunks from zero and builds stable ids", () => {
    const chunks = chunkDocument([{ text: generateDocument(7) }], "doc-1");
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.map((chunk) => chunk.index)).toEqual(chunks.map((_, index) => index));
    expect(chunkDocumentId("doc-1", 3)).toBe("doc-1:3");
  });

  it("is deterministic across runs", () => {
    const pages = [{ text: generateDocument(11) }];
    expect(chunkDocument(pages, "doc-1")).toEqual(chunkDocument(pages, "doc-1"));
  });

  it("offsets address the exact chunk text", () => {
    const pages = [{ text: generateDocument(3) }];
    const source = flattenPages(pages);
    for (const chunk of chunkDocument(pages, "doc-1")) {
      expect(source.slice(chunk.charStart, chunk.charEnd)).toBe(chunk.text);
    }
  });

  it("keeps page numbers for paged formats", () => {
    const pages: SourcePage[] = [
      { page: 1, text: sentence(lcg(1), 30) },
      { page: 2, text: sentence(lcg(2), 30) },
    ];
    // Force one chunk per page so the page of the chunk start is unambiguous.
    const chunks = chunkDocument(pages, "doc-2", { minChars: 50, maxChars: 120, overlapChars: 0 });
    expect(chunks.every((chunk) => chunk.page === 1 || chunk.page === 2)).toBe(true);
    expect(new Set(chunks.map((chunk) => chunk.page)).size).toBe(2);
  });

  it("records the heading path in effect", () => {
    const chunks = chunkDocument(
      [{ text: "# Handbook\n\nIntro paragraph about policy.\n\n## Billing\n\nBilling details here." }],
      "doc-3",
      { minChars: 10, maxChars: 60 },
    );
    const billing = chunks.find((chunk) => chunk.text.includes("Billing details"));
    expect(billing?.headingPath).toEqual(["Handbook", "Billing"]);
  });

  it("prefers a sentence boundary in the last 30 % of the window", () => {
    const head = "a".repeat(1020);
    const text = `${head} end. ${"b".repeat(400)}`;
    const chunks = chunkDocument([{ text }], "doc-4", {
      minChars: 200,
      maxChars: 1_200,
      overlapChars: 0,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.text.endsWith("end.")).toBe(true);
  });

  it("falls back to whitespace when no sentence boundary exists", () => {
    const text = `${"word ".repeat(400)}tail`;
    const chunks = chunkDocument([{ text }], "doc-5", {
      minChars: 100,
      maxChars: 300,
      overlapChars: 0,
    });
    for (const chunk of chunks) {
      expect(chunk.text.endsWith("word") || chunk.text.endsWith("tail")).toBe(true);
    }
  });
});

describe("property invariants over generated corpora", () => {
  const seeds = Array.from({ length: 40 }, (_, index) => index + 1);

  it("never exceeds the maximum chunk size", () => {
    for (const seed of seeds) {
      const pages = [{ text: generateDocument(seed) }];
      for (const chunk of chunkDocument(pages, `doc-${seed}`)) {
        expect(chunk.text.length, `seed ${seed}`).toBeLessThanOrEqual(DEFAULT_MAX_CHARS);
      }
    }
  });

  it("covers at least 98 % of non-whitespace source text", () => {
    for (const seed of seeds) {
      const pages = [{ text: generateDocument(seed) }];
      const chunks = chunkDocument(pages, `doc-${seed}`);
      expect(coverageRatio(flattenPages(pages), chunks), `seed ${seed}`).toBeGreaterThanOrEqual(0.98);
    }
  });

  it("never produces an empty chunk", () => {
    for (const seed of seeds) {
      const pages = [{ text: generateDocument(seed) }];
      for (const chunk of chunkDocument(pages, `doc-${seed}`)) {
        expect(chunk.text.length).toBeGreaterThan(0);
      }
    }
  });

  it("never duplicates a whole chunk through the overlap", () => {
    for (const seed of seeds) {
      const pages = [{ text: generateDocument(seed) }];
      const chunks = chunkDocument(pages, `doc-${seed}`);
      for (let i = 0; i < chunks.length; i += 1) {
        for (let j = 0; j < chunks.length; j += 1) {
          if (i === j) continue;
          const smaller = chunks[i] as KnowledgeChunk;
          const larger = chunks[j] as KnowledgeChunk;
          if (smaller.text.length >= larger.text.length) continue;
          expect(larger.text.includes(smaller.text), `seed ${seed}: chunk ${i} inside ${j}`).toBe(
            false,
          );
        }
      }
    }
  });

  it("carries an overlap prefix shorter than the previous chunk", () => {
    for (const seed of seeds) {
      const chunks = chunkDocument([{ text: generateDocument(seed) }], `doc-${seed}`);
      for (let index = 1; index < chunks.length; index += 1) {
        const previous = chunks[index - 1] as KnowledgeChunk;
        const current = chunks[index] as KnowledgeChunk;
        if (previous.text.length <= DEFAULT_OVERLAP_CHARS * 2) continue;
        const tail = previous.text.slice(previous.text.length - DEFAULT_OVERLAP_CHARS).trimStart();
        expect(current.text.includes(tail.slice(0, 40))).toBe(true);
        // The copied slice is strictly shorter than the chunk it came from.
        expect(current.text.length).toBeGreaterThan(DEFAULT_OVERLAP_CHARS);
      }
    }
  });
});

describe("configuration", () => {
  it("defaults match the contract (800–1200, 120 overlap)", () => {
    expect(DEFAULT_MIN_CHARS).toBe(800);
    expect(DEFAULT_MAX_CHARS).toBe(1_200);
    expect(DEFAULT_OVERLAP_CHARS).toBe(120);
  });

  it("respects explicit bounds", () => {
    const longText = Array.from({ length: 10 }, (_, index) =>
      sentence(lcg(index + 100), 25),
    ).join(" ");
    const chunks = chunkDocument([{ text: longText }], "doc-x", {
      minChars: 100,
      maxChars: 250,
      overlapChars: 20,
    });
    for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(250);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it("requires a document id", () => {
    expect(() => chunkDocument([{ text: "hello" }], "  ")).toThrow(/documentId/);
  });
});
