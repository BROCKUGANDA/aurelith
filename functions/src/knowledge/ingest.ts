/**
 * Knowledge ingestion: Storage object → parse → chunk → embed → store.
 *
 * Trigger: `onObjectFinalized` for `orgs/{orgId}/documents/{documentId}/{fileName}`.
 * The handler is exported as `ingestObject` so integration tests can drive the
 * real pipeline against the Storage emulator without the Functions event bus.
 *
 * Failure policy:
 *   - document missing / tenant mismatch  → log and stop (not our document);
 *   - unsupported type, bad magic, empty  → mark `failed` with `failureCode`,
 *                                            no retry (retrying cannot help);
 *   - storage/DB/transient errors         → mark `failed`, rethrow so the
 *                                            platform retries.
 * A document is never marked `indexed` unless chunks were actually written.
 */

import { onObjectFinalized } from "firebase-functions/v2/storage";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { Collections, getAdminStorage, getDb } from "../lib/firebase";
import { FUNCTIONS_REGION } from "../config";
import { newCorrelationId, redactForLog, toAurelithError } from "../lib/errors";
import { readString } from "../lib/values";
import { recordExecutionUsage } from "../modules/usage";
import { reconcileUploadedObject } from "./reconcile";
import { configuredVisionProviderId, GoogleVisionPdfProvider } from "../multimodal/vision";
import { chunkDocument, flattenPages, type KnowledgeChunk } from "./chunk";
import { createEmbeddingProvider } from "./embed";
import {
  ADVANCED_DOCUMENTS_ENTITLEMENT,
  parseDocument,
  type AdvancedDocumentsEntitlement,
} from "./parse";
import {
  cleanupDocumentKnowledge,
  hasOrgEntitlement,
  indexDocument,
  markDocumentFailed,
  releaseKnowledgeStorageBytes,
  reserveKnowledgeStorageBytes,
  MAX_CHUNKS_PER_DOCUMENT,
} from "./store";

export const INGESTION_MAX_BYTES = 50 * 1024 * 1024;
export const KNOWLEDGE_PATH_PATTERN = /^orgs\/([^/]+)\/documents\/([^/]+)\/([^/]+)$/;
const EMBEDDING_BATCH = 32;

export interface KnowledgePath {
  readonly orgId: string;
  readonly documentId: string;
  readonly fileName: string;
}

export function parseKnowledgePath(name: string): KnowledgePath | null {
  const match = KNOWLEDGE_PATH_PATTERN.exec(name);
  if (match === null) return null;
  const [, orgId, documentId, fileName] = match;
  if (orgId === undefined || documentId === undefined || fileName === undefined) return null;
  return { orgId, documentId, fileName };
}

export type IngestionOutcome = (
  | { readonly status: "indexed"; readonly indexId: string; readonly chunkCount: number; readonly embeddedCount: number }
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "failed"; readonly reason: string }
) & {
  /**
   * Set when `documents.advanced` is absent: extraction degraded honestly
   * (CSV as text, XLSX untouched) instead of failing the document.
   */
  readonly entitlementDenied?: AdvancedDocumentsEntitlement;
};

/**
 * Embeds in bounded slices. Any embedding failure degrades the *whole document*
 * to `pending_embeddings` with `embedding: null` on every chunk — mixing real and
 * fabricated vectors is not an option. Shared with the multimodal ingest path.
 */
export async function embedChunks(
  chunks: readonly KnowledgeChunk[],
): Promise<{ embeddings: (readonly number[] | null)[]; providerId: string; failure?: string }> {
  let provider;
  try {
    provider = createEmbeddingProvider();
  } catch (error) {
    return {
      embeddings: chunks.map(() => null),
      providerId: "disabled",
      failure: error instanceof Error ? error.message : "provider_error",
    };
  }

  if (provider.id === "disabled") {
    return { embeddings: chunks.map(() => null), providerId: provider.id, failure: "disabled" };
  }

  const vectors: (readonly number[] | null)[] = [];
  try {
    for (let offset = 0; offset < chunks.length; offset += EMBEDDING_BATCH) {
      const slice = chunks.slice(offset, offset + EMBEDDING_BATCH);
      const batch = await provider.embedBatch(slice.map((chunk) => chunk.text));
      if (batch.length !== slice.length) {
        throw new Error(`embedding batch size mismatch: ${batch.length}/${slice.length}`);
      }
      for (const vector of batch) vectors.push(vector);
    }
    return { embeddings: vectors, providerId: provider.id };
  } catch (error) {
    return {
      embeddings: chunks.map(() => null),
      providerId: provider.id,
      failure: `embedding_failed:${error instanceof Error ? redactForLog(error.message) : "unknown"}`,
    };
  }
}

export interface IngestObjectParams {
  readonly bucket: string;
  readonly name: string;
  readonly size?: number | string;
  readonly contentType?: string;
  readonly nowMs?: number;
  readonly correlationId?: string;
}

async function meterDocumentProcessing(params: {
  orgId: string;
  documentId: string;
  uploadedBy: string | undefined;
  checksum: string | undefined;
  nowMs: number;
  correlationId: string;
  log: (severity: "INFO" | "WARNING" | "ERROR", message: string, extra?: Record<string, unknown>) => void;
}): Promise<void> {
  if (params.uploadedBy === undefined) return;
  const uploadedBy = params.uploadedBy;
  try {
    await getDb().runTransaction((tx) => recordExecutionUsage(tx, {
      orgId: params.orgId,
      uid: uploadedBy,
      kind: "document",
      executionId: `document:${params.documentId}:${params.checksum ?? params.nowMs}`,
      occurredAt: new Date(params.nowMs),
    }));
  } catch (error) {
    params.log("WARNING", "knowledge_ingest_metering_failed", {
      correlationId: params.correlationId,
      error: error instanceof Error ? redactForLog(error.message) : typeof error,
    });
  }
}

export async function ingestObject(params: IngestObjectParams): Promise<IngestionOutcome> {
  const correlationId = params.correlationId ?? newCorrelationId();
  const nowMs = params.nowMs ?? Date.now();
  const log = (severity: "INFO" | "WARNING" | "ERROR", message: string, extra: Record<string, unknown> = {}) => {
    console.log(JSON.stringify({ severity, message, correlationId, object: params.name, ...extra }));
  };

  const parsedPath = parseKnowledgePath(params.name);
  if (parsedPath === null) {
    log("INFO", "knowledge_ingest_ignored_path");
    return { status: "skipped", reason: "not_a_knowledge_object" };
  }

  const db = getDb();
  const documentRef = db.collection(Collections.documents).doc(parsedPath.documentId);
  const documentSnap = await documentRef.get();
  if (!documentSnap.exists) {
    const reconciliation = await reconcileUploadedObject({
      documentId: parsedPath.documentId,
      orgId: parsedPath.orgId,
      storagePath: params.name,
      document: null,
      write: async (data) => { await documentRef.set(data, { merge: true }); },
    });
    log("WARNING", "knowledge_ingest_document_missing", { orgId: parsedPath.orgId, reconciliation: reconciliation.status });
    return { status: "skipped", reason: "upload_pending_metadata" };
  }
  const orgId = readString(documentSnap.get("orgId"));
  if (orgId !== parsedPath.orgId) {
    // A mismatch means the object was placed under another tenant's prefix;
    // ingesting it would cross tenants. Refuse and leave a trail.
    log("ERROR", "knowledge_ingest_org_mismatch", {
      expectedOrgId: orgId ?? null,
      pathOrgId: parsedPath.orgId,
    });
    return { status: "skipped", reason: "org_mismatch" };
  }

  const declaredSize = typeof params.size === "string" ? Number(params.size) : params.size;
  if (declaredSize !== undefined && Number.isFinite(declaredSize) && declaredSize > INGESTION_MAX_BYTES) {
    await markDocumentFailed({
      documentId: parsedPath.documentId,
      orgId,
      failureCode: "DOCUMENT_TOO_LARGE",
      nowMs,
    });
    log("WARNING", "knowledge_ingest_too_large", { size: declaredSize, limit: INGESTION_MAX_BYTES });
    return { status: "failed", reason: "DOCUMENT_TOO_LARGE" };
  }

   const collectionId = readString(documentSnap.get("collectionId")) ?? null;
  let cloudEgressAllowed = false;
  if (collectionId !== null) {
    const collectionSnap = await db.collection(Collections.collections).doc(collectionId).get();
    cloudEgressAllowed = collectionSnap.exists
      && readString(collectionSnap.get("orgId")) === orgId
      && readString(collectionSnap.get("egressPolicy")) === "allow-cloud";
  }
   await documentRef.set(
     { status: "processing", processedBy: "knowledge-ingest", failureCode: null, updatedAt: new Date(nowMs) },
     { merge: true },
   );

  let buffer: Buffer;
  try {
    const [downloaded] = await getAdminStorage().bucket(params.bucket).file(params.name).download();
    buffer = downloaded;
  } catch (error) {
    await markDocumentFailed({
      documentId: parsedPath.documentId,
      orgId,
      failureCode: "STORAGE_UNAVAILABLE",
      nowMs,
    });
    log("ERROR", "knowledge_ingest_download_failed", {
      error: error instanceof Error ? redactForLog(error.message) : typeof error,
    });
    throw error; // retryable
  }

  // Re-check the real size: object metadata is advisory.
  if (buffer.byteLength > INGESTION_MAX_BYTES) {
    await markDocumentFailed({
      documentId: parsedPath.documentId,
      orgId,
      failureCode: "DOCUMENT_TOO_LARGE",
      nowMs,
    });
    return { status: "failed", reason: "DOCUMENT_TOO_LARGE" };
  }

  try {
    // `documents.advanced` decides spreadsheet/CSV extraction. Absence degrades
    // extraction (CSV still parses as text, XLSX is left untouched); it never
    // fails the document. Plain text/PDF/DOCX ingestion ignores the flag.
    const advanced = await hasOrgEntitlement(orgId, ADVANCED_DOCUMENTS_ENTITLEMENT, nowMs);
     const parsed = await parseDocument(parsedPath.fileName, buffer, {
       advanced,
      ...(!cloudEgressAllowed || configuredVisionProviderId() === "disabled" ? {} : {
         ocrPdf: async (data, pageCount) => (await new GoogleVisionPdfProvider().extractPages(data, pageCount)).pages,
       }),
     });
    const entitlementDenied = parsed.entitlementDenied;

    if (parsed.pages.length === 0) {
      // Only a degraded advanced extraction produces no pages; anything else
      // empty is a real parsing defect and must keep failing the document.
      if (entitlementDenied === undefined) throw new Error("no_chunks");
      // Advanced extraction was skipped and there is no honest text fallback
      // (an XLSX container): keep the document, do not fail it, and record why.
      await documentRef.set(
        {
          status: "entitlement_limited",
          entitlementDenied,
          updatedAt: new Date(nowMs),
        },
        { merge: true },
      );
      log("WARNING", "knowledge_ingest_advanced_extraction_skipped", {
        entitlement: entitlementDenied,
      });
      await meterDocumentProcessing({
        orgId,
        documentId: parsedPath.documentId,
        uploadedBy: readString(documentSnap.get("uploadedBy")),
        checksum: readString(documentSnap.get("checksum")),
        nowMs,
        correlationId,
        log,
      });
      return {
        status: "skipped",
        reason: "advanced_extraction_entitlement_required",
        entitlementDenied,
      };
    }

    const chunks = chunkDocument(parsed.pages, parsedPath.documentId);
    if (chunks.length === 0) {
      throw new Error("no_chunks");
    }
    if (chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
      await markDocumentFailed({
        documentId: parsedPath.documentId,
        orgId,
        failureCode: "DOCUMENT_TOO_LARGE",
        nowMs,
      });
      return { status: "failed", reason: "chunk_limit_exceeded" };
    }

    // New index write: require `knowledge.storage` and reserve the source bytes
    // against the org ceiling before any embedding work is paid for.
    const reservation = await reserveKnowledgeStorageBytes({
      orgId,
      documentId: parsedPath.documentId,
      bytes: buffer.byteLength,
      nowMs,
    });

    const embedded = cloudEgressAllowed
      ? await embedChunks(chunks)
      : { embeddings: chunks.map(() => null), providerId: "disabled", failure: "collection_local_only" };
    if (embedded.failure !== undefined) {
      log("WARNING", "knowledge_ingest_embeddings_unavailable", {
        provider: embedded.providerId,
        reason: embedded.failure,
      });
    }

    let result;
    try {
      result = await indexDocument({
        orgId,
        documentId: parsedPath.documentId,
        collectionId,
        chunks,
        embeddings: embedded.embeddings,
        providerId: embedded.providerId,
        nowMs,
      });
    } catch (error) {
      // The chunks were never written: give the reserved ceiling back.
      await releaseKnowledgeStorageBytes({
        orgId,
        documentId: parsedPath.documentId,
        bytes: reservation.bytes,
        nowMs,
      }).catch((releaseError: unknown) => {
        log("ERROR", "knowledge_ingest_release_failed", {
          error: releaseError instanceof Error ? redactForLog(releaseError.message) : typeof releaseError,
        });
      });
      throw error;
    }

    log("INFO", "knowledge_ingest_indexed", {
      kind: parsed.kind,
      pages: parsed.pageCount,
      chunks: result.chunkCount,
      embedded: result.embeddedCount,
      status: result.status,
      sourceChars: flattenPages(parsed.pages).length,
      sourceBytes: reservation.bytes,
    });

    if (entitlementDenied !== undefined) {
      // Degraded extraction still indexed (CSV read as text). The marker makes
      // that visible on the document, not just in the trigger's return value.
      await documentRef.set({ entitlementDenied }, { merge: true });
    }

    await meterDocumentProcessing({
      orgId,
      documentId: parsedPath.documentId,
      uploadedBy: readString(documentSnap.get("uploadedBy")),
      checksum: readString(documentSnap.get("checksum")),
      nowMs,
      correlationId,
      log,
    });

    return {
      status: "indexed",
      indexId: result.indexId,
      chunkCount: result.chunkCount,
      embeddedCount: result.embeddedCount,
      ...(entitlementDenied === undefined ? {} : { entitlementDenied }),
    };
  } catch (error) {
    const normalized = toAurelithError(error);
    const failureCode =
      normalized.code === "DOCUMENT_INVALID"
        ? "DOCUMENT_INVALID"
        : normalized.code === "DOCUMENT_TOO_LARGE"
          ? "DOCUMENT_TOO_LARGE"
          : normalized.code;
    await markDocumentFailed({
      documentId: parsedPath.documentId,
      orgId,
      failureCode,
      nowMs,
    }).catch((markError: unknown) => {
      log("ERROR", "knowledge_ingest_mark_failed_failed", {
        error: markError instanceof Error ? redactForLog(markError.message) : typeof markError,
      });
    });

    log("ERROR", "knowledge_ingest_failed", {
      code: normalized.code,
      reason: normalized.details.reason ?? null,
    });

    // Non-retryable problems are terminal: a bad document, an absolute size
    // limit, or a missing/exhausted `knowledge.storage` entitlement. Everything
    // else propagates so the platform can retry (the doc is already failed).
    if (
      normalized.code === "DOCUMENT_INVALID" ||
      normalized.code === "DOCUMENT_TOO_LARGE" ||
      normalized.code === "ENTITLEMENT_DENIED"
    ) {
      return { status: "failed", reason: failureCode };
    }
    throw error;
  }
}

export const onDocumentObjectFinalized = onObjectFinalized(
  {
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "1GiB",
    retry: false,
  },
  async (event) => {
    const data = event.data;
    await ingestObject({
      bucket: data.bucket,
      name: data.name,
      size: data.size,
      contentType: data.contentType,
    });
  },
);

/**
 * Deletion path: chunks and the index are removed when the document is deleted
 * or `deletedAt` is set. Ingest itself updates `documents/{id}` on every write, so
 * the guard must be cheap and specific.
 */
export const onDocumentKnowledgeCleanup = onDocumentWritten(
  {
    document: "documents/{documentId}",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    retry: false,
  },
  async (event) => {
    const after = event.data?.after;
    const before = event.data?.before;
    const afterData = after?.exists === true ? after.data() ?? {} : undefined;
    const deletedAt = afterData?.["deletedAt"];
    const removed = afterData === undefined;
    if (!removed && deletedAt === undefined) return;

    const beforeData = before?.exists === true ? before.data() ?? {} : {};
    const documentId = event.params.documentId;
    const orgId =
      readString(afterData?.["orgId"]) ?? readString(beforeData["orgId"]) ?? "";

    const result = await cleanupDocumentKnowledge({
      documentId,
      orgId,
      nowMs: Date.now(),
      correlationId: newCorrelationId(),
    });

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "knowledge_cleanup_done",
        documentId,
        deletedChunks: result.deletedChunks,
        trigger: removed ? "deleted" : "deletedAt",
      }),
    );
  },
);
