"use client";

import { isAurelithError, AurelithError, toAurelithError } from "@/lib/domain/errors";

/**
 * Runs a database operation and normalises every failure into a taxonomy error.
 *
 * A raw Dexie/DOMException must never leak into the UI: it carries no recovery
 * instruction. Storage-specific failures become DATABASE_UNAVAILABLE so the user
 * is told to allow site storage rather than seeing a stack trace.
 */
export async function guarded<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isAurelithError(error)) throw error;

    const detail =
      error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error);

    throw new AurelithError("DATABASE_UNAVAILABLE", {
      cause: error,
      context: { operation, detail },
    });
  }
}

/** Maps a non-DB failure (validation, entitlement) without relabelling it. */
export function rethrowDomain(error: unknown, operation: string): never {
  throw toAurelithError(error, { context: { operation } });
}
