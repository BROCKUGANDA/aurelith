import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { requireMember, isContributor } from "../lib/authz";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { canAccessKnowledgeCollection, canAccessKnowledgeDocument, canEditKnowledgeCollection } from "../knowledge/access";
import { embedChunks } from "../knowledge/ingest";
import { indexDocument } from "../knowledge/store";
import { chunkDocument } from "../knowledge/chunk";
import { normalizeMediaDocument, timestampCitations } from "../modules/media";
import { versionedChunkId } from "../knowledge/versions";

const schema = z.object({
  orgId: documentIdSchema(), documentId: documentIdSchema(), collectionId: documentIdSchema(),
  frames: z.array(z.object({
    imageDocumentId: documentIdSchema(), timestampMs: z.number().int().nonnegative(),
    text: z.string().trim().min(1).max(4_000),
  }).strict()).min(1).max(12),
}).strict();

/** Persists browser-canvas frame understanding; citations retain source timestamps. */
export const attachVideoFrames = defineCallable(
  { timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true },
  schema,
  async ({ caller, data, nowMs }) => {
    requireMember(caller, data.orgId);
    if (!isContributor(caller, data.orgId)) throw new AurelithError("AUTH_DENIED", undefined, { reason: "contributor_required" });
    const db = getDb();
    const videoRef = db.collection(Collections.documents).doc(data.documentId);
    const video = await videoRef.get();
    if (!video.exists || video.get("orgId") !== data.orgId || video.get("kind") !== "video" ||
      !await canAccessKnowledgeDocument(caller, data.orgId, data.documentId, video.data() ?? null)) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "video_not_writable" });
    }
    const collection = await db.collection(Collections.collections).doc(data.collectionId).get();
    if (!collection.exists || collection.get("orgId") !== data.orgId) throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_in_org" });
    const collectionAccess = await canAccessKnowledgeCollection(
      caller,
      data.orgId,
      data.collectionId,
      collection.data() ?? null,
    );
    const collectionEdit = await canEditKnowledgeCollection(
      caller,
      data.orgId,
      data.collectionId,
      collection.data() ?? null,
    );
    if (!collectionEdit) throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_writable" });
    const sourceCollectionId = video.get("collectionId");
    if (sourceCollectionId !== data.collectionId) {
      if (typeof sourceCollectionId !== "string") {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "source_collection_unresolved" });
      }
      const source = await db.collection(Collections.collections).doc(sourceCollectionId).get();
      if (!source.exists || source.get("orgId") !== data.orgId ||
        !await canEditKnowledgeCollection(caller, data.orgId, sourceCollectionId, source.data() ?? null)) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "source_collection_not_writable" });
      }
    }
    const images = await db.getAll(...data.frames.map((frame) => db.collection(Collections.documents).doc(frame.imageDocumentId)));
    for (const image of images) {
      if (!image.exists || image.get("orgId") !== data.orgId || image.get("kind") !== "image" ||
        (!collectionAccess && !await canAccessKnowledgeDocument(caller, data.orgId, image.id, image.data() ?? null))) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "frame_image_not_readable" });
      }
    }
    let chunkIndex = 0;
    const chunks = data.frames.flatMap((frame, frameIndex) => chunkDocument([{ text: `[${timestampCitations([{ startMs: frame.timestampMs, endMs: frame.timestampMs, text: frame.text }])[0]?.label}] ${frame.text}` }], data.documentId, { minChars: 1, maxChars: 1200, overlapChars: 0 })
      .map((chunk) => ({ ...chunk, index: chunkIndex++, timestampMs: frame.timestampMs, sourceFrameIndex: frameIndex })));
    const embeddings = await embedChunks(chunks);
    const result = await indexDocument({ orgId: data.orgId, documentId: data.documentId,
      collectionId: data.collectionId, chunks,
      embeddings: embeddings.embeddings, providerId: embeddings.providerId, nowMs });
    // Persist media provenance on every versioned row, including split chunks.
    const version = result.version;
    for (let index = 0; index < chunks.length; index += 1) {
      const id = versionedChunkId(data.documentId, version, index);
      const chunk = chunks[index];
      if (chunk === undefined) continue;
      await db.collection(Collections.knowledgeChunks).doc(id).set({
        timestampMs: chunk.timestampMs, sourceFrameIndex: chunk.sourceFrameIndex,
      }, { merge: true });
    }
    await videoRef.set(normalizeMediaDocument({
      documentId: data.documentId, orgId: data.orgId, collectionId: data.collectionId, kind: "video",
      title: video.get("title") ?? data.documentId, contentType: video.get("contentType") ?? "video/mp4",
      sizeBytes: video.get("sizeBytes") ?? 0, status: "indexed", storagePath: video.get("storagePath"),
      updatedAt: new Date(nowMs),
    }), { merge: true });
    return { status: "indexed", frameCount: data.frames.length, version };
  },
);
