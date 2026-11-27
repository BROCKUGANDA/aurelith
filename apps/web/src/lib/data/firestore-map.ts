import type { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";

/** Converts Firestore Timestamp | Date | millis | ISO string to ISO, else null. */
export function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "object" && value !== null && "toDate" in value) {
    const maybe = value as { toDate: () => unknown };
    const date = maybe.toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

/**
 * Parses a Firestore document against its contract schema.
 *
 * A mismatch is a contract breach, not user input: it surfaces as INTERNAL_ERROR
 * with the schema name and the failing field paths (never the values), so the UI
 * can say "this record is unreadable" instead of rendering half a row.
 */
export function parseDoc<T>(
  schema: z.ZodType<T>,
  input: { readonly id: string; readonly data: Record<string, unknown>; readonly schemaName: string },
): T & { id: string } {
  const mapped: Record<string, unknown> = { ...input.data };
  for (const key of ["createdAt", "updatedAt", "indexedAt", "startedAt", "endedAt", "readAt", "dueAt", "grantedAt", "expiresAt", "revokedAt", "requestedAt", "decidedAt"]) {
    if (key in mapped) mapped[key] = toIso(mapped[key]);
  }

  const parsed = schema.safeParse(mapped);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "schema_mismatch",
        schema: input.schemaName,
        documentId: input.id,
        fields: parsed.error.issues
          .map((issue) => issue.path.join("."))
          .filter((path) => path.length > 0)
          .slice(0, 6)
          .join(","),
      },
    });
  }
  return { ...parsed.data, id: input.id };
}

/** Maps a Firestore/list error to the taxonomy without inventing a code. */
export function mapFirestoreError(error: unknown, operation: string): AurelithError {
  if (error instanceof AurelithError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  if (code.includes("unavailable") || code.includes("network")) {
    return new AurelithError("NETWORK_UNAVAILABLE", {
      cause: error,
      context: { operation, reason: "firestore_unavailable" },
    });
  }
  if (code.includes("permission-denied") || code.includes("unauthenticated")) {
    return new AurelithError("AUTH_DENIED", {
      cause: error,
      context: { operation, reason: "firestore_permission_denied" },
    });
  }
  if (code.includes("failed-precondition")) {
    return new AurelithError("INTERNAL_ERROR", {
      cause: error,
      context: { operation, reason: "missing_index" },
    });
  }
  return new AurelithError("INTERNAL_ERROR", {
    cause: error,
    context: { operation, reason: code.length > 0 ? code : "firestore_unknown" },
  });
}
