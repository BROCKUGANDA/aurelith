/**
 * Image header probes (pure): magic bytes + dimensions only.
 *
 * No pixel decoding: PNG reads the IHDR chunk, JPEG walks segment headers to the
 * first SOFn, WebP reads VP8/VP8L/VP8X headers. A header that cannot be trusted
 * returns a typed failure — ingestion marks the document failed rather than
 * inventing a size.
 */

export const SUPPORTED_IMAGE_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageContentType = (typeof SUPPORTED_IMAGE_CONTENT_TYPES)[number];

/** Mirrors the Storage rule for `orgs/{orgId}/images/...` (inclusive). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** Sanity bound: anything larger is a malformed header, not a photograph. */
export const IMAGE_MAX_DIMENSION = 100_000;

export type ImageProbeFailure =
  | "unsupported_type"
  | "truncated_header"
  | "corrupt_header"
  | "invalid_dimensions";

export type ImageProbeResult =
  | {
      readonly ok: true;
      readonly contentType: ImageContentType;
      readonly width: number;
      readonly height: number;
    }
  | { readonly ok: false; readonly reason: ImageProbeFailure };

export function isSupportedImageContentType(value: string): value is ImageContentType {
  return (SUPPORTED_IMAGE_CONTENT_TYPES as readonly string[]).includes(value);
}

function detectImageMagic(buffer: Buffer): ImageContentType | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer.toString("ascii", 1, 4) === "PNG" &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

const JPEG_STANDALONE_MARKERS = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9]);
const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

interface Dimensions {
  readonly width: number;
  readonly height: number;
}

function pngDimensions(buffer: Buffer): Dimensions | ImageProbeFailure {
  if (buffer.length < 24) return "truncated_header";
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return "corrupt_header";
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegDimensions(buffer: Buffer): Dimensions | ImageProbeFailure {
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) return "corrupt_header";
    const marker = buffer[offset + 1] ?? 0;
    if (marker === 0x00 || marker === 0xff) return "corrupt_header";
    if (JPEG_STANDALONE_MARKERS.has(marker)) {
      offset += 2;
      continue;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2) return "corrupt_header";
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (offset + 9 > buffer.length) return "truncated_header";
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + segmentLength;
  }
  return "truncated_header";
}

function webpDimensions(buffer: Buffer): Dimensions | ImageProbeFailure {
  if (buffer.length < 16) return "truncated_header";
  const chunk = buffer.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    if (buffer.length < 30) return "truncated_header";
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  if (chunk === "VP8 ") {
    if (buffer.length < 30) return "truncated_header";
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return "corrupt_header";
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    if (buffer.length < 25) return "truncated_header";
    if (buffer[20] !== 0x2f) return "corrupt_header";
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return "corrupt_header";
}

function parseDimensions(buffer: Buffer, contentType: ImageContentType): Dimensions | ImageProbeFailure {
  switch (contentType) {
    case "image/png":
      return pngDimensions(buffer);
    case "image/jpeg":
      return jpegDimensions(buffer);
    case "image/webp":
      return webpDimensions(buffer);
  }
}

/** Header-only probe. The declared type must agree with the magic bytes. */
export function probeImage(buffer: Buffer, declaredContentType: string): ImageProbeResult {
  if (!isSupportedImageContentType(declaredContentType)) {
    return { ok: false, reason: "unsupported_type" };
  }
  const detected = detectImageMagic(buffer);
  if (detected === null) return { ok: false, reason: "corrupt_header" };
  if (detected !== declaredContentType) return { ok: false, reason: "corrupt_header" };

  const dimensions = parseDimensions(buffer, detected);
  if (typeof dimensions === "string") return { ok: false, reason: dimensions };
  if (
    dimensions.width < 1 ||
    dimensions.height < 1 ||
    dimensions.width > IMAGE_MAX_DIMENSION ||
    dimensions.height > IMAGE_MAX_DIMENSION
  ) {
    return { ok: false, reason: "invalid_dimensions" };
  }
  return {
    ok: true,
    contentType: detected,
    width: dimensions.width,
    height: dimensions.height,
  };
}
