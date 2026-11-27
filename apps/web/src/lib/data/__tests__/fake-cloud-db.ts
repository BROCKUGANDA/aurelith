import type {
  CloudCacheRow,
  CloudDataDatabase,
  MessageTombstone,
  OutboxRow,
} from "@/lib/data/cloud-cache";
import { setCloudDbForTests } from "@/lib/data/cloud-cache";

/**
 * Minimal in-memory stand-in for the two Dexie tables. jsdom has no IndexedDB,
 * so the outbox/cache tests inject this through `setCloudDbForTests`.
 */
class OutboxTable {
  rows: OutboxRow[] = [];

  async toArray(): Promise<OutboxRow[]> {
    return [...this.rows];
  }

  where(field: string): {
    equals: (value: unknown) => {
      toArray: () => Promise<OutboxRow[]>;
      count: () => Promise<number>;
      delete: () => Promise<void>;
    };
  } {
    return {
      equals: (value) => ({
        toArray: async () =>
          this.rows.filter((row) => (row as unknown as Record<string, unknown>)[field] === value),
        count: async () =>
          this.rows.filter((row) => (row as unknown as Record<string, unknown>)[field] === value)
            .length,
        delete: async () => {
          this.rows = this.rows.filter(
            (row) => (row as unknown as Record<string, unknown>)[field] !== value,
          );
        },
      }),
    };
  }

  async add(row: OutboxRow): Promise<void> {
    this.rows.push(row);
  }

  async delete(id: string): Promise<void> {
    this.rows = this.rows.filter((row) => row.id !== id);
  }

  async update(id: string, patch: Partial<OutboxRow>): Promise<void> {
    this.rows = this.rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
  }
}

class CacheTable {
  rows: CloudCacheRow[] = [];

  async get(key: string): Promise<CloudCacheRow | undefined> {
    return this.rows.find((row) => row.key === key);
  }

  async put(row: CloudCacheRow): Promise<void> {
    this.rows = [...this.rows.filter((entry) => entry.key !== row.key), row];
  }

  async delete(key: string): Promise<void> {
    this.rows = this.rows.filter((row) => row.key !== key);
  }

  async bulkDelete(keys: readonly string[]): Promise<void> {
    const drop = new Set(keys);
    this.rows = this.rows.filter((row) => !drop.has(row.key));
  }

  where(field: string): {
    equals: (value: unknown) => {
      toArray: () => Promise<CloudCacheRow[]>;
      delete: () => Promise<void>;
    };
  } {
    return {
      equals: (value) => ({
        toArray: async () =>
          this.rows.filter((row) => (row as unknown as Record<string, unknown>)[field] === value),
        delete: async () => {
          this.rows = this.rows.filter(
            (row) => (row as unknown as Record<string, unknown>)[field] !== value,
          );
        },
      }),
    };
  }
}

class TombstoneTable {
  rows: MessageTombstone[] = [];

  async bulkPut(rows: MessageTombstone[]): Promise<void> {
    const incoming = new Map(rows.map((row) => [row.messageId, row]));
    this.rows = [...this.rows.filter((row) => !incoming.has(row.messageId)), ...rows];
  }

  where(field: string): { equals: (value: unknown) => { toArray: () => Promise<MessageTombstone[]> } } {
    return { equals: (value) => ({ toArray: async () =>
      this.rows.filter((row) => (row as unknown as Record<string, unknown>)[field] === value) }) };
  }
}

export interface FakeCloudDb {
  readonly outbox: OutboxTable;
  readonly cloudCache: CacheTable;
  readonly messageTombstones: TombstoneTable;
}

export function installFakeCloudDb(): FakeCloudDb {
  const database = { outbox: new OutboxTable(), cloudCache: new CacheTable(), messageTombstones: new TombstoneTable() };
  setCloudDbForTests(database as unknown as CloudDataDatabase);
  return database;
}

export function uninstallFakeCloudDb(): void {
  setCloudDbForTests(null);
}
