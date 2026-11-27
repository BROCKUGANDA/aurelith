/**
 * Org entitlement gates: `organization.members`, `organization.audit`,
 * `analytics.advanced`.
 *
 * Every case seeds a real org + memberships + user docs, then drives the
 * callable with and without the org-scoped entitlement document. Denials must
 * carry the wire code `ENTITLEMENT_DENIED` (read from `error.details.code`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { setConfigForTests } from "../../src/config";
import { inviteMember, removeMember, setMemberRoles } from "../../src/modules/organizations";
import { listOrgActivity } from "../../src/collaboration/shares";
import { exportOrgAudit, getOrgAnalytics } from "../../src/analytics/callables";

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-eg";
const ADMIN = "eg-admin";
const MEMBER = "eg-member";
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

process.env["AURELITH_INVITE_SIGNING_SECRET"] = "x".repeat(40);

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  return ((error as { details?: { code?: string } }).details?.code) ?? undefined;
}

async function rejects(promise: Promise<unknown>, code: string): Promise<unknown> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, "expected the callable to reject").toBeDefined();
  const details = typeof caught === "object" && caught !== null && "details" in caught ? caught.details : undefined;
  expect(codeOf(caught), `details: ${JSON.stringify(details)}`).toBe(code);
  return caught;
}

async function wipe(): Promise<void> {
  for (const name of ["organizations", "users", "entitlements", "audit_events", "rate_limits"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
  const [files] = await storage().getFiles({ prefix: "orgs/" });
  await Promise.all(files.map((file) => file.delete().catch(() => undefined)));
}

async function seed(): Promise<void> {
  const now = new Date(NOW);
  await db().collection("organizations").doc(ORG).set({
    orgId: ORG,
    name: "Entitlement Gates",
    slug: "entitlement-gates",
    status: "active",
    ownerUid: ADMIN,
    plan: "pro",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [
    [ADMIN, ["org.owner"]],
    [MEMBER, ["org.member"]],
  ] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db().collection("users").doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      status: "active",
      notificationPrefs: {},
      createdAt: now,
      updatedAt: now,
    });
  }
}

async function grant(key: string): Promise<void> {
  const now = new Date(NOW);
  await db().collection("entitlements").doc(`ent-${key}`).set({
    entitlementId: `ent-${key}`,
    key,
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

async function memberStatus(uid: string): Promise<string | undefined> {
  const snap = await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).get();
  return typeof snap.get("status") === "string" ? (snap.get("status") as string) : undefined;
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"]).toBeDefined();
  setConfigForTests({
    projectId: PROJECT_ID,
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [],
    solanaChains: [],
    allowedOrigins: [],
    inviteSigningSecret: "integration-suite-secret-32-chars-min",
  });
});
beforeEach(async () => {
  await wipe();
  await seed();
});
afterAll(wipe);

describe("organization.members gate", () => {
  it("denies inviteMember without the org entitlement", async () => {
    await rejects(
      inviteMember.run(call({ orgId: ORG, email: "new@example.com", roleIds: ["org.member"] }, ADMIN)),
      "ENTITLEMENT_DENIED",
    );
    const invites = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("invitations")
      .get();
    expect(invites.empty).toBe(true);
  });

  it("allows inviteMember with the org entitlement", async () => {
    await grant("organization.members");
    const result = (await inviteMember.run(
      call({ orgId: ORG, email: "new@example.com", roleIds: ["org.member"] }, ADMIN),
    )) as { invitationId: string; roleIds: readonly string[] };
    expect(result.roleIds).toEqual(["org.member"]);
    const invite = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("invitations")
      .doc(result.invitationId)
      .get();
    expect(invite.exists).toBe(true);
    expect(invite.get("status")).toBe("pending");
  });

  it("denies setMemberRoles without the org entitlement", async () => {
    await rejects(
      setMemberRoles.run(call({ orgId: ORG, memberUid: MEMBER, roleIds: ["org.admin"] }, ADMIN)),
      "ENTITLEMENT_DENIED",
    );
    const membership = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("memberships")
      .doc(MEMBER)
      .get();
    expect(membership.get("roleIds")).toEqual(["org.member"]);
  });

  it("allows setMemberRoles with the org entitlement", async () => {
    await grant("organization.members");
    const result = (await setMemberRoles.run(
      call({ orgId: ORG, memberUid: MEMBER, roleIds: ["org.admin"] }, ADMIN),
    )) as { orgId: string; memberUid: string; roleIds: readonly string[] };
    expect(result.roleIds).toEqual(["org.admin"]);
    const membership = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("memberships")
      .doc(MEMBER)
      .get();
    expect(membership.get("roleIds")).toEqual(["org.admin"]);
  });

  it("denies admin-driven removeMember without the org entitlement", async () => {
    await rejects(
      removeMember.run(call({ orgId: ORG, memberUid: MEMBER }, ADMIN)),
      "ENTITLEMENT_DENIED",
    );
    expect(await memberStatus(MEMBER)).toBe("active");
  });

  it("lets a member leave without the org entitlement (self-removal bypass)", async () => {
    const result = (await removeMember.run(call({ orgId: ORG, memberUid: MEMBER }, MEMBER))) as {
      orgId: string;
      memberUid: string;
      status: string;
    };
    expect(result.status).toBe("removed");
    expect(await memberStatus(MEMBER)).toBe("removed");
  });

  it("allows admin-driven removeMember with the org entitlement", async () => {
    await grant("organization.members");
    const result = (await removeMember.run(call({ orgId: ORG, memberUid: MEMBER }, ADMIN))) as {
      memberUid: string;
      status: string;
    };
    expect(result.status).toBe("removed");
    expect(await memberStatus(MEMBER)).toBe("removed");
  });
});

describe("organization.audit gate", () => {
  it("denies listOrgActivity without the org entitlement", async () => {
    await rejects(listOrgActivity.run(call({ orgId: ORG, limit: 10 }, ADMIN)), "ENTITLEMENT_DENIED");
  });

  it("allows listOrgActivity with the org entitlement", async () => {
    await grant("organization.audit");
    const result = (await listOrgActivity.run(call({ orgId: ORG, limit: 10 }, ADMIN))) as {
      orgId: string;
      activity: readonly unknown[];
      truncated: boolean;
    };
    expect(result.orgId).toBe(ORG);
    expect(result.activity).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it("denies exportOrgAudit without the org entitlement", async () => {
    await rejects(
      exportOrgAudit.run(
        call({ orgId: ORG, fromMs: NOW - 1_000, toMs: NOW + 1_000, format: "jsonl" }, ADMIN),
      ),
      "ENTITLEMENT_DENIED",
    );
    const [files] = await storage().getFiles({ prefix: `orgs/${ORG}/exports/` });
    expect(files).toHaveLength(0);
  });

  it("allows exportOrgAudit with the org entitlement", async () => {
    await grant("organization.audit");
    await db().collection("audit_events").doc("eg-audit-1").set({
      orgId: ORG,
      seq: 1,
      action: "organization.created",
      actorUid: ADMIN,
      actorType: "user",
      targetPath: `organizations/${ORG}`,
      targetId: ORG,
      occurredAtIso: new Date(NOW).toISOString(),
      createdAt: new Date(NOW),
    });
    const result = (await exportOrgAudit.run(
      call({ orgId: ORG, fromMs: NOW - 1_000, toMs: NOW + 1_000, format: "jsonl" }, ADMIN),
    )) as { storagePath: string; count: number; expiresAtMs: number };
    expect(result.count).toBe(1);
    expect(result.storagePath.startsWith(`orgs/${ORG}/exports/audit-`)).toBe(true);
    expect(result.storagePath.endsWith(".jsonl")).toBe(true);
    const [contents] = await storage().file(result.storagePath).download();
    const rows = contents.toString("utf8").trim().split("\n").map((line) => JSON.parse(line) as { action: string });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe("organization.created");
  });
});

describe("analytics.advanced gate", () => {
  const period = { fromMs: NOW - 24 * 60 * 60 * 1000, toMs: NOW };

  it("denies getOrgAnalytics without the org entitlement", async () => {
    await rejects(getOrgAnalytics.run(call({ orgId: ORG, period, granularity: "day" }, ADMIN)), "ENTITLEMENT_DENIED");
  });

  it("allows getOrgAnalytics with the org entitlement", async () => {
    await grant("analytics.advanced");
    const result = (await getOrgAnalytics.run(call({ orgId: ORG, period, granularity: "day" }, ADMIN))) as {
      period: { fromMs: number; toMs: number };
      truncated: boolean;
      quota: { metrics: readonly unknown[] };
    };
    expect(result.period).toMatchObject(period);
    expect(result.truncated).toBe(false);
    expect(Array.isArray(result.quota.metrics)).toBe(true);
  });
});
