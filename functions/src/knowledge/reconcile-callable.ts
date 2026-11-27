import { z } from "zod";
import { Collections, defaultBucketName, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { requireMember, isContributor } from "../lib/authz";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ingestObject } from "./ingest";
import { ingestImageObject, ingestVideoObject } from "../multimodal/ingest";
import { reconcileUploadedObject } from "./reconcile";

const schema = z.object({
  documentId: documentIdSchema(), orgId: documentIdSchema(), collectionId: documentIdSchema(),
  fileName: z.string().trim().min(1).max(255), mimeType: z.string().trim().min(1).max(160),
  sizeBytes: z.number().int().nonnegative().max(50 * 1024 * 1024),
  checksum: z.string().min(16).max(128), uploadedBy: documentIdSchema(),
  storagePath: z.string().trim().min(1).max(512),
}).strict();

/** Completes metadata after an early finalize, then synchronously retries ingestion. */
export const reconcileKnowledgeUpload = defineCallable(
  { timeoutSeconds: 540, memory: "1GiB", consumeAppCheckToken: true },
  schema,
  async ({ caller, data, nowMs }) => {
    requireMember(caller, data.orgId);
    if (data.uploadedBy !== caller.uid || !isContributor(caller, data.orgId)) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "upload_owner_mismatch" });
    }
    const expectedPrefixes = ["documents", "images", "videos"];
    if (!expectedPrefixes.some((prefix) => data.storagePath === `orgs/${data.orgId}/${prefix}/${data.documentId}/${data.fileName}`)) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "storage_path_mismatch" });
    }
    const db = getDb();
    const documentRef = db.collection(Collections.documents).doc(data.documentId);
    const collection = await db.collection(Collections.collections).doc(data.collectionId).get();
    if (!collection.exists || collection.get("orgId") !== data.orgId) throw new AurelithError("AUTH_DENIED", undefined, { reason: "collection_not_in_org" });
    const snap = await documentRef.get();
    const document = snap.exists ? snap.data() ?? null : null;
    if (document !== null && document["orgId"] !== data.orgId) throw new AurelithError("AUTH_DENIED", undefined, { reason: "org_mismatch" });
    const state = await reconcileUploadedObject({
      documentId: data.documentId, orgId: data.orgId, storagePath: data.storagePath, document,
      write: async (pending) => {
        if (snap.exists) throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "upload_metadata_changed" });
        await documentRef.set(pending);
      },
    });
    if (state.status === "pending_metadata" || document?.["failureCode"] === "UPLOAD_PENDING_METADATA") {
      await documentRef.set({
        collectionId: data.collectionId, fileName: data.fileName, mimeType: data.mimeType,
        sizeBytes: data.sizeBytes, checksum: data.checksum, uploadedBy: data.uploadedBy,
        status: "uploaded", failureCode: null, updatedAt: new Date(nowMs),
      }, { merge: true });
    }
    const object = { bucket: defaultBucketName(), name: data.storagePath, size: data.sizeBytes, contentType: data.mimeType, nowMs, collectionId: data.collectionId };
    return data.mimeType.startsWith("image/") ? ingestImageObject(object)
      : data.mimeType.startsWith("video/") ? ingestVideoObject(object)
      : ingestObject(object);
  },
);
