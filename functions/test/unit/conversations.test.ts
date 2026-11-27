import { describe, expect, it } from "vitest";
import { commitConversationMutation, type BoundMutationStore, type MutationStore } from "../../src/modules/conversations";

function store(): MutationStore & { calls: string[]; docs: Map<string, Record<string, unknown>> } {
  const docs = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  const store: MutationStore & { calls: string[]; docs: Map<string, Record<string, unknown>> } = {
    calls, docs,
    async get(path) { return docs.get(path); },
    async set(path, data) { docs.set(path, { ...data }); calls.push(`set:${path}`); },
    async create(path, data) { if (docs.has(path)) throw new Error("exists"); docs.set(path, { ...data }); calls.push(`create:${path}`); },
    async update(path, data) {
      const current = docs.get(path);
      if (!current) throw new Error("missing");
      docs.set(path, { ...current, ...data }); calls.push(`update:${path}`);
    },
    async delete(path) { docs.delete(path); calls.push(`delete:${path}`); },
    async transaction(operation) { return operation(store); },
  };
  return store;
}
const base = {
  orgId: "11111111-1111-4111-8111-111111111111", actorUid: "u1",
  idempotencyKey: "key-12345", path: "conversations/22222222-2222-4222-8222-222222222222",
};
const authorize = () => undefined;

describe("idempotent conversation mutations", () => {
  it("applies a key once and reports a replay without writing twice", async () => {
    const db = store();
    const input = { ...base, operation: "set" as const, data: { orgId: base.orgId, createdBy: "u1", title: "Thread" } };
    expect(await commitConversationMutation(db, authorize, input)).toEqual({ replayed: false });
    expect(await commitConversationMutation(db, authorize, input)).toEqual({ replayed: true });
    expect(db.calls.filter((call) => call.startsWith("set:conversations/"))).toHaveLength(1);
  });
  it("rejects reuse of a key for a different payload", async () => {
    const db = store();
    await commitConversationMutation(db, authorize, { ...base, operation: "set", data: { orgId: base.orgId, createdBy: "u1", title: "A" } });
    await expect(commitConversationMutation(db, authorize, { ...base, operation: "set", data: { orgId: base.orgId, createdBy: "u1", title: "B" } })).rejects.toThrow();
  });
  it("does not let another actor claim an existing receipt", async () => {
    const db = store();
    await db.set(base.path, { orgId: base.orgId, createdBy: "u1" });
    const input = { ...base, operation: "delete" as const, data: null };
    await commitConversationMutation(db, authorize, input);
    await expect(commitConversationMutation(db, authorize, { ...input, actorUid: "u2" })).rejects.toThrow();
  });
  it("rejects tenant and actor spoofing", async () => {
    const db = store();
    await expect(commitConversationMutation(db, authorize, { ...base, operation: "set", data: { orgId: "other", createdBy: "u1" } })).rejects.toThrow();
    await expect(commitConversationMutation(db, authorize, { ...base, operation: "set", data: { orgId: base.orgId, createdBy: "other" } })).rejects.toThrow();
  });
  it("refuses writes outside conversation paths", async () => {
    await expect(commitConversationMutation(store(), authorize, { ...base, path: "tasks/t1", operation: "delete", data: null })).rejects.toThrow();
  });
  it("refuses to overwrite an existing message with a new idempotency key", async () => {
    const db = store();
    const path = `${base.path}/messages/message-1`;
    const message = { operation: "set" as const, data: { orgId: base.orgId, senderId: "u1", contentType: "text", content: "first" } };
    await commitConversationMutation(db, authorize, { ...base, path, idempotencyKey: "message-0001", ...message });
    await expect(commitConversationMutation(db, authorize, {
      ...base, path, idempotencyKey: "message-0002", operation: "set",
      data: { ...message.data, content: "replacement" },
    })).rejects.toThrow();
    expect(db.docs.get(path)?.["content"]).toBe("first");
  });
});

/** Root writes escape this fake's transaction; only tx writes commit atomically. */
function transactionalStore(options: { failReceiptWrite?: boolean } = {}): MutationStore & {
  docs: Map<string, Record<string, unknown>>;
  standaloneCalls: string[];
} {
  let committed = new Map<string, Record<string, unknown>>();
  let queue = Promise.resolve();
  const standaloneCalls: string[] = [];
  const root = (docs: Map<string, Record<string, unknown>>): BoundMutationStore => ({
    get: async (key) => docs.get(key),
    set: async (key, data) => {
      if (options.failReceiptWrite === true && key.startsWith("mutation_receipts/")) {
        throw new Error("receipt write failed");
      }
      docs.set(key, { ...data });
    },
    create: async (key, data) => {
      if (docs.has(key)) throw new Error("exists");
      docs.set(key, { ...data });
    },
    update: async (key, data) => {
      const current = docs.get(key);
      if (current === undefined) throw new Error("missing");
      docs.set(key, { ...current, ...data });
    },
    delete: async (key) => { docs.delete(key); },
  });
  return {
    get docs() { return committed; },
    standaloneCalls,
    get: async (path) => committed.get(path),
    set: async (path, data) => { standaloneCalls.push(`set:${path}`); committed.set(path, { ...data }); },
    create: async (path, data) => { standaloneCalls.push(`create:${path}`); committed.set(path, { ...data }); },
    update: async (path, data) => {
      standaloneCalls.push(`update:${path}`);
      const current = committed.get(path);
      if (current === undefined) throw new Error("missing");
      committed.set(path, { ...current, ...data });
    },
    delete: async (path) => { standaloneCalls.push(`delete:${path}`); committed.delete(path); },
    async transaction<T>(operation: (tx: Omit<MutationStore, "transaction">) => Promise<T>): Promise<T> {
      const run = queue.then(async () => {
        const staged = new Map(committed);
        const tx = root(staged);
        const result = await operation(tx);
        committed = staged;
        return result;
      });
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}

describe("transactional conversation mutations", () => {
  const input = { ...base, operation: "set" as const, data: { orgId: base.orgId, createdBy: "u1", title: "Thread" } };

  it("uses only transaction-bound reads and writes", async () => {
    const db = transactionalStore();
    expect(await commitConversationMutation(db, authorize, input)).toEqual({ replayed: false });
    expect(db.standaloneCalls).toEqual([]);
    expect(db.docs.get(base.path)).toMatchObject({ title: "Thread" });
  });

  it("rolls back the conversation when writing its receipt fails", async () => {
    const db = transactionalStore({ failReceiptWrite: true });
    await expect(commitConversationMutation(db, authorize, input)).rejects.toThrow("receipt write failed");
    expect(db.docs.has(base.path)).toBe(false);
    expect([...db.docs.keys()].some((path) => path.startsWith("mutation_receipts/"))).toBe(false);
  });

  it("commits a competing idempotency key only once", async () => {
    const db = transactionalStore();
    const results = await Promise.all([
      commitConversationMutation(db, authorize, input),
      commitConversationMutation(db, authorize, input),
    ]);
    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(db.standaloneCalls).toEqual([]);
    expect([...db.docs.keys()].filter((path) => path.startsWith("mutation_receipts/"))).toHaveLength(1);
  });
});
