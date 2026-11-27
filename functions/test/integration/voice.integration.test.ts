/**
 * Voice callables end-to-end against the emulators (Firestore + Storage).
 *
 * The providers are injected fakes: no Google call is made. The bytes below are
 * test fixtures only — production code never invents a transcript or audio.
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import {
  listVoices,
  setVoiceConsent,
  synthesizeSpeech,
  transcribeAudio,
} from "../../src/voice/callables";
import {
  resetVoiceProvidersForTests,
  setVoiceProvidersForTests,
  type SttProvider,
  type TtsProvider,
} from "../../src/voice/providers";
import { VOICE_CONSENT_POLICY_VERSION, VOICE_FORMATS } from "../../src/voice/types";

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-a";
const OTHER_ORG = "org-b";
const MEMBER = "member-1";
const VIEWER = "viewer-1";
const OUTSIDER = "outsider-1";

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function voicePath(fileName: string, orgId = ORG): string {
  return `orgs/${orgId}/voice/${fileName}`;
}

/** Minimal RIFF/WAVE fixture: 8-bit mono at 8 kHz (byteRate = 8000). */
function wav(durationMs: number): Buffer {
  const sampleRate = 8000;
  const byteRate = sampleRate;
  const dataSize = Math.round((byteRate * durationMs) / 1000);
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

async function upload(path: string, body: Buffer, contentType: string): Promise<void> {
  await storage().file(path).save(body, { contentType, resumable: false });
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "voice_consents",
    "audit_events",
    "usage_events",
    "rate_limits",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
  const [files] = await storage().getFiles({ prefix: "orgs/" });
  await Promise.all(files.map((file) => file.delete().catch(() => undefined)));
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Alpha",
    slug: "alpha",
    status: "active",
    ownerUid: MEMBER,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  const memberships: Array<[string, string[]]> = [
    [MEMBER, ["org.member"]],
    [VIEWER, ["project.viewer"]],
  ];
  for (const [uid, roleIds] of memberships) {
    await db()
      .collection("organizations")
      .doc(ORG)
      .collection("memberships")
      .doc(uid)
      .set({ uid, orgId: ORG, roleIds, status: "active", createdAt: now, updatedAt: now });
  }
}

async function grantConsent(uid = MEMBER): Promise<void> {
  await setVoiceConsent.run(call({ orgId: ORG, granted: true }, uid));
}

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details: unknown = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires the Storage emulator").toBeDefined();

  const stt: SttProvider = {
    id: "google_speech",
    configured: true,
    transcribe: async (request) => ({
      text: "hello from the fixture",
      segments: [{ startMs: 0, endMs: 900, text: "hello from the fixture" }],
      languageCode: request.languageCode,
      confidence: 0.93,
    }),
  };
  const tts: TtsProvider = {
    id: "google_speech",
    configured: true,
    listVoices: async () => [
      { voiceId: "en-US-Standard-A", name: "en-US-Standard-A", languageCodes: ["en-US"], gender: "female" },
      { voiceId: "ar-AE-Standard-A", name: "ar-AE-Standard-A", languageCodes: ["ar-AE"], gender: "female" },
    ],
    synthesize: async (request) => ({
      audio: Buffer.from(`test-tts-bytes-${request.format}`, "utf8"),
      contentType: VOICE_FORMATS[request.format].contentType,
      voiceId: request.voiceId,
    }),
  };
  setVoiceProvidersForTests({ stt, tts });
});

afterAll(() => {
  resetVoiceProvidersForTests();
});

beforeEach(async () => {
  await wipe();
  await seed();
});

describe("voice consent", () => {
  it("refuses transcription before consent is granted", async () => {
    await upload(voicePath("note.wav"), wav(2000), "audio/wav");
    const error = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("note.wav"), languageCode: "en-US" }, MEMBER),
      ),
    );
    expect(wireCode(error)).toBe("AUTH_DENIED");
  });

  it("records consent with the current policy version and audits it", async () => {
    const response = await setVoiceConsent.run(call({ orgId: ORG, granted: true }, MEMBER));
    expect(response).toMatchObject({
      granted: true,
      policyVersion: VOICE_CONSENT_POLICY_VERSION,
    });
    const doc = await db().collection("voice_consents").doc(MEMBER).get();
    expect(doc.get("granted")).toBe(true);
    expect(doc.get("policyVersion")).toBe(VOICE_CONSENT_POLICY_VERSION);
    expect(doc.get("orgId")).toBe(ORG);
    expect(doc.get("grantedAtMs")).toBeTypeOf("number");

    const audit = await db()
      .collection("audit_events")
      .where("action", "==", "voice.consent.granted")
      .get();
    expect(audit.size).toBe(1);
  });

  it("revoking consent blocks synthesis again", async () => {
    await grantConsent();
    await setVoiceConsent.run(call({ orgId: ORG, granted: false }, MEMBER));
    const error = await captureError(() =>
      synthesizeSpeech.run(
        call(
          {
            orgId: ORG,
            text: "hello",
            voiceId: "en-US-Standard-A",
            languageCode: "en-US",
            format: "mp3",
          },
          MEMBER,
        ),
      ),
    );
    expect(wireCode(error)).toBe("AUTH_DENIED");
  });
});

describe("transcription", () => {
  it("transcribes a consented recording with probed duration and a null signed URL", async () => {
    await grantConsent();
    const body = wav(2000);
    await upload(voicePath("note.wav"), body, "audio/wav");

    const response = (await transcribeAudio.run(
      call({ orgId: ORG, storagePath: voicePath("note.wav"), languageCode: "en-US" }, MEMBER),
    )) as {
      text: string;
      segments: Array<{ startMs: number; endMs: number; text: string }>;
      languageCode: string;
      confidence?: number;
      audio: { storagePath: string; contentType: string; sizeBytes: number; durationMs: number };
      signedUrl: string | null;
      signedUrlUnavailableReason?: string;
    };

    expect(response.text).toBe("hello from the fixture");
    expect(response.segments).toEqual([
      { startMs: 0, endMs: 900, text: "hello from the fixture" },
    ]);
    expect(response.languageCode).toBe("en-US");
    expect(response.confidence).toBeCloseTo(0.93, 5);
    expect(response.audio).toMatchObject({
      storagePath: voicePath("note.wav"),
      contentType: "audio/wav",
      sizeBytes: body.byteLength,
      durationMs: 2000,
    });
    // The emulator has no signing credentials: null plus a reason, never a fake URL.
    expect(response.signedUrl).toBeNull();
    expect(response.signedUrlUnavailableReason).toBeTypeOf("string");
    expect((await db().collection("usage_events").where("metric", "==", "voice.runs").get()).size).toBe(1);
  });

  it("refuses a language outside the allowlist", async () => {
    await grantConsent();
    await upload(voicePath("note.wav"), wav(1000), "audio/wav");
    const error = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("note.wav"), languageCode: "xx-YY" }, MEMBER),
      ),
    );
    expect(wireCode(error)).toBe("DOCUMENT_INVALID");
  });

  it("refuses paths outside the org voice prefix and other tenants", async () => {
    await grantConsent();
    await upload(voicePath("note.wav"), wav(1000), "audio/wav");

    const outside = await captureError(() =>
      transcribeAudio.run(
        call(
          { orgId: ORG, storagePath: `orgs/${ORG}/documents/doc-1/note.wav`, languageCode: "en-US" },
          MEMBER,
        ),
      ),
    );
    expect(wireCode(outside)).toBe("DOCUMENT_INVALID");

    const foreign = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("note.wav", OTHER_ORG), languageCode: "en-US" }, MEMBER),
      ),
    );
    expect(wireCode(foreign)).toBe("AUTH_DENIED");
  });

  it("refuses audio longer than ten minutes", async () => {
    await grantConsent();
    await upload(voicePath("long.wav"), wav(11 * 60 * 1000), "audio/wav");
    const error = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("long.wav"), languageCode: "en-US" }, MEMBER),
      ),
    );
    expect(wireCode(error)).toBe("DOCUMENT_TOO_LARGE");
  });

  it("refuses unsupported content types and missing objects", async () => {
    await grantConsent();
    await upload(voicePath("note.txt"), Buffer.from("not audio"), "text/plain");
    const unsupported = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("note.txt"), languageCode: "en-US" }, MEMBER),
      ),
    );
    expect(wireCode(unsupported)).toBe("DOCUMENT_INVALID");

    const missing = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("absent.wav"), languageCode: "en-US" }, MEMBER),
      ),
    );
    expect(wireCode(missing)).toBe("DOCUMENT_INVALID");
  });

  it("refuses callers outside the org", async () => {
    await upload(voicePath("note.wav"), wav(1000), "audio/wav");
    const error = await captureError(() =>
      transcribeAudio.run(
        call({ orgId: ORG, storagePath: voicePath("note.wav"), languageCode: "en-US" }, OUTSIDER),
      ),
    );
    expect(wireCode(error)).toBe("AUTH_DENIED");
  });
});

describe("synthesis", () => {
  it("stores the audio under the org voice prefix and reports signing unavailable", async () => {
    await grantConsent();
    const response = (await synthesizeSpeech.run(
      call(
        {
          orgId: ORG,
          text: "hello",
          voiceId: "en-US-Standard-A",
          languageCode: "en-US",
          format: "mp3",
        },
        MEMBER,
      ),
    )) as {
      voiceId: string;
      format: string;
      contentType: string;
      bytes: number;
      storagePath: string;
      audioBase64: string | null;
      signedUrl: string | null;
      signedUrlUnavailableReason?: string;
    };

    expect(response.voiceId).toBe("en-US-Standard-A");
    expect(response.format).toBe("mp3");
    expect(response.contentType).toBe("audio/mpeg");
    expect(response.bytes).toBeGreaterThan(0);
    expect(response.storagePath.startsWith(`orgs/${ORG}/voice/`)).toBe(true);
    expect(response.audioBase64).toBeTypeOf("string");
    expect(Buffer.from(response.audioBase64 ?? "", "base64").toString("utf8")).toBe(
      "test-tts-bytes-mp3",
    );
    expect(response.signedUrl).toBeNull();
    expect(response.signedUrlUnavailableReason).toBeTypeOf("string");

    const [exists] = await storage().file(response.storagePath).exists();
    expect(exists).toBe(true);
    expect((await db().collection("usage_events").where("metric", "==", "voice.runs").get()).size).toBe(1);
  });

  it("refuses text over 5 000 characters", async () => {
    await grantConsent();
    const error = await captureError(() =>
      synthesizeSpeech.run(
        call(
          {
            orgId: ORG,
            text: "a".repeat(5_001),
            voiceId: "en-US-Standard-A",
            languageCode: "en-US",
            format: "mp3",
          },
          MEMBER,
        ),
      ),
    );
    expect(wireCode(error)).toBe("DOCUMENT_TOO_LARGE");
  });

  it("refuses a language outside the allowlist", async () => {
    await grantConsent();
    const error = await captureError(() =>
      synthesizeSpeech.run(
        call(
          {
            orgId: ORG,
            text: "hello",
            voiceId: "en-US-Standard-A",
            languageCode: "xx-YY",
            format: "mp3",
          },
          MEMBER,
        ),
      ),
    );
    expect(wireCode(error)).toBe("DOCUMENT_INVALID");
  });
});

describe("listVoices", () => {
  it("returns the provider's allowlisted voices", async () => {
    const response = (await listVoices.run(call({ orgId: ORG }, VIEWER))) as {
      provider: string;
      configured: boolean;
      voices: Array<{ voiceId: string; languageCodes: string[] }>;
      fetchedAtMs: number;
    };
    expect(response.provider).toBe("google_speech");
    expect(response.configured).toBe(true);
    expect(response.voices.map((voice) => voice.voiceId)).toEqual([
      "en-US-Standard-A",
      "ar-AE-Standard-A",
    ]);
    expect(response.fetchedAtMs).toBeTypeOf("number");
  });

  it("refuses non-members", async () => {
    const error = await captureError(() => listVoices.run(call({ orgId: ORG }, OUTSIDER)));
    expect(wireCode(error)).toBe("AUTH_DENIED");
  });
});
