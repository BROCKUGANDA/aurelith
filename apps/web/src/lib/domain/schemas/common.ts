import { z } from "zod";
import type { AurelithError } from "../errors";

/** Version stamped on every persisted record; enables forward migrations. */
export const SCHEMA_VERSION = 1 as const;

export const schemaVersionSchema = z.literal(SCHEMA_VERSION);

export const idSchema = z.uuid();

/**
 * Opaque identifier for externally-issued identities (Firebase uid, provider
 * account id). Entity primary keys stay UUIDs; actor references do not, because
 * Firebase uids are not UUIDs and must not be rewritten to pretend they are.
 */
export const opaqueIdSchema = z.string().min(1).max(128);

export const timestampSchema = z.iso.datetime({ offset: true });

export const slugSchema = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens");

export const hexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Expected a hex colour");

export const currencySchema = z.enum(["USD", "EUR", "GBP", "AED", "KES", "NGN"]);
export type Currency = z.infer<typeof currencySchema>;

export const localeSchema = z
  .string()
  .regex(/^[a-z]{2}(?:-[A-Z]{2})?$/, "Expected a BCP-47 language tag such as en or en-GB");

export const jsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type JsonPrimitive = z.infer<typeof jsonPrimitiveSchema>;

export const metadataSchema = z.record(z.string().max(64), jsonPrimitiveSchema);
export type Metadata = z.infer<typeof metadataSchema>;

export const paginationSchema = z.object({
  cursor: z.string().max(512).nullish(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type Pagination = z.infer<typeof paginationSchema>;

/** Discriminated result used at every async boundary. Never throws to the UI. */
export type Result<T, E = AurelithError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const nonEmptyText = (max: number) => z.string().trim().min(1).max(max);
