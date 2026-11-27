"use client";

import Dexie, { type Table } from "dexie";
import { getDb } from "@/lib/db/database";
import { AurelithError } from "@/lib/domain/errors";

/**
 * Cloud cache + outbox, colocated with the existing local-first Dexie database.
 *
 * - `cloudCache` stores the last successfully parsed server payload per org query
 *   key, so a Firestore outage renders real data (marked "cached") instead of an
 *   error page.
 * - `outbox` holds writes that failed on transport, replayed in order on
 *   reconnect. Bounded at 50; a full outbox refuses new entries with SYNC_FAILED
 *   rather than silently dropping the user's work.
 */

export interface CloudCacheRow {
  readonly key: string;
  readonly orgId: string;
  readonly payload: unknown;
  readonly cachedAt: string;
}

export interface MessageTombstone {
  readonly messageId: string;
  readonly orgId: string;
  readonly conversationId: string;
  readonly supersededAt: string;
}

export interface OutboxRow {
  readonly id: string;
  readonly orgId: string;
  /**
   * Actor that queued the write. Replay only runs rows queued by the signed-in
   * uid, so a shared browser can never replay another account's writes.
   */
  readonly actorUid: string;
  /** Auth session epoch at enqueue time; reported when a row goes stale. */
  readonly sessionGeneration: number;
  /** Firestore document path, e.g. `collections/abc`. */
  readonly path: string;
  readonly operation: "set" | "update" | "delete";
  readonly data: Record<string, unknown> | null;
  readonly idempotencyKey: string;
  /** Routes replay to the server consumer that enforces this key atomically. */
  readonly consumer?: "firestore" | "conversation-callable";
  readonly createdAt: string;
  readonly attempts: number;
  readonly lastError: string | null;
}

export const OUTBOX_LIMIT = 50;

/**
 * Cached payloads older than this are treated as absent: rendering a day-old
 * list as "current" is worse than an honest error. Fifteen minutes matches the
 * default TanStack staleTime and one offline work session.
 */
export const CACHE_MAX_AGE_MS = 15 * 60 * 1000;

export class CloudDataDatabase extends Dexie {
  cloudCache!: Table<CloudCacheRow, string>;
  outbox!: Table<OutboxRow, string>;
  messageTombstones!: Table<MessageTombstone, string>;

  constructor() {
    super("aurelith-cloud");
    this.version(1).stores({
      cloudCache: "key, orgId, cachedAt",
      outbox: "id, orgId, createdAt",
    });
    this.version(2).stores({
      messageTombstones: "messageId, orgId, conversationId",
    });
  }
}

let instance: CloudDataDatabase | null = null;

/** Test/DI seam: injects an in-memory database; pass null to restore. */
export function setCloudDbForTests(database: CloudDataDatabase | null): void {
  instance = database;
}

export function getCloudDb(): CloudDataDatabase {
  if (instance !== null) return instance;
  if (typeof indexedDB === "undefined") {
    throw new AurelithError("DATABASE_UNAVAILABLE", {
      context: { reason: "indexeddb_not_available", surface: "cloud-cache" },
    });
  }
  instance = new CloudDataDatabase();
  return instance;
}

/** Also used to point the local-first database at the same cache from tests. */
export function localDb(): ReturnType<typeof getDb> {
  return getDb();
}

export async function readCache<T>(
  orgId: string,
  key: string,
  parse: (value: unknown) => T,
): Promise<{ data: T; cachedAt: string } | null> {
  try {
    const db = getCloudDb();
    const row = await db.cloudCache.get(key);
    if (row === undefined || row.orgId !== orgId) return null;
    const ageMs = Date.now() - Date.parse(row.cachedAt);
    if (!Number.isFinite(ageMs) || ageMs > CACHE_MAX_AGE_MS) {
      // Stale: drop it so the next read cannot resurrect it.
      await db.cloudCache.delete(key);
      return null;
    }
    return { data: parse(row.payload), cachedAt: row.cachedAt };
  } catch {
    return null;
  }
}

export async function writeCache(orgId: string, key: string, payload: unknown): Promise<void> {
  try {
    await getCloudDb().cloudCache.put({
      key,
      orgId,
      payload,
      cachedAt: new Date().toISOString(),
    });
  } catch {
    // Cache writes are best-effort; the query already succeeded.
  }
}

/** Persist local branch cuts before deleting retried turns, so hydration cannot restore them. */
export async function supersedeMessages(
  messages: readonly { readonly messageId: string; readonly organizationId: string; readonly conversationId: string }[],
): Promise<void> {
  if (messages.length === 0) return;
  const supersededAt = new Date().toISOString();
  await getCloudDb().messageTombstones.bulkPut(messages.map((message) => ({
    messageId: message.messageId,
    orgId: message.organizationId,
    conversationId: message.conversationId,
    supersededAt,
  })));
}

export async function listSupersededMessages(orgId: string, conversationId: string): Promise<string[]> {
  const rows = await getCloudDb().messageTombstones.where("orgId").equals(orgId).toArray();
  return rows.filter((row) => row.conversationId === conversationId).map((row) => row.messageId);
}

export async function clearOrgCache(orgId: string): Promise<void> {
  try {
    await getCloudDb().cloudCache.where("orgId").equals(orgId).delete();
  } catch {
    // best-effort
  }
}

/**
 * Drops cached list payloads for one collection after a successful write. Cache
 * keys are `<collection>[:...]` (see `listOrgDocuments` call sites), so the next
 * read refetches instead of serving the pre-write snapshot.
 */
export async function invalidateCollectionCache(orgId: string, collection: string): Promise<void> {
  try {
    const db = getCloudDb();
    const rows = await db.cloudCache.where("orgId").equals(orgId).toArray();
    const stale = rows
      .filter((row) => row.key === collection || row.key.startsWith(`${collection}:`))
      .map((row) => row.key);
    if (stale.length > 0) await db.cloudCache.bulkDelete(stale);
  } catch {
    // best-effort
  }
}
