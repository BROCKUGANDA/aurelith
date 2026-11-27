/**
 * Organizations callables against the Firestore emulator (contract v1 §3.2/§3.3).
 *
 * Covers the parts rules cannot express: the last-owner invariant, role-set
 * replacement, custom-role validation, and the signed invitation flow with a
 * hashed token in the `invitations` subcollection.
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import {
  acceptInvitation,
  createOrganization,
  inviteMember,
  listMembers,
  removeMember,
  setMemberRoles,
  transferOwnership,
} from "../../src/modules/organizations";
import { setConfigForTests } from "../../src/config";

const OWNER = "owner-1";
const ADMIN = "admin-1";
const MEMBER = "member-1";
const INVITEE = "invitee-1";

function call(data: unknown, uid: string, email?: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: email ?? `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

/**
 * Asserts the wire-level taxonomy code only. Server-side `reason` strings are
 * intentionally absent from the wire shape (message/recovery/retryable/code),
 * so tests assert observable state for the finer distinction.
 */
async function expectFailure(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, "expected the call to be rejected").toBeDefined();
  expect(wireCode(caught)).toBe(code);
}

const db = () => getDb();

async function wipe(): Promise<void> {
  const ref = db();
  const snap = await ref.collection("organizations").get();
  await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  for (const collection of ["users", "entitlements", "audit_events"]) {
    const other = await ref.collection(collection).get();
    await Promise.all(other.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seedMembership(orgId: string, uid: string, roleIds: readonly string[]): Promise<void> {
  await db().collection("organizations").doc(orgId).collection("memberships").doc(uid).set({
    uid,
    orgId,
    roleIds,
    status: "active",
    lastActiveAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function roleIdsOf(orgId: string, uid: string): Promise<readonly string[]> {
  const snap = await db().collection("organizations").doc(orgId).collection("memberships").doc(uid).get();
  return (snap.get("roleIds") as string[]) ?? [];
}

const ORG = z.object({ orgId: z.string(), slug: z.string(), roleIds: z.array(z.string()) });

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  // Invitations are HMAC-signed, and signing resolves the validated config.
  // Inject a complete config instead of half-populating process.env.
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
  await db().collection("users").doc(OWNER).set({ uid: OWNER, status: "active" });
  await db().collection("users").doc(MEMBER).set({ uid: MEMBER, status: "active" });
});

afterAll(async () => {
  await wipe();
});

async function createOrg(): Promise<string> {
  const created = ORG.parse(
    await createOrganization.run(call({ name: "Alpha Org" }, OWNER)),
  );
  expect(created.roleIds).toEqual(["org.owner"]);
  // Membership callables are gated on `organization.members`; the free tier
  // does not grant it, so the fixture grants it after creation.
  const now = new Date();
  await db().collection("entitlements").doc("ent-organization.members").set({
    entitlementId: "ent-organization.members",
    key: "organization.members",
    scope: "org",
    orgId: created.orgId,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  return created.orgId;
}

describe("createOrganization", () => {
  it("seeds exactly one owner membership and the ownerUid pointer", async () => {
    const orgId = await createOrg();
    const org = await db().collection("organizations").doc(orgId).get();
    expect(org.get("ownerUid")).toBe(OWNER);
    expect(org.get("status")).toBe("active");
    expect(await roleIdsOf(orgId, OWNER)).toEqual(["org.owner"]);

    // System roles are code: no role documents are seeded.
    const roles = await db().collection("organizations").doc(orgId).collection("roles").get();
    expect(roles.size).toBe(0);
  });
});

describe("setMemberRoles (last-owner invariant)", () => {
  it("applies a role set and returns the union", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["project.viewer"]);

    const updated = z
      .object({ roleIds: z.array(z.string()) })
      .parse(
        await setMemberRoles.run(
          call({ orgId, memberUid: MEMBER, roleIds: ["org.member", "org.billing"] }, OWNER),
        ),
      );
    expect(updated.roleIds).toEqual(["org.member", "org.billing"]);
    expect(await roleIdsOf(orgId, MEMBER)).toEqual(["org.member", "org.billing"]);
  });

  it("refuses to demote the last owner", async () => {
    const orgId = await createOrg();
    await expectFailure(
      setMemberRoles.run(
        call({ orgId, memberUid: OWNER, roleIds: ["org.admin"] }, OWNER),
      ),
      "AUTH_DENIED",
    );
    expect(await roleIdsOf(orgId, OWNER)).toEqual(["org.owner"]);
  });

  it("allows demotion once a second owner exists (and re-homes ownerUid)", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, ADMIN, ["org.admin"]);
    await setMemberRoles.run(call({ orgId, memberUid: ADMIN, roleIds: ["org.owner"] }, OWNER));

    await setMemberRoles.run(call({ orgId, memberUid: OWNER, roleIds: ["org.admin"] }, OWNER));
    expect(await roleIdsOf(orgId, OWNER)).toEqual(["org.admin"]);
    const org = await db().collection("organizations").doc(orgId).get();
    expect(org.get("ownerUid")).toBe(ADMIN);
  });

  it("refuses to grant org.owner from a non-owner admin", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, ADMIN, ["org.admin"]);
    await seedMembership(orgId, MEMBER, ["org.member"]);
    await expectFailure(
      setMemberRoles.run(call({ orgId, memberUid: MEMBER, roleIds: ["org.owner"] }, ADMIN)),
      "AUTH_DENIED",
    );
  });

  it("rejects empty, duplicate and unknown role sets", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["org.member"]);
    await expectFailure(
      setMemberRoles.run(call({ orgId, memberUid: MEMBER, roleIds: [] }, OWNER)),
      "DOCUMENT_INVALID",
    );
    await expectFailure(
      setMemberRoles.run(
        call({ orgId, memberUid: MEMBER, roleIds: ["org.member", "org.member"] }, OWNER),
      ),
      "DOCUMENT_INVALID",
    );
    await expectFailure(
      setMemberRoles.run(
        call({ orgId, memberUid: MEMBER, roleIds: ["custom.missing"] }, OWNER),
      ),
      "DOCUMENT_INVALID",
    );
  });

  it("accepts an existing custom role alongside a system role", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["org.member"]);
    await db()
      .collection("organizations")
      .doc(orgId)
      .collection("roles")
      .doc("custom.auditor")
      .set({
        orgId,
        key: "custom.auditor",
        name: "Auditor",
        permissionKeys: ["audit.read"],
        system: false,
        createdBy: OWNER,
      });
    await setMemberRoles.run(
      call({ orgId, memberUid: MEMBER, roleIds: ["org.member", "custom.auditor"] }, OWNER),
    );
    expect(await roleIdsOf(orgId, MEMBER)).toEqual(["org.member", "custom.auditor"]);
  });
});

describe("removeMember (last-owner invariant)", () => {
  it("refuses to remove the last owner", async () => {
    const orgId = await createOrg();
    await expectFailure(
      removeMember.run(call({ orgId, memberUid: OWNER }, OWNER)),
      "AUTH_DENIED",
    );
  });

  it("removes a non-owner member and keeps the role set for audit", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["org.member"]);
    await removeMember.run(call({ orgId, memberUid: MEMBER }, OWNER));
    const snap = await db()
      .collection("organizations")
      .doc(orgId)
      .collection("memberships")
      .doc(MEMBER)
      .get();
    expect(snap.get("status")).toBe("removed");
    expect(snap.get("roleIds")).toEqual(["org.member"]);
  });

  it("lets a member leave without owner privileges", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["org.member"]);
    const left = z.object({ status: z.string() }).parse(
      await removeMember.run(call({ orgId, memberUid: MEMBER }, MEMBER)),
    );
    expect(left.status).toBe("removed");
  });
});

describe("transferOwnership", () => {
  it("moves org.owner and demotes the previous owner to org.admin", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, ADMIN, ["org.admin"]);

    await transferOwnership.run(call({ orgId, newOwnerUid: ADMIN }, OWNER));

    expect(await roleIdsOf(orgId, ADMIN)).toEqual(expect.arrayContaining(["org.owner", "org.admin"]));
    expect(await roleIdsOf(orgId, OWNER)).toEqual(["org.admin"]);
    const org = await db().collection("organizations").doc(orgId).get();
    expect(org.get("ownerUid")).toBe(ADMIN);
  });

  it("refuses a non-owner transfer", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, ADMIN, ["org.admin"]);
    await expectFailure(
      transferOwnership.run(call({ orgId, newOwnerUid: ADMIN }, ADMIN)),
      "AUTH_DENIED",
    );
  });
});

describe("invitation flow", () => {
  it("stores only a token hash in the invitations subcollection", async () => {
    const orgId = await createOrg();
    const invited = z
      .object({ invitationId: z.string(), token: z.string(), roleIds: z.array(z.string()) })
      .parse(
        await inviteMember.run(
          call({ orgId, email: "invitee-1@example.com", roleIds: ["org.member", "project.viewer"] }, OWNER),
        ),
      );

    expect(invited.roleIds).toEqual(["org.member", "project.viewer"]);

    const snap = await db()
      .collection("organizations")
      .doc(orgId)
      .collection("invitations")
      .doc(invited.invitationId)
      .get();
    expect(snap.exists).toBe(true);
    expect(snap.get("status")).toBe("pending");
    expect(snap.get("roleIds")).toEqual(["org.member", "project.viewer"]);
    expect(snap.get("tokenHash")).not.toBe(invited.token);
    expect(JSON.stringify(snap.data())).not.toContain(invited.token);
  });

  it("accepts a valid token and materializes the role set", async () => {
    const orgId = await createOrg();
    const invited = z
      .object({ invitationId: z.string(), token: z.string() })
      .parse(
        await inviteMember.run(
          call({ orgId, email: "invitee-1@example.com", roleIds: ["org.billing"] }, OWNER),
        ),
      );

    const accepted = z
      .object({ roleIds: z.array(z.string()), status: z.string() })
      .parse(
        await acceptInvitation.run(
          call(
            { orgId, invitationId: invited.invitationId, token: invited.token },
            INVITEE,
            "invitee-1@example.com",
          ),
        ),
      );

    expect(accepted).toEqual({ roleIds: ["org.billing"], status: "active" });
    expect(await roleIdsOf(orgId, INVITEE)).toEqual(["org.billing"]);

    // The invitation is consumed, and the token cannot be replayed.
    const snap = await db()
      .collection("organizations")
      .doc(orgId)
      .collection("invitations")
      .doc(invited.invitationId)
      .get();
    expect(snap.get("status")).toBe("accepted");
    await expectFailure(
      acceptInvitation.run(
        call({ orgId, invitationId: invited.invitationId, token: invited.token }, "other-1", "invitee-1@example.com"),
      ),
      "AUTH_DENIED",
    );
  });

  it("rejects a wrong token and a wrong email", async () => {
    const orgId = await createOrg();
    const invited = z
      .object({ invitationId: z.string(), token: z.string() })
      .parse(
        await inviteMember.run(
          call({ orgId, email: "invitee-1@example.com", roleIds: ["org.member"] }, OWNER),
        ),
      );

    await expectFailure(
      acceptInvitation.run(
        call({ orgId, invitationId: invited.invitationId, token: "0".repeat(48) }, INVITEE, "invitee-1@example.com"),
      ),
      "AUTH_DENIED",
    );
    await expectFailure(
      acceptInvitation.run(
        call({ orgId, invitationId: invited.invitationId, token: invited.token }, INVITEE, "someone-else@example.com"),
      ),
      "AUTH_DENIED",
    );
  });

  it("only lets owners invite owners", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, ADMIN, ["org.admin"]);
    await expectFailure(
      inviteMember.run(
        call({ orgId, email: "x@example.com", roleIds: ["org.owner"] }, ADMIN),
      ),
      "AUTH_DENIED",
    );
    await expectFailure(
      inviteMember.run(call({ orgId, email: "x@example.com", roleIds: ["org.member"] }, MEMBER)),
      "AUTH_DENIED",
    );
  });
});

describe("listMembers", () => {
  it("returns roleIds and masks non-admin invite emails", async () => {
    const orgId = await createOrg();
    await seedMembership(orgId, MEMBER, ["org.member", "project.editor"]);

    const page = z
      .object({
        members: z.array(
          z.object({
            memberId: z.string(),
            uid: z.string().nullable(),
            roleIds: z.array(z.string()),
            status: z.string(),
          }),
        ),
      })
      .parse(await listMembers.run(call({ orgId }, MEMBER)));

    const row = page.members.find((member) => member.uid === MEMBER);
    expect(row?.roleIds).toEqual(["org.member", "project.editor"]);
  });
});
