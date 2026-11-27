/**
 * Client mirror of the voice contracts in `functions/src/voice/types.ts`.
 *
 * The browser cannot fetch these limits, and inventing them would make the UI
 * lie about what the server accepts. `__tests__/contracts.test.ts` parses the
 * server file and fails on any drift, the same way the plan catalog is gated.
 */

export const VOICE_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const VOICE_MAX_DURATION_MS = 10 * 60 * 1000;
export const VOICE_MAX_TTS_CHARS = 5_000;
export const VOICE_CONSENT_POLICY_VERSION = "2026-01";
/** The recorder shows a countdown once this much of the 10-minute cap is used. */
export const VOICE_COUNTDOWN_AFTER_MS = 8 * 60 * 1000;
/** Mirrors `VOICE_SIGNED_URL_TTL_MS`; the server issues 15-minute read URLs. */
export const VOICE_SIGNED_URL_TTL_MS = 15 * 60 * 1000;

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
export type VoiceLanguageCode = (typeof VOICE_LANGUAGE_CODES)[number];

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

export interface TranscribeAudioResult extends TranscriptionResult {
  readonly audio: {
    readonly storagePath: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly durationMs: number;
  };
  readonly signedUrl: string | null;
  readonly signedUrlUnavailableReason?: string;
}

export interface SynthesizeSpeechResult {
  readonly voiceId: string;
  readonly format: VoiceFormat;
  readonly contentType: string;
  readonly bytes: number;
  readonly storagePath: string;
  readonly audioBase64: string | null;
  readonly inlineUnavailableReason?: string;
  readonly signedUrl: string | null;
  readonly signedUrlUnavailableReason?: string;
}

export interface VoiceOption {
  readonly voiceId: string;
  readonly name: string;
  readonly languageCodes: readonly string[];
  readonly gender?: string;
}

export interface ListVoicesResult {
  readonly provider: "google_speech" | "disabled";
  readonly configured: boolean;
  readonly voices: readonly VoiceOption[];
  readonly fetchedAtMs: number;
}

export interface VoiceConsentResult {
  readonly granted: boolean;
  readonly policyVersion: string;
  readonly grantedAtMs: number | null;
  readonly updatedAtMs: number;
}

/**
 * Storage rules accept exactly these audio types under `orgs/{orgId}/voice/`.
 * MediaRecorder reports `audio/webm;codecs=opus`, so the bare type is what gets
 * uploaded and recorded — never the parameterised string.
 */
const RECORDING_TYPES: readonly {
  readonly match: string;
  readonly contentType: string;
  readonly extension: string;
}[] = [
  { match: "audio/webm", contentType: "audio/webm", extension: "webm" },
  { match: "audio/ogg", contentType: "audio/ogg", extension: "ogg" },
  { match: "audio/mp4", contentType: "audio/mp4", extension: "m4a" },
  { match: "audio/wav", contentType: "audio/wav", extension: "wav" },
  { match: "audio/x-wav", contentType: "audio/wav", extension: "wav" },
];

export interface RecordingFormat {
  readonly contentType: string;
  readonly extension: string;
}

/** `null` means this browser produced a container the server would refuse. */
export function resolveRecordingFormat(mimeType: string): RecordingFormat | null {
  const bare = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const entry = RECORDING_TYPES.find((candidate) => candidate.match === bare);
  return entry === undefined ? null : { contentType: entry.contentType, extension: entry.extension };
}

export function isVoiceLanguage(value: string): value is VoiceLanguageCode {
  return (VOICE_LANGUAGE_CODES as readonly string[]).includes(value);
}

/** Candidate containers to offer MediaRecorder, in preference order. */
export const RECORDER_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
] as const;
