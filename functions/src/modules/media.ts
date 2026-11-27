/** Media adapters shared by browser capture and server ingestion. No fake analysis. */
export interface MediaDocumentInput {
  readonly documentId: string;
  readonly orgId: string;
  readonly collectionId?: string;
  readonly kind: "image" | "video" | "audio";
  readonly title?: string;
  readonly fileName?: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly status: string;
  readonly storagePath?: string;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

export function normalizeMediaDocument(input: MediaDocumentInput): Record<string, unknown> {
  if (input.collectionId === undefined || input.collectionId.trim() === "") {
    throw new Error("media document requires collectionId");
  }
  return {
    orgId: input.orgId,
    collectionId: input.collectionId,
    fileName: input.fileName ?? input.title ?? input.documentId,
    mimeType: input.contentType,
    sizeBytes: input.sizeBytes,
    status: input.status,
    ...(input.storagePath === undefined ? {} : { storagePath: input.storagePath }),
    kind: input.kind,
    title: input.title ?? input.fileName ?? input.documentId,
    createdAt: input.createdAt ?? null,
    updatedAt: input.updatedAt ?? null,
  };
}

export interface MediaTimestampSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}
export function timestampCitations(segments: readonly MediaTimestampSegment[]): readonly {
  timestampMs: number; endMs: number; label: string;
}[] {
  return segments.map((segment) => ({
    timestampMs: Math.max(0, segment.startMs), endMs: Math.max(segment.startMs, segment.endMs),
    label: `${Math.floor(segment.startMs / 60_000)}:${String(Math.floor(segment.startMs / 1_000) % 60).padStart(2, "0")}`,
  }));
}

export interface BrowserVideo {
  readonly duration: number;
  currentTime: number;
  muted: boolean;
  playsInline: boolean;
  readonly readyState: number;
  src: string;
  play(): Promise<void>;
  pause(): void;
  addEventListener(event: string, callback: () => void): void;
  removeEventListener(event: string, callback: () => void): void;
}
export interface BrowserCanvas {
  width: number;
  height: number;
  getContext(): { drawImage(video: BrowserVideo): void } | null;
  toBlob(callback: (blob: Blob) => void, type?: string, quality?: number): void;
}
export interface ExtractedVideoFrame {
  readonly timestampMs: number;
  readonly blob: Blob;
}

/** Genuine browser decoding path: HTMLVideoElement seeks + canvas rasterization. */
export async function extractVideoFrames(input: {
  readonly createVideo: () => BrowserVideo;
  readonly createCanvas: () => BrowserCanvas;
  readonly seek: (video: BrowserVideo, timeSeconds: number) => Promise<void>;
  readonly intervalMs?: number;
  readonly maxFrames?: number;
}): Promise<ExtractedVideoFrame[]> {
  const video = input.createVideo();
  const interval = Math.max(250, input.intervalMs ?? 5_000);
  const maxFrames = Math.max(1, Math.min(12, input.maxFrames ?? 6));
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("video_duration_unknown");
  video.muted = true;
  video.playsInline = true;
  const frames: ExtractedVideoFrame[] = [];
  for (let index = 0; index < maxFrames; index += 1) {
    const timestampMs = Math.min(index * interval, Math.max(0, Math.floor(video.duration * 1_000) - 1));
    await input.seek(video, timestampMs / 1_000);
    const canvas = input.createCanvas();
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext();
    if (context === null) throw new Error("canvas_unavailable");
    context.drawImage(video);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => value === null ? reject(new Error("frame_encode_failed")) : resolve(value), "image/jpeg", 0.82);
    });
    frames.push({ timestampMs, blob });
  }
  video.pause();
  return frames;
}
