"use client";

import { getDownloadURL, getStorage, ref, uploadBytesResumable } from "firebase/storage";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirebaseApp } from "@/lib/firebase/client";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { SUPPORTED_DOCUMENT_MIME_TYPES } from "@/lib/domain/schemas";

/** Exact media types accepted by storage.rules; prefix matching would smuggle SVG. */
export const ALLOWED_UPLOAD_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/markdown",
  "text/csv",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

/** storage.rules is strict `< 50 MiB`; keep the same boundary. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Domain-schema list is a superset used by the local dropzone; keep them aligned. */
export const MIME_TYPES_ALIGNED = SUPPORTED_DOCUMENT_MIME_TYPES.every((mime) =>
  (ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(mime),
);

export function validateUploadFile(file: File): void {
  if (!(ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(file.type)) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: { reason: "unsupported_content_type", declaredType: file.type || "unknown" },
    });
  }
  if (file.size >= MAX_UPLOAD_BYTES) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", {
      context: { reason: "over_50_mib", sizeBytes: file.size, limitBytes: MAX_UPLOAD_BYTES },
    });
  }
}

export async function sha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface UploadHandle {
  readonly promise: Promise<{ storagePath: string; bytes: number }>;
  cancel(): void;
}

/**
 * Uploads to `orgs/{orgId}/documents/{documentId}/{fileName}` (storage.rules).
 * Progress is the SDK's own byte counter; cancellation aborts the resumable task.
 */
export function uploadDocumentObject(input: {
  readonly orgId: string;
  readonly documentId: string;
  readonly uploadedBy: string;
  readonly file: File;
  readonly storagePath?: string;
  readonly onProgress?: (fraction: number) => void;
}): UploadHandle {
  if (!isFirebaseConfigured) {
    const rejected = Promise.reject(
      new AurelithError("STORAGE_UNAVAILABLE", {
        context: { reason: "firebase_not_configured" },
      }),
    );
    return { promise: rejected, cancel: () => undefined };
  }

  validateUploadFile(input.file);

  const storagePath = input.storagePath ?? documentStoragePath(input.orgId, input.documentId, input.file.name, input.file.type);
   const task = uploadBytesResumable(ref(getStorage(getFirebaseApp()), storagePath), input.file, {
     contentType: input.file.type,
    customMetadata: { uploadedBy: input.uploadedBy },
   });

  const promise = new Promise<{ storagePath: string; bytes: number }>((resolve, reject) => {
    task.on(
      "state_changed",
      (snapshot) => {
        if (snapshot.totalBytes === 0) return;
        input.onProgress?.(snapshot.bytesTransferred / snapshot.totalBytes);
      },
      (error) => {
        const code = (error as { code?: string }).code ?? "";
        reject(
          new AurelithError(
            code.includes("unauthorized") || code.includes("permission")
              ? "AUTH_DENIED"
              : code.includes("canceled")
                ? "STORAGE_UNAVAILABLE"
                : "STORAGE_UNAVAILABLE",
            { cause: error, context: { reason: "upload_failed", storagePath } },
          ),
        );
      },
      () => {
        resolve({ storagePath, bytes: task.snapshot.totalBytes });
      },
    );
  });

  return { promise, cancel: () => task.cancel() };
}

export function documentStoragePath(orgId: string, documentId: string, fileName: string, mimeType: string): string {
  const prefix = mimeType.startsWith("image/") ? "images" : mimeType.startsWith("video/") ? "videos" : "documents";
  return `orgs/${orgId}/${prefix}/${documentId}/${fileName}`;
}

export interface DocumentUploadMetadata {
  readonly documentId: string;
  readonly orgId: string;
  readonly collectionId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly checksum: string;
  readonly uploadedBy: string;
  readonly storagePath: string;
}

/** Metadata is durable before bytes can finalize. Repeating an identical write is safe. */
export async function prepareDocumentUpload(
  input: DocumentUploadMetadata,
  writeMetadata: (data: DocumentUploadMetadata) => Promise<void> = async (data) => {
    const existing = await getDoc(doc(getFirestoreDb(), "documents", data.documentId));
    if (existing.exists()) {
      const current = existing.data();
      if (current["orgId"] !== data.orgId || current["storagePath"] !== data.storagePath ||
        current["failureCode"] === "UPLOAD_PENDING_METADATA") {
        throw new AurelithError(current["failureCode"] === "UPLOAD_PENDING_METADATA" ? "STORAGE_UNAVAILABLE" : "SYNC_CONFLICT", { context: { reason: current["failureCode"] === "UPLOAD_PENDING_METADATA" ? "upload_pending_metadata" : "document_id_already_used" } });
      }
      return;
    }
    const now = new Date();
    await setDoc(doc(getFirestoreDb(), "documents", data.documentId), {
      orgId: data.orgId, collectionId: data.collectionId, fileName: data.fileName,
      mimeType: data.mimeType, sizeBytes: data.sizeBytes, checksum: data.checksum,
      storagePath: data.storagePath, uploadedBy: data.uploadedBy, status: "uploaded",
      createdAt: now, updatedAt: now,
    });
  },
): Promise<void> {
  await writeMetadata(input);
}

export async function uploadDocumentWithMetadata(
  input: DocumentUploadMetadata,
  file: File,
  onProgress?: (fraction: number) => void,
  upload: () => Promise<{ storagePath: string; bytes: number }> = () =>
    uploadDocumentObject({
      orgId: input.orgId,
      documentId: input.documentId,
      uploadedBy: input.uploadedBy,
      file,
      storagePath: input.storagePath,
      ...(onProgress === undefined ? {} : { onProgress }),
    }).promise,
  writeMetadata?: (data: DocumentUploadMetadata) => Promise<void>,
): Promise<{ storagePath: string; bytes: number }> {
  await prepareDocumentUpload(input, writeMetadata);
  return upload();
}

/** Durable recovery for Storage finalize events that arrived before metadata. */
export async function reconcileDocumentUpload<T>(
  input: DocumentUploadMetadata,
  invoke: (request: DocumentUploadMetadata) => Promise<T> = (request) =>
    callFunction<DocumentUploadMetadata, T>("reconcileKnowledgeUpload", request),
): Promise<T> {
  return invoke(input);
}

/** Short-lived download URL (Storage rules: member read). */
export async function getDocumentDownloadUrl(storagePath: string): Promise<string> {
  return getDownloadURL(ref(getStorage(getFirebaseApp()), storagePath));
}
