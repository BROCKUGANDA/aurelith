"use client";

import {
  collectionSchema,
  createCollectionInputSchema,
  type Collection,
  type CreateCollectionInput,
  type DocumentRecord,
} from "@/lib/domain/schemas";
import { nowIso } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";
import { getDb } from "../database";
import { guarded } from "../guard";

export interface CollectionContext {
  readonly organizationId: string;
}

export async function createCollection(
  input: CreateCollectionInput,
  context: CollectionContext,
): Promise<Collection> {
  const parsed = createCollectionInputSchema.parse(input);
  const timestamp = nowIso();

  const collection = collectionSchema.parse({
    id: newId(),
    organizationId: context.organizationId,
    name: parsed.name,
    description: parsed.description,
    embeddingModel: parsed.embeddingModel,
    visibility: parsed.visibility,
    documentCount: 0,
    retentionDays: null,
    metadata: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  return guarded("collection.create", async () => {
    await getDb().collections.add(collection);
    return collection;
  });
}

export async function listCollections(organizationId: string): Promise<Collection[]> {
  return guarded("collection.list", async () => {
    const rows = await getDb().collections.where("organizationId").equals(organizationId).toArray();
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function deleteCollection(id: string): Promise<void> {
  await guarded("collection.delete", async () => {
    const db = getDb();
    await db.transaction("rw", db.collections, db.documents, async () => {
      await db.documents.where("collectionId").equals(id).delete();
      await db.collections.delete(id);
    });
  });
}

export async function listDocuments(collectionId: string): Promise<DocumentRecord[]> {
  return guarded("document.list", async () => {
    const rows = await getDb().documents.where("collectionId").equals(collectionId).toArray();
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

export async function deleteDocument(id: string): Promise<void> {
  await guarded("document.delete", async () => {
    const db = getDb();
    await db.transaction("rw", db.documents, db.collections, async () => {
      const document = await db.documents.get(id);
      await db.documents.delete(id);
      if (document !== undefined) {
        const collection = await db.collections.get(document.collectionId);
        if (collection !== undefined && collection.documentCount > 0) {
          await db.collections.update(document.collectionId, {
            documentCount: collection.documentCount - 1,
            updatedAt: nowIso(),
          });
        }
      }
    });
  });
}
