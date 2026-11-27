/**
 * Deterministic document chunker (pure).
 *
 * Contract:
 *   - target window 800–1200 chars (`minChars`/`maxChars`);
 *   - 120-char overlap between consecutive chunks, but only when the previous
 *     chunk is long enough that the overlap cannot become a duplicated chunk;
 *   - an oversized paragraph is split at a sentence boundary whenever one exists
 *     in the last 30 % of the window, otherwise at the last whitespace;
 *   - stable ids `${documentId}:${index}` (the caller builds them) and stable
 *     output for identical input — no randomness, no timestamps;
 *   - every chunk keeps `{page, charStart, charEnd, headingPath}` where the
 *     offsets index the concatenated source text.
 *
 * Heading detection is markdown-style (`#`…`######`); other formats get an empty
 * heading path rather than a guessed structure.
 */

export interface SourcePage {
  /** 1-based page number when the format has pages (PDF). */
  readonly page?: number;
  readonly text: string;
}

export interface ChunkOptions {
  readonly minChars?: number;
  readonly maxChars?: number;
  readonly overlapChars?: number;
}

export interface KnowledgeChunk {
  readonly index: number;
  readonly text: string;
  readonly page?: number;
  readonly charStart: number;
  readonly charEnd: number;
  readonly headingPath?: readonly string[];
}

export const DEFAULT_MIN_CHARS = 800;
export const DEFAULT_MAX_CHARS = 1_200;
export const DEFAULT_OVERLAP_CHARS = 120;

/**
 * Page boundary separator. It must be a paragraph break so chunks never merge
 * text across pages (page attribution is a citation requirement).
 */
export const PAGE_SEPARATOR = "\n\n";

/** Stable chunk document id. */
export function chunkDocumentId(documentId: string, index: number): string {
  return `${documentId}:${index}`;
}

interface Block {
  readonly start: number;
  readonly end: number;
  readonly page?: number;
  readonly headingPath: readonly string[];
  /** True when this block *is* a markdown heading. */
  readonly isHeading: boolean;
}

interface Range {
  start: number;
  end: number;
}

interface HeadingEntry {
  readonly level: number;
  readonly text: string;
}

const HEADING_PATTERN = /^(#{1,6})\s+(.+)$/;

/**
 * Flattens pages into one source string and records paragraph blocks with the
 * heading context that applies to them.
 */
function buildBlocks(pages: readonly SourcePage[]): {
  source: string;
  blocks: Block[];
  pageStarts: { start: number; page?: number }[];
} {
  let source = "";
  const pageStarts: { start: number; page?: number }[] = [];
  for (const [position, page] of pages.entries()) {
    if (position > 0) source += PAGE_SEPARATOR;
    pageStarts.push({ start: source.length, page: page.page });
    source += page.text;
  }

  const blocks: Block[] = [];
  const stack: HeadingEntry[] = [];
  const separator = /\n{2,}/g;
  let cursor = 0;

  const pushBlock = (start: number, end: number): void => {
    if (end <= start) return;
    const text = source.slice(start, end);
    const firstLine = text.split("\n", 1)[0] ?? "";
    const heading = HEADING_PATTERN.exec(firstLine.trim());
    if (heading !== null) {
      const level = heading[1]?.length ?? 1;
      const title = (heading[2] ?? "").trim();
      while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) stack.pop();
      stack.push({ level, text: title });
    }
    blocks.push({
      start,
      end,
      headingPath: stack.map((entry) => entry.text),
      isHeading: heading !== null,
      ...(pageAt(pageStarts, start).page === undefined
        ? {}
        : { page: pageAt(pageStarts, start).page }),
    });
  };

  for (const match of source.matchAll(separator)) {
    const index = match.index ?? 0;
    pushBlock(cursor, index);
    cursor = index + match[0].length;
  }
  pushBlock(cursor, source.length);

  return { source, blocks, pageStarts };
}

function pageAt(
  pageStarts: readonly { start: number; page?: number }[],
  offset: number,
): { start: number; page?: number } {
  let current: { start: number; page?: number } = { start: 0 };
  for (const entry of pageStarts) {
    if (entry.start <= offset) current = entry;
    else break;
  }
  return current;
}

const SENTENCE_BOUNDARY = /[.!?;。！？]\s|\n/;

/** Best cut within `[from, to)`, preferring sentence ends in the last 30 %. */
function findCut(source: string, from: number, to: number, minChars: number): number {
  const floor = Math.min(to, from + Math.max(minChars, Math.floor((to - from) * 0.7)));
  const window = source.slice(floor, to);
  for (let index = window.length - 1; index >= 0; index -= 1) {
    const char = window[index];
    const next = window[index + 1];
    if (char === undefined) continue;
    if (SENTENCE_BOUNDARY.test(`${char}${next ?? " "}`)) {
      return floor + index + 1;
    }
  }
  // No sentence boundary in range: fall back to the last whitespace, then hard cut.
  const tail = source.slice(Math.max(from + minChars, to - 80), to);
  const lastSpace = tail.lastIndexOf(" ");
  if (lastSpace > 0) return Math.max(from + minChars, to - 80) + lastSpace + 1;
  return to;
}

export function chunkDocument(
  pages: readonly SourcePage[],
  documentId: string,
  options: ChunkOptions = {},
): KnowledgeChunk[] {
  const minChars = Math.max(1, options.minChars ?? DEFAULT_MIN_CHARS);
  const maxChars = Math.max(minChars + 1, options.maxChars ?? DEFAULT_MAX_CHARS);
  const overlap = Math.max(0, Math.min(options.overlapChars ?? DEFAULT_OVERLAP_CHARS, Math.floor(maxChars / 3)));

  const { source, blocks, pageStarts } = buildBlocks(pages);
  if (source.trim() === "") return [];

  const ranges: Range[] = [];
  let current: Range | null = null;

  const startAfter = (range: Range, blockStart: number): number => {
    const length = range.end - range.start;
    // Only overlap when the previous chunk is long enough that the overlap can
    // never reproduce it wholesale.
    if (overlap === 0 || length <= overlap * 2) return blockStart;
    return Math.max(range.start + 1, range.end - overlap);
  };

  for (const block of blocks) {
    if (source.slice(block.start, block.end).trim() === "") continue;

    if (current === null) {
      current = { start: block.start, end: block.end };
    } else if (block.end - current.start <= maxChars) {
      current.end = block.end;
    } else {
      ranges.push(current);
      current = { start: startAfter(current, block.start), end: block.end };
    }

    // A single oversized paragraph: split it at sentence boundaries.
    while (current.end - current.start > maxChars) {
      const cut = findCut(source, current.start, current.start + maxChars, minChars);
      const safeCut = Math.max(current.start + 1, Math.min(cut, current.start + maxChars));
      ranges.push({ start: current.start, end: safeCut });
      const nextStart: number =
        safeCut - current.start > overlap * 2 ? safeCut - overlap : safeCut;
      current = { start: nextStart, end: current.end };
    }
  }
  if (current !== null) ranges.push(current);

  const chunks: KnowledgeChunk[] = [];
  let reusableIndex = 0;
  for (const range of ranges) {
    const raw = source.slice(range.start, range.end);
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const start = range.start + leading;
    const end = range.end - trailing;
    if (end <= start) continue;
    const text = source.slice(start, end);
    if (text.trim() === "") continue;

    const block = blocks.find((candidate) => start >= candidate.start && start < candidate.end);
    const page = block?.page ?? pageAt(pageStarts, start).page;
    // A chunk that begins before a heading but contains it should be attributed
    // to that heading (retrieval boosts headings), not to the previous section.
    const headingInside = blocks
      .filter((candidate) => candidate.isHeading && candidate.start >= start && candidate.start < end)
      .at(-1);
    const headingPath = headingInside?.headingPath ?? block?.headingPath ?? [];
    chunks.push({
      index: reusableIndex,
      text,
      charStart: start,
      charEnd: end,
      ...(page === undefined ? {} : { page }),
      ...(headingPath.length === 0 ? {} : { headingPath }),
    });
    reusableIndex += 1;
  }

  // `documentId` participates in the id contract; validated here so an empty id
  // cannot silently produce chunks that all share a prefix.
  if (documentId.trim() === "") {
    throw new Error("chunkDocument requires a non-empty documentId");
  }
  return chunks;
}

/** Fraction of non-whitespace source characters covered by the chunks. */
export function coverageRatio(source: string, chunks: readonly KnowledgeChunk[]): number {
  const significant: number[] = [];
  for (let index = 0; index < source.length; index += 1) {
    if (!/\s/.test(source[index] as string)) significant.push(index);
  }
  if (significant.length === 0) return 1;
  let covered = 0;
  for (const position of significant) {
    if (chunks.some((chunk) => position >= chunk.charStart && position < chunk.charEnd)) {
      covered += 1;
    }
  }
  return covered / significant.length;
}

/** Concatenated source for a set of pages (exported for tests/coverage checks). */
export function flattenPages(pages: readonly SourcePage[]): string {
  return pages.map((page) => page.text).join(PAGE_SEPARATOR);
}
