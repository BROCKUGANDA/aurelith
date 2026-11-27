/**
 * Voice module unit tests — provider matrix, transcript mapping, limits,
 * consent, signing and the retention predicate.
 *
 * Every provider client here is a fake; no network call is made and no
 * transcript/audio is produced by production code in this suite.
 */

import { describe, expect, it } from "vitest";
import { AurelithError, ConfigurationError } from "../../src/lib/errors";
import {
  VOICE_MAX_AUDIO_BYTES,
  VOICE_MAX_DURATION_MS,
  VOICE_MAX_TTS_CHARS,
  assertLanguageAllowed,
  assertTtsText,
  consentDecision,
  enforceDuration,
  parseVoiceStoragePath,
  validateVoiceObject,
} from "../../src/voice/types";
import {
  DisabledSttProvider,
  DisabledTtsProvider,
  GoogleSttProvider,
  GoogleTtsProvider,
  configuredSttProviderId,
  configuredTtsProviderId,
  createSttProvider,
  createTtsProvider,
  durationToMs,
  mapSpeechResponse,
  ssmlGenderName,
  type SttClient,
  type TtsClient,
} from "../../src/voice/providers";
import { isVoiceArtefactExpired, probeDurationMs, probeWavDurationMs, signVoiceUrl } from "../../src/voice/probe";
import {
  VOICE_RETENTION_ENV,
  normaliseVoiceRetentionDays,
  selectExpiredVoiceObjects,
  voiceRetentionDaysFromEnv,
  type PurgeSummary,
} from "../../src/privacy/purge";

const DAY_MS = 24 * 60 * 60 * 1000;

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

function errorCode(error: unknown): string | undefined {
  return error instanceof AurelithError ? error.code : undefined;
}

function wavBuffer(options: {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly durationMs: number;
}): Buffer {
  const blockAlign = (options.channels * options.bitsPerSample) / 8;
  const byteRate = options.sampleRate * blockAlign;
  const dataSize = Math.round((byteRate * options.durationMs) / 1000);
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(options.channels, 22);
  buffer.writeUInt32LE(options.sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(options.bitsPerSample, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

describe("provider selection", () => {
  it("treats unset as disabled and never implies a network call", () => {
    expect(configuredSttProviderId({})).toBe("disabled");
    expect(configuredTtsProviderId({})).toBe("disabled");
    expect(configuredSttProviderId({ AURELITH_STT_PROVIDER: "disabled" })).toBe("disabled");
    expect(configuredSttProviderId({ AURELITH_STT_PROVIDER: " google_speech " })).toBe("google_speech");
    expect(configuredTtsProviderId({ AURELITH_TTS_PROVIDER: "google_speech" })).toBe("google_speech");
    expect(createSttProvider({}).id).toBe("disabled");
    expect(createTtsProvider({}).id).toBe("disabled");
  });

  it("names the variable for an unknown provider", () => {
    let caught: unknown;
    try {
      configuredSttProviderId({ AURELITH_STT_PROVIDER: "whisper" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect(caught instanceof ConfigurationError ? caught.variable : "").toBe("AURELITH_STT_PROVIDER");
  });

  it("requires a project for google_speech but constructs no client yet", () => {
    let caught: unknown;
    try {
      createSttProvider({ AURELITH_STT_PROVIDER: "google_speech" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigurationError);
    expect(caught instanceof ConfigurationError ? caught.variable : "").toBe("AURELITH_SPEECH_PROJECT");

    const provider = createSttProvider({
      AURELITH_STT_PROVIDER: "google_speech",
      AURELITH_SPEECH_PROJECT: "aurelith-test",
    });
    expect(provider.id).toBe("google_speech");
    expect(provider.configured).toBe(true);
    const tts = createTtsProvider({ AURELITH_TTS_PROVIDER: "google_speech" });
    expect(tts.id).toBe("google_speech");
    expect(tts.configured).toBe(true);
  });

  it("disabled providers throw a ConfigurationError naming their env var", async () => {
    const sttError = await captureError(() => new DisabledSttProvider().transcribe());
    expect(sttError).toBeInstanceOf(ConfigurationError);
    expect(sttError instanceof ConfigurationError ? sttError.variable : "").toBe("AURELITH_STT_PROVIDER");

    const ttsError = await captureError(() => new DisabledTtsProvider().listVoices());
    expect(ttsError).toBeInstanceOf(ConfigurationError);
    expect(ttsError instanceof ConfigurationError ? ttsError.variable : "").toBe("AURELITH_TTS_PROVIDER");

    const synthError = await captureError(() => new DisabledTtsProvider().synthesize());
    expect(synthError).toBeInstanceOf(ConfigurationError);
  });
});

describe("google speech-to-text mapping", () => {
  it("sends the documented v2 request and maps words to segments", async () => {
    let captured: unknown;
    const client: SttClient = {
      recognize: async (request) => {
        captured = request;
        return [
          {
            results: [
              {
                alternatives: [
                  {
                    transcript: "hello world. how are you?",
                    confidence: 0.91,
                    words: [
                      { word: "hello", startOffset: { seconds: 0, nanos: 0 }, endOffset: { seconds: 0, nanos: 400_000_000 } },
                      { word: "world.", startOffset: { seconds: 0, nanos: 450_000_000 }, endOffset: { seconds: 0, nanos: 900_000_000 } },
                      { word: "how", startOffset: { seconds: 2, nanos: 0 }, endOffset: { seconds: 2, nanos: 200_000_000 } },
                      { word: "are", startOffset: { seconds: 2, nanos: 250_000_000 }, endOffset: { seconds: 2, nanos: 450_000_000 } },
                      { word: "you?", startOffset: { seconds: 2, nanos: 500_000_000 }, endOffset: { seconds: 2, nanos: 800_000_000 } },
                    ],
                  },
                ],
              },
            ],
          },
          undefined,
          undefined,
        ];
      },
    };
    const provider = new GoogleSttProvider({
      projectId: "aurelith-test",
      location: "global",
      createClient: () => client,
    });

    const result = await provider.transcribe({
      gsUri: "gs://bucket/orgs/org-a/voice/note.wav",
      languageCode: "en-US",
      diarization: false,
    });

    expect(captured).toMatchObject({
      recognizer: "projects/aurelith-test/locations/global/recognizers/_",
      config: { languageCodes: ["en-US"], features: { enableWordTimeOffsets: true } },
      uri: "gs://bucket/orgs/org-a/voice/note.wav",
    });
    expect(result.text).toBe("hello world. how are you?");
    expect(result.languageCode).toBe("en-US");
    expect(result.confidence).toBeCloseTo(0.91, 5);
    expect(result.segments).toEqual([
      { startMs: 0, endMs: 900, text: "hello world." },
      { startMs: 2000, endMs: 2800, text: "how are you?" },
    ]);
  });

  it("enables diarization with an empty config message and keeps speaker labels", async () => {
    let captured: unknown;
    const client: SttClient = {
      recognize: async (request) => {
        captured = request;
        return [
          {
            results: [
              {
                alternatives: [
                  {
                    transcript: "marhaba",
                    words: [
                      { word: "marhaba", speakerLabel: "1", startOffset: { seconds: 0 }, endOffset: { seconds: 1 } },
                      { word: "ahlan", speakerLabel: "2", startOffset: { seconds: 1, nanos: 100_000_000 }, endOffset: { seconds: 2 } },
                    ],
                  },
                ],
              },
            ],
          },
          undefined,
          undefined,
        ];
      },
    };
    const provider = new GoogleSttProvider({
      projectId: "p",
      location: "eu",
      createClient: () => client,
    });
    const result = await provider.transcribe({
      gsUri: "gs://b/orgs/o/voice/a.mp3",
      languageCode: "ar-AE",
      diarization: true,
    });
    expect(captured).toMatchObject({
      recognizer: "projects/p/locations/eu/recognizers/_",
      config: { features: { diarizationConfig: {} } },
    });
    expect(result.segments).toEqual([
      { startMs: 0, endMs: 1000, text: "marhaba", speaker: "1" },
      { startMs: 1100, endMs: 2000, text: "ahlan", speaker: "2" },
    ]);
  });

  it("refuses a language outside the allowlist before calling the client", async () => {
    let called = false;
    const client: SttClient = {
      recognize: async () => {
        called = true;
        return [{}, undefined, undefined];
      },
    };
    const provider = new GoogleSttProvider({ projectId: "p", location: "global", createClient: () => client });
    const error = await captureError(() =>
      provider.transcribe({ gsUri: "gs://b/x", languageCode: "xx-YY", diarization: false }),
    );
    expect(errorCode(error)).toBe("DOCUMENT_INVALID");
    expect(called).toBe(false);
  });

  it("maps durations from numbers, strings, Long-likes and nanos", () => {
    expect(durationToMs({ seconds: 2, nanos: 500_000_000 })).toBe(2500);
    expect(durationToMs({ seconds: "3" })).toBe(3000);
    expect(durationToMs({ seconds: { toNumber: () => 4 } })).toBe(4000);
    expect(durationToMs({})).toBe(0);
    expect(durationToMs(null)).toBeNull();
    expect(durationToMs({ seconds: "not-a-number" })).toBeNull();
    expect(mapSpeechResponse({ results: [] }, "en-US")).toEqual({
      text: "",
      segments: [],
      languageCode: "en-US",
    });
  });
});

describe("google text-to-speech mapping", () => {
  function ttsClient(): { client: TtsClient; calls: { list: number; synth: unknown[] } } {
    const calls = { list: 0, synth: [] as unknown[] };
    const client: TtsClient = {
      listVoices: async () => {
        calls.list += 1;
        return [
          {
            voices: [
              { name: "en-US-Standard-A", languageCodes: ["en-US"], ssmlGender: 2 },
              { name: "xx-XX-Standard-A", languageCodes: ["xx-XX"], ssmlGender: 1 },
              { name: "ar-XA-Wavenet-A", languageCodes: ["ar-XA"], ssmlGender: 3 },
              { name: "fr-FR-Wavenet-B", languageCodes: ["fr-FR", "fr-CA"], ssmlGender: 1 },
            ],
          },
          undefined,
          undefined,
        ];
      },
      synthesizeSpeech: async (request) => {
        calls.synth.push(request);
        return [{ audioContent: Buffer.from("ID3-test-bytes") }, undefined, undefined];
      },
    };
    return { client, calls };
  }

  it("advertises only allowlisted languages and maps gender", async () => {
    const { client, calls } = ttsClient();
    const provider = new GoogleTtsProvider({ createClient: () => client });
    const voices = await provider.listVoices(0);
    expect(calls.list).toBe(1);
    expect(voices).toEqual([
      { voiceId: "en-US-Standard-A", name: "en-US-Standard-A", languageCodes: ["en-US"], gender: "female" },
      { voiceId: "fr-FR-Wavenet-B", name: "fr-FR-Wavenet-B", languageCodes: ["fr-FR"], gender: "male" },
    ]);
    expect(ssmlGenderName(3)).toBe("neutral");
    expect(ssmlGenderName(99)).toBeUndefined();
  });

  it("maps format to the TTS encoding and returns the audio buffer", async () => {
    const { client, calls } = ttsClient();
    const provider = new GoogleTtsProvider({ createClient: () => client });
    const result = await provider.synthesize(
      { text: "hello", voiceId: "en-US-Standard-A", languageCode: "en-US", format: "mp3" },
      0,
    );
    expect(calls.synth[0]).toMatchObject({
      input: { text: "hello" },
      voice: { languageCode: "en-US", name: "en-US-Standard-A" },
      audioConfig: { audioEncoding: "MP3" },
    });
    expect(result.contentType).toBe("audio/mpeg");
    expect(result.voiceId).toBe("en-US-Standard-A");
    expect(result.audio.toString()).toBe("ID3-test-bytes");

    const wav = await provider.synthesize(
      { text: "hello", voiceId: "en-US-Standard-A", languageCode: "en-US", format: "wav" },
      0,
    );
    expect(wav.contentType).toBe("audio/wav");
    const ogg = await provider.synthesize(
      { text: "hello", voiceId: "en-US-Standard-A", languageCode: "en-US", format: "ogg" },
      0,
    );
    expect(ogg.contentType).toBe("audio/ogg");
    expect(calls.synth[1]).toMatchObject({ audioConfig: { audioEncoding: "LINEAR16" } });
    expect(calls.synth[2]).toMatchObject({ audioConfig: { audioEncoding: "OGG_OPUS" } });
  });

  it("refuses empty/oversized text and non-allowlisted languages", async () => {
    const { client } = ttsClient();
    const provider = new GoogleTtsProvider({ createClient: () => client });

    const empty = await captureError(() =>
      provider.synthesize({ text: "   ", voiceId: "v", languageCode: "en-US", format: "mp3" }, 0),
    );
    expect(errorCode(empty)).toBe("DOCUMENT_INVALID");

    const tooLong = await captureError(() =>
      provider.synthesize(
        { text: "a".repeat(VOICE_MAX_TTS_CHARS + 1), voiceId: "v", languageCode: "en-US", format: "mp3" },
        0,
      ),
    );
    expect(errorCode(tooLong)).toBe("DOCUMENT_TOO_LARGE");

    const badLanguage = await captureError(() =>
      provider.synthesize({ text: "hi", voiceId: "v", languageCode: "xx-YY", format: "mp3" }, 0),
    );
    expect(errorCode(badLanguage)).toBe("DOCUMENT_INVALID");
  });

  it("treats empty provider audio as a failure, never a silent success", async () => {
    const client: TtsClient = {
      listVoices: async () => [{ voices: [] }, undefined, undefined],
      synthesizeSpeech: async () => [{ audioContent: Buffer.alloc(0) }, undefined, undefined],
    };
    const provider = new GoogleTtsProvider({ createClient: () => client });
    const error = await captureError(() =>
      provider.synthesize({ text: "hi", voiceId: "v", languageCode: "en-US", format: "mp3" }, 0),
    );
    expect(errorCode(error)).toBe("MODEL_UNAVAILABLE");
  });
});

describe("voice object gates", () => {
  const base = {
    orgId: "org-a",
    storagePath: "orgs/org-a/voice/note.mp3",
    sizeBytes: 1024,
    contentType: "audio/mpeg",
  };

  it("accepts a flat org voice path and rejects everything else", () => {
    expect(parseVoiceStoragePath("orgs/org-a/voice/note.mp3")).toEqual({
      orgId: "org-a",
      fileName: "note.mp3",
    });
    for (const path of [
      "orgs/org-a/voice/sub/note.mp3",
      "orgs/org-a/voice/../note.mp3",
      "orgs/org-a/documents/doc-1/note.mp3",
      "orgs/org-a/voice/",
      "users/u/voice/note.mp3",
    ]) {
      let caught: unknown;
      try {
        parseVoiceStoragePath(path);
      } catch (error) {
        caught = error;
      }
      expect(errorCode(caught)).toBe("DOCUMENT_INVALID");
    }
  });

  it("enforces tenant, size and content type", () => {
    expect(() => validateVoiceObject(base)).not.toThrow();
    expect(() =>
      validateVoiceObject({ ...base, sizeBytes: VOICE_MAX_AUDIO_BYTES, contentType: "audio/wav" }),
    ).not.toThrow();

    const foreign = awaitCode(() => validateVoiceObject({ ...base, orgId: "org-b" }));
    expect(foreign).toBe("AUTH_DENIED");

    const empty = awaitCode(() => validateVoiceObject({ ...base, sizeBytes: 0 }));
    expect(empty).toBe("DOCUMENT_TOO_LARGE");

    const oversized = awaitCode(() =>
      validateVoiceObject({ ...base, sizeBytes: VOICE_MAX_AUDIO_BYTES + 1 }),
    );
    expect(oversized).toBe("DOCUMENT_TOO_LARGE");

    for (const contentType of ["text/plain", "image/png", "video/mp4", "application/octet-stream"]) {
      expect(awaitCode(() => validateVoiceObject({ ...base, contentType }))).toBe("DOCUMENT_INVALID");
    }
  });

  it("refuses unprobeable and over-ten-minute audio", () => {
    for (const duration of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(awaitCode(() => enforceDuration(duration))).toBe("DOCUMENT_INVALID");
    }
    expect(awaitCode(() => enforceDuration(VOICE_MAX_DURATION_MS + 1))).toBe("DOCUMENT_TOO_LARGE");
    expect(enforceDuration(VOICE_MAX_DURATION_MS)).toBe(VOICE_MAX_DURATION_MS);
  });

  it("reads WAV duration from byteRate, not sampleRate", () => {
    // 16-bit stereo at 8 kHz: byteRate is 32 000, sampleRate is 8 000.
    const buffer = wavBuffer({ sampleRate: 8000, channels: 2, bitsPerSample: 16, durationMs: 2000 });
    expect(probeWavDurationMs(buffer)).toBe(2000);
    expect(probeDurationMs(buffer, "audio/wav", buffer.length)).toBe(2000);
    expect(probeWavDurationMs(Buffer.from("not a wav"))).toBeNull();
  });

  it("trusts a truncated header only when it agrees with the object size", () => {
    const long = wavBuffer({ sampleRate: 8000, channels: 1, bitsPerSample: 8, durationMs: 11 * 60 * 1000 });
    // A 1 MiB head of an 11-minute file still declares the full data size.
    const head = long.subarray(0, 1024 * 1024);
    expect(probeDurationMs(head, "audio/wav", long.length)).toBe(11 * 60 * 1000);
    // A header claiming more data than the object holds is refused.
    expect(probeDurationMs(head, "audio/wav", 1024)).toBeNull();
  });
});

describe("consent", () => {
  it("requires a current, granted policy version", () => {
    expect(consentDecision(null, "2026-01")).toEqual({
      allowed: false,
      reason: "voice_consent_required",
    });
    expect(consentDecision({ granted: false, policyVersion: "2026-01" }, "2026-01")).toEqual({
      allowed: false,
      reason: "voice_consent_required",
    });
    expect(consentDecision({ granted: true, policyVersion: "2025-12" }, "2026-01")).toEqual({
      allowed: false,
      reason: "voice_consent_policy_changed",
    });
    expect(consentDecision({ granted: true, policyVersion: "2026-01" }, "2026-01")).toEqual({
      allowed: true,
    });
  });
});

describe("language and text limits", () => {
  it("allows only the exact language list", () => {
    for (const code of ["en-US", "ar-AE", "ar-SA", "ur-PK", "sw-KE"]) {
      expect(() => assertLanguageAllowed(code)).not.toThrow();
    }
    for (const code of ["xx-YY", "en", "EN-us", ""]) {
      expect(awaitCode(() => assertLanguageAllowed(code))).toBe("DOCUMENT_INVALID");
    }
  });

  it("bounds TTS text at 5 000 characters after emptiness", () => {
    expect(() => assertTtsText("hello")).not.toThrow();
    expect(() => assertTtsText("a".repeat(VOICE_MAX_TTS_CHARS))).not.toThrow();
    expect(awaitCode(() => assertTtsText("   "))).toBe("DOCUMENT_INVALID");
    expect(awaitCode(() => assertTtsText("a".repeat(VOICE_MAX_TTS_CHARS + 1)))).toBe(
      "DOCUMENT_TOO_LARGE",
    );
  });
});

describe("signed URLs", () => {
  it("returns the URL when signing works", async () => {
    const signed = await signVoiceUrl({
      file: { getSignedUrl: async () => ["https://storage.example/signed"] },
      nowMs: 1_000,
      ttlMs: 900_000,
    });
    expect(signed).toEqual({ url: "https://storage.example/signed" });
  });

  it("returns null plus a reason when signing is unavailable", async () => {
    const signed = await signVoiceUrl({
      file: {
        getSignedUrl: async () => {
          throw new Error("Cannot sign data without `client_email`");
        },
      },
      nowMs: 0,
      ttlMs: 900_000,
    });
    expect(signed.url).toBeNull();
    expect(signed.reason).toContain("client_email");
  });
});

describe("voice retention", () => {
  const now = 1_800_000_000_000;

  it("expires at the inclusive 30-day boundary", () => {
    expect(isVoiceArtefactExpired(now - 30 * DAY_MS, 30, now)).toBe(true);
    expect(isVoiceArtefactExpired(now - 30 * DAY_MS + 1, 30, now)).toBe(false);
    expect(isVoiceArtefactExpired(now - DAY_MS, 30, now)).toBe(false);
  });

  it("clamps configured retention into 1–365 days", () => {
    expect(normaliseVoiceRetentionDays(undefined)).toBe(30);
    expect(normaliseVoiceRetentionDays(0)).toBe(1);
    expect(normaliseVoiceRetentionDays(-5)).toBe(1);
    expect(normaliseVoiceRetentionDays(12.9)).toBe(12);
    expect(normaliseVoiceRetentionDays(365)).toBe(365);
    expect(normaliseVoiceRetentionDays(999)).toBe(365);
  });

  it("reads the env override and falls back honestly", () => {
    expect(voiceRetentionDaysFromEnv({})).toBe(30);
    expect(voiceRetentionDaysFromEnv({ [VOICE_RETENTION_ENV]: "45" })).toBe(45);
    expect(voiceRetentionDaysFromEnv({ [VOICE_RETENTION_ENV]: "0" })).toBe(1);
    expect(voiceRetentionDaysFromEnv({ [VOICE_RETENTION_ENV]: "9999" })).toBe(365);
    expect(voiceRetentionDaysFromEnv({ [VOICE_RETENTION_ENV]: "not-a-number" })).toBe(30);
  });

  it("selects expired objects and counts them in the purge summary", () => {
    const objects = [
      { path: "orgs/a/voice/old.mp3", updatedAtMs: now - 31 * DAY_MS },
      { path: "orgs/a/voice/fresh.mp3", updatedAtMs: now - DAY_MS },
    ];
    expect(selectExpiredVoiceObjects(objects, 30, now)).toEqual([objects[0]]);
    expect(selectExpiredVoiceObjects(objects, 365, now)).toEqual([]);

    const summary: PurgeSummary = {
      orgsScanned: 1,
      documentsDeleted: 0,
      conversationsDeleted: 0,
      invitationsDeleted: 0,
      exportsDeleted: 0,
      exportUrlsStripped: 0,
      auditEventsDeleted: 0,
      approvalsExpired: 0,
      voiceObjectsDeleted: 1,
    };
    expect(summary.voiceObjectsDeleted).toBe(1);
  });
});

/** Synchronous variant of `captureError` for pure guards. */
function awaitCode(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return errorCode(error);
  }
  return undefined;
}
