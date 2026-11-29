/**
 * Boundary validation helpers.
 *
 * Every callable input and every stored document we trust is parsed with zod
 * before use. Failures become DOCUMENT_INVALID with field paths — never a
 * half-validated object flowing onward, and never a `any` escape hatch.
 */

import { z } from "zod";
import { AurelithError } from "./errors";

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

export function parseWithSchema<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
  context: string,
): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues: readonly FieldIssue[] = result.error.issues.map((issue) => ({
      path: issue.path.join(".") || "(root)",
      message: issue.message,
    }));
    throw new AurelithError("DOCUMENT_INVALID", undefined, {
      reason: `${context}_invalid`,
      diagnostics: {
        fields: issues.map((issue) => issue.path).join(","),
        firstIssue: issues[0]?.message ?? "invalid payload",
      },
    });
  }
  return result.data;
}

/** Trimmed, non-empty, bounded string — the shape of nearly every id. */
export function boundedId(maxLength = 128): z.ZodString {
  return z.string().trim().min(1).max(maxLength);
}

/** Firestore document id charset (admin SDK ids); blocks path traversal. */
export const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function documentIdSchema(): z.ZodString {
  return z
    .string()
    .trim()
    .regex(DOCUMENT_ID_PATTERN, "must be a valid document id");
}

export function isoDateStringSchema(): z.ZodString {
  return z.string().datetime({ offset: true });
}

/** Rejects payloads above a byte budget before they hit Firestore. */
export function assertPayloadSize(value: unknown, maxBytes: number, what: string): void {
  const serialized = JSON.stringify(value);
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > maxBytes) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", undefined, {
      reason: `${what}_too_large`,
      diagnostics: { bytes, maxBytes },
    });
  }
}
