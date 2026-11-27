import { consumeRateLimit } from "../guards/rate-limit";
import { recordExecutionUsage } from "../modules/usage";
/**
 * Knowledge retrieval callable.
 *
 * Two modes, one honest rule: the client is told which one it got.
 *   - `lexical` (BM25) always works and is the baseline;
 *   - `semantic` needs real embeddings. Under `auto` we degrade to lexical and
 *     set `degraded: true` with a reason; under an explicit `semantic` request we
 *     raise MODEL_UNAVAILABLE instead of silently answering with a weaker model.
 *
 * Candidate sets are bounded (20 000 chunks) and the refusal explains how to
 * narrow, rather than timing out.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { findActiveEntitlement, requireMember, requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { readNumber, readString } from "../lib/values";
import { bm25Rank } from "./bm25";
import { cosineSimilarity, createEmbeddingProvider, configuredEmbeddingProviderId } from "./embed";
import { reciprocalRankFuse } from "./fusion";
import { canAccessKnowledgeCollection, canAccessKnowledgeDocument } from "./access";
import { createReranker, rerankCandidates } from "./rerank";
import type { Caller } from "../lib/authz";

export const CANDIDATE_LIMIT = 20_000;
/** Paid capability: semantic (embedding) retrieval. Lexical stays available. */
export const SEMANTIC_SEARCH_ENTITLEMENT = "knowledge.semantic_search";

export const COLLECTION_EGRESS_POLICIES = ["local-only", "allow-cloud"] as const;
export type CollectionEgressPolicy = (typeof COLLECTION_EGRESS_POLICIES)[number];
export const MAX_UNRESOLVED_COLLECTION_IDS = 20;
/** Stable reason string; the client shows the refusal with this context. */
export const EGRESS_UNRESOLVED_REASON = "collection_egress_unresolved";

export function isCollectionEgressPolicy(value: unknown): value is CollectionEgressPolicy {
  return typeof value === "string" && (COLLECTION_EGRESS_POLICIES as readonly string[]).includes(value);
}

/** The part of a result that decides egress: its collection and that collection's policy. */
export interface EgressAnnotation {
  readonly collectionId?: string;
  readonly egress?: CollectionEgressPolicy;
}

export interface RetrievalEgressSummary {
  /** `local-only` if any contributing collection is; unresolvable is never cloud. */
  readonly egress: CollectionEgressPolicy;
  readonly egressUnresolved: boolean;
  readonly egressReason?: string;
  /** Bounded, sorted collection ids whose policy could not be established. */
  readonly unresolvedCollectionIds: readonly string[];
}

/**
 * Aggregate policy for one response. Missing tags are a refusal, not a default:
 * an unresolved collection makes the whole response `local-only`, and the ids
 * are echoed (bounded) so the caller can name what it could not resolve.
 * Results without a `collectionId` (older chunks) also count as unresolved.
 * An empty response has nothing to egress and is reported `local-only`.
 */
export function aggregateRetrievalEgress(
  results: readonly EgressAnnotation[],
): RetrievalEgressSummary {
  if (results.length === 0) {
    return { egress: "local-only", egressUnresolved: false, unresolvedCollectionIds: [] };
  }
  const unresolvedIds = new Set<string>();
  let unresolved = false;
  for (const result of results) {
    if (result.egress !== undefined) continue;
    unresolved = true;
    if (result.collectionId !== undefined) unresolvedIds.add(result.collectionId);
  }
  if (unresolved) {
    return {
      egress: "local-only",
      egressUnresolved: true,
      egressReason: EGRESS_UNRESOLVED_REASON,
      unresolvedCollectionIds: [...unresolvedIds].sort().slice(0, MAX_UNRESOLVED_COLLECTION_IDS),
    };
  }
  const localOnly = results.some((result) => result.egress === "local-only");
  return {
    egress: localOnly ? "local-only" : "allow-cloud",
    egressUnresolved: false,
    unresolvedCollectionIds: [],
  };
}

export type RetrievalRequestedMode = "auto" | "lexical" | "semantic";
export type RetrievalMode = "lexical" | "semantic";

export interface ModeResolution {
  readonly mode: RetrievalMode;
  readonly degraded: boolean;
  readonly reason?: string;
}

/**
 * Pure degradation matrix. `auto` degrades; explicit `semantic` fails.
 */
export function resolveRetrievalMode(params: {
  readonly requested: RetrievalRequestedMode;
  readonly providerId: string;
  readonly embeddedCount: number;
  readonly candidateCount: number;
}): ModeResolution {
  const embeddingsUsable = params.providerId !== "disabled" && params.embeddedCount > 0;

  if (params.requested === "lexical") {
    return { mode: "lexical", degraded: false };
  }

  if (params.requested === "semantic") {
    if (!embeddingsUsable) {
      throw new AurelithError(
        "MODEL_UNAVAILABLE",
        "Semantic retrieval is unavailable because no embeddings exist for this corpus.",
        {
          reason: "embeddings_unavailable",
          diagnostics: {
            provider: params.providerId,
            embeddedCount: params.embeddedCount,
            candidateCount: params.candidateCount,
          },
        },
      );
    }
    return {
      mode: "semantic",
      degraded: params.embeddedCount < params.candidateCount,
      ...(params.embeddedCount < params.candidateCount ? { reason: "partial_embeddings" } : {}),
    };
  }

  // auto
  if (!embeddingsUsable) {
    return { mode: "lexical", degraded: true, reason: "embeddings_unavailable" };
  }
  if (params.embeddedCount < params.candidateCount) {
    return { mode: "semantic", degraded: true, reason: "partial_embeddings" };
  }
  return { mode: "semantic", degraded: false };
}

export function assertCandidateLimit(candidateCount: number): void {
  if (candidateCount > CANDIDATE_LIMIT) {
    throw new AurelithError(
      "DOCUMENT_INVALID",
      `Too many candidate chunks (${candidateCount}); narrow the query.`,
      {
        reason: "candidate_limit_exceeded",
        diagnostics: { candidateCount, limit: CANDIDATE_LIMIT },
      },
    );
  }
}

interface CandidateChunk {
  readonly chunkId: string;
  readonly documentId: string;
  readonly collectionId?: string;
  readonly text: string;
  readonly page?: number;
  readonly charStart: number;
  readonly charEnd: number;
  readonly headingPath?: readonly string[];
  readonly headingText: string;
  readonly embedding?: readonly number[];
  readonly version?: number;
  readonly timestampMs?: number;
}

function readEmbedding(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const numbers: number[] = [];
  for (const entry of value) {
    if (typeof entry !== "number" || !Number.isFinite(entry)) return undefined;
    numbers.push(entry);
  }
  return numbers.length === 0 ? undefined : numbers;
}

function toCandidate(docId: string, data: Record<string, unknown>): CandidateChunk | null {
  const documentId = readString(data["documentId"]);
  const text = readString(data["text"]);
  const charStart = readNumber(data["charStart"]);
  const charEnd = readNumber(data["charEnd"]);
  if (documentId === undefined || text === undefined || charStart === undefined || charEnd === undefined) {
    return null;
  }
  const headingPath = Array.isArray(data["headingPath"])
    ? data["headingPath"].filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const embedding = readEmbedding(data["embedding"]);
  const page = readNumber(data["page"]);
  const collectionId = readString(data["collectionId"]);
  const version = readNumber(data["version"]);
  const timestampMs = readNumber(data["timestampMs"]);
  return {
    chunkId: docId,
    documentId,
    ...(collectionId === undefined ? {} : { collectionId }),
    text,
    charStart,
    charEnd,
    headingText: headingPath?.join(" ") ?? "",
    ...(page === undefined ? {} : { page }),
    ...(headingPath === undefined ? {} : { headingPath }),
    ...(embedding === undefined ? {} : { embedding }),
    ...(version === undefined ? {} : { version }),
    ...(timestampMs === undefined ? {} : { timestampMs }),
  };
}

const retrieveSchema = z
  .object({
    orgId: documentIdSchema(),
    collectionId: documentIdSchema().optional(),
    documentIds: z.array(documentIdSchema()).min(1).max(10).optional(),
    query: z.string().trim().min(2).max(1_000),
    k: z.number().int().min(1).max(50).default(8),
    mode: z.enum(["auto", "lexical", "semantic"]).default("auto"),
  })
  .strict();

export interface SearchKnowledgeParams {
  readonly orgId: string;
  readonly collectionId?: string;
  readonly documentIds?: readonly string[];
  readonly query: string;
  readonly k: number;
  readonly mode: RetrievalRequestedMode;
  /** Required for user-facing retrieval. Missing identity retrieves nothing (fail closed). */
  readonly caller?: Caller;
}

export interface KnowledgeSearchResult {
  readonly mode: RetrievalMode;
  readonly degraded: boolean;
  readonly reason?: string;
  readonly candidateCount: number;
  readonly embeddedCount: number;
  readonly retrievedAtMs: number;
  /** Aggregate policy of every contributing collection (see `aggregateRetrievalEgress`). */
  readonly egress: CollectionEgressPolicy;
  readonly egressUnresolved: boolean;
  readonly egressReason?: string;
  readonly unresolvedCollectionIds: readonly string[];
  readonly ranking: "bm25" | "cosine" | "hybrid";
  readonly rerank: "disabled" | "ranked";
  readonly results: readonly {
    readonly chunkId: string;
    readonly documentId: string;
    readonly collectionId?: string;
    readonly egress?: CollectionEgressPolicy;
    readonly text: string;
    readonly score: number;
    readonly page?: number;
    readonly charStart: number;
    readonly charEnd: number;
    readonly headingPath?: readonly string[];
    readonly timestampMs?: number;
  }[];
  readonly citations: readonly {
    readonly documentId: string;
    readonly chunkId: string;
    readonly page?: number;
    readonly charStart: number;
    readonly charEnd: number;
    readonly timestampMs?: number;
  }[];
}

/**
 * Shared retrieval implementation. The callable authorizes the caller and then
 * delegates here; workflow `knowledge.retrieve` nodes call this directly, so the
 * lexical/semantic behaviour cannot drift between surfaces.
 *
 * The caller is responsible for org scoping (`orgId` must already be authorized).
 */
export async function searchKnowledge(
  params: SearchKnowledgeParams,
  nowMs: number,
): Promise<KnowledgeSearchResult> {
  const db = getDb();

  // Scope and ACL validation happen before candidate ranking.
  if (params.collectionId !== undefined) {
    const snap = await db.collection(Collections.collections).doc(params.collectionId).get();
    if (!snap.exists || readString(snap.get("orgId")) !== params.orgId ||
      (params.caller !== undefined && !await canAccessKnowledgeCollection(params.caller, params.orgId, params.collectionId, snap.data() ?? null))) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_readable" });
    }
  }
  if (params.documentIds !== undefined) {
    const refs = params.documentIds.map((id) => db.collection(Collections.documents).doc(id));
    const snaps = await db.getAll(...refs);
    for (const snap of snaps) {
      let readable = !snap.exists || readString(snap.get("orgId")) !== params.orgId ? false :
        params.caller === undefined ? false : await canAccessKnowledgeDocument(params.caller, params.orgId, snap.id, snap.data() ?? null);
      if (!readable && snap.exists && params.caller !== undefined) {
        const collectionId = readString(snap.get("collectionId"));
        if (collectionId !== undefined) {
          const collection = await db.collection(Collections.collections).doc(collectionId).get();
          readable = collection.exists && await canAccessKnowledgeCollection(params.caller, params.orgId, collectionId, collection.data() ?? null);
        }
      }
      if (!readable) throw new AurelithError("AUTH_DENIED", undefined, { reason: "document_not_readable" });
    }
  }

  // Semantic retrieval is a paid capability; lexical always stays available.
  if (params.mode === "semantic") {
    await requireOrgEntitlement(
      createFirestoreAuthzSource(), params.orgId, SEMANTIC_SEARCH_ENTITLEMENT, nowMs,
    );
  }

  let query = db.collection(Collections.knowledgeChunks).where("orgId", "==", params.orgId);
  if (params.collectionId !== undefined) query = query.where("collectionId", "==", params.collectionId);
  if (params.documentIds !== undefined) query = query.where("documentId", "in", [...params.documentIds]);

  const snap = await query.limit(CANDIDATE_LIMIT + 1).get();
  assertCandidateLimit(snap.size);

  let candidates = snap.docs.map((doc) => toCandidate(doc.id, doc.data()))
    .filter((candidate): candidate is CandidateChunk => candidate !== null);
  if (params.caller !== undefined) {
    const documentIds = [...new Set(candidates.map((candidate) => candidate.documentId))];
    const collectionIds = [...new Set(candidates.flatMap((candidate) => candidate.collectionId === undefined ? [] : [candidate.collectionId]))];
    const [documents, collections] = await Promise.all([
      db.getAll(...documentIds.map((id) => db.collection(Collections.documents).doc(id))),
      collectionIds.length === 0
        ? []
        : db.getAll(...collectionIds.map((id) => db.collection(Collections.collections).doc(id))),
    ]);
    const documentMap = new Map(documents.map((doc) => [doc.id, doc]));
    const accessibleDocuments = new Set<string>();
    for (const document of documents) {
      if (await canAccessKnowledgeDocument(params.caller, params.orgId, document.id, document.data() ?? null)) accessibleDocuments.add(document.id);
    }
    const accessibleCollections = new Set<string>();
    for (const collection of collections) {
      if (await canAccessKnowledgeCollection(params.caller, params.orgId, collection.id, collection.data() ?? null)) accessibleCollections.add(collection.id);
    }
    const accessible = candidates.filter((candidate) => {
      const document = documentMap.get(candidate.documentId);
      const currentVersion = readNumber(document?.get("currentVersion"));
      if (currentVersion !== undefined && candidate.version !== currentVersion) return false;
      return accessibleDocuments.has(candidate.documentId) ||
        (candidate.collectionId !== undefined && accessibleCollections.has(candidate.collectionId));
    });
    candidates = accessible;
    if (accessible.length === 0 && snap.size > 0) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "knowledge_not_shared" });
    }
    if (params.documentIds !== undefined && params.documentIds.some((id) => !accessibleDocuments.has(id) &&
      !candidates.some((candidate) => candidate.documentId === id))) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "document_not_readable" });
    }
  } else {
    // No end-user identity: fail closed, including for workflow RAG callers.
    candidates = [];
  }
  // Resolve egress before constructing any cloud provider. Candidate text stays
  // local unless every contributing collection explicitly allows cloud use.
  const candidateCollectionIds = [...new Set(candidates.flatMap((candidate) =>
    candidate.collectionId === undefined ? [] : [candidate.collectionId]))];
  const egressByCollection = new Map<string, CollectionEgressPolicy>();
  if (candidateCollectionIds.length > 0) {
    const collectionSnaps = await db.getAll(...candidateCollectionIds.map((collectionId) =>
      db.collection(Collections.collections).doc(collectionId)));
    for (const collectionSnap of collectionSnaps) {
      if (!collectionSnap.exists || readString(collectionSnap.get("orgId")) !== params.orgId) continue;
      const policy = collectionSnap.get("egressPolicy");
      if (isCollectionEgressPolicy(policy)) egressByCollection.set(collectionSnap.id, policy);
    }
  }
  const candidateEgress = aggregateRetrievalEgress(candidates.map((candidate) => ({
    ...(candidate.collectionId === undefined ? {} : { collectionId: candidate.collectionId }),
    ...(candidate.collectionId === undefined ? {} : { egress: egressByCollection.get(candidate.collectionId) }),
  })));
  const cloudRankingAllowed = candidateEgress.egress === "allow-cloud" && !candidateEgress.egressUnresolved;
  const embeddedCount = candidates.filter((candidate) => candidate.embedding !== undefined).length;

  const entitlementRecords = await createFirestoreAuthzSource().getEntitlementsForOrg(params.orgId);
  const semanticEntitled = findActiveEntitlement(
    entitlementRecords,
    { key: SEMANTIC_SEARCH_ENTITLEMENT },
    nowMs,
  ) !== undefined;
  let providerId = cloudRankingAllowed ? configuredEmbeddingProviderId() : "disabled";
  if (params.mode === "auto" && !semanticEntitled) providerId = "disabled";
  const resolution: ModeResolution = cloudRankingAllowed
    ? resolveRetrievalMode({ requested: params.mode, providerId, embeddedCount, candidateCount: candidates.length })
    : {
        mode: "lexical",
        degraded: params.mode !== "lexical",
        ...(params.mode === "lexical" ? {} : { reason: "cloud_egress_denied" }),
      };

  const byId = new Map(candidates.map((candidate) => [candidate.chunkId, candidate]));
  const lexical = bm25Rank(candidates.map((candidate) => ({
    id: candidate.chunkId, text: candidate.text,
    ...(candidate.headingText === "" ? {} : { headingText: candidate.headingText }),
  })), params.query);
  let dense: { id: string; score: number }[] = [];
  if (resolution.mode === "semantic") {
    const provider = createEmbeddingProvider();
    const [queryVector] = await provider.embedBatch([params.query]);
    if (queryVector === undefined) throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "query_embedding_failed" });
    dense = candidates.flatMap((candidate) => candidate.embedding === undefined ? [] : [{
      id: candidate.chunkId, score: cosineSimilarity(queryVector, candidate.embedding),
    }]).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  }
  const ranking = resolution.mode === "lexical" ? "bm25" : params.mode === "semantic" ? "cosine" : "hybrid";
  const fused = resolution.mode === "lexical" ? lexical : params.mode === "semantic" ? dense : reciprocalRankFuse([lexical, dense]);
  let ranked = fused.slice(0, Math.max(params.k * 4, params.k)).flatMap((hit) => {
    const chunk = byId.get(hit.id);
    return chunk === undefined ? [] : [{ chunk, score: hit.score }];
  });
  const reranked = cloudRankingAllowed && semanticEntitled
    ? await rerankCandidates(params.query, ranked.map(({ chunk }) => ({ id: chunk.chunkId, text: chunk.text })), createReranker())
    : { status: "disabled" as const, provider: "disabled" as const, candidates: ranked.map(({ chunk }) => ({ id: chunk.chunkId, text: chunk.text })) };
  if (reranked.status === "ranked") {
    const scores = new Map(reranked.candidates.map((candidate, index) => [candidate.id, reranked.scores[index] ?? 0]));
    ranked = ranked.map((entry) => ({ ...entry, score: scores.get(entry.chunk.chunkId) ?? entry.score }))
      .sort((left, right) => right.score - left.score || left.chunk.chunkId.localeCompare(right.chunk.chunkId));
  }
  ranked = ranked.slice(0, params.k);

  const results = ranked.map(({ chunk, score }) => {
    const egress = chunk.collectionId === undefined ? undefined : egressByCollection.get(chunk.collectionId);
    return {
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      ...(chunk.collectionId === undefined ? {} : { collectionId: chunk.collectionId }),
      ...(egress === undefined ? {} : { egress }),
      text: chunk.text,
      score,
      ...(chunk.page === undefined ? {} : { page: chunk.page }),
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      ...(chunk.headingPath === undefined ? {} : { headingPath: chunk.headingPath }),
      ...(chunk.timestampMs === undefined ? {} : { timestampMs: chunk.timestampMs }),
    };
  });

  return {
    mode: resolution.mode,
    degraded: resolution.degraded,
    ...(resolution.reason === undefined ? {} : { reason: resolution.reason }),
    candidateCount: candidates.length,
    embeddedCount,
    retrievedAtMs: nowMs,
    ranking,
    rerank: reranked.status,
    ...aggregateRetrievalEgress(results),
    results,
    citations: ranked.map(({ chunk }) => ({
      documentId: chunk.documentId,
      chunkId: chunk.chunkId,
      ...(chunk.page === undefined ? {} : { page: chunk.page }),
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      ...(chunk.timestampMs === undefined ? {} : { timestampMs: chunk.timestampMs }),
    })),
  };
}

export const retrieveKnowledge = defineCallable(
  { timeoutSeconds: 60, memory: "512MiB" },
  retrieveSchema,
  async ({ caller, data, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.read",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    requireMember(caller, data.orgId);
    const result = await searchKnowledge(
      {
        orgId: data.orgId,
        ...(data.collectionId === undefined ? {} : { collectionId: data.collectionId }),
        ...(data.documentIds === undefined ? {} : { documentIds: data.documentIds }),
        query: data.query,
        k: data.k,
        mode: data.mode,
        caller,
      },
      nowMs,
    );
    await getDb().runTransaction((tx) => recordExecutionUsage(tx, {
      orgId: data.orgId,
      uid: caller.uid,
      kind: "knowledge",
      executionId: `retrieval:${caller.uid}:${nowMs}`,
      occurredAt: new Date(nowMs),
    }));
    return result;
  },
);
