import { z } from "zod";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { requireMember, isContributor } from "../lib/authz";
import { AurelithError, ConfigurationError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { canAccessKnowledgeCollection, canAccessKnowledgeDocument } from "../knowledge/access";
import { embedChunks } from "../knowledge/ingest";
import { indexDocument } from "../knowledge/store";
import { normalizeMediaDocument, timestampCitations } from "../modules/media";
import { versionedChunkId } from "../knowledge/versions";
import { getSttProvider } from "../voice/providers";
import { VOICE_AUDIO_CONTENT_TYPES, VOICE_MAX_AUDIO_BYTES, assertLanguageAllowed, type TranscriptSegment } from "../voice/types";
import { VOICE_STORAGE_PATH_PATTERN, VOICE_CONSENT_POLICY_VERSION, consentDecision } from "../voice/types";
import { readVoiceConsent } from "../voice/callables";

const schema = z.object({
  orgId: documentIdSchema(), collectionId: documentIdSchema(), documentId: documentIdSchema(),
  storagePath: z.string().trim().min(1).max(512), fileName: z.string().trim().min(1).max(255),
  contentType: z.enum(VOICE_AUDIO_CONTENT_TYPES), sizeBytes: z.number().int().positive().max(VOICE_MAX_AUDIO_BYTES),
  languageCode: z.string().min(2).max(16),
}).strict();

/** Existing Cloud Speech STT -> timestamped, embedded knowledge chunks. */
export const ingestAudioKnowledge = defineCallable(
  { timeoutSeconds: 180, memory: "1GiB", consumeAppCheckToken: true },
  schema,
  async ({ caller, data, nowMs }) => {
    requireMember(caller, data.orgId);
    if (!isContributor(caller, data.orgId)) throw new AurelithError("AUTH_DENIED", undefined, { reason: "contributor_required" });
    assertLanguageAllowed(data.languageCode);
    const consent = consentDecision(await readVoiceConsent(caller.uid), VOICE_CONSENT_POLICY_VERSION);
    if (!consent.allowed) throw new AurelithError("AUTH_DENIED", undefined, { reason: consent.reason });
    const match = VOICE_STORAGE_PATH_PATTERN.exec(data.storagePath);
    if (match === null || match[1] !== data.orgId) throw new AurelithError("AUTH_DENIED", undefined, { reason: "audio_path_mismatch" });
    const db = getDb();
    const collection = await db.collection(Collections.collections).doc(data.collectionId).get();
    if (!collection.exists || !await canAccessKnowledgeCollection(caller, data.orgId, data.collectionId, collection.data() ?? null)) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_writable" });
    }
    const documentRef = db.collection(Collections.documents).doc(data.documentId);
    const existing = await documentRef.get();
    if (existing.exists && (existing.get("orgId") !== data.orgId || !await canAccessKnowledgeDocument(caller, data.orgId, data.documentId, existing.data() ?? null))) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "document_not_writable" });
    }
    const file = getAdminStorage().bucket(defaultBucketName()).file(data.storagePath);
    const [metadata] = await file.getMetadata();
    const actualSize = Number(metadata.size);
    if (!Number.isFinite(actualSize) || actualSize !== data.sizeBytes || actualSize > VOICE_MAX_AUDIO_BYTES) {
      throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "audio_size_mismatch" });
    }
    const provider = getSttProvider();
    let transcript;
    try {
      transcript = await provider.transcribe({ gsUri: `gs://${defaultBucketName()}/${data.storagePath}`, languageCode: data.languageCode, diarization: true });
    } catch (error) {
      if (error instanceof ConfigurationError) throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "stt_disabled" });
      throw error;
    }
    const segments: readonly TranscriptSegment[] = transcript.segments.length > 0 ? transcript.segments : [{ startMs: 0, endMs: 0, text: transcript.text }];
    if (segments.every((segment) => segment.text.trim() === "")) throw new AurelithError("DOCUMENT_PROCESSING_FAILED", undefined, { reason: "empty_transcript" });
    const { chunkDocument } = await import("../knowledge/chunk");
    const chunks = segments.flatMap((segment) => chunkDocument([{ text: `[${timestampCitations([segment])[0]?.label}] ${segment.text}` }], data.documentId, { minChars: 1, maxChars: 1200, overlapChars: 0 })
      .map((chunk, index) => ({ ...chunk, index, timestampMs: segment.startMs })));
    const embeddings = await embedChunks(chunks);
    const result = await indexDocument({ orgId: data.orgId, documentId: data.documentId, collectionId: data.collectionId,
      chunks, embeddings: embeddings.embeddings, providerId: embeddings.providerId, nowMs });
    for (let index = 0; index < chunks.length; index += 1) {
      const id = versionedChunkId(data.documentId, result.version, index);
      await db.collection(Collections.knowledgeChunks).doc(id).set({ timestampMs: segments[index]?.startMs ?? 0 }, { merge: true });
    }
    await documentRef.set(normalizeMediaDocument({ documentId: data.documentId, orgId: data.orgId,
      collectionId: data.collectionId, kind: "audio", title: data.fileName, fileName: data.fileName,
      contentType: data.contentType, sizeBytes: data.sizeBytes, status: "indexed", storagePath: data.storagePath,
      createdAt: existing.exists ? existing.get("createdAt") : new Date(nowMs), updatedAt: new Date(nowMs),
    }), { merge: true });
    return { status: "indexed", segmentCount: segments.length, version: result.version };
  },
);
