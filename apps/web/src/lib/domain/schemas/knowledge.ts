import { z } from "zod";
import { idSchema, metadataSchema, timestampSchema } from "./common";

/* -------------------------------------------------------------------------- */
/* Collection                                                                 */
/* -------------------------------------------------------------------------- */

export const COLLECTION_VISIBILITIES = ["private", "workspace", "public"] as const;
export const collectionVisibilitySchema = z.enum(COLLECTION_VISIBILITIES);

export const EMBEDDING_MODELS = [
  "text-embedding-005",
  "text-multilingual-embedding-002",
  "local-minilm-l6-v2",
] as const;
export const embeddingModelSchema = z.enum(EMBEDDING_MODELS);
export type EmbeddingModel = z.infer<typeof embeddingModelSchema>;

export const collectionSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  name: z.string().trim().min(2).max(80),
  description: z.string().max(400).default(""),
  embeddingModel: embeddingModelSchema.default("text-embedding-005"),
  visibility: collectionVisibilitySchema.default("workspace"),
  documentCount: z.number().int().nonnegative().default(0),
  retentionDays: z.number().int().min(0).max(3650).nullish(),
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Collection = z.infer<typeof collectionSchema>;

export const createCollectionInputSchema = collectionSchema.pick({
  name: true,
  description: true,
  visibility: true,
  embeddingModel: true,
});
export type CreateCollectionInput = z.infer<typeof createCollectionInputSchema>;

/* -------------------------------------------------------------------------- */
/* Document                                                                   */
/* -------------------------------------------------------------------------- */

export const DOCUMENT_STATUSES = ["pending", "processing", "ready", "failed"] as const;
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

export const SUPPORTED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

/** Hard platform ceiling; plans may lower it. */
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

export const documentSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  collectionId: idSchema,
  title: z.string().trim().min(1).max(200),
  mimeType: z.string().min(3).max(120),
  sizeBytes: z.number().int().positive().max(MAX_DOCUMENT_BYTES),
  status: documentStatusSchema.default("pending"),
  checksumSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/, "Expected a lowercase SHA-256 hex digest")
    .nullish(),
  pageCount: z.number().int().nonnegative().nullish(),
  chunkCount: z.number().int().nonnegative().nullish(),
  errorCode: z.string().max(64).nullish(),
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type DocumentRecord = z.infer<typeof documentSchema>;
