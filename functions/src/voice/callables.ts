/**
 * Voice callables (module K, server side).
 *
 * Four operations, one trust story:
 *   - `setVoiceConsent` records the caller's consent decision per policy
 *     version in `voice_consents/{uid}`;
 *   - `transcribeAudio` refuses unless consent is current, the object lives in
 *     `orgs/{orgId}/voice/` for the caller's org, is ≤25 MiB, an allowlisted
 *     audio type, and ≤10 minutes by container-header probe;
 *   - `synthesizeSpeech` refuses text over 5 000 characters and only speaks
 *     allowlisted languages;
 *   - `listVoices` advertises only voices that speak an allowlisted language.
 *
 * Signed read URLs live 15 minutes. When the runtime cannot sign (no service
 * account key, e.g. the emulator) the response carries `signedUrl: null` plus a
 * reason, and the server logs it — the callable never pretends it produced a
 * URL.
 *
 * No transcripts or audio are persisted by these callables. Transcripts are
 * returned to the caller; synthesized audio is written to the org voice prefix
 * so the 30-day retention sweep can delete it.
 */

import { z } from "zod";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError, ConfigurationError, redactForLog } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { requireMember } from "../lib/authz";
import { readMillis, readString } from "../lib/values";
import { consumeRateLimit } from "../guards/rate-limit";
import { recordExecutionUsage } from "../modules/usage";
import { assertNoTokenMaterial } from "../integrations/types";
import {
  VOICE_CONSENT_POLICY_VERSION,
  VOICE_FORMATS,
  VOICE_MAX_AUDIO_BYTES,
  VOICE_SIGNED_URL_TTL_MS,
  assertLanguageAllowed,
  assertTtsText,
  consentDecision,
  enforceDuration,
  parseVoiceStoragePath,
  validateVoiceObject,
  type TranscriptSegment,
  type VoiceConsentDoc,
  type VoiceFormat,
  type VoiceOption,
} from "./types";
import { probeDurationMs, signVoiceUrl } from "./probe";
import { getSttProvider, getTtsProvider, type VoiceProviderId } from "./providers";

/** Inline audio is capped so a callable response stays under the 10 MiB frame. */
export const VOICE_INLINE_AUDIO_MAX_BYTES = 2 * 1024 * 1024;
/** Bytes read from each end of an object for the duration probe. */
export const VOICE_PROBE_WINDOW_BYTES = 1024 * 1024;
/** Container types whose duration lives near the end of the file. */
const TAIL_PROBE_CONTENT_TYPES: ReadonlySet<string> = new Set(["audio/ogg", "audio/mp4"]);

// ---------------------------------------------------------------------------
// Storage plumbing (narrow shapes so unit tests can drive the probe directly)
// ---------------------------------------------------------------------------

export interface DownloadableFile {
  download(options?: { start?: number; end?: number }): Promise<[Buffer]>;
}

export interface SignableFile {
  getSignedUrl(config: { action: "read"; expires: number }): Promise<[string]>;
}

export interface VoiceObjectMetadataRead {
  readonly sizeBytes: number;
  readonly contentType: string;
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code: unknown = error.code;
  return code === 404 || code === 5 || code === "not-found";
}

function voiceFile(storagePath: string) {
  return getAdminStorage().bucket(defaultBucketName()).file(storagePath);
}

export async function readVoiceObjectMetadata(storagePath: string): Promise<VoiceObjectMetadataRead> {
  const file = voiceFile(storagePath);
  let metadata: { size?: string | number; contentType?: string };
  try {
    [metadata] = await file.getMetadata();
  } catch (error) {
    if (isMissingObject(error)) {
      throw new AurelithError("DOCUMENT_INVALID", "Voice object was not found.", {
        reason: "voice_object_not_found",
      });
    }
    throw error;
  }
  const rawSize = metadata.size;
  const sizeBytes = typeof rawSize === "number" ? rawSize : Number(rawSize);
  if (!Number.isFinite(sizeBytes)) {
    throw new AurelithError("DOCUMENT_INVALID", "Voice object size is unknown.", {
      reason: "voice_size_unknown",
    });
  }
  return {
    sizeBytes,
    contentType: typeof metadata.contentType === "string" ? metadata.contentType : "",
  };
}

/**
 * Probes duration from the container header. Files whose duration metadata can
 * live at the end (Ogg granule, trailing `moov`) get a bounded tail read as a
 * second attempt; anything still unparseable returns null and the callable
 * refuses rather than guessing.
 */
export async function probeStoredAudioDuration(
  file: DownloadableFile,
  sizeBytes: number,
  contentType: string,
): Promise<number | null> {
  if (sizeBytes <= 0) return null;
  const headEnd = Math.min(sizeBytes, VOICE_PROBE_WINDOW_BYTES) - 1;
  const [head] = await file.download({ start: 0, end: headEnd });
  const headDuration = probeDurationMs(head, contentType, sizeBytes);
  if (headDuration !== null) return headDuration;
  if (!TAIL_PROBE_CONTENT_TYPES.has(contentType) || sizeBytes <= VOICE_PROBE_WINDOW_BYTES) {
    return null;
  }
  const tailStart = Math.max(0, sizeBytes - VOICE_PROBE_WINDOW_BYTES);
  const [tail] = await file.download({ start: tailStart, end: sizeBytes - 1 });
  return probeDurationMs(tail, contentType);
}

// ---------------------------------------------------------------------------
// Consent
// ---------------------------------------------------------------------------

/**
 * Consent is per person, not per org: the document lives at
 * `voice_consents/{uid}` because the policy governs the speaker's own voice.
 * `orgId` on the document records where the decision was made.
 */
export async function readVoiceConsent(uid: string): Promise<VoiceConsentDoc | null> {
  const snap = await getDb().collection(Collections.voiceConsents).doc(uid).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  const granted = data["granted"];
  const policyVersion = readString(data["policyVersion"]);
  // A malformed consent document grants nothing.
  if (typeof granted !== "boolean" || policyVersion === undefined) return null;
  const grantedAtMs = readMillis(data["grantedAtMs"]);
  return {
    granted,
    policyVersion,
    ...(grantedAtMs === undefined ? {} : { grantedAtMs }),
  };
}

async function requireVoiceConsent(uid: string): Promise<void> {
  const decision = consentDecision(await readVoiceConsent(uid), VOICE_CONSENT_POLICY_VERSION);
  if (!decision.allowed) {
    throw new AurelithError("AUTH_DENIED", "Voice consent is required for this operation.", {
      reason: decision.reason,
      diagnostics: { policyVersion: VOICE_CONSENT_POLICY_VERSION },
    });
  }
}

// ---------------------------------------------------------------------------
// Provider failure mapping
// ---------------------------------------------------------------------------

function rethrowProviderFailure(direction: "stt" | "tts", error: unknown): never {
  if (error instanceof AurelithError || error instanceof ConfigurationError) throw error;
  throw new AurelithError(
    "MODEL_UNAVAILABLE",
    direction === "stt" ? "Speech-to-text is unavailable." : "Text-to-speech is unavailable.",
    { reason: `${direction}_provider_failed` },
    error,
  );
}

// ---------------------------------------------------------------------------
// setVoiceConsent
// ---------------------------------------------------------------------------

const consentSchema = z
  .object({
    orgId: documentIdSchema(),
    granted: z.boolean(),
  })
  .strict();

export const setVoiceConsent = defineCallable(
  { timeoutSeconds: 30, memory: "256MiB" },
  consentSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const membership = requireMember(caller, data.orgId);
    const document = {
      uid: caller.uid,
      orgId: data.orgId,
      granted: data.granted,
      policyVersion: VOICE_CONSENT_POLICY_VERSION,
      grantedAtMs: data.granted ? nowMs : null,
      updatedAtMs: nowMs,
    };
    // Defence in depth: consent docs are plain booleans/versions, never secrets.
    assertNoTokenMaterial(document, "voice_consent");
    await getDb().collection(Collections.voiceConsents).doc(caller.uid).set(document, { merge: true });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: membership.roleIds },
      action: data.granted ? "voice.consent.granted" : "voice.consent.revoked",
      targetPath: `${Collections.voiceConsents}/${caller.uid}`,
      targetId: caller.uid,
      after: { granted: data.granted, policyVersion: VOICE_CONSENT_POLICY_VERSION },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return {
      granted: data.granted,
      policyVersion: VOICE_CONSENT_POLICY_VERSION,
      grantedAtMs: data.granted ? nowMs : null,
      updatedAtMs: nowMs,
    };
  },
);

// ---------------------------------------------------------------------------
// transcribeAudio
// ---------------------------------------------------------------------------

const transcribeSchema = z
  .object({
    orgId: documentIdSchema(),
    storagePath: z.string().trim().min(1).max(512),
    languageCode: z.string().trim().min(2).max(16),
    diarization: z.boolean().optional(),
  })
  .strict();

export interface TranscribeAudioResult {
  readonly text: string;
  readonly segments: readonly TranscriptSegment[];
  readonly languageCode: string;
  readonly confidence?: number;
  readonly audio: {
    readonly storagePath: string;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly durationMs: number;
  };
  readonly signedUrl: string | null;
  readonly signedUrlUnavailableReason?: string;
}

export const transcribeAudio = defineCallable(
  { timeoutSeconds: 120, memory: "1GiB" },
  transcribeSchema,
  async ({ caller, data, correlationId, nowMs }): Promise<TranscribeAudioResult> => {
    requireMember(caller, data.orgId);
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    assertLanguageAllowed(data.languageCode);
    await requireVoiceConsent(caller.uid);

    const parsed = parseVoiceStoragePath(data.storagePath);
    if (parsed.orgId !== data.orgId) {
      throw new AurelithError("AUTH_DENIED", "Voice path belongs to another tenant.", {
        reason: "org_mismatch",
      });
    }
    const metadata = await readVoiceObjectMetadata(data.storagePath);
    validateVoiceObject({
      orgId: data.orgId,
      storagePath: data.storagePath,
      sizeBytes: metadata.sizeBytes,
      contentType: metadata.contentType,
    });

    const file = voiceFile(data.storagePath);
    const durationMs = enforceDuration(
      await probeStoredAudioDuration(file, metadata.sizeBytes, metadata.contentType),
    );

    const provider = getSttProvider();
    let result;
    try {
      result = await provider.transcribe({
        gsUri: `gs://${defaultBucketName()}/${data.storagePath}`,
        languageCode: data.languageCode,
        diarization: data.diarization ?? false,
      });
    } catch (error) {
      rethrowProviderFailure("stt", error);
    }

    const signed = await signVoiceUrl({
      file,
      nowMs,
      ttlMs: VOICE_SIGNED_URL_TTL_MS,
    });
    if (signed.url === null) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "voice_signed_url_unavailable",
          correlationId,
          operation: "transcribe",
          storagePath: data.storagePath,
          reason: redactForLog(signed.reason ?? "signing_failed"),
        }),
      );
    }

    await getDb().runTransaction((tx) => recordExecutionUsage(tx, {
      orgId: data.orgId,
      uid: caller.uid,
      kind: "voice",
      executionId: `stt:${caller.uid}:${nowMs}`,
      occurredAt: new Date(nowMs),
    }));

    return {
      text: result.text,
      segments: result.segments,
      languageCode: result.languageCode,
      ...(result.confidence === undefined ? {} : { confidence: result.confidence }),
      audio: {
        storagePath: data.storagePath,
        contentType: metadata.contentType,
        sizeBytes: metadata.sizeBytes,
        durationMs,
      },
      signedUrl: signed.url,
      ...(signed.url === null
        ? { signedUrlUnavailableReason: redactForLog(signed.reason ?? "signing_failed") }
        : {}),
    };
  },
);

// ---------------------------------------------------------------------------
// synthesizeSpeech
// ---------------------------------------------------------------------------

const synthesizeSchema = z
  .object({
    orgId: documentIdSchema(),
    // Generous schema bound; `assertTtsText` owns the documented 5 000 limit so
    // the failure carries DOCUMENT_TOO_LARGE instead of a generic parse error.
    text: z.string().min(1).max(50_000),
    voiceId: z.string().trim().min(1).max(200),
    languageCode: z.string().trim().min(2).max(16),
    format: z.enum(["mp3", "wav", "ogg"]),
  })
  .strict();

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

export const synthesizeSpeech = defineCallable(
  { timeoutSeconds: 60, memory: "512MiB" },
  synthesizeSchema,
  async ({ caller, data, correlationId, nowMs }): Promise<SynthesizeSpeechResult> => {
    requireMember(caller, data.orgId);
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    assertTtsText(data.text);
    assertLanguageAllowed(data.languageCode);
    await requireVoiceConsent(caller.uid);

    const provider = getTtsProvider();
    let result;
    try {
      result = await provider.synthesize(
        {
          text: data.text,
          voiceId: data.voiceId,
          languageCode: data.languageCode,
          format: data.format,
        },
        nowMs,
      );
    } catch (error) {
      rethrowProviderFailure("tts", error);
    }

    if (result.audio.length > VOICE_MAX_AUDIO_BYTES) {
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Synthesized audio exceeds 25 MiB.", {
        reason: "synthesis_too_large",
        diagnostics: { bytes: result.audio.length, max: VOICE_MAX_AUDIO_BYTES },
      });
    }

    const extension = VOICE_FORMATS[data.format].extension;
    const storagePath = `orgs/${data.orgId}/voice/tts-${caller.uid}-${nowMs}.${extension}`;
    const file = voiceFile(storagePath);
    await file.save(result.audio, {
      contentType: result.contentType,
      resumable: false,
      metadata: {
        cacheControl: "private, max-age=0",
        metadata: { createdBy: caller.uid, orgId: data.orgId, kind: "tts" },
      },
    });

    const signed = await signVoiceUrl({ file, nowMs, ttlMs: VOICE_SIGNED_URL_TTL_MS });
    if (signed.url === null) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "voice_signed_url_unavailable",
          correlationId,
          operation: "synthesize",
          storagePath,
          reason: redactForLog(signed.reason ?? "signing_failed"),
        }),
      );
    }

    const inline = result.audio.length <= VOICE_INLINE_AUDIO_MAX_BYTES ? result.audio.toString("base64") : null;

    await getDb().runTransaction((tx) => recordExecutionUsage(tx, {
      orgId: data.orgId,
      uid: caller.uid,
      kind: "voice",
      executionId: `tts:${caller.uid}:${nowMs}`,
      occurredAt: new Date(nowMs),
    }));

    return {
      voiceId: result.voiceId,
      format: data.format,
      contentType: result.contentType,
      bytes: result.audio.length,
      storagePath,
      audioBase64: inline,
      ...(inline === null
        ? { inlineUnavailableReason: "audio_too_large_for_inline" }
        : {}),
      signedUrl: signed.url,
      ...(signed.url === null
        ? { signedUrlUnavailableReason: redactForLog(signed.reason ?? "signing_failed") }
        : {}),
    };
  },
);

// ---------------------------------------------------------------------------
// listVoices
// ---------------------------------------------------------------------------

const listVoicesSchema = z.object({ orgId: documentIdSchema() }).strict();

export interface ListVoicesResult {
  readonly provider: VoiceProviderId;
  readonly configured: boolean;
  readonly voices: readonly VoiceOption[];
  readonly fetchedAtMs: number;
}

export const listVoices = defineCallable(
  { timeoutSeconds: 30, memory: "256MiB" },
  listVoicesSchema,
  async ({ caller, data, nowMs }): Promise<ListVoicesResult> => {
    requireMember(caller, data.orgId);
    await consumeRateLimit({
      tier: "callable.read",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    const provider = getTtsProvider();
    const voices = await provider.listVoices(nowMs);
    return {
      provider: provider.id,
      configured: provider.configured,
      voices,
      fetchedAtMs: nowMs,
    };
  },
);
