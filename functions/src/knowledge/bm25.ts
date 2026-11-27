/**
 * BM25 ranking (pure).
 *
 * Lexical retrieval is the baseline that always works: no embeddings, no model,
 * no network. Field boost: heading tokens count `headingBoost` times, so a match
 * in the section heading outranks the same term buried in body text.
 *
 * Parameters are the classical defaults (k1 = 1.5, b = 0.75). Ordering is
 * deterministic: score descending, then document id ascending.
 */

import { AurelithError } from "../lib/errors";

export interface Bm25Document {
  readonly id: string;
  readonly text: string;
  /** Heading path joined for indexing (optional). */
  readonly headingText?: string;
}

export interface Bm25Options {
  readonly k1?: number;
  readonly b?: number;
  readonly headingBoost?: number;
}

export interface Bm25Hit {
  readonly id: string;
  readonly score: number;
}

/** Lowercased alphanumeric tokens; punctuation is a separator, not content. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

export function bm25Rank(
  documents: readonly Bm25Document[],
  query: string,
  options: Bm25Options = {},
): Bm25Hit[] {
  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0) {
    // An empty query would score every document 0 and return noise.
    throw new AurelithError("DOCUMENT_INVALID", "Query contains no searchable terms.", {
      reason: "empty_query",
    });
  }
  if (documents.length === 0) return [];

  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;
  const headingBoost = options.headingBoost ?? 2;

  const termFrequencies = new Map<string, Map<string, number>>();
  const lengths = new Map<string, number>();
  const documentFrequency = new Map<string, number>();

  for (const document of documents) {
    const bodyTokens = tokenize(document.text);
    const headingTokens = tokenize(document.headingText ?? "");
    const frequencies = new Map<string, number>();
    for (const token of bodyTokens) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }
    for (const token of headingTokens) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + headingBoost);
    }
    termFrequencies.set(document.id, frequencies);
    lengths.set(document.id, bodyTokens.length + headingTokens.length);

    for (const term of queryTerms) {
      if ((frequencies.get(term) ?? 0) > 0) {
        documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
      }
    }
  }

  const totalLength = [...lengths.values()].reduce((sum, length) => sum + length, 0);
  const averageLength = totalLength === 0 ? 1 : totalLength / documents.length;
  const N = documents.length;

  const hits: Bm25Hit[] = [];
  for (const document of documents) {
    const frequencies = termFrequencies.get(document.id);
    const length = lengths.get(document.id) ?? 0;
    if (frequencies === undefined) continue;

    let score = 0;
    for (const term of queryTerms) {
      const tf = frequencies.get(term) ?? 0;
      if (tf === 0) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const denominator = tf + k1 * (1 - b + (b * length) / averageLength);
      score += idf * ((tf * (k1 + 1)) / denominator);
    }
    if (score > 0) hits.push({ id: document.id, score });
  }

  hits.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.id.localeCompare(right.id);
  });
  return hits;
}
