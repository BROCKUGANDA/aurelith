/**
 * Video duration probes (pure + one bounded storage read).
 *
 * MP4 reads the `mvhd` box; WebM reads the EBML `Duration` element. Both probes
 * are the same ones the voice vertical uses, applied to the head of the object
 * and — because `moov`/`Duration` can sit at the end of a streamed file — the
 * tail as a bounded second attempt. Unparseable returns `null`; ingestion
 * records `durationMs: null` rather than guessing.
 */

import { probeMp4DurationMs, probeWebmDurationMs } from "../voice/probe";

export const SUPPORTED_VIDEO_CONTENT_TYPES = ["video/mp4", "video/webm"] as const;
export type VideoContentType = (typeof SUPPORTED_VIDEO_CONTENT_TYPES)[number];

/** Mirrors the Storage rule for `orgs/{orgId}/videos/...` (inclusive). */
export const VIDEO_MAX_BYTES = 200 * 1024 * 1024;
export const VIDEO_PROBE_WINDOW_BYTES = 1024 * 1024;

export function isSupportedVideoContentType(value: string): value is VideoContentType {
  return (SUPPORTED_VIDEO_CONTENT_TYPES as readonly string[]).includes(value);
}

export function probeVideoDurationMs(buffer: Buffer, contentType: string): number | null {
  switch (contentType) {
    case "video/mp4":
      return probeMp4DurationMs(buffer);
    case "video/webm":
      return probeWebmDurationMs(buffer);
    default:
      return null;
  }
}

export interface DownloadableFile {
  download(options?: { start?: number; end?: number }): Promise<[Buffer]>;
}

/**
 * Reads at most two 1 MiB windows. A duration that is not in either window is
 * unknown, and the caller records it as such.
 */
export async function probeStoredVideoDuration(
  file: DownloadableFile,
  sizeBytes: number,
  contentType: string,
): Promise<number | null> {
  if (sizeBytes <= 0) return null;
  const headEnd = Math.min(sizeBytes, VIDEO_PROBE_WINDOW_BYTES) - 1;
  const [head] = await file.download({ start: 0, end: headEnd });
  const headDuration = probeVideoDurationMs(head, contentType);
  if (headDuration !== null) return headDuration;
  if (sizeBytes <= VIDEO_PROBE_WINDOW_BYTES) return null;
  const tailStart = Math.max(0, sizeBytes - VIDEO_PROBE_WINDOW_BYTES);
  const [tail] = await file.download({ start: tailStart, end: sizeBytes - 1 });
  return probeVideoDurationMs(tail, contentType);
}
