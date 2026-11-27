"use client";

import { where } from "firebase/firestore";
import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { newId } from "@/lib/utils/id";
import {
  getOrgDocument,
  listOrgDocuments,
  writeOrgDocument,
  type ServerSlice,
} from "../firestore-io";
import type { OrgContext } from "../org-context";
import { requireAdmin, requireContributor } from "../org-context";
import {
  cloudCollectionSchema,
  cloudDocumentSchema,
  entitlementSchema,
  knowledgeChunkSchema,
  type CloudCollection,
  type CloudDocument,
  type KnowledgeChunk,
} from "../schemas";

const COLLECTIONS = "collections";
const DOCUMENTS = "documents";
const CHUNKS = "knowledge_chunks";

export type CloudCollectionRecord = CloudCollection & { id: string };
export type CloudDocumentRecord = CloudDocument & { id: string };
export type CloudChunkRecord = KnowledgeChunk & { id: string };

const sortByCreated = <T extends { createdAt: string | null; id: string }>(items: readonly T[]): T[] =>
  [...items].sort((left, right) => {
    const byDate = (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
    return byDate !== 0 ? byDate : left.id.localeCompare(right.id);
  });

export async function listCollections(
  context: OrgContext,
): Promise<ServerSlice<CloudCollectionRecord>> {
  const slice = await listOrgDocuments<CloudCollectionRecord>({
    orgId: context.orgId,
    collectionPath: COLLECTIONS,
    schema: cloudCollectionSchema,
    cacheKey: `collections:${context.orgId}`,
    max: 200,
  });
  return { ...slice, items: sortByCreated(slice.items) };
}

export async function getCollection(
  context: OrgContext,
  collectionId: string,
): Promise<CloudCollectionRecord | null> {
  return getOrgDocument<CloudCollectionRecord>({
    orgId: context.orgId,
    collectionPath: COLLECTIONS,
    id: collectionId,
    schema: cloudCollectionSchema,
    schemaName: "collections",
  });
}

export interface CreateCollectionInput {
  readonly name: string;
  readonly description: string;
  readonly egressPolicy: "local-only" | "allow-cloud";
}

export async function createCollection(
  context: OrgContext,
  input: CreateCollectionInput,
): Promise<{ id: string; queued: boolean }> {
  requireContributor(context, "collection.create");
  const id = newId();
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${COLLECTIONS}/${id}`,
    operation: "set",
    idempotencyKey: newId(),
    data: {
      orgId: context.orgId,
      name: input.name.trim(),
      description: input.description.trim(),
      scope: "org",
      egressPolicy: input.egressPolicy,
      status: "queryable",
      chunkCount: 0,
      createdBy: context.actorUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return { id, queued: outcome.queued };
}

export async function renameCollection(
  context: OrgContext,
  collectionId: string,
  name: string,
): Promise<{ queued: boolean }> {
  requireContributor(context, "collection.rename");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${COLLECTIONS}/${collectionId}`,
    operation: "update",
    idempotencyKey: newId(),
    data: { name: name.trim(), updatedAt: new Date() },
  });
  return { queued: outcome.queued };
}

export async function deleteCollection(
  context: OrgContext,
  collectionId: string,
): Promise<{ queued: boolean }> {
  // Rules require org admin; checked here for a taxonomy error before the call.
  requireAdmin(context, "collection.delete");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${COLLECTIONS}/${collectionId}`,
    operation: "delete",
    idempotencyKey: newId(),
  });
  return { queued: outcome.queued };
}

export async function listDocuments(
  context: OrgContext,
  collectionId: string | null,
): Promise<ServerSlice<CloudDocumentRecord>> {
  const slice = await listOrgDocuments<CloudDocumentRecord>({
    orgId: context.orgId,
    collectionPath: DOCUMENTS,
    schema: cloudDocumentSchema,
    cacheKey: `documents:${context.orgId}:${collectionId ?? "all"}`,
    constraints: collectionId === null ? [] : [where("collectionId", "==", collectionId)],
    max: 200,
  });
  return {
    ...slice,
    items: [...slice.items].sort((left, right) =>
      (right.createdAt ?? "").localeCompare(left.createdAt ?? ""),
    ),
  };
}

export async function getDocument(
  context: OrgContext,
  documentId: string,
): Promise<CloudDocumentRecord | null> {
  return getOrgDocument<CloudDocumentRecord>({
    orgId: context.orgId,
    collectionPath: DOCUMENTS,
    id: documentId,
    schema: cloudDocumentSchema,
    schemaName: "documents",
  });
}

export interface CreateDocumentRecordInput {
  readonly documentId: string;
  readonly collectionId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly checksum: string;
  readonly storagePath: string;
  readonly uploadedBy: string;
}

/** Metadata first, then the object; the finalize trigger owns every later status. */
export async function createDocumentRecord(
  context: OrgContext,
  input: CreateDocumentRecordInput,
): Promise<{ queued: boolean }> {
  requireContributor(context, "document.create");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${DOCUMENTS}/${input.documentId}`,
    operation: "set",
    idempotencyKey: newId(),
    data: {
      orgId: context.orgId,
      collectionId: input.collectionId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      checksum: input.checksum,
      storagePath: input.storagePath,
      uploadedBy: input.uploadedBy,
      status: "uploaded",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return { queued: outcome.queued };
}

export async function deleteDocument(
  context: OrgContext,
  documentId: string,
): Promise<{ queued: boolean }> {
  requireAdmin(context, "document.delete");
  const outcome = await writeOrgDocument({
    orgId: context.orgId,
    path: `${DOCUMENTS}/${documentId}`,
    operation: "delete",
    idempotencyKey: newId(),
  });
  return { queued: outcome.queued };
}

export async function listChunks(
  context: OrgContext,
  documentId: string,
): Promise<CloudChunkRecord[]> {
  const slice = await listOrgDocuments<CloudChunkRecord>({
    orgId: context.orgId,
    collectionPath: CHUNKS,
    schema: knowledgeChunkSchema,
    cacheKey: `chunks:${context.orgId}:${documentId}`,
    constraints: [where("documentId", "==", documentId)],
    max: 500,
  });
  return [...slice.items].sort((left, right) => {
    const leftOrdinal = left.ordinal ?? left.charStart ?? 0;
    const rightOrdinal = right.ordinal ?? right.charStart ?? 0;
    return leftOrdinal - rightOrdinal;
  });
}

/** Entitlement display only; the server is the authority on every gate. */
export async function listEntitlements(
  context: OrgContext,
): Promise<{ featureKey: string; scope: string; value: Record<string, unknown> }[]> {
  const slice = await listOrgDocuments<{
    id: string;
    orgId: string;
    scope: string;
    featureKey: string;
    value: Record<string, unknown>;
    revokedAt: string | null;
    expiresAt: string | null;
  }>({
    orgId: context.orgId,
    collectionPath: "entitlements",
    schema: entitlementSchema,
    cacheKey: `entitlements:${context.orgId}`,
    max: 100,
  });

  const now = Date.now();
  return slice.items
    .filter((item) => {
      if (item.orgId !== context.orgId) return false;
      if (item.revokedAt !== null) return false;
      if (item.expiresAt !== null) {
        const expiry = Date.parse(item.expiresAt);
        if (!Number.isNaN(expiry) && expiry <= now) return false;
      }
      return true;
    })
    .map((item) => ({ featureKey: item.featureKey, scope: item.scope, value: item.value }));
}

/** Only the org document's `usageCounters` map is readable by a member. */
const orgUsageSchema = z.object({
  usageCounters: z.record(z.string(), z.record(z.string(), z.number())).optional(),
});

export async function readUsage(
  context: OrgContext,
  period: string,
): Promise<{ period: string; metrics: Record<string, number> }> {
  const org = await getOrgDocument<{ usageCounters?: Record<string, Record<string, number>> }>({
    orgId: context.orgId,
    collectionPath: "organizations",
    id: context.orgId,
    schema: orgUsageSchema,
    schemaName: "organizations.usage",
    tenantBy: "id",
  });

  if (org === null) {
    throw new AurelithError("AUTH_DENIED", { context: { reason: "org_not_readable" } });
  }
  return { period, metrics: org.usageCounters?.[period] ?? {} };
}
