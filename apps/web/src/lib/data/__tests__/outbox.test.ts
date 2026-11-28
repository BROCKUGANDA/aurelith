import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OUTBOX_LIMIT,
  getCloudDb,
  type CloudDataDatabase,
} from "@/lib/data/cloud-cache";
import { AurelithError } from "@/lib/domain/errors";
import {
  enqueueOutbox,
  installOutboxReplay,
  listOutbox,
  replayOutbox,
  useOutboxStore,
} from "@/lib/data/outbox";
import { installFakeCloudDb, uninstallFakeCloudDb, type FakeCloudDb } from "./fake-cloud-db";

let db: FakeCloudDb;

const queue = (input: {
  orgId: string;
  actorUid: string;
  path: string;
  idempotencyKey: string;
}): Promise<boolean> =>
  enqueueOutbox({
    orgId: input.orgId,
    actorUid: input.actorUid,
    sessionGeneration: 1,
    path: input.path,
    operation: "set",
    data: { value: 1 },
    idempotencyKey: input.idempotencyKey,
  });

const flush = async (assertion: () => void): Promise<void> => {
  await vi.waitFor(assertion);
};

beforeEach(() => {
  db = installFakeCloudDb();
  useOutboxStore.setState({
    pending: 0,
    lastError: null,
    lastSyncedAt: null,
    replaying: false,
    dropped: 0,
    lastDroppedReason: null,
    droppedRows: [],
    failed: 0,
    failedRows: [],
  });
});

afterEach(() => {
  uninstallFakeCloudDb();
});

describe("outbox replay is wired to reconnect", () => {
  it("replays a queued row when the online event fires", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/1", idempotencyKey: "k1" });
    const write = vi.fn(async () => undefined);
    const teardown = installOutboxReplay(write, { orgId: "org_a", actorUid: "uid_1" });

    window.dispatchEvent(new Event("online"));
    await flush(() => {
      expect(write).toHaveBeenCalledTimes(1);
    });

    expect(await db.outbox.toArray()).toHaveLength(0);
    teardown();
  });

  it("filters replay by orgId", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/a", idempotencyKey: "ka" });
    await queue({ orgId: "org_b", actorUid: "uid_1", path: "tasks/b", idempotencyKey: "kb" });
    const write = vi.fn(async () => undefined);

    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_1" });

    expect(result.replayed).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
    const remaining = await listOutbox({ orgId: "org_b" });
    expect(remaining.map((row) => row.path)).toEqual(["tasks/b"]);
  });

  it("retains a row and stops replay when its write has a transport failure", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/a", idempotencyKey: "ka" });
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/b", idempotencyKey: "kb" });
    const write = vi.fn(async () => { throw new AurelithError("NETWORK_UNAVAILABLE"); });

    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_1" });

    expect(result.stoppedOn?.code).toBe("NETWORK_UNAVAILABLE");
    expect(result.replayed).toBe(0);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await listOutbox()).map((row) => row.path)).toEqual(["tasks/a", "tasks/b"]);
  });

  it("also retains rows when the connection is interrupted", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/a", idempotencyKey: "ka" });
    const write = vi.fn(async () => { throw new AurelithError("NETWORK_INTERRUPTED"); });

    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_1" });

    expect(result.stoppedOn?.code).toBe("NETWORK_INTERRUPTED");
    expect(await listOutbox()).toHaveLength(1);
  });

  it("a full outbox for org A does not block org B", async () => {
    await installFakeCloudDb();
    for (let index = 0; index < OUTBOX_LIMIT; index += 1) {
      await queue({
        orgId: "org_a",
        actorUid: "uid_1",
        path: `tasks/a-${index}`,
        idempotencyKey: `a-${index}`,
      });
    }

    await expect(
      queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/overflow", idempotencyKey: "x" }),
    ).rejects.toMatchObject({ code: "SYNC_FAILED" });

    const queuedForB = await queue({
      orgId: "org_b",
      actorUid: "uid_1",
      path: "tasks/b",
      idempotencyKey: "b",
    });
    expect(queuedForB).toBe(true);
    expect((await listOutbox({ orgId: "org_b" })).length).toBe(1);
  });

  it("scopes the pending counter to the active org", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_1", path: "tasks/a", idempotencyKey: "a" });
    await queue({ orgId: "org_b", actorUid: "uid_1", path: "tasks/b", idempotencyKey: "b" });

    await useOutboxStore.getState().refresh({ orgId: "org_a" });

    expect(useOutboxStore.getState().pending).toBe(1);
  });
});

describe("outbox rows are account-bound", () => {
  it("never replays another account's row and reports the drop", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_a", path: "tasks/secret", idempotencyKey: "k" });
    const write = vi.fn(async () => undefined);

    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_b" });

    expect(write).not.toHaveBeenCalled();
    expect(result.replayed).toBe(0);
    expect(result.dropped).toBe(1);
    expect(await db.outbox.toArray()).toHaveLength(0);
    const state = useOutboxStore.getState();
    expect(state.dropped).toBe(1);
    expect(state.lastDroppedReason).toContain("tasks/secret");
    expect(state.lastDroppedReason).toContain("uid_a");
    expect(state.droppedRows[0]).toMatchObject({
      path: "tasks/secret",
      actorUid: "uid_a",
    });
  });

  it("deduplicates a durable operation by tenant and idempotency key", async () => {
    await queue({ orgId: "org_a", actorUid: "uid_a", path: "tasks/1", idempotencyKey: "same-key" });
    await queue({ orgId: "org_a", actorUid: "uid_a", path: "tasks/1", idempotencyKey: "same-key" });
    expect(await listOutbox({ orgId: "org_a" })).toHaveLength(1);
  });

  it("replays and re-stamps valid rows after the same user signs back in", async () => {
    await enqueueOutbox({ orgId: "org_a", actorUid: "uid_a", sessionGeneration: 1,
      path: "tasks/1", operation: "set", data: {}, idempotencyKey: "stale-key" });
    const write = vi.fn(async () => undefined);
    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_a",
      sessionGeneration: 2 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result.dropped).toBe(0);
    expect(result.replayed).toBe(1);
    expect((await listOutbox({ orgId: "org_a" }))).toHaveLength(0);
  });

  it("routes only the requested consumer's rows", async () => {
    await enqueueOutbox({ orgId: "org_a", actorUid: "uid_a", sessionGeneration: 1,
      path: "tasks/1", operation: "set", data: {}, idempotencyKey: "firestore-key" });
    await enqueueOutbox({ orgId: "org_a", actorUid: "uid_a", sessionGeneration: 1,
      path: "conversations/c1/messages/m1", operation: "set", data: {},
      idempotencyKey: "callable-key", consumer: "conversation-callable" });
    const write = vi.fn(async () => undefined);
    const result = await replayOutbox({ write, orgId: "org_a", actorUid: "uid_a",
      sessionGeneration: 1, consumer: "firestore" });
    expect(result.replayed).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await listOutbox({ orgId: "org_a" }))[0]?.consumer).toBe("conversation-callable");
  });

  it("retains the callable consumer needed for server-side idempotency", async () => {
    await enqueueOutbox({ orgId: "org_a", actorUid: "uid_a", sessionGeneration: 1,
      path: "conversations/c1/messages/m1", operation: "set", data: {}, idempotencyKey: "consumer-key",
      consumer: "conversation-callable" });
    expect((await listOutbox({ orgId: "org_a" }))[0]?.consumer).toBe("conversation-callable");
  });

  it("stamps actor and session generation on the queued row", async () => {
    await enqueueOutbox({
      orgId: "org_a",
      actorUid: "uid_a",
      sessionGeneration: 4,
      path: "tasks/1",
      operation: "update",
      data: { status: "done" },
      idempotencyKey: "k",
    });
    const [row] = await listOutbox({ orgId: "org_a" });
    expect(row?.actorUid).toBe("uid_a");
    expect(row?.sessionGeneration).toBe(4);
  });
});

/** The injected fake is what `getCloudDb` returns. */
describe("fake database seam", () => {
  it("is the injected instance", () => {
    expect(getCloudDb()).toBe(db as unknown as CloudDataDatabase);
  });
});
