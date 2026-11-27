/**
 * Voice contracts (STT/TTS) and documented limits.
 *
 * Adapters are real: `google_speech` uses the Cloud Speech/Text-to-Speech
 * clients with Application Default Credentials; `disabled` throws a
 * ConfigurationError naming the missing env variable. No client API keys exist
 * anywhere in this package.
 */
import { AurelithError } from "../lib/errors";

export const VOICE_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const VOICE_MAX_DURATION_MS = 10 * 60 * 1000;
export const VOICE_MAX_TTS_CHARS = 5_000;
export const VOICE_SIGNED_URL_TTL_MS = 15 * 60 * 1000;
export const VOICE_CONSENT_POLICY_VERSION = "2026-01";
/** Voice artefacts older than this are swept by `purgeExpiredData`. */
export const VOICE_RETENTION_DAYS_DEFAULT = 30;
export const VOICE_RETENTION_DAYS_MIN = 1;
export const VOICE_RETENTION_DAYS_MAX = 365;

/**
 * Client-writable voice objects live flat under the org prefix — exactly the
 * shape the Storage rule allows (`orgs/{orgId}/voice/{fileName}`).
 */
export const VOICE_STORAGE_PATH_PATTERN =
  /^orgs\/([^/]+)\/voice\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/;

/** Exact language allowlist; arbitrary BCP-47 tags are refused. */
export const VOICE_LANGUAGE_CODES = [
  "en-US",
  "en-GB",
  "ar-AE",
  "ar-SA",
  "fr-FR",
  "de-DE",
  "es-ES",
  "hi-IN",
  "ur-PK",
  "sw-KE",
  "pt-BR",
  "ja-JP",
  "zh-CN",
] as const;

export const VOICE_AUDIO_CONTENT_TYPES = [
  "audio/wav",
  "audio/x-wav",
  "audio/mpeg",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
] as const;

export const VOICE_FORMATS = {
  mp3: { extension: "mp3", contentType: "audio/mpeg" },
  wav: { extension: "wav", contentType: "audio/wav" },
  ogg: { extension: "ogg", contentType: "audio/ogg" },
} as const;
export type VoiceFormat = keyof typeof VOICE_FORMATS;

export interface TranscriptSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speaker?: string;
}

export interface TranscriptionResult {
  readonly text: string;
  readonly segments: readonly TranscriptSegment[];
  readonly languageCode: string;
  readonly confidence?: number;
}

export interface TranscribeRequest {
  readonly gsUri: string;
  readonly languageCode: string;
  readonly diarization: boolean;
}

export interface SttProvider {
  readonly id: "google_speech" | "disabled";
  readonly configured: boolean;
  transcribe(request: TranscribeRequest): Promise<TranscriptionResult>;
}

export interface VoiceOption {
  readonly voiceId: string;
  readonly name: string;
  readonly languageCodes: readonly string[];
  readonly gender?: string;
}

export interface SynthesizeRequest {
  readonly text: string;
  readonly voiceId: string;
  readonly languageCode: string;
  readonly format: VoiceFormat;
}

export interface SynthesisResult {
  readonly audio: Buffer;
  readonly contentType: string;
  readonly voiceId: string;
}

export interface TtsProvider {
  readonly id: "google_speech" | "disabled";
  readonly configured: boolean;
  listVoices(nowMs: number): Promise<readonly VoiceOption[]>;
  synthesize(request: SynthesizeRequest, nowMs: number): Promise<SynthesisResult>;
}

export interface VoiceConsentDoc {
  readonly granted: boolean;
  readonly policyVersion: string;
  readonly grantedAtMs?: number;
}

export function assertLanguageAllowed(languageCode: string): void {
  if (!(VOICE_LANGUAGE_CODES as readonly string[]).includes(languageCode)) {
    throw new AurelithError("DOCUMENT_INVALID", "Unsupported language code.", {
      reason: "language_not_allowed",
      diagnostics: { languageCode },
    });
  }
}

export function assertTtsText(text: string): void {
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new AurelithError("DOCUMENT_INVALID", "Text is empty.", { reason: "text_empty" });
  }
  if (text.length > VOICE_MAX_TTS_CHARS) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", "Text exceeds the speech limit.", {
      reason: "text_too_long",
      diagnostics: { chars: text.length, max: VOICE_MAX_TTS_CHARS },
    });
  }
}

export interface VoiceObjectMetadata {
  readonly orgId: string;
  readonly storagePath: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface VoiceStoragePath {
  readonly orgId: string;
  readonly fileName: string;
}

/**
 * Parses the flat client-writable voice path. Nested segments, traversal and
 * non-portable characters are refused rather than normalised.
 */
export function parseVoiceStoragePath(storagePath: string): VoiceStoragePath {
  if (storagePath.includes("..") || storagePath.includes("\\")) {
    throw new AurelithError("DOCUMENT_INVALID", "Voice path is invalid.", {
      reason: "voice_path_invalid",
    });
  }
  const match = VOICE_STORAGE_PATH_PATTERN.exec(storagePath);
  if (match === null) {
    throw new AurelithError("DOCUMENT_INVALID", "Voice path is outside the org voice prefix.", {
      reason: "voice_path_invalid",
    });
  }
  const orgId = match[1];
  const fileName = match[2];
  if (orgId === undefined || fileName === undefined) {
    throw new AurelithError("DOCUMENT_INVALID", "Voice path is invalid.", {
      reason: "voice_path_invalid",
    });
  }
  return { orgId, fileName };
}

/** Path + type + size gate shared by callables and tests. */
export function validateVoiceObject(metadata: VoiceObjectMetadata): void {
  const parsed = parseVoiceStoragePath(metadata.storagePath);
  if (parsed.orgId !== metadata.orgId) {
    throw new AurelithError("AUTH_DENIED", "Voice path belongs to another tenant.", { reason: "org_mismatch" });
  }
  if (metadata.sizeBytes <= 0 || metadata.sizeBytes > VOICE_MAX_AUDIO_BYTES) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", "Audio exceeds 25 MiB.", {
      reason: "audio_too_large",
      diagnostics: { sizeBytes: metadata.sizeBytes, max: VOICE_MAX_AUDIO_BYTES },
    });
  }
  if (!(VOICE_AUDIO_CONTENT_TYPES as readonly string[]).includes(metadata.contentType)) {
    throw new AurelithError("DOCUMENT_INVALID", "Unsupported audio content type.", {
      reason: "unsupported_audio_type",
      diagnostics: { contentType: metadata.contentType },
    });
  }
}

export function enforceDuration(durationMs: number | null): number {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) {
    throw new AurelithError("DOCUMENT_INVALID", "Audio duration could not be probed.", {
      reason: "duration_unprobeable",
    });
  }
  if (durationMs > VOICE_MAX_DURATION_MS) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", "Audio exceeds 10 minutes.", {
      reason: "audio_too_long",
      diagnostics: { durationMs, maxMs: VOICE_MAX_DURATION_MS },
    });
  }
  return durationMs;
}

export function consentDecision(
  doc: VoiceConsentDoc | null,
  policyVersion: string,
): { allowed: true } | { allowed: false; reason: string } {
  if (doc === null || doc.granted !== true) return { allowed: false, reason: "voice_consent_required" };
  if (doc.policyVersion !== policyVersion) {
    return { allowed: false, reason: "voice_consent_policy_changed" };
  }
  return { allowed: true };
}
