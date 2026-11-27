"use client";

import { getStorage, ref, uploadBytesResumable } from "firebase/storage";
import { AurelithError } from "@/lib/domain/errors";
import { getFirebaseApp } from "@/lib/firebase/client";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { VOICE_MAX_AUDIO_BYTES } from "./contracts";

export interface VoiceUploadHandle {
  readonly promise: Promise<{ storagePath: string; bytes: number }>;
  cancel(): void;
}

/**
 * Uploads to `orgs/{orgId}/voice/{fileName}` (storage.rules: contributor write,
 * 25 MiB, audio types only). The content type is passed explicitly because a
 * MediaRecorder blob reports `audio/webm;codecs=opus`, which the rules reject.
 */
export function uploadVoiceObject(input: {
  readonly orgId: string;
  readonly uploadedBy: string;
  readonly fileName: string;
  readonly blob: Blob;
  readonly contentType: string;
  readonly onProgress?: (fraction: number) => void;
}): VoiceUploadHandle {
  if (!isFirebaseConfigured) {
    return {
      promise: Promise.reject(
        new AurelithError("STORAGE_UNAVAILABLE", {
          context: { reason: "firebase_not_configured", operation: "voice.upload" },
        }),
      ),
      cancel: () => undefined,
    };
  }
  if (input.blob.size === 0) {
    return {
      promise: Promise.reject(
        new AurelithError("DOCUMENT_INVALID", {
          context: { reason: "empty_recording", operation: "voice.upload" },
        }),
      ),
      cancel: () => undefined,
    };
  }
  if (input.blob.size > VOICE_MAX_AUDIO_BYTES) {
    return {
      promise: Promise.reject(
        new AurelithError("DOCUMENT_TOO_LARGE", {
          context: {
            reason: "over_25_mib",
            sizeBytes: input.blob.size,
            limitBytes: VOICE_MAX_AUDIO_BYTES,
            operation: "voice.upload",
          },
        }),
      ),
      cancel: () => undefined,
    };
  }

  const storagePath = `orgs/${input.orgId}/voice/${input.fileName}`;
  const task = uploadBytesResumable(
    ref(getStorage(getFirebaseApp()), storagePath),
    input.blob,
    { contentType: input.contentType, customMetadata: { uploadedBy: input.uploadedBy } },
  );

  const { promise, resolve, reject } = Promise.withResolvers<{
    storagePath: string;
    bytes: number;
  }>();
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
            : "STORAGE_UNAVAILABLE",
          { cause: error, context: { reason: "voice_upload_failed", storagePath } },
        ),
      );
    },
    () => resolve({ storagePath, bytes: task.snapshot.totalBytes }),
  );

  return { promise, cancel: () => task.cancel() };
}
