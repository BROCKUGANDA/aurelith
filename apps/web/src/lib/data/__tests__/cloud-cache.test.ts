import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_MAX_AGE_MS,
  clearOrgCache,
  invalidateCollectionCache,
  readCache,
  writeCache,
  supersedeMessages,
  listSupersededMessages,
} from "@/lib/data/cloud-cache";
import { taskCacheKey } from "@/lib/data/workspace-repo";
import { installFakeCloudDb, uninstallFakeCloudDb, type FakeCloudDb } from "./fake-cloud-db";

let db: FakeCloudDb;

beforeEach(() => {
  db = installFakeCloudDb();
});

afterEach(() => {
  uninstallFakeCloudDb();
});

const parseArray = (value: unknown): readonly unknown[] => {
  if (!Array.isArray(value)) throw new Error("not an array");
  return value;
};

describe("message supersession tombstones", () => {
  it("persists tombstones by organization and conversation", async () => {
    await supersedeMessages([{ messageId: "m1", organizationId: "org_a", conversationId: "c1" }]);
    await supersedeMessages([{ messageId: "m2", organizationId: "org_a", conversationId: "c2" }]);

    expect(await listSupersededMessages("org_a", "c1")).toEqual(["m1"]);
    expect(await listSupersededMessages("org_b", "c1")).toEqual([]);
    expect(await listSupersededMessages("org_a", "c2")).toEqual(["m2"]);
  });
});

describe("cache age", () => {
  it("serves a payload inside the max age", async () => {
    await writeCache("org_a", "tasks:org_a:all", [{ id: "t1" }]);
    const cached = await readCache("org_a", "tasks:org_a:all", parseArray);
    expect(cached?.data).toHaveLength(1);
  });

  it("refuses and deletes a payload older than the documented max age", async () => {
    const stale = new Date(Date.now() - CACHE_MAX_AGE_MS - 1_000).toISOString();
    db.cloudCache.rows.push({
      key: "tasks:org_a:all",
      orgId: "org_a",
      payload: [{ id: "old" }],
      cachedAt: stale,
    });

    const cached = await readCache("org_a", "tasks:org_a:all", parseArray);

    expect(cached).toBeNull();
    expect(db.cloudCache.rows).toHaveLength(0);
  });

  it("never serves another org's row", async () => {
    await writeCache("org_a", "tasks:org_a:all", [{ id: "t1" }]);
    expect(await readCache("org_b", "tasks:org_a:all", parseArray)).toBeNull();
  });
});

describe("cache invalidation", () => {
  it("clears only one org", async () => {
    await writeCache("org_a", "tasks:org_a:all", []);
    await writeCache("org_b", "tasks:org_b:all", []);
    await clearOrgCache("org_a");
    expect(db.cloudCache.rows.map((row) => row.key)).toEqual(["tasks:org_b:all"]);
  });

  it("drops pre-write collection payloads and keeps unrelated collections", async () => {
    await writeCache("org_a", "tasks:org_a:all", []);
    await writeCache("org_a", "tasks:org_a:proj_1", []);
    await writeCache("org_a", "projects:org_a", []);
    await invalidateCollectionCache("org_a", "tasks");
    expect(db.cloudCache.rows.map((row) => row.key)).toEqual(["projects:org_a"]);
  });
});

describe("task cache keys carry every filter", () => {
  it("gives the unfiltered and project-filtered reads distinct keys", () => {
    // Regression: the old key was `tasks:${orgId}` for both, so a filtered read
    // overwrote the unfiltered cache.
    expect(taskCacheKey("org_a", null)).toBe("tasks:org_a:all");
    expect(taskCacheKey("org_a", "proj_1")).toBe("tasks:org_a:proj_1");
    expect(taskCacheKey("org_a", null)).not.toBe(taskCacheKey("org_a", "proj_1"));
    expect(taskCacheKey("org_a", "proj_1")).not.toBe(taskCacheKey("org_a", "proj_2"));
    expect(taskCacheKey("org_a", null)).not.toBe(taskCacheKey("org_b", null));
  });
});
