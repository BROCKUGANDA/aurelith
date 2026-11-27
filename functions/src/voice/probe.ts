/**
 * Container-header duration probes (pure, no ffmpeg).
 *
 * Supported: WAV (byteRate/data size), MP3 (first frame, CBR estimate),
 * MP4 (mvhd timescale/duration), WebM (EBML Duration), Ogg (last page granule,
 * assumed 48 kHz Opus). Anything unparseable returns null, and the callable
 * refuses rather than guessing.
 */
export function probeWavDurationMs(buffer: Buffer, totalBytes = buffer.length): number | null {
  if (buffer.length < 44) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let byteRate: number | null = null;
  let dataSize: number | null = null;
  let dataOffset: number | null = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt " && offset + 16 <= buffer.length) {
      // fmt chunk data starts at offset+8; byteRate is its third dword.
      byteRate = buffer.readUInt32LE(offset + 16);
    } else if (id === "data") {
      dataSize = size;
      dataOffset = offset + 8;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (byteRate === null || byteRate === 0 || dataSize === null || dataOffset === null) return null;
  // The header must agree with the object size: a declared data chunk longer
  // than the file (or than the probe window allows) is not trusted.
  if (dataSize > totalBytes - dataOffset) return null;
  return Math.round((dataSize / byteRate) * 1000);
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_RATES_V1 = [44100, 48000, 32000, 0];

export function probeMp3DurationMs(buffer: Buffer, totalBytes: number): number | null {
  let offset = 0;
  // Skip an ID3v2 header if present.
  if (buffer.length > 10 && buffer.toString("ascii", 0, 3) === "ID3") {
    const size =
      ((buffer[6]! & 0x7f) << 21) | ((buffer[7]! & 0x7f) << 14) | ((buffer[8]! & 0x7f) << 7) | (buffer[9]! & 0x7f);
    offset = 10 + size;
  }
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] === 0xff && (buffer[offset + 1]! & 0xe0) === 0xe0) {
      const versionBits = (buffer[offset + 1]! >> 3) & 0x03;
      const layerBits = (buffer[offset + 1]! >> 1) & 0x03;
      const bitrateIndex = (buffer[offset + 2]! >> 4) & 0x0f;
      const rateIndex = (buffer[offset + 2]! >> 2) & 0x03;
      if (versionBits === 3 && layerBits === 1 && bitrateIndex > 0 && bitrateIndex < 15) {
        const bitrateKbps = MP3_BITRATES_V1_L3[bitrateIndex] ?? 0;
        const sampleRate = MP3_RATES_V1[rateIndex] ?? 0;
        if (bitrateKbps > 0 && sampleRate > 0 && totalBytes > 0) {
          return Math.round(((totalBytes - offset) * 8 * 1000) / (bitrateKbps * 1000));
        }
      }
    }
    offset += 1;
  }
  return null;
}

export function probeMp4DurationMs(buffer: Buffer): number | null {
  const index = buffer.indexOf(Buffer.from("mvhd", "ascii"));
  if (index < 0 || index + 24 > buffer.length) return null;
  const version = buffer[index + 4];
  if (version === 0) {
    const timescale = buffer.readUInt32BE(index + 16);
    const duration = buffer.readUInt32BE(index + 20);
    return timescale > 0 ? Math.round((duration / timescale) * 1000) : null;
  }
  if (version === 1 && index + 36 <= buffer.length) {
    const timescale = buffer.readUInt32BE(index + 24);
    const high = buffer.readUInt32BE(index + 28);
    const low = buffer.readUInt32BE(index + 32);
    const duration = high * 2 ** 32 + low;
    return timescale > 0 ? Math.round((duration / timescale) * 1000) : null;
  }
  return null;
}

export function probeWebmDurationMs(buffer: Buffer): number | null {
  const marker = Buffer.from([0x44, 0x89]);
  const index = buffer.indexOf(marker);
  if (index < 0 || index + 12 > buffer.length) return null;
  let cursor = index + 2;
  const first = buffer[cursor]!;
  const lengthBytes = first === 0x88 ? 8 : first === 0x84 ? 4 : 0;
  if (lengthBytes === 0) return null;
  cursor += 1;
  if (cursor + lengthBytes > buffer.length) return null;
  const value = lengthBytes === 8 ? buffer.readDoubleBE(cursor) : buffer.readFloatBE(cursor);
  // EBML Duration is in TimecodeScale units; the default scale makes it ms.
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function probeOggDurationMs(buffer: Buffer): number | null {
  const page = Buffer.from("OggS", "ascii");
  let index = buffer.lastIndexOf(page);
  let guard = 0;
  while (index >= 0 && guard < 32) {
    if (index + 14 <= buffer.length) {
      const granule = buffer.readBigUInt64LE(index + 6);
      if (granule > 0n && granule < 0xffffffffffffffffn) {
        return Math.round((Number(granule) / 48000) * 1000);
      }
    }
    index = buffer.lastIndexOf(page, index - 1);
    guard += 1;
  }
  return null;
}

export function probeDurationMs(buffer: Buffer, contentType: string, totalBytes = buffer.length): number | null {
  switch (contentType) {
    case "audio/wav":
    case "audio/x-wav":
      return probeWavDurationMs(buffer, totalBytes);
    case "audio/mpeg":
      return probeMp3DurationMs(buffer, totalBytes);
    case "audio/mp4":
      return probeMp4DurationMs(buffer);
    case "audio/webm":
      return probeWebmDurationMs(buffer);
    case "audio/ogg":
      return probeOggDurationMs(buffer);
    default:
      return null;
  }
}

/** Retention predicate for voice artefacts (used by the purge sweep). */
export function isVoiceArtefactExpired(
  updatedAtMs: number,
  retentionDays: number,
  nowMs: number,
): boolean {
  const dayMs = 24 * 60 * 60 * 1000;
  return nowMs - updatedAtMs >= Math.max(1, retentionDays) * dayMs;
}

/** 15-minute signed read URL, or null when signing is unavailable. */
export async function signVoiceUrl(params: {
  file: { getSignedUrl(config: { action: "read"; expires: number }): Promise<[string]> };
  nowMs: number;
  ttlMs: number;
}): Promise<{ url: string | null; reason?: string }> {
  try {
    const [url] = await params.file.getSignedUrl({
      action: "read",
      expires: params.nowMs + params.ttlMs,
    });
    return { url };
  } catch (error) {
    return {
      url: null,
      reason: error instanceof Error ? error.message.slice(0, 200) : "signing_failed",
    };
  }
}
