/**
 * Multimodal ingestion + `describeImage` against the emulators.
 *
 * Providers are injected fakes: no Google Vision/Gemini call is made and the
 * fixture bytes are test-only. Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { ingestImageObject, ingestVideoObject } from "../../src/multimodal/ingest";
import { attachVideoFrames } from "../../src/multimodal/frames";
import { ingestAudioKnowledge } from "../../src/multimodal/audio";
import { resetVoiceProvidersForTests, setVoiceProvidersForTests } from "../../src/voice/providers";
import { describeImage } from "../../src/multimodal/describe";
import {
  DisabledVisionModelProvider,
  DisabledVisionProvider,
  resetVisionProvidersForTests,
  setVisionProvidersForTests,
  type VisionModelProvider,
  type VisionProvider,
} from "../../src/multimodal/vision";
import { listModelProfiles } from "../../src/models/callables";

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-mm";
const OTHER_ORG = "org-mm-other";
const MEMBER = "member-mm";

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

const OCR_TEXT = "INVOICE\nTotal 42.00 USD";
const MODEL_TEXT = "A scanned invoice with a total of 42.00 USD.";

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function mp4(timescale: number, duration: number): Buffer {
  const buffer = Buffer.alloc(32);
  buffer.write("mvhd", 4, "ascii");
  buffer.writeUInt32BE(timescale, 20);
  buffer.writeUInt32BE(duration, 24);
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
    "documents",
    "collections",
    "knowledge_chunks",
    "knowledge_indexes",
    "entitlements",
    "audit_events",
    "usage_events",
    "voice_consents",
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
    orgId: ORG,
    name: "Multimodal",
    slug: "multimodal",
    status: "active",
    ownerUid: MEMBER,
    plan: "pro",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("organizations").doc(ORG).collection("memberships").doc(MEMBER).set({
    uid: MEMBER,
    orgId: ORG,
    roleIds: ["org.member"],
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("collections").doc("col-mm").set({ collectionId: "col-mm", orgId: ORG, name: "Media", egressPolicy: "allow-cloud", shares: { [`user_${MEMBER}`]: { kind: "user", access: "edit" } } });
  await db().collection("voice_consents").doc(MEMBER).set({ uid: MEMBER, orgId: ORG, granted: true, policyVersion: "2026-01", grantedAtMs: now.getTime() });
  await db().collection("entitlements").doc("ent-mm").set({
    entitlementId: "ent-mm",
    key: "intelligence.multimodal",
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  // The image path now needs `documents.advanced` to run OCR and
  // `knowledge.storage` to write chunks; these cases exercise the entitled
  // (full) behaviour. Denied behaviour lives in
  // `entitlement-gates-billing.integration.test.ts`.
  await db().collection("entitlements").doc("ent-mm-advanced").set({
    entitlementId: "ent-mm-advanced",
    key: "documents.advanced",
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("entitlements").doc("ent-mm-storage").set({
    entitlementId: "ent-mm-storage",
    key: "knowledge.storage",
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

async function seedImageDocument(
  documentId: string,
  body: Buffer,
  contentType = "image/png",
  orgId = ORG,
): Promise<string> {
  const storagePath = `orgs/${orgId}/images/${documentId}/${documentId}.png`;
  await upload(storagePath, body, contentType);
  await db().collection("documents").doc(documentId).set({
    documentId,
    orgId,
    collectionId: "col-mm",
    kind: "image",
    title: documentId,
    storagePath,
    contentType,
    sizeBytes: body.byteLength,
    width: 100,
    height: 100,
    status: "metadata_only",
  });
  return storagePath;
}

function imageObject(documentId: string, fileName = "image.png", orgId = ORG): string {
  return `orgs/${orgId}/images/${documentId}/${fileName}`;
}

function videoObject(documentId: string, fileName = "clip.mp4", orgId = ORG): string {
  return `orgs/${orgId}/videos/${documentId}/${fileName}`;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details: unknown = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

const fakeOcr: VisionProvider = {
  id: "google_vision",
  configured: true,
  extractText: async () => ({ text: OCR_TEXT, languageCodes: ["en"] }),
};

const fakeModel: VisionModelProvider = {
  id: "vertex",
  configured: true,
  describe: async () => ({ text: MODEL_TEXT, modelId: "gemini-2.5-flash", provider: "vertex" }),
};

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires the Storage emulator").toBeDefined();
  // Deterministic: no network embeddings; chunks keep `embedding: null`.
  process.env["AURELITH_EMBEDDING_PROVIDER"] = "disabled";
});

afterAll(async () => {
  resetVisionProvidersForTests();
  resetVoiceProvidersForTests();
  await wipe();
});

beforeEach(async () => {
  setVisionProvidersForTests({ ocr: fakeOcr, model: fakeModel });
  setVoiceProvidersForTests({ stt: {
    id: "google_speech", configured: true,
    transcribe: async () => ({ text: "We agreed on the launch date.", languageCode: "en-US",
      segments: [{ startMs: 0, endMs: 2000, text: "We agreed on the launch date." }] }),
  } });
  await wipe();
  await seed();
});

describe("image ingestion", () => {
  it("probes dimensions, extracts OCR text and indexes chunks", async () => {
    const body = png(1200, 800);
    const name = imageObject("doc-img-1");
    await upload(name, body, "image/png");

    const outcome = await ingestImageObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name,
      size: body.byteLength,
      contentType: "image/png",
    });
    expect(outcome.status).toBe("indexed");
    if (outcome.status !== "indexed") throw new Error("expected indexed");
    expect(outcome.chunkCount).toBeGreaterThan(0);
    expect(outcome.embeddedCount).toBe(0);
    expect(outcome.ocr).toMatchObject({ status: "extracted", languageCodes: ["en"] });

    const document = await db().collection("documents").doc("doc-img-1").get();
    expect(document.get("orgId")).toBe(ORG);
    expect(document.get("kind")).toBe("image");
    expect(document.get("width")).toBe(1200);
    expect(document.get("height")).toBe(800);
    expect(document.get("sizeBytes")).toBe(body.byteLength);
    expect(document.get("status")).toBe("indexed");
    expect(document.get("ocr")).toMatchObject({ status: "extracted" });

    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-img-1").get();
    expect(chunks.size).toBe(outcome.chunkCount);
    expect(chunks.docs[0]?.get("text")).toContain("Total 42.00");

    const index = await db().collection("knowledge_indexes").doc("doc-img-1").get();
    expect(index.get("status")).toBe("pending_embeddings");
  });

  it("is idempotent on re-ingest (same chunk ids)", async () => {
    const body = png(200, 200);
    const name = imageObject("doc-img-2");
    await upload(name, body, "image/png");

    const first = await ingestImageObject({ collectionId: "col-mm", bucket: BUCKET, name, size: body.byteLength, contentType: "image/png" });
    const second = await ingestImageObject({ collectionId: "col-mm", bucket: BUCKET, name, size: body.byteLength, contentType: "image/png" });
    expect(first.status).toBe("indexed");
    expect(second.status).toBe("indexed");
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-img-2").get();
    expect(chunks.docs.map((doc) => doc.id).sort()).toEqual([`doc-img-2:0`].sort());
  });

  it("records OCR unavailability without failing ingestion", async () => {
    setVisionProvidersForTests({ ocr: new DisabledVisionProvider() });
    const body = png(300, 150);
    const name = imageObject("doc-img-3");
    await upload(name, body, "image/png");

    const outcome = await ingestImageObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name,
      size: body.byteLength,
      contentType: "image/png",
    });
    expect(outcome.status).toBe("metadata_only");
    const document = await db().collection("documents").doc("doc-img-3").get();
    expect(document.get("status")).toBe("metadata_only");
    expect(document.get("ocr")).toEqual({
      status: "unavailable",
      reason: "MODEL_UNAVAILABLE",
      variable: "AURELITH_VISION_PROVIDER",
    });
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-img-3").get();
    expect(chunks.size).toBe(0);
  });

  it("marks an unsupported type and a corrupt header failed", async () => {
    const unsupportedName = imageObject("doc-img-4", "notes.txt");
    await upload(unsupportedName, Buffer.from("hello"), "text/plain");
    const unsupported = await ingestImageObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name: unsupportedName,
      size: 5,
      contentType: "text/plain",
    });
    expect(unsupported).toMatchObject({ status: "failed", reason: "unsupported_image_type" });
    const failed = await db().collection("documents").doc("doc-img-4").get();
    expect(failed.get("status")).toBe("failed");
    expect(failed.get("failureCode")).toBe("DOCUMENT_INVALID");

    const corruptName = imageObject("doc-img-5");
    await upload(corruptName, Buffer.from("not an image"), "image/png");
    const corrupt = await ingestImageObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name: corruptName,
      size: 12,
      contentType: "image/png",
    });
    expect(corrupt).toMatchObject({ status: "failed" });
    const corruptDoc = await db().collection("documents").doc("doc-img-5").get();
    expect(corruptDoc.get("failureCode")).toBe("DOCUMENT_INVALID");
    expect(corruptDoc.get("failureReason")).toBe("image_probe_corrupt_header");
  });

  it("refuses a declared size above 20 MiB before downloading", async () => {
    const outcome = await ingestImageObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name: imageObject("doc-img-6"),
      size: 20 * 1024 * 1024 + 1,
      contentType: "image/png",
    });
    expect(outcome).toMatchObject({ status: "failed", reason: "image_too_large" });
    const document = await db().collection("documents").doc("doc-img-6").get();
    expect(document.get("failureCode")).toBe("DOCUMENT_TOO_LARGE");
  });

  it("skips an object whose existing document belongs to another tenant", async () => {
    await db().collection("documents").doc("doc-img-7").set({ documentId: "doc-img-7", orgId: OTHER_ORG });
    const name = imageObject("doc-img-7");
    await upload(name, png(10, 10), "image/png");

    const outcome = await ingestImageObject({ collectionId: "col-mm", bucket: BUCKET, name, size: 33, contentType: "image/png" });
    expect(outcome).toEqual({ status: "skipped", reason: "org_mismatch" });
    const document = await db().collection("documents").doc("doc-img-7").get();
    expect(document.get("orgId")).toBe(OTHER_ORG);
    expect(document.get("kind")).toBeUndefined();
  });
});

describe("video ingestion", () => {
  it("records metadata only, with the probed duration and the unsupported analysis", async () => {
    const body = mp4(1000, 3000);
    const name = videoObject("doc-vid-1");
    await upload(name, body, "video/mp4");

    const outcome = await ingestVideoObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name,
      size: body.byteLength,
      contentType: "video/mp4",
    });
    expect(outcome).toMatchObject({
      status: "metadata_only",
      kind: "video",
      reason: "frame_extraction_not_implemented",
    });
    const document = await db().collection("documents").doc("doc-vid-1").get();
    expect(document.get("orgId")).toBe(ORG);
    expect(document.get("kind")).toBe("video");
    expect(document.get("status")).toBe("metadata_only");
    expect(document.get("durationMs")).toBe(3000);
    expect(document.get("analysis")).toEqual({
      status: "unsupported",
      reason: "frame_extraction_not_implemented",
    });
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-vid-1").get();
    expect(chunks.size).toBe(0);
  });

  it("attaches browser-extracted frames to a video with timestamp citations", async () => {
    await seedImageDocument("doc-frame-1", png(640, 360));
    await db().collection("documents").doc("doc-video-frames").set({
      documentId: "doc-video-frames", orgId: ORG, collectionId: "col-mm", kind: "video",
      title: "Frames", contentType: "video/mp4", sizeBytes: 100, status: "metadata_only",
      uploadedBy: MEMBER, storagePath: videoObject("doc-video-frames"),
    });
    await db().collection("collections").doc("col-mm").set({ orgId: ORG, name: "Media", egressPolicy: "allow-cloud", shares: { [`user_${MEMBER}`]: { kind: "user", access: "edit" } } });
    const result = await attachVideoFrames.run(call({
      orgId: ORG, documentId: "doc-video-frames", collectionId: "col-mm",
      frames: [{ imageDocumentId: "doc-frame-1", timestampMs: 4000, text: "A chart appears" }],
    }, MEMBER));
    expect(result).toMatchObject({ status: "indexed", frameCount: 1 });
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-video-frames").get();
    expect(chunks.docs[0]?.get("timestampMs")).toBe(4000);
    expect(chunks.docs[0]?.get("text")).toContain("0:04");
  });

  it("requires edit access to the destination collection before moving or reindexing", async () => {
    await seedImageDocument("doc-frame-view", png(640, 360));
    await db().collection("collections").doc("col-view").set({
      collectionId: "col-view", orgId: ORG, name: "View only", egressPolicy: "allow-cloud",
      shares: { [`user_${MEMBER}`]: { kind: "user", access: "view" } },
    });
    await db().collection("documents").doc("doc-video-move").set({
      documentId: "doc-video-move", orgId: ORG, collectionId: "col-mm", kind: "video",
      title: "Move", contentType: "video/mp4", sizeBytes: 100, status: "metadata_only", uploadedBy: MEMBER,
    });
    const before = await db().collection("documents").doc("doc-video-move").get();
    const error = await captureError(() => attachVideoFrames.run(call({
      orgId: ORG, documentId: "doc-video-move", collectionId: "col-view",
      frames: [{ imageDocumentId: "doc-frame-view", timestampMs: 1000, text: "Must not index" }],
    }, MEMBER)));
    expect(wireCode(error)).toBe("AUTH_DENIED");
    expect((await db().collection("documents").doc("doc-video-move").get()).get("collectionId")).toBe(before.get("collectionId"));
    expect((await db().collection("knowledge_chunks").where("documentId", "==", "doc-video-move").get()).size).toBe(0);
  });

  it("requires edit access to the source collection for reassignment", async () => {
    await seedImageDocument("doc-frame-source", png(640, 360));
    await db().collection("collections").doc("col-source-view").set({
      collectionId: "col-source-view", orgId: ORG, name: "Source view", egressPolicy: "allow-cloud",
      shares: { [`user_${MEMBER}`]: { kind: "user", access: "view" } },
    });
    await db().collection("documents").doc("doc-video-source").set({
      documentId: "doc-video-source", orgId: ORG, collectionId: "col-source-view", kind: "video",
      title: "Source", contentType: "video/mp4", sizeBytes: 100, status: "metadata_only", uploadedBy: MEMBER,
    });
    const error = await captureError(() => attachVideoFrames.run(call({
      orgId: ORG, documentId: "doc-video-source", collectionId: "col-mm",
      frames: [{ imageDocumentId: "doc-frame-source", timestampMs: 1000, text: "Must not move" }],
    }, MEMBER)));
    expect(wireCode(error)).toBe("AUTH_DENIED");
    expect((await db().collection("documents").doc("doc-video-source").get()).get("collectionId")).toBe("col-source-view");
  });

  it("preserves the source frame timestamp for every chunk split from that frame", async () => {
    await seedImageDocument("doc-frame-long", png(640, 360));
    await seedImageDocument("doc-frame-short", png(640, 360));
    await db().collection("documents").doc("doc-video-long").set({
      documentId: "doc-video-long", orgId: ORG, collectionId: "col-mm", kind: "video",
      title: "Long frames", contentType: "video/mp4", sizeBytes: 100, status: "metadata_only", uploadedBy: MEMBER,
    });
    await attachVideoFrames.run(call({
      orgId: ORG, documentId: "doc-video-long", collectionId: "col-mm",
      frames: [
        { imageDocumentId: "doc-frame-long", timestampMs: 4000, text: "first-frame ".repeat(200) },
        { imageDocumentId: "doc-frame-short", timestampMs: 9000, text: "second frame" },
      ],
    }, MEMBER));
    const chunks = await db().collection("knowledge_chunks").where("documentId", "==", "doc-video-long").orderBy("index").get();
    expect(chunks.size).toBeGreaterThan(2);
    expect(chunks.docs.map((chunk) => chunk.get("timestampMs"))).toEqual(
      chunks.docs.map((chunk) => chunk.get("sourceFrameIndex") === 0 ? 4000 : 9000),
    );
    expect(chunks.docs.map((chunk) => chunk.get("index"))).toEqual(
      chunks.docs.map((_, index) => index),
    );
    expect(chunks.docs.filter((chunk) => chunk.get("timestampMs") === 4000).length).toBeGreaterThan(1);
    expect(chunks.docs.at(-1)?.get("timestampMs")).toBe(9000);
  });

  it("marks a non-video type failed", async () => {
    const name = videoObject("doc-vid-2", "clip.mov");
    await upload(name, Buffer.from("hello"), "video/quicktime");
    const outcome = await ingestVideoObject({ collectionId: "col-mm",
      bucket: BUCKET,
      name,
      size: 5,
      contentType: "video/quicktime",
    });
    expect(outcome).toMatchObject({ status: "failed", reason: "unsupported_video_type" });
    const document = await db().collection("documents").doc("doc-vid-2").get();
    expect(document.get("failureCode")).toBe("DOCUMENT_INVALID");
  });
});

describe("audio knowledge", () => {
  it("indexes real STT segments with timestamp citations", async () => {
    const path = `orgs/${ORG}/voice/audio-knowledge.wav`;
    await upload(path, Buffer.alloc(100), "audio/wav");
    const result = await ingestAudioKnowledge.run(call({
      orgId: ORG, collectionId: "col-mm", documentId: "doc-audio-1", storagePath: path,
      fileName: "meeting.wav", contentType: "audio/wav", sizeBytes: 100, languageCode: "en-US",
    }, MEMBER));
    expect(result).toMatchObject({ status: "indexed", segmentCount: 1 });
    const chunk = (await db().collection("knowledge_chunks").where("documentId", "==", "doc-audio-1").get()).docs[0];
    expect(chunk?.get("timestampMs")).toBe(0);
    expect(chunk?.get("text")).toContain("0:00");
  });
});

describe("describeImage", () => {
  it("describes a member's image through the injected provider", async () => {
    await seedImageDocument("doc-desc-1", png(100, 100));
    const response = (await describeImage.run(call({ orgId: ORG, documentId: "doc-desc-1" }, MEMBER))) as {
      text: string;
      modelId: string;
      provider: string;
      latencyMs: number;
    };
    expect(response.text).toBe(MODEL_TEXT);
    expect(response.modelId).toBe("gemini-2.5-flash");
    expect(response.provider).toBe("vertex");
    expect(response.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("requires the intelligence.multimodal entitlement", async () => {
    await seedImageDocument("doc-desc-2", png(10, 10));
    await db().collection("entitlements").doc("ent-mm").delete();
    const error = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-2" }, MEMBER)),
    );
    expect(wireCode(error)).toBe("ENTITLEMENT_DENIED");
  });

  it("refuses non-members, other tenants' documents and non-image documents", async () => {
    await seedImageDocument("doc-desc-3", png(10, 10));
    const outsider = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-3" }, "stranger-mm")),
    );
    expect(wireCode(outsider)).toBe("AUTH_DENIED");

    await db().collection("documents").doc("doc-desc-other").set({
      documentId: "doc-desc-other",
      orgId: OTHER_ORG,
      kind: "image",
      storagePath: `orgs/${OTHER_ORG}/images/doc-desc-other/x.png`,
      contentType: "image/png",
    });
    const foreign = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-other" }, MEMBER)),
    );
    expect(wireCode(foreign)).toBe("AUTH_DENIED");

    await db().collection("documents").doc("doc-desc-video").set({
      documentId: "doc-desc-video",
      orgId: ORG,
      kind: "video",
      storagePath: videoObject("doc-desc-video"),
      contentType: "video/mp4",
    });
    const notImage = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-video" }, MEMBER)),
    );
    expect(wireCode(notImage)).toBe("DOCUMENT_INVALID");
  });

  it("refuses images above the inline cap", async () => {
    const oversized = Buffer.alloc(4 * 1024 * 1024 + 1);
    png(10, 10).copy(oversized, 0);
    await seedImageDocument("doc-desc-big", oversized);
    const error = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-big" }, MEMBER)),
    );
    expect(wireCode(error)).toBe("DOCUMENT_TOO_LARGE");
  });

  it("surfaces a disabled model provider as MODEL_UNAVAILABLE", async () => {
    await seedImageDocument("doc-desc-4", png(10, 10));
    setVisionProvidersForTests({ model: new DisabledVisionModelProvider() });
    const error = await captureError(() =>
      describeImage.run(call({ orgId: ORG, documentId: "doc-desc-4" }, MEMBER)),
    );
    expect(wireCode(error)).toBe("MODEL_UNAVAILABLE");
  });
});

describe("listModelProfiles", () => {
  it("returns the stable catalogue to a member", async () => {
    const response = (await listModelProfiles.run(call({ orgId: ORG }, MEMBER))) as {
      profiles: Array<{ id: string; provider: string; available: boolean }>;
      fetchedAtMs: number;
    };
    expect(response.fetchedAtMs).toBeTypeOf("number");
    expect(response.profiles.length).toBeGreaterThan(0);
    expect(response.profiles.some((profile) => profile.available)).toBe(true);
    const order = response.profiles.map((profile) => `${profile.provider}/${profile.id}`);
    expect(order).toEqual([...order].sort((left, right) => left.localeCompare(right)));
  });

  it("refuses non-members", async () => {
    const error = await captureError(() => listModelProfiles.run(call({ orgId: ORG }, "stranger-mm")));
    expect(wireCode(error)).toBe("AUTH_DENIED");
  });
});
