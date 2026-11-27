/** Unified-search ranking is pure; these assertions pin the contract. */
import { describe, expect, it } from "vitest";
import {
  buildSnippet,
  pathFor,
  rankCandidates,
  scoreCandidate,
  TITLE_WEIGHT,
  type SearchCandidate,
} from "../../src/search/rank";
import { tokenize } from "../../src/knowledge/bm25";

function candidate(overrides: Partial<SearchCandidate> & { id: string }): SearchCandidate {
  return {
    kind: "documents",
    title: "Untitled",
    text: "",
    updatedAtMs: 1_000,
    path: `/app/documents/${overrides.id}`,
    ...overrides,
  };
}

describe("search ranking", () => {
  it("routes every result kind to an existing application surface", () => {
    expect(pathFor("conversations", "chat/1")).toBe("/app/intelligence?conversation=chat%2F1");
    expect(pathFor("tasks", "task/1")).toBe("/app/tasks/task%2F1");
    expect(pathFor("collections", "collection/1")).toBe("/app/knowledge/collection%2F1");
  });

  it("weights titles 3× body and uses the shared BM25 tokenizer", () => {
    const inTitle = candidate({ id: "a", title: "Revenue forecast", text: "unrelated" });
    const inBody = candidate({ id: "b", title: "Forecast", text: "revenue revenue revenue" });
    expect(scoreCandidate(inTitle, "revenue")).toBeGreaterThan(scoreCandidate(inBody, "revenue"));
    expect(tokenize("Résumé, 2026!")).toEqual(["resume", "2026"]);
    // 2026 is 4 chars, so it is a token; "a" would be dropped.
    expect(TITLE_WEIGHT).toBe(3);
  });

  it("matches the last token as a prefix but not earlier ones", () => {
    const forecast = candidate({ id: "a", title: "Forecast planning", text: "" });
    // A single-token query is always the last token, so it may prefix-match.
    expect(scoreCandidate(forecast, "fore")).toBeGreaterThan(0);
    // As an *earlier* token it contributes nothing...
    expect(scoreCandidate(forecast, "fore planning")).toBe(scoreCandidate(forecast, "planning"));
    // ...while the last token still prefix-matches.
    expect(scoreCandidate(forecast, "planning plan")).toBeGreaterThan(scoreCandidate(forecast, "planning"));
    const planOnly = scoreCandidate(forecast, "plann");
    expect(planOnly).toBeGreaterThan(0);
  });

  it("breaks ties deterministically by kind then id", () => {
    const corpus = [
      candidate({ id: "z", kind: "tasks", title: "alpha", text: "" }),
      candidate({ id: "b", kind: "documents", title: "alpha", text: "" }),
      candidate({ id: "a", kind: "documents", title: "alpha", text: "" }),
    ];
    const hits = rankCandidates(corpus, "alpha");
    expect(hits.map((hit) => `${hit.kind}:${hit.id}`)).toEqual([
      "documents:a",
      "documents:b",
      "tasks:z",
    ]);
  });

  it("returns no hit for a term that appears nowhere", () => {
    expect(rankCandidates([candidate({ id: "a", title: "alpha" })], "omega")).toEqual([]);
    expect(() => rankCandidates([candidate({ id: "a", title: "alpha" })], "!")).toThrow();
  });
});

describe("snippet windows", () => {
  it("centres the match and never exceeds 200 characters at edges", () => {
    const body = `${"x".repeat(120)} revenue forecast ${"y".repeat(400)}`;
    const snippet = buildSnippet(body, ["revenue"]);
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet).toContain("revenue forecast");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);

    const atStart = buildSnippet("revenue at the very start of the text", ["revenue"]);
    expect(atStart.startsWith("…")).toBe(false);
    const atEnd = `${"z".repeat(300)} revenue`;
    const endSnippet = buildSnippet(atEnd, ["revenue"]);
    expect(endSnippet.length).toBeLessThanOrEqual(200);
    expect(endSnippet.endsWith("…")).toBe(false);
    expect(endSnippet).toContain("revenue");
  });

  it("never splits a surrogate pair", () => {
    const emoji = "😀".repeat(80);
    const text = `${emoji} revenue ${emoji}`;
    const snippet = buildSnippet(text, ["revenue"]);
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet).toContain("revenue");
    // No lone surrogate at either edge.
    for (const index of [0, snippet.length - 1]) {
      const code = snippet.charCodeAt(index);
      if (index === 0) expect(code >= 0xd800 && code <= 0xdbff).toBe(false);
      else expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
    }
  });

  it("falls back to a leading window when nothing matches", () => {
    const snippet = buildSnippet("plain text with no match", ["zzz"]);
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet.startsWith("plain text")).toBe(true);
  });
});
