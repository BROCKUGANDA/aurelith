/** Unified search against the Firestore emulator: kinds, permissions, shares. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { searchOrg } from "../../src/search/callables";

const ORG = "org-search";
const ADMIN = "admin-search";
const MEMBER = "member-search";
const OUTSIDER = "outsider-search";
const TEAM = "team-search";

const db = () => getDb();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

const hitSchema = z.object({
  kind: z.string(),
  id: z.string(),
  title: z.string(),
  snippet: z.string(),
  score: z.number(),
  updatedAtMs: z.number(),
  path: z.string(),
});

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "documents",
    "conversations",
    "tasks",
    "agents",
    "workflows",
    "collections",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date();
  const later = new Date(now.getTime() + 1_000);
  await db().collection("organizations").doc(ORG).set({
    name: "Search Org",
    slug: "search-org",
    status: "active",
    ownerUid: ADMIN,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [
    [ADMIN, ["org.owner"]],
    [MEMBER, ["org.member"]],
    [OUTSIDER, ["org.member"]],
  ] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  await db().collection("organizations").doc(ORG).collection("teams").doc(TEAM).set({
    teamId: TEAM,
    orgId: ORG,
    name: "Revenue team",
    slug: "revenue-team",
    memberUids: [MEMBER],
    projectIds: [],
    createdBy: ADMIN,
    createdAt: now,
    updatedAt: now,
  });

  await db().collection("documents").doc("doc-rev").set({
    orgId: ORG,
    collectionId: "col-hidden",
    uploadedBy: ADMIN,
    title: "Revenue forecast Q4",
    text: "The revenue forecast for Q4 grows 12% with a stronger pipeline.",
    status: "indexed",
    updatedAt: later,
  });
  await db().collection("documents").doc("doc-shared").set({
    orgId: ORG,
    collectionId: "col-shared",
    uploadedBy: ADMIN,
    title: "Revenue shared forecast",
    text: "A revenue forecast explicitly shared with the member.",
    status: "indexed",
    updatedAt: later,
  });
  await db().collection("conversations").doc("conv-rev").set({
    orgId: ORG,
    title: "Revenue planning",
    summary: "Discussion about revenue planning and the forecast.",
    updatedAt: later,
  });
  await db().collection("tasks").doc("task-rev").set({
    orgId: ORG,
    title: "Review revenue report",
    description: "Check the revenue numbers before the board meeting.",
    updatedAt: later,
  });
  await db().collection("agents").doc("agent-draft").set({
    orgId: ORG,
    name: "Revenue draft agent",
    description: "Hidden revenue helper",
    status: "draft",
    updatedAt: later,
  });
  await db().collection("agents").doc("agent-live").set({
    orgId: ORG,
    name: "Revenue live agent",
    description: "Active revenue helper",
    status: "active",
    updatedAt: later,
  });
  await db().collection("workflows").doc("wf-draft").set({
    orgId: ORG,
    name: "Revenue draft workflow",
    status: "draft",
    updatedAt: later,
  });

  await db().collection("collections").doc("col-hidden").set({
    orgId: ORG,
    name: "Revenue secret board",
    description: "Revenue board pack",
    createdBy: ADMIN,
    shares: {},
    updatedAt: later,
  });
  await db().collection("collections").doc("col-shared").set({
    orgId: ORG,
    name: "Revenue share",
    description: "Revenue shared pack",
    createdBy: ADMIN,
    shares: { [`user_${MEMBER}`]: { kind: "user", access: "view", grantedBy: ADMIN } },
    updatedAt: later,
  });
  await db().collection("collections").doc("col-team").set({
    orgId: ORG,
    name: "Revenue team pack",
    description: "Revenue team material",
    createdBy: ADMIN,
    shares: {},
    teamShares: { [TEAM]: { teamId: TEAM, access: "view", grantedBy: ADMIN } },
    updatedAt: later,
  });
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
});
beforeEach(async () => {
  await wipe();
  await seed();
});
afterAll(async () => {
  await wipe();
});

describe("searchOrg", () => {
  it("returns ranked hits across at least three kinds with bounded snippets", async () => {
    const result = z
      .object({
        hits: z.array(hitSchema),
        scanned: z.number(),
        truncated: z.boolean(),
        kinds: z.array(z.string()),
      })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue" }, MEMBER)));

    const kinds = new Set(result.hits.map((hit) => hit.kind));
    expect(kinds.size).toBeGreaterThanOrEqual(3);
    expect(result.hits.length).toBeGreaterThanOrEqual(3);
    for (const hit of result.hits) {
      expect(hit.snippet.length).toBeLessThanOrEqual(200);
      expect(hit.path.startsWith("/app/")).toBe(true);
      expect(Object.keys(hit).sort()).toEqual(
        ["id", "kind", "path", "score", "snippet", "title", "updatedAtMs"].sort(),
      );
    }
    // Scores are descending; ties break by kind then id.
    for (let index = 1; index < result.hits.length; index += 1) {
      const prev = result.hits[index - 1];
      const current = result.hits[index];
      if (prev !== undefined && current !== undefined && prev.score === current.score) {
        const order = `${prev.kind}:${prev.id}`.localeCompare(`${current.kind}:${current.id}`);
        expect(order).toBeLessThanOrEqual(0);
      }
    }
  });

  it("shows a collection only through a share/team grant (hidden for members, visible to admins)", async () => {
    const member = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["collections"] } }, MEMBER)));
    const memberIds = member.hits.map((hit) => hit.id).sort();
    expect(memberIds).toEqual(["col-shared", "col-team"]);

    const outsider = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["collections"] } }, OUTSIDER)));
    expect(outsider.hits.map((hit) => hit.id)).toEqual([]);

    const admin = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["collections"] } }, ADMIN)));
    expect(admin.hits.map((hit) => hit.id).sort()).toEqual(["col-hidden", "col-shared", "col-team"]);
  });

  it("applies document and collection ACLs to document search results", async () => {
    const member = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["documents"] } }, MEMBER)));
    expect(member.hits.map((hit) => hit.id)).toEqual(["doc-shared"]);

    const admin = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["documents"] } }, ADMIN)));
    expect(admin.hits.map((hit) => hit.id).sort()).toEqual(["doc-rev", "doc-shared"]);
  });

  it("does not expose drafts to members but does to admins", async () => {
    const member = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "draft", filters: { kinds: ["agents", "workflows"] } }, MEMBER)));
    expect(member.hits).toEqual([]);

    const admin = z
      .object({ hits: z.array(hitSchema) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "draft", filters: { kinds: ["agents", "workflows"] } }, ADMIN)));
    expect(new Set(admin.hits.map((hit) => hit.id))).toEqual(new Set(["agent-draft", "wf-draft"]));
  });

  it("applies kind filters and refuses non-members", async () => {
    const filtered = z
      .object({ hits: z.array(hitSchema), kinds: z.array(z.string()) })
      .parse(await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["documents"] } }, MEMBER)));
    expect(filtered.kinds).toEqual(["documents"]);
    expect(filtered.hits.every((hit) => hit.kind === "documents")).toBe(true);

    let caught: unknown;
    try {
      await searchOrg.run(call({ orgId: ORG, query: "revenue" }, OUTSIDER.replace("outsider", "nobody")));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
  });
});
