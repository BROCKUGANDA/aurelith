"use client";

import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { retrievalResponseSchema, retrievalResultSchema } from "@/lib/data/schemas";
import type { EnforcedRetrievalResult } from "@/lib/inference/egress";

export type RetrievalResult = z.infer<typeof retrievalResultSchema> & { readonly timestampMs?: number };
export type RetrievalResponse = z.infer<typeof mediaRetrievalResponseSchema>;

const mediaRetrievalResultSchema = retrievalResultSchema.extend({
  timestampMs: z.number().int().nonnegative().optional(),
});
const mediaRetrievalResponseSchema = retrievalResponseSchema.extend({
  results: z.array(mediaRetrievalResultSchema),
});

export type RetrievalMode = "auto" | "lexical" | "semantic";

export interface RetrieveKnowledgeInput {
  readonly orgId: string;
  readonly query: string;
  readonly mode: RetrievalMode;
  readonly k?: number;
  readonly collectionId?: string;
}

/**
 * `retrieveKnowledge` callable (functions/src/knowledge/retrieve.ts). The
 * response is parsed: a shape breach is a typed error, not a silent degrade.
 */
export async function retrieveKnowledge(input: RetrieveKnowledgeInput): Promise<RetrievalResponse> {
  const request = {
    orgId: input.orgId,
    query: input.query.trim(),
    mode: input.mode,
    ...(input.k === undefined ? {} : { k: input.k }),
    ...(input.collectionId === undefined ? {} : { collectionId: input.collectionId }),
  };

  const raw = await callFunction<typeof request, unknown>("retrieveKnowledge", request);
  const parsed = mediaRetrievalResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "retrieval_shape_mismatch",
        fields: parsed.error.issues
          .map((issue) => issue.path.join("."))
          .slice(0, 6)
          .join(","),
      },
    });
  }
  return parsed.data;
}

export interface Citation {
  readonly index: number;
  readonly chunkId: string;
  readonly documentId: string;
  readonly page: number | null;
  readonly charStart: number;
  readonly charEnd: number;
  readonly score: number;
  readonly timestampMs?: number;
  href: string;
}

/** Deep link: document view anchored to the chunk's own offset. */
export function citationLinks(response: {
  readonly results: readonly RetrievalResult[];
}): Citation[] {
  return response.results.map((result, index) => ({
    index: index + 1,
    chunkId: result.chunkId,
    documentId: result.documentId,
    page: result.page ?? null,
    charStart: result.charStart,
    charEnd: result.charEnd,
    score: result.score,
    ...(result.timestampMs === undefined ? {} : { timestampMs: result.timestampMs }),
    href: `/app/documents/${result.documentId}${result.timestampMs === undefined ? "" : `?t=${result.timestampMs}`}#chunk-${result.chunkId}`,
  }));
}

/**
 * Grounded prompt. The model is told to answer only from the numbered context
 * and to cite `[n]`; an answer without support must say so rather than invent.
 *
 * Results must be egress-annotated: passing raw retrieval rows is a type error,
 * so no caller can build a prompt before the collection policy is known.
 */
export function buildGroundedPrompt(input: {
  readonly question: string;
  readonly results: readonly EnforcedRetrievalResult[];
}): string {
  const context = input.results
    .map((result, index) => {
      const location =
        result.page === undefined
          ? `chars ${result.charStart}-${result.charEnd}`
          : `page ${result.page}`;
      return `[${index + 1}] (${location})\n${result.text}`;
    })
    .join("\n\n");

  return [
    "Answer the question using ONLY the numbered context below.",
    "Cite every claim with the matching [n] marker.",
    "If the context does not contain the answer, say exactly that and do not speculate.",
    "",
    "Context:",
    context.length === 0 ? "(no context retrieved)" : context,
    "",
    `Question: ${input.question}`,
  ].join("\n");
}

export const degradedReasonLabels: Readonly<Record<string, string>> = {
  embeddings_unavailable: "Embeddings are not configured, so retrieval ran lexically (BM25).",
  partial_embeddings: "Only part of this corpus has embeddings; ranking mixed lexical and vector.",
};
