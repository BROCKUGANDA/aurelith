/** G1–G6: org deletion, custom roles, activity filters, invite projects/resend/cancel. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { setConfigForTests } from "../../src/config";
import {
  acceptInvitation,
  cancelInvitation,
  cancelOrgDeletion,
  inviteMember,
  requestOrgDeletion,
  resendInvitation,
} from "../../src/modules/organizations";
import { createCustomRole, deleteCustomRole, updateCustomRole } from "../../src/modules/roles";
import { listOrgActivity } from "../../src/collaboration/shares";
import { sanitiseIntegration } from "../../src/integrations/callables";

const ORG = "org-g";
const OTHER = "org-other";
const ADMIN = "admin-g";
const MEMBER = "member-g";
const INVITEE = "invitee-g";
const INVITEE2 = "invitee2-g";
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const db = () => getDb();

process.env["AURELITH_INVITE_SIGNING_SECRET"] = "x".repeat(40);

function call(data: unknown, uid: string, email = `${uid}@example.com`): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  return ((error as { details?: { code?: string } }).details?.code) ?? undefined;
}

async function rejects(promise: Promise<unknown>, code?: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  if (code !== undefined) expect(codeOf(caught), JSON.stringify((caught as { details?: unknown }).details)).toBe(code);
}

async function wipe(): Promise<void> {
  for (const name of [
    "organizations",
    "users",
    "projects",
    "permissions",
    "entitlements",
    "audit_events",
    "rate_limits",
  ]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date(NOW);
  await db().collection("organizations").doc(ORG).set({
    name: "G Org",
    slug: "g-org",
    status: "active",
    ownerUid: ADMIN,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("organizations").doc(OTHER).set({
    name: "Other",
    slug: "other",
    status: "active",
    ownerUid: ADMIN,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [[ADMIN, ["org.owner"]], [MEMBER, ["org.member"]]] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  for (const uid of [ADMIN, MEMBER, INVITEE, INVITEE2]) {
    await db().collection("users").doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      status: "active",
      notificationPrefs: {},
      createdAt: now,
      updatedAt: now,
    });
  }
  await db().collection("projects").doc("p1").set({ orgId: ORG, name: "P1", createdAt: now, updatedAt: now });
  await db().collection("projects").doc("p2").set({ orgId: OTHER, name: "P2", createdAt: now, updatedAt: now });
  for (const key of ["documents.write", "audit.read"]) {
    await db().collection("permissions").doc(key).set({ permissionId: key, key });
  }
  for (const key of ["organization.members", "organization.audit"]) {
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
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  setConfigForTests({
    projectId: "demo-aurelith",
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

describe("G1 organization deletion", () => {
  it("enforces owner, typed slug, idempotency, cancel and grace expiry", async () => {
    await rejects(requestOrgDeletion.run(call({ orgId: ORG, confirmSlug: "g-org" }, MEMBER)), "AUTH_DENIED");
    await rejects(requestOrgDeletion.run(call({ orgId: ORG, confirmSlug: "wrong" }, ADMIN)), "AUTH_DENIED");

    const first = (await requestOrgDeletion.run(call({ orgId: ORG, confirmSlug: "g-org" }, ADMIN))) as {
      status: string;
      deleteAfterMs: number;
      duplicate: boolean;
    };
    expect(first.status).toBe("pendingDeletion");
    expect(first.deleteAfterMs).toBeGreaterThan(NOW);
    const org = await db().collection("organizations").doc(ORG).get();
    expect(org.get("status")).toBe("pendingDeletion");
    expect(org.get("invitationsSuspended")).toBe(true);
    expect((org.get("pendingDeletion") as Record<string, unknown>)["deleteAfterMs"]).toBe(first.deleteAfterMs);

    const repeat = (await requestOrgDeletion.run(call({ orgId: ORG, confirmSlug: "g-org" }, ADMIN))) as {
      duplicate: boolean;
      deleteAfterMs: number;
    };
    expect(repeat).toMatchObject({ duplicate: true, deleteAfterMs: first.deleteAfterMs });

    const cancelled = (await cancelOrgDeletion.run(call({ orgId: ORG }, ADMIN))) as { status: string; cancelled: boolean };
    expect(cancelled).toMatchObject({ status: "active", cancelled: true });
    expect((await db().collection("organizations").doc(ORG).get()).get("status")).toBe("active");

    await db().collection("organizations").doc(ORG).update({
      status: "pendingDeletion",
      pendingDeletion: { requestedAtMs: NOW - 86_400_000, deleteAfterMs: NOW - 1, requestedBy: ADMIN, confirmedSlug: "g-org" },
    });
    await rejects(cancelOrgDeletion.run(call({ orgId: ORG }, ADMIN)), "DOCUMENT_INVALID");
  });
});

describe("G2 custom roles", () => {
  it("creates, updates, refuses in-use deletion, then deletes", async () => {
    const role = (await createCustomRole.run(
      call(
        { orgId: ORG, key: "custom.analyst", name: "Analyst", permissionKeys: ["documents.write"] },
        ADMIN,
      ),
    )) as { roleId: string };
    await rejects(
      createCustomRole.run(call({ orgId: ORG, key: "org.owner", name: "Nope", permissionKeys: ["documents.write"] }, ADMIN)),
      "DOCUMENT_INVALID",
    );
    await rejects(
      createCustomRole.run(call({ orgId: ORG, key: "custom.bad", name: "Bad", permissionKeys: ["does.not.exist"] }, ADMIN)),
      "DOCUMENT_INVALID",
    );
    await updateCustomRole.run(
      call({ orgId: ORG, roleId: role.roleId, name: "Senior analyst", permissionKeys: ["documents.write", "audit.read"] }, ADMIN),
    );
    const updated = await db().collection("organizations").doc(ORG).collection("roles").doc(role.roleId).get();
    expect(updated.get("name")).toBe("Senior analyst");
    expect(updated.get("system")).toBe(false);

    await db().collection("organizations").doc(ORG).collection("memberships").doc(MEMBER).update({
      roleIds: ["org.member", "custom.analyst"],
    });
    await rejects(deleteCustomRole.run(call({ orgId: ORG, roleId: role.roleId }, ADMIN)), "DOCUMENT_INVALID");
    await db().collection("organizations").doc(ORG).collection("memberships").doc(MEMBER).update({ roleIds: ["org.member"] });
    await deleteCustomRole.run(call({ orgId: ORG, roleId: role.roleId }, ADMIN));
    expect((await db().collection("organizations").doc(ORG).collection("roles").doc(role.roleId).get()).exists).toBe(false);
  });
});

describe("G3 integration sanitiser", () => {
  it("returns events and allowedHosts but never secretRef or token fields", () => {
    const view = sanitiseIntegration({
      integrationId: "int-1",
      orgId: ORG,
      provider: "webhook_out",
      status: "connected",
      secretRef: "projects/p/secrets/s/versions/1",
      capabilities: ["post"],
      events: ["document.indexed"],
      allowedHosts: ["receiver.example.com"],
      config: { url: "https://receiver.example.com/hook" },
      providerRef: null,
      identityRef: null,
      lastCheckAtMs: NOW,
      lastErrorCode: null,
      consecutiveFailures: 0,
      circuitOpenUntilMs: null,
    });
    expect(view["events"]).toEqual(["document.indexed"]);
    expect(view["allowedHosts"]).toEqual(["receiver.example.com"]);
    expect(view["hasSecret"]).toBe(true);
    expect(Object.keys(view)).not.toContain("secretRef");
    expect(JSON.stringify(view)).not.toMatch(/fcmToken|clientSecret/);
  });
});

describe("G4 activity filters and pagination", () => {
  it("paginates deterministically and never returns a different action", async () => {
    for (let seq = 1; seq <= 5; seq += 1) {
      await db().collection("audit_events").doc(`ae-${seq}`).set({
        orgId: ORG,
        seq,
        action: seq % 2 === 0 ? "payment.settled" : "document.indexed",
        actorUid: ADMIN,
        actorType: "user",
        targetPath: "documents/d",
        occurredAtIso: new Date(NOW - seq * 1_000).toISOString(),
        createdAt: new Date(NOW - seq * 1_000),
      });
    }
    const page1 = (await listOrgActivity.run(call({ orgId: ORG, limit: 2 }, ADMIN))) as {
      activity: Array<{ eventId: string }>;
      nextCursor?: string;
      truncated: boolean;
    };
    expect(page1.activity).toHaveLength(2);
    expect(page1.truncated).toBe(true);
    expect(page1.nextCursor).toBeDefined();
    const page2 = (await listOrgActivity.run(call({ orgId: ORG, limit: 2, cursor: page1.nextCursor }, ADMIN))) as {
      activity: Array<{ eventId: string }>;
    };
    const seeen = new Set(page1.activity.map((entry) => entry.eventId));
    expect(page2.activity.every((entry) => !seeen.has(entry.eventId))).toBe(true);

    const filtered = (await listOrgActivity.run(
      call({ orgId: ORG, limit: 10, filters: { actions: ["payment.settled"] } }, ADMIN),
    )) as { activity: Array<{ action: string }> };
    expect(filtered.activity.length).toBeGreaterThan(0);
    expect(filtered.activity.every((entry) => entry.action === "payment.settled")).toBe(true);
  });
});

describe("G5/G6 invitations", () => {
  it("carries project restrictions onto the accepted membership", async () => {
    await rejects(
      inviteMember.run(
        call({ orgId: ORG, email: `${INVITEE}@example.com`, roleIds: ["org.member"], projectIds: ["p2"] }, ADMIN),
      ),
      "DOCUMENT_INVALID",
    );
    const invited = (await inviteMember.run(
      call({ orgId: ORG, email: `${INVITEE}@example.com`, roleIds: ["org.member"], projectIds: ["p1"] }, ADMIN),
    )) as { invitationId: string; token: string };
    const inviteDoc = await db()
      .collection("organizations").doc(ORG).collection("invitations").doc(invited.invitationId).get();
    expect(inviteDoc.get("projectIds")).toEqual(["p1"]);

    await acceptInvitation.run(
      call({ orgId: ORG, invitationId: invited.invitationId, token: invited.token }, INVITEE),
    );
    const membership = await db()
      .collection("organizations").doc(ORG).collection("memberships").doc(INVITEE).get();
    expect(membership.get("projectIds")).toEqual(["p1"]);
  });

  it("revokes the old token on resend and refuses acceptance after cancel", async () => {
    const invited = (await inviteMember.run(
      call({ orgId: ORG, email: `${INVITEE2}@example.com`, roleIds: ["org.member"] }, ADMIN),
    )) as { invitationId: string; token: string };

    const resent = (await resendInvitation.run(
      call({ orgId: ORG, invitationId: invited.invitationId }, ADMIN),
    )) as { token: string; previousTokenRevoked: boolean };
    expect(resent.previousTokenRevoked).toBe(true);
    await rejects(
      acceptInvitation.run(call({ orgId: ORG, invitationId: invited.invitationId, token: invited.token }, INVITEE2)),
      "AUTH_DENIED",
    );

    await cancelInvitation.run(call({ orgId: ORG, invitationId: invited.invitationId, reason: "no longer needed" }, ADMIN));
    await rejects(
      acceptInvitation.run(call({ orgId: ORG, invitationId: invited.invitationId, token: resent.token }, INVITEE2)),
      "AUTH_DENIED",
    );
    const cancelled = await db()
      .collection("organizations").doc(ORG).collection("invitations").doc(invited.invitationId).get();
    expect(cancelled.get("status")).toBe("revoked");
  });
});
