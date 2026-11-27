/**
 * Multimodal ingestion: Storage object → probed metadata → OCR (images) →
 * `documents/{documentId}` (+ knowledge chunks when OCR produced text).
 *
 * Triggers: `onObjectFinalized` for
 *   `orgs/{orgId}/images/{documentId}/{fileName}`
 *   `orgs/{orgId}/videos/{documentId}/{fileName}`
 * The handlers are exported separately so integration tests can drive the real
 * pipeline against the Storage emulator without the Functions event bus.
 *
 * Failure policy (mirrors knowledge ingestion):
 *   - path outside the prefixes          → ignored;
 *   - existing document under another org → logged, nothing written;
 *   - unsupported type / bad header      → `status:"failed"`, `failureCode`, no retry;
 *   - storage/DB/transient errors        → `status:"failed"`, rethrow so the
 *                                          platform retries.
 *
 * An image is never `indexed` unless chunks were actually written. OCR being
 * disabled never fails the ingestion: it is recorded as
 * `ocr:{status:"unavailable", reason:"MODEL_UNAVAILABLE", variable}`.
 */

import { onObjectFinalized } from "firebase-functions/v2/storage";
import { Collections, getAdminStorage, getDb } from "../lib/firebase";
import { FUNCTIONS_REGION } from "../config";
import { newCorrelationId, redactForLog, toAurelithError, AurelithError } from "../lib/errors";
import { readString } from "../lib/values";
import { chunkDocument } from "../knowledge/chunk";
import {
  ADVANCED_DOCUMENTS_ENTITLEMENT,
  type AdvancedDocumentsEntitlement,
} from "../knowledge/parse";
import {
  MAX_CHUNKS_PER_DOCUMENT,
  hasOrgEntitlement,
  indexDocument,
  markDocumentFailed,
  releaseKnowledgeStorageBytes,
  reserveKnowledgeStorageBytes,
  type StorageBytesReservation,
} from "../knowledge/store";
import { embedChunks } from "../knowledge/ingest";
import {
  IMAGE_MAX_BYTES,
  isSupportedImageContentType,
  probeImage,
} from "./probe-image";
import {
  VIDEO_MAX_BYTES,
  isSupportedVideoContentType,
  probeStoredVideoDuration,
} from "./probe-video";
import { VISION_PROVIDER_ENV, getVisionProvider } from "./vision";
import { normalizeMediaDocument } from "../modules/media";

export const IMAGE_PATH_PATTERN = /^orgs\/([^/]+)\/images\/([^/]+)\/([^/]+)$/;
export const VIDEO_PATH_PATTERN = /^orgs\/([^/]+)\/videos\/([^/]+)\/([^/]+)$/;

export type MultimodalKind = "image" | "video";

export interface MultimodalPath {
  readonly orgId: string;
  readonly documentId: string;
  readonly fileName: string;
  readonly kind: MultimodalKind;
}

export function parseMultimodalPath(name: string): MultimodalPath | null {
  const image = IMAGE_PATH_PATTERN.exec(name);
  if (image !== null) {
    const [, orgId, documentId, fileName] = image;
    if (orgId !== undefined && documentId !== undefined && fileName !== undefined) {
      return { orgId, documentId, fileName, kind: "image" };
    }
    return null;
  }
  const video = VIDEO_PATH_PATTERN.exec(name);
  if (video !== null) {
    const [, orgId, documentId, fileName] = video;
    if (orgId !== undefined && documentId !== undefined && fileName !== undefined) {
      return { orgId, documentId, fileName, kind: "video" };
    }
  }
  return null;
}

export type ImageOcrRecord =
  | { readonly status: "extracted"; readonly chars: number; readonly languageCodes: readonly string[] }
  | { readonly status: "empty"; readonly languageCodes: readonly string[] }
  | { readonly status: "unavailable"; readonly reason: "MODEL_UNAVAILABLE"; readonly variable: string }
  | {
      /** OCR is `documents.advanced`: without it the image stays metadata only. */
      readonly status: "entitlement_denied";
      readonly key: AdvancedDocumentsEntitlement;
    }
  | { readonly status: "failed"; readonly reason: "MODEL_UNAVAILABLE" };

export interface VideoAnalysis {
  readonly status: "unsupported";
  readonly reason: "frame_extraction_not_implemented";
}

export type MultimodalIngestOutcome =
  | {
      readonly status: "indexed";
      readonly documentId: string;
      readonly kind: "image";
      readonly chunkCount: number;
      readonly embeddedCount: number;
      readonly ocr: ImageOcrRecord;
    }
  | {
      readonly status: "metadata_only";
      readonly documentId: string;
      readonly kind: MultimodalKind;
      readonly reason: string;
      /** Set when OCR was skipped for lack of `documents.advanced`. */
      readonly entitlementDenied?: AdvancedDocumentsEntitlement;
    }
  | {
      readonly status: "failed";
      readonly documentId: string;
      readonly reason: string;
      readonly entitlementDenied?: AdvancedDocumentsEntitlement;
    }
  | { readonly status: "skipped"; readonly reason: string };

export interface MultimodalObjectParams {
  readonly bucket: string;
  readonly name: string;
  readonly size?: number | string;
  readonly contentType?: string;
  readonly nowMs?: number;
  readonly correlationId?: string;
  readonly collectionId?: string;
}

function declaredSizeOf(params: MultimodalObjectParams): number | undefined {
  if (typeof params.size === "number") return Number.isFinite(params.size) ? params.size : undefined;
  if (typeof params.size === "string" && params.size.trim() !== "") {
    const parsed = Number(params.size);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Human title from the object name; the filename stays in `storagePath`. */
export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  return (base === "" ? fileName : base).slice(0, 200);
}

interface IngestContext {
  readonly documentId: string;
  readonly orgId: string;
  readonly kind: MultimodalKind;
  readonly storagePath: string;
  readonly nowMs: number;
  readonly correlationId: string;
  readonly collectionId: string;
  readonly log: (severity: "INFO" | "WARNING" | "ERROR", message: string, extra?: Record<string, unknown>) => void;
}

async function failDocument(
  context: IngestContext,
  failureCode: string,
  reason: string,
): Promise<MultimodalIngestOutcome> {
  await markDocumentFailed({
    documentId: context.documentId,
    orgId: context.orgId,
    failureCode,
    nowMs: context.nowMs,
  });
  await getDb()
    .collection(Collections.documents)
    .doc(context.documentId)
    .set(
      {
        documentId: context.documentId,
        orgId: context.orgId,
        kind: context.kind,
        storagePath: context.storagePath,
        failureReason: reason,
        updatedAt: new Date(context.nowMs),
      },
      { merge: true },
    );
  context.log("WARNING", "multimodal_ingest_failed", { failureCode, reason });
  return { status: "failed", documentId: context.documentId, reason };
}

interface OcrOutcome {
  readonly record: ImageOcrRecord;
  readonly text: string;
}

async function runOcr(buffer: Buffer, contentType: string, context: IngestContext): Promise<OcrOutcome> {
  let provider;
  try {
    provider = getVisionProvider();
  } catch (error) {
    const variable = VISION_PROVIDER_ENV;
    context.log("WARNING", "multimodal_ocr_unavailable", {
      variable,
      error: error instanceof Error ? redactForLog(error.message) : typeof error,
    });
    return { record: { status: "unavailable", reason: "MODEL_UNAVAILABLE", variable }, text: "" };
  }
  if (!provider.configured) {
    return {
      record: { status: "unavailable", reason: "MODEL_UNAVAILABLE", variable: VISION_PROVIDER_ENV },
      text: "",
    };
  }
  try {
    const extraction = await provider.extractText({ buffer, contentType });
    if (extraction.text === "") {
      return { record: { status: "empty", languageCodes: extraction.languageCodes }, text: "" };
    }
    return {
      record: {
        status: "extracted",
        chars: extraction.text.length,
        languageCodes: extraction.languageCodes,
      },
      text: extraction.text,
    };
  } catch (error) {
    // OCR failure never fails the ingestion; the document keeps its metadata.
    context.log("WARNING", "multimodal_ocr_failed", {
      error: error instanceof Error ? redactForLog(error.message) : typeof error,
    });
    return { record: { status: "failed", reason: "MODEL_UNAVAILABLE" }, text: "" };
  }
}

async function readExistingOrg(documentId: string): Promise<{ readonly exists: boolean; readonly orgId?: string; readonly collectionId?: string }> {
  const snap = await getDb().collection(Collections.documents).doc(documentId).get();
  if (!snap.exists) return { exists: false };
  const orgId = readString(snap.get("orgId"));
  const collectionId = readString(snap.get("collectionId"));
  return { exists: true, ...(orgId === undefined ? {} : { orgId }), ...(collectionId === undefined ? {} : { collectionId }) };
}

async function requireCollection(orgId: string, collectionId: string | undefined): Promise<string> {
  if (collectionId === undefined) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "collection_required" });
  const snap = await getDb().collection(Collections.collections).doc(collectionId).get();
  if (!snap.exists || snap.get("orgId") !== orgId) throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_in_org" });
  return collectionId;
}

async function beginProcessing(
  context: IngestContext,
  fileName: string,
  contentType: string,
  existing: boolean,
): Promise<void> {
  const now = new Date(context.nowMs);
  await getDb()
    .collection(Collections.documents)
    .doc(context.documentId)
    .set(
      {
        ...normalizeMediaDocument({
          documentId: context.documentId, orgId: context.orgId, collectionId: context.collectionId,
          kind: context.kind, title: titleFromFileName(fileName), fileName,
          contentType: contentType || "application/octet-stream", sizeBytes: 0,
          status: "processing", storagePath: context.storagePath,
          ...(existing ? {} : { createdAt: now }), updatedAt: now,
        }),
        processedBy: "multimodal-ingest",
      },
      { merge: true },
    );
}

export async function ingestImageObject(params: MultimodalObjectParams): Promise<MultimodalIngestOutcome> {
  const correlationId = params.correlationId ?? newCorrelationId();
  const nowMs = params.nowMs ?? Date.now();
  const parsed = parseMultimodalPath(params.name);
  const log = (severity: "INFO" | "WARNING" | "ERROR", message: string, extra: Record<string, unknown> = {}) => {
    console.log(JSON.stringify({ severity, message, correlationId, object: params.name, ...extra }));
  };
  if (parsed === null || parsed.kind !== "image") {
    log("INFO", "multimodal_image_ingest_ignored_path");
    return { status: "skipped", reason: "not_an_image_object" };
  }

  const existing = await readExistingOrg(parsed.documentId);
  if (existing.exists && existing.orgId !== parsed.orgId) {
    log("ERROR", "multimodal_image_ingest_org_mismatch", {
      expectedOrgId: existing.orgId ?? null,
      pathOrgId: parsed.orgId,
    });
    return { status: "skipped", reason: "org_mismatch" };
  }

  const context: IngestContext = {
    documentId: parsed.documentId,
    orgId: parsed.orgId,
    kind: "image",
    collectionId: await requireCollection(parsed.orgId, existing.collectionId ?? params.collectionId),
    storagePath: params.name,
    nowMs,
    correlationId,
    log,
  };

  const declaredSize = declaredSizeOf(params);
  if (declaredSize !== undefined && declaredSize > IMAGE_MAX_BYTES) {
    await beginProcessing(context, parsed.fileName, params.contentType ?? "", existing.exists);
    return failDocument(context, "DOCUMENT_TOO_LARGE", "image_too_large");
  }

  const declaredType = (params.contentType ?? "").trim();
  await beginProcessing(context, parsed.fileName, declaredType, existing.exists);
  if (!isSupportedImageContentType(declaredType)) {
    return failDocument(context, "DOCUMENT_INVALID", "unsupported_image_type");
  }

  let buffer: Buffer;
  try {
    const [downloaded] = await getAdminStorage().bucket(params.bucket).file(params.name).download();
    buffer = downloaded;
  } catch (error) {
    await failDocument(context, "STORAGE_UNAVAILABLE", "download_failed");
    log("ERROR", "multimodal_image_ingest_download_failed", {
      error: error instanceof Error ? redactForLog(error.message) : typeof error,
    });
    throw error; // retryable
  }

  // Object metadata is advisory; the downloaded bytes are authoritative.
  if (buffer.byteLength > IMAGE_MAX_BYTES) {
    return failDocument(context, "DOCUMENT_TOO_LARGE", "image_too_large");
  }

  const probe = probeImage(buffer, declaredType);
  if (!probe.ok) {
    return failDocument(context, "DOCUMENT_INVALID", `image_probe_${probe.reason}`);
  }

  const documentRef = getDb().collection(Collections.documents).doc(parsed.documentId);
  await documentRef.set(
    {
      contentType: probe.contentType,
      sizeBytes: buffer.byteLength,
      width: probe.width,
      height: probe.height,
      updatedAt: new Date(nowMs),
    },
    { merge: true },
  );

  // OCR is `documents.advanced`. Without it the image keeps its metadata and
  // records the gap; a missing capability is never reported as an OCR failure.
  const advanced = await hasOrgEntitlement(parsed.orgId, ADVANCED_DOCUMENTS_ENTITLEMENT, nowMs);
  const ocr: OcrOutcome = advanced
    ? await runOcr(buffer, probe.contentType, context)
    : {
        record: { status: "entitlement_denied", key: ADVANCED_DOCUMENTS_ENTITLEMENT },
        text: "",
      };
  await documentRef.set(
    {
      ocr: ocr.record,
      ...(advanced ? {} : { entitlementDenied: ADVANCED_DOCUMENTS_ENTITLEMENT }),
      updatedAt: new Date(nowMs),
    },
    { merge: true },
  );

  if (ocr.text === "") {
    await documentRef.set(
      { status: "metadata_only", updatedAt: new Date(nowMs) },
      { merge: true },
    );
    log("INFO", "multimodal_image_ingest_metadata_only", {
      width: probe.width,
      height: probe.height,
      ocrStatus: ocr.record.status,
    });
    return {
      status: "metadata_only",
      documentId: parsed.documentId,
      kind: "image",
      reason: `ocr_${ocr.record.status}`,
      ...(advanced ? {} : { entitlementDenied: ADVANCED_DOCUMENTS_ENTITLEMENT }),
    };
  }

  const chunks = chunkDocument([{ text: ocr.text }], parsed.documentId);
  if (chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
    return failDocument(context, "DOCUMENT_TOO_LARGE", "chunk_limit_exceeded");
  }

  // New index write: require `knowledge.storage` and reserve the source bytes.
  // A denial fails this ingestion (there is nothing to index without storage)
  // but is not retryable, so it is returned rather than thrown.
  let reservation: StorageBytesReservation;
  try {
    reservation = await reserveKnowledgeStorageBytes({
      orgId: parsed.orgId,
      documentId: parsed.documentId,
      bytes: buffer.byteLength,
      nowMs,
    });
  } catch (error) {
    const normalized = toAurelithError(error);
    await markDocumentFailed({
      documentId: parsed.documentId,
      orgId: parsed.orgId,
      failureCode: normalized.code,
      nowMs,
    }).catch((markError: unknown) => {
      log("ERROR", "multimodal_image_mark_failed_failed", {
        error: markError instanceof Error ? redactForLog(markError.message) : typeof markError,
      });
    });
    log("WARNING", "multimodal_image_ingest_entitlement_denied", {
      code: normalized.code,
      reason: normalized.details.reason ?? null,
    });
    return { status: "failed", documentId: parsed.documentId, reason: normalized.code };
  }

  const embedded = await embedChunks(chunks);
  if (embedded.failure !== undefined) {
    log("WARNING", "multimodal_image_ingest_embeddings_unavailable", {
      provider: embedded.providerId,
      reason: embedded.failure,
    });
  }
  let result;
  try {
    result = await indexDocument({
      orgId: parsed.orgId,
      documentId: parsed.documentId,
      collectionId: context.collectionId,
      chunks,
      embeddings: embedded.embeddings,
      providerId: embedded.providerId,
      nowMs,
    });
  } catch (error) {
    const normalized = toAurelithError(error);
    await releaseKnowledgeStorageBytes({
      orgId: parsed.orgId,
      documentId: parsed.documentId,
      bytes: reservation.bytes,
      nowMs,
    }).catch((releaseError: unknown) => {
      log("ERROR", "multimodal_image_release_failed", {
        error: releaseError instanceof Error ? redactForLog(releaseError.message) : typeof releaseError,
      });
    });
    await markDocumentFailed({
      documentId: parsed.documentId,
      orgId: parsed.orgId,
      failureCode: normalized.code,
      nowMs,
    }).catch((markError: unknown) => {
      log("ERROR", "multimodal_image_mark_failed_failed", {
        error: markError instanceof Error ? redactForLog(markError.message) : typeof markError,
      });
    });
    throw error; // retryable; the document is already marked failed
  }
  log("INFO", "multimodal_image_ingest_indexed", {
    width: probe.width,
    height: probe.height,
    chunks: result.chunkCount,
    embedded: result.embeddedCount,
    status: result.status,
    ocrChars: ocr.text.length,
  });
  return {
    status: "indexed",
    documentId: parsed.documentId,
    kind: "image",
    chunkCount: result.chunkCount,
    embeddedCount: result.embeddedCount,
    ocr: ocr.record,
  };
}

export async function ingestVideoObject(params: MultimodalObjectParams): Promise<MultimodalIngestOutcome> {
  const correlationId = params.correlationId ?? newCorrelationId();
  const nowMs = params.nowMs ?? Date.now();
  const parsed = parseMultimodalPath(params.name);
  const log = (severity: "INFO" | "WARNING" | "ERROR", message: string, extra: Record<string, unknown> = {}) => {
    console.log(JSON.stringify({ severity, message, correlationId, object: params.name, ...extra }));
  };
  if (parsed === null || parsed.kind !== "video") {
    log("INFO", "multimodal_video_ingest_ignored_path");
    return { status: "skipped", reason: "not_a_video_object" };
  }

  const existing = await readExistingOrg(parsed.documentId);
  if (existing.exists && existing.orgId !== parsed.orgId) {
    log("ERROR", "multimodal_video_ingest_org_mismatch", {
      expectedOrgId: existing.orgId ?? null,
      pathOrgId: parsed.orgId,
    });
    return { status: "skipped", reason: "org_mismatch" };
  }

  const context: IngestContext = {
    documentId: parsed.documentId,
    orgId: parsed.orgId,
    kind: "video",
    collectionId: await requireCollection(parsed.orgId, existing.collectionId ?? params.collectionId),
    storagePath: params.name,
    nowMs,
    correlationId,
    log,
  };

  const declaredSize = declaredSizeOf(params);
  if (declaredSize !== undefined && declaredSize > VIDEO_MAX_BYTES) {
    await beginProcessing(context, parsed.fileName, params.contentType ?? "", existing.exists);
    return failDocument(context, "DOCUMENT_TOO_LARGE", "video_too_large");
  }

  const declaredType = (params.contentType ?? "").trim();
  await beginProcessing(context, parsed.fileName, declaredType, existing.exists);
  if (!isSupportedVideoContentType(declaredType)) {
    return failDocument(context, "DOCUMENT_INVALID", "unsupported_video_type");
  }

  let sizeBytes = declaredSize ?? 0;
  try {
    const file = getAdminStorage().bucket(params.bucket).file(params.name);
    const [metadata] = await file.getMetadata();
    const rawSize = metadata.size;
    const actualSize = typeof rawSize === "number" ? rawSize : Number(rawSize);
    if (Number.isFinite(actualSize)) sizeBytes = actualSize;
    if (sizeBytes > VIDEO_MAX_BYTES) {
      return failDocument(context, "DOCUMENT_TOO_LARGE", "video_too_large");
    }
    const durationMs = await probeStoredVideoDuration(file, sizeBytes, declaredType).catch((error: unknown) => {
      // A probe read failure is not a reason to lose the metadata record.
      log("WARNING", "multimodal_video_probe_failed", {
        error: error instanceof Error ? redactForLog(error.message) : typeof error,
      });
      return null;
    });
    const analysis: VideoAnalysis = {
      status: "unsupported",
      reason: "frame_extraction_not_implemented",
    };
    await getDb()
      .collection(Collections.documents)
      .doc(parsed.documentId)
      .set(
        {
          contentType: declaredType,
          sizeBytes,
          durationMs,
          analysis,
          status: "metadata_only",
          updatedAt: new Date(nowMs),
        },
        { merge: true },
      );
    log("INFO", "multimodal_video_ingest_metadata_only", {
      sizeBytes,
      durationMs,
      analysis: analysis.status,
    });
    return {
      status: "metadata_only",
      documentId: parsed.documentId,
      kind: "video",
      reason: analysis.reason,
    };
  } catch (error) {
    const normalized = toAurelithError(error);
    if (normalized.code === "DOCUMENT_INVALID" || normalized.code === "DOCUMENT_TOO_LARGE") {
      return failDocument(context, normalized.code, normalized.details.reason ?? "invalid_video");
    }
    await failDocument(context, normalized.code, normalized.details.reason ?? "video_ingest_failed").catch(
      (markError: unknown) => {
        log("ERROR", "multimodal_video_mark_failed_failed", {
          error: markError instanceof Error ? redactForLog(markError.message) : typeof markError,
        });
      },
    );
    throw error; // retryable
  }
}

export const onImageObjectFinalized = onObjectFinalized(
  {
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "1GiB",
    retry: false,
  },
  async (event) => {
    const data = event.data;
    await ingestImageObject({
      bucket: data.bucket,
      name: data.name,
      size: data.size,
      contentType: data.contentType,
    });
  },
);

export const onVideoObjectFinalized = onObjectFinalized(
  {
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "512MiB",
    retry: false,
  },
  async (event) => {
    const data = event.data;
    await ingestVideoObject({
      bucket: data.bucket,
      name: data.name,
      size: data.size,
      contentType: data.contentType,
    });
  },
);
