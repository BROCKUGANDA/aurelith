/**
 * Knowledge writes: chunks, the per-document index, and document state.
 *
 * Invariants:
 *   - chunk document ids are `${documentId}:${index}`, so re-ingesting the same
 *     document overwrites its chunks instead of duplicating them;
 *   - chunks removed by a shorter re-ingest are deleted (no orphan tail);
 *   - the index document is recomputed from the write, never incremented;
 *   - every write is batched (Firestore caps a batch at 500 operations).
 */

import { Collections, getDb } from "../lib/firebase";
import { appendAuditEvent, sha256Hex } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { readNumber, readString } from "../lib/values";
import { findActiveEntitlement, requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { type KnowledgeChunk } from "./chunk";
import { createDocumentVersion, versionedChunkId } from "./versions";

export const MAX_CHUNKS_PER_DOCUMENT = 2_000;
const BATCH_SIZE = 400;

export type IndexStatus = "processing" | "ready" | "pending_embeddings" | "failed";

export interface IndexDocumentInput {
  readonly orgId: string;
  readonly documentId: string;
  readonly collectionId: string | null;
  readonly chunks: readonly KnowledgeChunk[];
  /** Aligned with `chunks`; `null` means "no embedding for this chunk". */
  readonly embeddings: readonly (readonly number[] | null)[];
  readonly providerId: string;
  readonly nowMs: number;
  /** Explicit for retries; otherwise allocated atomically from the document pointer. */
  readonly version?: number;
}

export interface IndexDocumentResult {
  readonly indexId: string;
  readonly version: number;
  readonly status: IndexStatus;
  readonly chunkCount: number;
  readonly embeddedCount: number;
  readonly deletedStaleChunks: number;
}

/** Writes in batches of ≤400 operations, awaiting each batch. */
async function inBatches(
  operations: readonly ((batch: ReturnType<ReturnType<typeof getDb>["batch"]>) => void)[],
): Promise<void> {
  const db = getDb();
  for (let offset = 0; offset < operations.length; offset += BATCH_SIZE) {
    const batch = db.batch();
    for (const operation of operations.slice(offset, offset + BATCH_SIZE)) {
      operation(batch);
    }
    await batch.commit();
  }
}

export async function indexDocument(input: IndexDocumentInput): Promise<IndexDocumentResult> {
  if (input.chunks.length === 0) {
    throw new AurelithError("DOCUMENT_PROCESSING_FAILED", "No chunks produced.", {
      reason: "no_chunks",
    });
  }
  if (input.chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", "Document produced too many chunks.", {
      reason: "chunk_limit_exceeded",
      diagnostics: { chunks: input.chunks.length, limit: MAX_CHUNKS_PER_DOCUMENT },
    });
  }

  const db = getDb();
  const documentRef = db.collection(Collections.documents).doc(input.documentId);
  const indexRef = db.collection(Collections.knowledgeIndexes).doc(input.documentId);
  const fingerprint = sha256Hex(input.chunks.map((chunk) => `${chunk.index}:${sha256Hex(chunk.text)}`).join("\n"));
  const embeddedCount = input.embeddings.filter((embedding) => embedding !== null).length;
  const status: IndexStatus = embeddedCount === input.chunks.length ? "ready" : "pending_embeddings";
  const allocation = await db.runTransaction(async (tx) => {
    const snap = await tx.get(documentRef);
    const indexSnap = await tx.get(indexRef);
    if (input.version === undefined && readString(indexSnap.get("sourceFingerprint")) === fingerprint) {
      return { version: readNumber(snap.get("currentVersion")) ?? 1, unchanged: true };
    }
    const version = input.version ?? createDocumentVersion(readNumber(snap.get("latestVersion")) ?? readNumber(snap.get("currentVersion")));
    // Reserve a unique version without publishing it as current. A failed v2
    // must not hide the still-valid v1 retrieval set.
    tx.set(documentRef, { latestVersion: version }, { merge: true });
    return { version, unchanged: false };
  });
  if (allocation.unchanged) {
    const now = new Date(input.nowMs);
    await documentRef.set({ status: "indexed", currentVersion: allocation.version, failureCode: null,
      chunkCount: input.chunks.length, indexedAt: now, updatedAt: now }, { merge: true });
    await indexRef.set({ status, chunkCount: input.chunks.length, embeddedCount,
      currentVersion: allocation.version, updatedAt: now }, { merge: true });
    return {
      indexId: input.documentId, version: allocation.version, status,
      chunkCount: input.chunks.length, embeddedCount, deletedStaleChunks: 0,
    };
  }
  const version = allocation.version;
  const now = new Date(input.nowMs);

  const existing = await db
    .collection(Collections.knowledgeChunks)
    .where("documentId", "==", input.documentId)
    .limit(MAX_CHUNKS_PER_DOCUMENT * 20 + 100)
    .get();
  const staleIds = new Set(existing.docs.filter((doc) => doc.get("version") === version).map((doc) => doc.id));

  const writes: ((batch: ReturnType<typeof db.batch>) => void)[] = [];
  for (const chunk of input.chunks) {
    const chunkId = versionedChunkId(input.documentId, version, chunk.index);
    staleIds.delete(chunkId);
    const embedding = input.embeddings[chunk.index] ?? null;
    const document = {
      chunkId,
      orgId: input.orgId,
      collectionId: input.collectionId,
      documentId: input.documentId,
      version,
      index: chunk.index,
      text: chunk.text,
      ...(chunk.page === undefined ? {} : { page: chunk.page }),
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      ...(chunk.headingPath === undefined ? {} : { headingPath: [...chunk.headingPath] }),
      sha256: sha256Hex(chunk.text),
      embedding: embedding === null ? null : [...embedding],
      embeddingProvider: embedding === null ? null : input.providerId,
      createdAt: now,
    };
    writes.push((batch) => {
      batch.set(db.collection(Collections.knowledgeChunks).doc(chunkId), document);
    });
  }

  for (const staleId of staleIds) {
    writes.push((batch) => {
      batch.delete(db.collection(Collections.knowledgeChunks).doc(staleId));
    });
  }

  await inBatches(writes);

  const currentIndex = await indexRef.get();
  await indexRef.set(
    {
      indexId: input.documentId,
      orgId: input.orgId,
      documentId: input.documentId,
      sourceFingerprint: fingerprint,
      currentVersion: version,
      collectionId: input.collectionId,
      status,
      chunkCount: input.chunks.length,
      embeddedCount,
      embeddingProvider: embeddedCount > 0 ? input.providerId : null,
      updatedAt: now,
      createdAt: currentIndex.exists ? (currentIndex.get("createdAt") ?? now) : now,
    },
    { merge: true },
  );

  const currentDocument = await documentRef.get();
  const previousVersions = Array.isArray(currentDocument.get("versionHistory"))
    ? (currentDocument.get("versionHistory") as unknown[]).filter((entry): entry is number => typeof entry === "number")
    : [];
  await documentRef.set(
    {
      status: "indexed",
      latestVersion: Math.max(version, readNumber(currentDocument.get("latestVersion")) ?? version),
      currentVersion: version,
      versionHistory: [...new Set([...previousVersions, version])].sort((left, right) => left - right),
      versionDetails: {
        ...(typeof currentDocument.get("versionDetails") === "object" && currentDocument.get("versionDetails") !== null
          ? currentDocument.get("versionDetails") as Record<string, unknown> : {}),
        [String(version)]: { chunkCount: input.chunks.length, indexedAt: now.toISOString(), storagePath: readString(currentDocument.get("storagePath")) ?? null },
      },
      failureCode: null,
      chunkCount: input.chunks.length,
      indexedAt: now,
      updatedAt: now,
      },
      { merge: true },
    );

  return {
    indexId: input.documentId,
    version,
    status,
    chunkCount: input.chunks.length,
    embeddedCount,
    deletedStaleChunks: staleIds.size,
  };
}

export async function markDocumentFailed(params: {
  readonly documentId: string;
  readonly orgId: string;
  readonly failureCode: string;
  readonly nowMs: number;
}): Promise<void> {
  const db = getDb();
  const now = new Date(params.nowMs);
  await db
    .collection(Collections.documents)
    .doc(params.documentId)
    .set(
      {
        status: "failed",
        failureCode: params.failureCode,
        updatedAt: now,
      },
      { merge: true },
    );
  await db
    .collection(Collections.knowledgeIndexes)
    .doc(params.documentId)
    .set(
      {
        indexId: params.documentId,
        orgId: params.orgId,
        documentId: params.documentId,
        status: "failed" satisfies IndexStatus,
        failureCode: params.failureCode,
        updatedAt: now,
      },
      { merge: true },
    );
}

/** Removes every chunk and the index document for a deleted document. */
export async function cleanupDocumentKnowledge(params: {
  readonly documentId: string;
  readonly orgId: string;
  readonly nowMs: number;
  readonly correlationId: string;
}): Promise<{ deletedChunks: number }> {
  const db = getDb();
  const snap = await db
    .collection(Collections.knowledgeChunks)
    .where("documentId", "==", params.documentId)
    .limit(MAX_CHUNKS_PER_DOCUMENT * 20 + 100)
    .get();

  const deletions = snap.docs.map((doc) => (batch: ReturnType<typeof db.batch>) => {
    batch.delete(doc.ref);
  });
  await inBatches(deletions);

  await db.collection(Collections.knowledgeIndexes).doc(params.documentId).delete();

  await appendAuditEvent({
    ...(params.orgId === "" ? {} : { orgId: params.orgId }),
    actor: { uid: "system:knowledge", type: "system" },
    action: "knowledge.document.cleaned",
    targetPath: `${Collections.documents}/${params.documentId}`,
    targetId: params.documentId,
    after: { deletedChunks: snap.size },
    correlationId: params.correlationId,
  });

  return { deletedChunks: snap.size };
}

/** Reads the index state for a document (used by retrieval degradation logic). */
export async function readIndexState(documentId: string): Promise<{
  readonly status: string | undefined;
  readonly chunkCount: number;
  readonly embeddedCount: number;
}> {
  const snap = await getDb().collection(Collections.knowledgeIndexes).doc(documentId).get();
  if (!snap.exists) return { status: undefined, chunkCount: 0, embeddedCount: 0 };
  return {
    status: readString(snap.get("status")),
    chunkCount: readNumber(snap.get("chunkCount")) ?? 0,
    embeddedCount: readNumber(snap.get("embeddedCount")) ?? 0,
  };
}

/**
 * `knowledge.storage` accounting (payments-grade, not best effort).
 *
 * `quotaRemaining` on the entitlement is a **megabyte** ceiling over the source
 * bytes of every indexed document for the org — not a per-request allowance.
 * The cumulative figure lives on `organizations/{orgId}.knowledgeStorageBytes`
 * (an org-scoped number, the same document the usage ledger already writes to),
 * and each document records the bytes it last contributed in `indexedBytes`, so
 * a re-ingest replaces its own share instead of double counting.
 *
 * Only new ingestion/index writes call these helpers: reads, retrieval and
 * `cleanupDocumentKnowledge` are untouched, because losing access to stored
 * knowledge is explicitly not the intent of an entitlement.
 */
export const KNOWLEDGE_STORAGE_ENTITLEMENT = "knowledge.storage";
export const ORG_KNOWLEDGE_STORAGE_BYTES = "knowledgeStorageBytes";
export const DOCUMENT_INDEXED_BYTES = "indexedBytes";
export const BYTES_PER_MB = 1024 * 1024;

/** Boolean entitlement probe for degradable capabilities (documents.advanced). */
export async function hasOrgEntitlement(
  orgId: string,
  key: string,
  nowMs: number,
): Promise<boolean> {
  const records = await createFirestoreAuthzSource().getEntitlementsForOrg(orgId);
  return findActiveEntitlement(records, { key }, nowMs) !== undefined;
}

export interface StorageBytesReservation {
  readonly bytes: number;
  /** Ceiling in megabytes when the entitlement carries `quotaRemaining`. */
  readonly quotaMb?: number;
}

/**
 * Requires `knowledge.storage` and reserves `bytes` of the org's ceiling.
 *
 * Throws `ENTITLEMENT_DENIED` for both denials — the key is absent, or the
 * document would cross the megabyte ceiling. The latter is *not*
 * `DOCUMENT_TOO_LARGE`: that code describes an absolute per-document limit
 * (ingest size, chunk cap), while this is the org's entitlement allowance.
 * Callers must `releaseKnowledgeStorageBytes` when indexing later fails.
 */
export async function reserveKnowledgeStorageBytes(params: {
  readonly orgId: string;
  readonly documentId: string;
  readonly bytes: number;
  readonly nowMs: number;
}): Promise<StorageBytesReservation> {
  const entitlement = await requireOrgEntitlement(
    createFirestoreAuthzSource(),
    params.orgId,
    KNOWLEDGE_STORAGE_ENTITLEMENT,
    params.nowMs,
  );
  const quotaMb = entitlement.quotaRemaining;

  const db = getDb();
  const orgRef = db.collection(Collections.organizations).doc(params.orgId);
  const documentRef = db.collection(Collections.documents).doc(params.documentId);
  await db.runTransaction(async (tx) => {
    // Reads before writes: the transaction contract for this module.
    const orgSnap = await tx.get(orgRef);
    const documentSnap = await tx.get(documentRef);
    const previous = readNumber(documentSnap.get(DOCUMENT_INDEXED_BYTES)) ?? 0;
    const used = readNumber(orgSnap.get(ORG_KNOWLEDGE_STORAGE_BYTES)) ?? 0;
    const next = used - previous + params.bytes;
    if (quotaMb !== undefined && next > quotaMb * BYTES_PER_MB) {
      throw new AurelithError("ENTITLEMENT_DENIED", "Knowledge storage quota exceeded.", {
        reason: "knowledge_storage_quota_exceeded",
        diagnostics: {
          key: KNOWLEDGE_STORAGE_ENTITLEMENT,
          quotaMb,
          usedBytes: used,
          previousBytes: previous,
          requestedBytes: params.bytes,
        },
      });
    }
    const now = new Date(params.nowMs);
    tx.set(
      orgRef,
      { [ORG_KNOWLEDGE_STORAGE_BYTES]: next, knowledgeStorageUpdatedAt: now },
      { merge: true },
    );
    tx.set(documentRef, { [DOCUMENT_INDEXED_BYTES]: params.bytes, updatedAt: now }, { merge: true });
  });

  return { bytes: params.bytes, ...(quotaMb === undefined ? {} : { quotaMb }) };
}

/** Gives back a reservation whose indexing never completed (idempotent per run). */
export async function releaseKnowledgeStorageBytes(params: {
  readonly orgId: string;
  readonly documentId: string;
  readonly bytes: number;
  readonly nowMs: number;
}): Promise<void> {
  const db = getDb();
  const orgRef = db.collection(Collections.organizations).doc(params.orgId);
  const documentRef = db.collection(Collections.documents).doc(params.documentId);
  await db.runTransaction(async (tx) => {
    const orgSnap = await tx.get(orgRef);
    const documentSnap = await tx.get(documentRef);
    const reserved = readNumber(documentSnap.get(DOCUMENT_INDEXED_BYTES)) ?? 0;
    // A newer ingest already replaced this document's contribution.
    if (reserved !== params.bytes) return;
    const used = readNumber(orgSnap.get(ORG_KNOWLEDGE_STORAGE_BYTES)) ?? 0;
    const now = new Date(params.nowMs);
    tx.set(
      orgRef,
      { [ORG_KNOWLEDGE_STORAGE_BYTES]: Math.max(0, used - reserved), knowledgeStorageUpdatedAt: now },
      { merge: true },
    );
    tx.set(documentRef, { [DOCUMENT_INDEXED_BYTES]: 0, updatedAt: now }, { merge: true });
  });
}
