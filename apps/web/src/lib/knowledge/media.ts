"use client";

import { callFunction } from "@/lib/firebase/functions";
import { getStorage, ref, uploadBytes } from "firebase/storage";
import { getFirebaseApp } from "@/lib/firebase/client";
import { newId } from "@/lib/utils/id";
import type { OrgContext } from "@/lib/data/org-context";

export interface VideoKnowledgeResult { readonly status: string; readonly frameCount: number }
export async function extractFramesForKnowledge(
  input: { orgId: string; documentId: string; collectionId: string; frames: readonly { timestampMs: number; blob: Blob }[] },
  dependencies: {
    understand: (orgId: string, imageDocumentId: string, prompt: string) => Promise<ImageUnderstandingResult>;
    ingestImage: (frame: { timestampMs: number; blob: Blob }) => Promise<{ documentId: string; storagePath: string }>;
    attach: (request: unknown) => Promise<VideoKnowledgeResult>;
  },
): Promise<VideoKnowledgeResult> {
  const understood = [];
  for (const frame of input.frames) {
    const image = await dependencies.ingestImage(frame);
    const label = `${Math.floor(frame.timestampMs / 60_000)}:${String(Math.floor(frame.timestampMs / 1_000) % 60).padStart(2, "0")}`;
    const description = await dependencies.understand(input.orgId, image.documentId, `Describe this video frame at ${label} factually.`);
    understood.push({ imageDocumentId: image.documentId, timestampMs: frame.timestampMs, text: description.text });
  }
  return dependencies.attach({ orgId: input.orgId, documentId: input.documentId, collectionId: input.collectionId, frames: understood });
}

export async function ingestAudioKnowledgeFile(
  input: { orgId: string; uploadedBy: string; collectionId: string; documentId: string; fileName: string; contentType: string; sizeBytes: number; languageCode: string },
  file: Blob,
  dependencies: {
    upload: () => Promise<string>;
    invoke: (name: string, request: unknown) => Promise<{ status: string }>;
  } = {
    upload: async () => {
      const extension = input.contentType === "audio/mpeg" ? "mp3" : input.contentType === "audio/ogg" ? "ogg" : input.contentType === "audio/webm" ? "webm" : input.contentType === "audio/mp4" ? "m4a" : "wav";
      const storagePath = `orgs/${input.orgId}/voice/${input.documentId}.${extension}`;
      await uploadBytes(ref(getStorage(getFirebaseApp()), storagePath), file, { contentType: input.contentType, customMetadata: { uploadedBy: input.uploadedBy } });
      return storagePath;
    },
    invoke: async (name, request) => callFunction<unknown, { status: string }>(name, request),
  },
): Promise<{ status: string }> {
  const storagePath = await dependencies.upload();
  return dependencies.invoke("ingestAudioKnowledge", { ...input, storagePath });
}

/** Browser-native video decoding and canvas extraction; no server ffmpeg assumption. */
export async function extractBrowserVideoFrames(file: File, intervalMs = 5_000, maxFrames = 6): Promise<{ timestampMs: number; blob: Blob }[]> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.src = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("video_decode_failed"));
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("video_duration_unknown");
    const frames: { timestampMs: number; blob: Blob }[] = [];
    for (let index = 0; index < Math.min(maxFrames, 12); index += 1) {
      const timestampMs = Math.min(index * intervalMs, Math.floor(video.duration * 1_000) - 1);
      await new Promise<void>((resolve, reject) => {
        video.onseeked = () => resolve();
        video.onerror = () => reject(new Error("video_seek_failed"));
        video.currentTime = timestampMs / 1_000;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 1280; canvas.height = 720;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("canvas_unavailable");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value === null ? reject(new Error("frame_encode_failed")) : resolve(value), "image/jpeg", 0.82));
      frames.push({ timestampMs, blob });
    }
    return frames;
  } finally {
    video.pause();
    URL.revokeObjectURL(video.src);
  }
}

export async function ingestVideoFrameImage(
  context: OrgContext,
  collectionId: string,
  documentId: string,
  frame: { timestampMs: number; blob: Blob },
): Promise<{ documentId: string; storagePath: string }> {
  const imageDocumentId = newId();
  const fileName = `${documentId}-${frame.timestampMs}.jpg`;
  const storagePath = `orgs/${context.orgId}/images/${imageDocumentId}/${fileName}`;
  const file = new File([frame.blob], fileName, { type: "image/jpeg" });
  const { sha256Hex } = await import("@/lib/knowledge/upload");
  const { prepareDocumentUpload } = await import("@/lib/knowledge/upload");
  const checksum = await sha256Hex(file);
  await prepareDocumentUpload({
    documentId: imageDocumentId, orgId: context.orgId, collectionId, fileName,
    mimeType: "image/jpeg", sizeBytes: file.size, checksum,
    uploadedBy: context.actorUid, storagePath,
  });
  await uploadBytes(ref(getStorage(getFirebaseApp()), storagePath), file, { contentType: "image/jpeg", customMetadata: { uploadedBy: context.actorUid } });
  const { getDocument } = await import("@/lib/data/repositories/knowledge");
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const record = await getDocument(context, imageDocumentId);
    if (record !== null && record.status !== "uploaded" && record.status !== "processing") {
      if (record.status === "failed") throw new Error(`frame_ingestion_failed:${record.failureCode ?? "unknown"}`);
      return { documentId: imageDocumentId, storagePath };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("frame_ingestion_timeout");
}

export interface ImageUnderstandingResult {
  readonly text: string;
  readonly modelId: string;
  readonly provider: "vertex" | "disabled";
  readonly latencyMs: number;
}
export async function describeKnowledgeImage(
  input: { orgId: string; documentId: string; prompt?: string },
  invoke: (name: string, request: unknown) => Promise<ImageUnderstandingResult> = (name, request) =>
    callFunction<unknown, ImageUnderstandingResult>(name, request),
): Promise<ImageUnderstandingResult> {
  return invoke("describeImage", {
    orgId: input.orgId, documentId: input.documentId,
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
  });
}
