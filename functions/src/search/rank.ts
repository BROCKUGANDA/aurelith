/**
 * Unified-search ranking (pure).
 *
 * Ranking is field-weighted lexical scoring over the *stored* text only:
 *   - exact query term in the title: ×3, in the body: ×1 (plus a log term-
 *     frequency bonus, so repetition helps but does not dominate);
 *   - the last query token also matches as a prefix (partial words work while
 *     typing); a prefix match is worth half of an exact match, title ×1.5 and
 *     body ×0.5 after the field weight;
 *   - ties break deterministically by kind, then id.
 *
 * The tokenizer is imported from the knowledge BM25 module — search and
 * retrieval must segment identically or phrase results drift apart.
 */
import { AurelithError } from "../lib/errors";
import { tokenize } from "../knowledge/bm25";

export const SEARCH_KINDS = [
  "conversations",
  "documents",
  "tasks",
  "agents",
  "workflows",
  "collections",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export const SEARCH_SNIPPET_CHARS = 200;
export const TITLE_WEIGHT = 3;
export const BODY_WEIGHT = 1;
export const PREFIX_FACTOR = 0.5;

export interface SearchCandidate {
  readonly kind: SearchKind;
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly updatedAtMs: number;
  readonly path: string;
}

export interface RankedHit {
  readonly kind: SearchKind;
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly updatedAtMs: number;
  readonly path: string;
}

export const APP_PATHS: Readonly<Record<SearchKind, (id: string) => string>> = {
  conversations: (id) => `/app/intelligence?conversation=${encodeURIComponent(id)}`,
  documents: (id) => `/app/documents/${encodeURIComponent(id)}`,
  tasks: (id) => `/app/tasks/${encodeURIComponent(id)}`,
  agents: (id) => `/app/agents/${encodeURIComponent(id)}`,
  workflows: (id) => `/app/workflows/${encodeURIComponent(id)}`,
  collections: (id) => `/app/knowledge/${encodeURIComponent(id)}`,
};

export function pathFor(kind: SearchKind, id: string): string {
  return APP_PATHS[kind](id);
}

function termScore(count: number): number {
  return count === 0 ? 0 : 1 + Math.log(count);
}

function countsOf(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Raw weighted score; exported so the ranking contract is testable directly. */
export function scoreCandidate(candidate: SearchCandidate, query: string): number {
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0) return 0;
  const last = terms[terms.length - 1] as string;
  const titleCounts = countsOf(tokenize(candidate.title));
  const bodyCounts = countsOf(tokenize(candidate.text));

  let score = 0;
  for (const term of terms) {
    score += TITLE_WEIGHT * termScore(titleCounts.get(term) ?? 0);
    score += BODY_WEIGHT * termScore(bodyCounts.get(term) ?? 0);
  }

  // Prefix behaviour for the token the user is still typing.
  for (const [token, count] of titleCounts) {
    if (token !== last && token.startsWith(last) && last.length >= 2) {
      score += TITLE_WEIGHT * PREFIX_FACTOR * termScore(count);
    }
  }
  for (const [token, count] of bodyCounts) {
    if (token !== last && token.startsWith(last) && last.length >= 2) {
      score += BODY_WEIGHT * PREFIX_FACTOR * termScore(count);
    }
  }
  return score;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Slice that never leaves half of a surrogate pair at either edge. */
function safeSlice(text: string, start: number, end: number): { text: string; shiftedStart: number } {
  let from = Math.max(0, Math.min(start, text.length));
  let to = Math.max(from, Math.min(end, text.length));
  if (from > 0 && isLowSurrogate(text.charCodeAt(from))) from += 1;
  if (to > from && isHighSurrogate(text.charCodeAt(to - 1))) to -= 1;
  return { text: text.slice(from, to), shiftedStart: from };
}

/**
 * ≤200-character window around the best match. Ellipses count toward the
 * budget, and the window is centred (60 chars of lead context) rather than
 * always starting at the match.
 */
export function buildSnippet(text: string, terms: readonly string[], limit = SEARCH_SNIPPET_CHARS): string {
  if (text.trim() === "") return "";
  const ordered = [...terms].filter((term) => term.length > 0).sort((a, b) => b.length - a.length);
  const haystack = text.toLowerCase();
  let matchIndex = -1;
  for (const term of ordered) {
    const found = haystack.indexOf(term);
    if (found >= 0) {
      matchIndex = found;
      break;
    }
  }
  if (ordered.length === 0) matchIndex = 0;
  const lead = 60;
  const start = matchIndex <= 0 ? 0 : Math.max(0, matchIndex - lead);
  const hasPrefix = start > 0;
  const hasSuffix = start + (limit - (hasPrefix ? 1 : 0)) < text.length;
  const budget = limit - (hasPrefix ? 1 : 0) - (hasSuffix ? 1 : 0);
  const taken = safeSlice(text, start, start + Math.max(1, budget));
  const body = taken.text.trim();
  if (body === "") return "";
  return `${hasPrefix ? "…" : ""}${body}${hasSuffix ? "…" : ""}`;
}

export function rankCandidates(
  candidates: readonly SearchCandidate[],
  query: string,
  limit = 25,
): RankedHit[] {
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0) {
    throw new AurelithError("DOCUMENT_INVALID", "Query contains no searchable terms.", {
      reason: "empty_query",
    });
  }
  const scored = candidates.map((candidate) => ({
    candidate,
    score: scoreCandidate(candidate, query),
  }));
  const hits = scored
    .filter((entry) => entry.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      const kindOrder = left.candidate.kind.localeCompare(right.candidate.kind);
      if (kindOrder !== 0) return kindOrder;
      return left.candidate.id.localeCompare(right.candidate.id);
    })
    .slice(0, limit)
    .map(({ candidate, score }) => ({
      kind: candidate.kind,
      id: candidate.id,
      title: candidate.title,
      snippet: buildSnippet(candidate.text, terms),
      score,
      updatedAtMs: candidate.updatedAtMs,
      path: candidate.path,
    }));
  return hits;
}
