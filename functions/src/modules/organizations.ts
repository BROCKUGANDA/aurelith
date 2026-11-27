import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Organization, membership and invitation callables (contract v1 §2, §3.2, §3.3).
 *
 * Trust model:
 *   - Org ids come from the request but are only used after membership is proven
 *     from Firestore. A forged org id fails closed.
 *   - Memberships carry `roleIds: string[]`; system roles are code (`SYSTEM_ROLES`),
 *     custom roles are documents under `organizations/{orgId}/roles/{key}`.
 *   - Invitations live at `organizations/{orgId}/invitations/{inviteId}` (the
 *     contract's location), are HMAC-signed, store only a token *hash*, and are
 *     accept-able only by the matching verified email.
 *   - The last `org.owner` can never be removed or demoted: the callable checks
 *     it authoritatively inside the same transaction that reads the org.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { FieldValue } from "firebase-admin/firestore";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { notifyOrgAdmins } from "../notifications/create";
import { appendAuditEvent, canonicalize, sha256Hex } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import {
  ADMIN_ROLE_KEYS,
  isCustomRoleKey,
  requireAnyRole,
  requireMember,
  requireOrgEntitlement,
  validateRoleIds,
} from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { documentIdSchema } from "../lib/validation";
import { queryOrgMembers } from "../lib/members";
import { readString } from "../lib/values";
import { requireInviteSigningSecret } from "../config";
import { FREE_TIER_ENTITLEMENTS } from "../billing/plans";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OWNER_ROLE = "org.owner";
const ADMIN_ROLE = "org.admin";
const MAX_ROLES_PER_MEMBER = 10;

const emailSchema = z.string().trim().toLowerCase().email().max(254);
const orgNameSchema = z.string().trim().min(2).max(80);
const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, "must be a slug of 3-40 chars");
const roleIdsSchema = z.array(z.string().trim().min(3).max(64)).min(1).max(MAX_ROLES_PER_MEMBER);

const createOrganizationSchema = z
  .object({ name: orgNameSchema, slug: slugSchema.optional() })
  .strict();

const inviteMemberSchema = z
  .object({
    orgId: documentIdSchema(),
    email: emailSchema,
    roleIds: roleIdsSchema,
    projectIds: z.array(documentIdSchema()).max(50).optional(),
  })
  .strict();

const acceptInvitationSchema = z
  .object({
    orgId: documentIdSchema(),
    invitationId: documentIdSchema(),
    token: z.string().trim().min(16).max(256),
  })
  .strict();

const setMemberRolesSchema = z
  .object({
    orgId: documentIdSchema(),
    memberUid: documentIdSchema(),
    roleIds: roleIdsSchema,
  })
  .strict();

const removeMemberSchema = z
  .object({ orgId: documentIdSchema(), memberUid: documentIdSchema() })
  .strict();

const transferOwnershipSchema = z
  .object({ orgId: documentIdSchema(), newOwnerUid: documentIdSchema() })
  .strict();

const createTeamSchema = z
  .object({
    orgId: documentIdSchema(),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).optional(),
    memberUids: z.array(documentIdSchema()).max(100).optional(),
  })
  .strict();

const listMembersSchema = z
  .object({
    orgId: documentIdSchema(),
    status: z.enum(["active", "invited", "suspended", "removed"]).optional(),
    pageSize: z.number().int().min(1).max(100).default(25),
    cursor: documentIdSchema().optional(),
  })
  .strict();

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base.length >= 3 ? base : `${base}-org`.replace(/^-+/, "");
}

function invitationDocumentId(orgId: string, email: string): string {
  return `invite_${sha256Hex(`${orgId}\n${email}`).slice(0, 24)}`;
}

interface InvitationPayload {
  readonly orgId: string;
  readonly invitationId: string;
  readonly email: string;
  readonly roleIds: readonly string[];
  readonly expiresAtMs: number;
  readonly tokenHash: string;
}

function signInvitation(secret: string, payload: InvitationPayload): string {
  return createHmac("sha256", secret).update(canonicalize({ ...payload })).digest("hex");
}

/** Constant-time compare; a length mismatch is a failure, not a throw. */
function signaturesMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Validates role keys and resolves custom-role existence. System roles are code
 * and cannot be "missing"; a `custom.` key must point at a real role document.
 */
async function assertProjectsInOrg(orgId: string, projectIds: readonly string[]): Promise<readonly string[]> {
  if (projectIds.length === 0) return [];
  const db = getDb();
  const refs = projectIds.map((id) => db.collection(Collections.projects).doc(id));
  const snaps = await db.getAll(...refs);
  for (const snap of snaps) {
    if (!snap.exists || readString(snap.get("orgId")) !== orgId) {
      throw new AurelithError("DOCUMENT_INVALID", "Project does not belong to this organization.", {
        reason: "project_missing",
        diagnostics: { projectId: snap.id },
      });
    }
  }
  return [...new Set(projectIds)];
}

async function resolveRoleIds(
  orgId: string,
  roleIds: readonly string[],
): Promise<readonly string[]> {
  const customKeys = roleIds.filter(isCustomRoleKey);
  const existing = new Set<string>();
  await Promise.all(
    customKeys.map(async (key) => {
      const snap = await getDb().collection(Collections.roles(orgId)).doc(key).get();
      if (snap.exists) existing.add(key);
    }),
  );
  const validation = validateRoleIds(roleIds, (key) => existing.has(key));
  if (!validation.valid) {
    throw new AurelithError("DOCUMENT_INVALID", "Invalid role set.", {
      reason: validation.reason ?? "invalid_role_ids",
      diagnostics: { unknownKeys: validation.unknownKeys.join(",") },
    });
  }
  return roleIds;
}

interface MembershipDoc {
  readonly roleIds: readonly string[];
  readonly status: string;
}

function readRoleIds(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
}

function readMembershipDoc(data: Record<string, unknown>): MembershipDoc | null {
  const roleIds = readRoleIds(data["roleIds"]);
  const status = data["status"];
  if (roleIds === undefined || typeof status !== "string") return null;
  return { roleIds, status };
}

export const createOrganization = defineCallable(
  { timeoutSeconds: 60 },
  createOrganizationSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc();
    const orgId = orgRef.id;
    const slug = data.slug ?? slugify(data.name);

    const slugTaken = await db
      .collection(Collections.organizations)
      .where("slug", "==", slug)
      .limit(1)
      .get();
    if (!slugTaken.empty) {
      throw new AurelithError("DOCUMENT_INVALID", "That organization slug is taken.", {
        reason: "slug_taken",
      });
    }

    const now = new Date(nowMs);
    const orgDocument = {
      name: data.name,
      slug,
      plan: "free",
      seatLimit: 5,
      defaultPolicyId: null,
      status: "active",
      ownerUid: caller.uid,
      usageCounters: {},
      memberCount: 1,
      schemaVersion: 1,
      createdBy: caller.uid,
      createdAt: now,
      updatedAt: now,
    };

    await db.runTransaction(async (tx) => {
      tx.create(orgRef, orgDocument);
      tx.create(orgRef.collection("memberships").doc(caller.uid), {
        uid: caller.uid,
        orgId,
        roleIds: [OWNER_ROLE],
        status: "active",
        invitedBy: null,
        joinedAt: now,
        lastActiveAt: now,
        createdAt: now,
        updatedAt: now,
      });

      // System roles are code, not documents: nothing to seed here.

      for (const seed of FREE_TIER_ENTITLEMENTS) {
        const entitlementId = sha256Hex(`${orgId}\n${seed.key}\nfree`).slice(0, 32);
        tx.create(db.collection(Collections.entitlements).doc(entitlementId), {
          key: seed.key,
          scope: "org",
          orgId,
          status: "active",
          source: "plan",
          planId: "free",
          ...(seed.quotaRemaining === undefined ? {} : { quotaRemaining: seed.quotaRemaining }),
          grantedBy: "system",
          createdAt: now,
          updatedAt: now,
        });
      }

      // arrayUnion: a user may own many organizations.
      tx.set(
        db.collection(Collections.users).doc(caller.uid),
        { orgIds: FieldValue.arrayUnion(orgId), updatedAt: now },
        { merge: true },
      );
    });

    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user", roleIds: [OWNER_ROLE] },
      action: "organization.created",
      targetPath: `${Collections.organizations}/${orgId}`,
      targetId: orgId,
      after: { orgId, slug, plan: "free", ownerUid: caller.uid },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId, slug, roleIds: [OWNER_ROLE] };
  },
);

export const inviteMember = defineCallable(
  { timeoutSeconds: 30 },
  inviteMemberSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    const secret = requireInviteSigningSecret();
    const membership = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireOrgEntitlement(
      createFirestoreAuthzSource(),
      data.orgId,
      "organization.members",
      nowMs,
    );
    const roleIds = await resolveRoleIds(data.orgId, data.roleIds);
    const projectIds = await assertProjectsInOrg(data.orgId, data.projectIds ?? []);

    // Only an owner may invite another owner.
    if (roleIds.includes(OWNER_ROLE) && !membership.roleIds.includes(OWNER_ROLE)) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "owner_role_requires_owner" });
    }

    const invitationId = invitationDocumentId(data.orgId, data.email);
    const expiresAtMs = nowMs + INVITATION_TTL_MS;
    const token = randomBytes(24).toString("hex");
    const tokenHash = sha256Hex(token);
    const payload: InvitationPayload = {
      orgId: data.orgId,
      invitationId,
      email: data.email,
      roleIds,
      expiresAtMs,
      tokenHash,
    };
    const signature = signInvitation(secret, payload);

    const db = getDb();
    const inviteRef = db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("invitations")
      .doc(invitationId);
    const now = new Date(nowMs);

    await db.runTransaction(async (tx) => {
      const [existingInvite, activeMembership] = await Promise.all([
        tx.get(inviteRef),
        tx.get(db.collection(Collections.memberships(data.orgId)).where("email", "==", data.email).limit(1)),
      ]);
      if (existingInvite.exists && existingInvite.get("status") === "accepted") {
        throw new AurelithError("DOCUMENT_INVALID", "That person already accepted an invitation.", {
          reason: "already_member",
        });
      }
      if (!activeMembership.empty) {
        throw new AurelithError("DOCUMENT_INVALID", "That person is already a member.", {
          reason: "already_member",
        });
      }
      tx.set(inviteRef, {
        invitationId,
        orgId: data.orgId,
        email: data.email,
        roleIds,
        projectIds,
        tokenHash,
        signature,
        status: "pending",
        invitedBy: caller.uid,
        expiresAtMs,
        expiresAt: new Date(expiresAtMs),
        acceptedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: membership.roleIds },
      action: "organization.member.invited",
      targetPath: `${Collections.organizations}/${data.orgId}/invitations/${invitationId}`,
      targetId: invitationId,
      after: { email: data.email, roleIds, expiresAtMs },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      invitationId,
      expiresAtMs,
      roleIds,
      // The token is returned once and only its hash is stored.
      token,
      signature,
    };
  },
);

export const acceptInvitation = defineCallable(
  { timeoutSeconds: 45, consumeAppCheckToken: true },
  acceptInvitationSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    if (!caller.emailVerified) {
      throw new AurelithError("AUTH_DENIED", "Verify your email before accepting an invitation.", {
        reason: "email_not_verified",
      });
    }
    const callerEmail = caller.email?.toLowerCase();
    if (callerEmail === undefined) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "missing_email" });
    }

    const secret = requireInviteSigningSecret();
    const db = getDb();
    const inviteRef = db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("invitations")
      .doc(data.invitationId);
    const memberRef = db.collection(Collections.memberships(data.orgId)).doc(caller.uid);
    const now = new Date(nowMs);

    const result = await db.runTransaction(async (tx) => {
      const inviteSnap = await tx.get(inviteRef);
      const existingMember = await tx.get(memberRef);
      if (existingMember.exists && readMembershipDoc(existingMember.data() ?? {})?.status === "active") {
        throw new AurelithError("DOCUMENT_INVALID", "You are already a member.", {
          reason: "already_member",
        });
      }
      if (!inviteSnap.exists) {
        throw new AurelithError("AUTH_DENIED", "Invitation not found.", { reason: "invite_missing" });
      }
      const invite = inviteSnap.data() ?? {};

      if (invite["status"] !== "pending") {
        throw new AurelithError("AUTH_DENIED", "Invitation is no longer valid.", {
          reason: "invite_not_open",
        });
      }

      const invitedEmail: unknown = invite["email"];
      if (typeof invitedEmail !== "string" || invitedEmail.toLowerCase() !== callerEmail) {
        throw new AurelithError("AUTH_DENIED", "Invitation is not addressed to you.", {
          reason: "email_mismatch",
        });
      }

      const expiresAtMs: unknown = invite["expiresAtMs"];
      if (typeof expiresAtMs !== "number" || expiresAtMs <= nowMs) {
        throw new AurelithError("AUTH_DENIED", "Invitation has expired.", {
          reason: "invite_expired",
        });
      }

      const roleIds = readRoleIds(invite["roleIds"]);
      const tokenHash: unknown = invite["tokenHash"];
      const signature: unknown = invite["signature"];
      if (roleIds === undefined || typeof tokenHash !== "string" || typeof signature !== "string") {
        throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "invite_malformed" });
      }

      const expected = signInvitation(secret, {
        orgId: data.orgId,
        invitationId: data.invitationId,
        email: invitedEmail,
        roleIds,
        expiresAtMs,
        tokenHash,
      });

      if (!signaturesMatch(expected, signature) || !signaturesMatch(tokenHash, sha256Hex(data.token))) {
        throw new AurelithError("AUTH_DENIED", "Invitation token is invalid.", {
          reason: "invite_token_invalid",
        });
      }

      const projectIds = Array.isArray(invite["projectIds"])
        ? (invite["projectIds"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
        : [];
      // Restrictions are validated again at acceptance: a deleted project must
      // fail closed rather than silently broadening the membership.
      await assertProjectsInOrg(data.orgId, projectIds);
      tx.set(memberRef, {
        uid: caller.uid,
        orgId: data.orgId,
        roleIds,
        projectIds,
        status: "active",
        email: invitedEmail,
        invitedBy: invite["invitedBy"] ?? null,
        invitationId: data.invitationId,
        joinedAt: now,
        lastActiveAt: now,
        createdAt: now,
        updatedAt: now,
      });
      tx.update(inviteRef, {
        status: "accepted",
        acceptedAt: now,
        acceptedBy: caller.uid,
        updatedAt: now,
      });
      tx.set(
        db.collection(Collections.users).doc(caller.uid),
        { orgIds: FieldValue.arrayUnion(data.orgId), updatedAt: now },
        { merge: true },
      );

      return { roleIds };
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: result.roleIds },
      action: "organization.invitation.accepted",
      targetPath: `${Collections.memberships(data.orgId)}/${caller.uid}`,
      targetId: caller.uid,
      after: { roleIds: result.roleIds, invitationId: data.invitationId },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, roleIds: result.roleIds, status: "active" as const };
  },
);

export const setMemberRoles = defineCallable(
  { timeoutSeconds: 45, consumeAppCheckToken: true },
  setMemberRolesSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireOrgEntitlement(
      createFirestoreAuthzSource(),
      data.orgId,
      "organization.members",
      nowMs,
    );
    const roleIds = await resolveRoleIds(data.orgId, data.roleIds);
    const actorIsOwner = actor.roleIds.includes(OWNER_ROLE);

    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const memberships = db.collection(Collections.memberships(data.orgId));
    const targetRef = memberships.doc(data.memberUid);
    const now = new Date(nowMs);

    const previous = await db.runTransaction(async (tx) => {
      const targetSnap = await tx.get(targetRef);
      const ownersSnap = await tx.get(
        memberships.where("roleIds", "array-contains", OWNER_ROLE).where("status", "==", "active"),
      );
      const orgSnap = await tx.get(orgRef);

      if (!targetSnap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Member not found.", { reason: "member_missing" });
      }
      const target = readMembershipDoc(targetSnap.data() ?? {});
      if (target === null || target.status !== "active") {
        throw new AurelithError("DOCUMENT_INVALID", "Member is not active.", {
          reason: "member_not_active",
        });
      }

      const targetIsOwner = target.roleIds.includes(OWNER_ROLE);
      // Only an owner may grant the owner role, or change another owner's set.
      if ((roleIds.includes(OWNER_ROLE) || targetIsOwner) && !actorIsOwner) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "owner_role_requires_owner" });
      }

      if (targetIsOwner && !roleIds.includes(OWNER_ROLE)) {
        const otherOwners = ownersSnap.docs.filter((doc) => doc.id !== data.memberUid).length;
        if (otherOwners === 0) {
          throw new AurelithError("AUTH_DENIED", "The last owner cannot be demoted.", {
            reason: "last_owner_invariant",
          });
        }
        if (orgSnap.exists && orgSnap.get("ownerUid") === data.memberUid) {
          // Re-home the owner pointer to the surviving owner resolved below.
          const survivor = ownersSnap.docs.find((doc) => doc.id !== data.memberUid);
          if (survivor === undefined) {
            throw new AurelithError("AUTH_DENIED", undefined, { reason: "last_owner_invariant" });
          }
          tx.update(orgRef, { ownerUid: survivor.id, updatedAt: now });
        }
      }

      tx.update(targetRef, { roleIds, updatedAt: now, updatedBy: caller.uid });
      return target.roleIds;
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.member.roles_updated",
      targetPath: `${Collections.memberships(data.orgId)}/${data.memberUid}`,
      targetId: data.memberUid,
      before: { roleIds: previous },
      after: { roleIds },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, memberUid: data.memberUid, roleIds };
  },
);

export const removeMember = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  removeMemberSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const isSelf = data.memberUid === caller.uid;
    const actor = isSelf
      ? requireMember(caller, data.orgId)
      : requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    // Leaving is never gated: a downgraded member must still be able to go.
    if (!isSelf) {
      await requireOrgEntitlement(
        createFirestoreAuthzSource(),
        data.orgId,
        "organization.members",
        nowMs,
      );
    }

    const db = getDb();
    const memberships = db.collection(Collections.memberships(data.orgId));
    const targetRef = memberships.doc(data.memberUid);
    const now = new Date(nowMs);

    const removedRoleIds = await db.runTransaction(async (tx) => {
      const [targetSnap, ownersSnap] = await Promise.all([
        tx.get(targetRef),
        tx.get(
          memberships.where("roleIds", "array-contains", OWNER_ROLE).where("status", "==", "active"),
        ),
      ]);

      if (!targetSnap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Member not found.", { reason: "member_missing" });
      }
      const target = readMembershipDoc(targetSnap.data() ?? {});
      if (target === null) {
        throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "membership_malformed" });
      }

      if (target.roleIds.includes(OWNER_ROLE)) {
        const otherOwners = ownersSnap.docs.filter((doc) => doc.id !== data.memberUid).length;
        if (otherOwners === 0) {
          throw new AurelithError("AUTH_DENIED", "Transfer ownership before leaving.", {
            reason: "last_owner_invariant",
          });
        }
      }
      // Non-owners with a privileged role cannot be removed by a peer admin.
      if (!isSelf && !actor.roleIds.includes(OWNER_ROLE) && target.roleIds.includes(ADMIN_ROLE)) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "cannot_edit_peer" });
      }

      // Soft delete: the audit trail and historical references stay intact.
      tx.update(targetRef, {
        status: "removed",
        removedAt: now,
        removedBy: caller.uid,
        updatedAt: now,
      });
      return target.roleIds;
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: isSelf ? "organization.member.left" : "organization.member.removed",
      targetPath: `${Collections.memberships(data.orgId)}/${data.memberUid}`,
      targetId: data.memberUid,
      before: { roleIds: removedRoleIds, status: "active" },
      after: { status: "removed" },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, memberUid: data.memberUid, status: "removed" as const };
  },
);

export const transferOwnership = defineCallable(
  { timeoutSeconds: 45, consumeAppCheckToken: true },
  transferOwnershipSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    requireAnyRole(caller, data.orgId, [OWNER_ROLE]);
    if (data.newOwnerUid === caller.uid) {
      throw new AurelithError("DOCUMENT_INVALID", "You already own this organization.", {
        reason: "already_owner",
      });
    }

    const db = getDb();
    const orgRef = db.collection(Collections.organizations).doc(data.orgId);
    const memberships = db.collection(Collections.memberships(data.orgId));
    const now = new Date(nowMs);

    const newRoles = await db.runTransaction(async (tx) => {
      const orgSnap = await tx.get(orgRef);
      const targetSnap = await tx.get(memberships.doc(data.newOwnerUid));
      const actorSnap = await tx.get(memberships.doc(caller.uid));

      if (!orgSnap.exists) {
        throw new AurelithError("AUTH_DENIED", "Organization not found.", { reason: "org_missing" });
      }
      if (orgSnap.get("ownerUid") !== caller.uid) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "owner_mismatch" });
      }
      const target = readMembershipDoc(targetSnap.data() ?? {});
      if (!targetSnap.exists || target === null || target.status !== "active") {
        throw new AurelithError("DOCUMENT_INVALID", "New owner must be an active member.", {
          reason: "target_not_active",
        });
      }
      const actor = readMembershipDoc(actorSnap.data() ?? {});
      if (actor === null || !actor.roleIds.includes(OWNER_ROLE)) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "membership_mismatch" });
      }

      const targetRoleIds = [...new Set([...target.roleIds, OWNER_ROLE, ADMIN_ROLE])];
      const actorRoleIds = [...new Set([...actor.roleIds.filter((role) => role !== OWNER_ROLE), ADMIN_ROLE])];

      tx.update(orgRef, { ownerUid: data.newOwnerUid, updatedAt: now });
      tx.update(memberships.doc(data.newOwnerUid), {
        roleIds: targetRoleIds,
        updatedAt: now,
        updatedBy: caller.uid,
      });
      tx.update(memberships.doc(caller.uid), {
        roleIds: actorRoleIds,
        updatedAt: now,
        updatedBy: caller.uid,
      });
      return { targetRoleIds, actorRoleIds };
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: [OWNER_ROLE] },
      action: "organization.ownership.transferred",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      before: { ownerUid: caller.uid },
      after: { ownerUid: data.newOwnerUid, ...newRoles },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, ownerUid: data.newOwnerUid, roleIds: newRoles.targetRoleIds };
  },
);

/**
 * Teams are groupings of members *inside* an organization, so they live at
 * `organizations/{orgId}/teams/{teamId}` (contract §3.2.1).
 */
export const createTeam = defineCallable(
  { timeoutSeconds: 30 },
  createTeamSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const db = getDb();
    const teamRef = db.collection(Collections.organizations).doc(data.orgId).collection("teams").doc();
    const now = new Date(nowMs);
    const memberUids = [...new Set([caller.uid, ...(data.memberUids ?? [])])];
    const slug = slugify(data.name);
    const duplicate = await db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("teams")
      .where("slug", "==", slug)
      .limit(1)
      .get();
    if (!duplicate.empty) {
      throw new AurelithError("DOCUMENT_INVALID", "A team with that name already exists.", {
        reason: "team_slug_taken",
      });
    }

    await db.runTransaction(async (tx) => {
      const membershipSnaps = await Promise.all(
        memberUids.map((uid) => tx.get(db.collection(Collections.memberships(data.orgId)).doc(uid))),
      );
      membershipSnaps.forEach((snap, index) => {
        const membership = readMembershipDoc(snap.data() ?? {});
        if (!snap.exists || membership === null || membership.status !== "active") {
          throw new AurelithError("DOCUMENT_INVALID", "All team members must be active members.", {
            reason: "team_member_invalid",
            diagnostics: { index },
          });
        }
      });

      tx.create(teamRef, {
        teamId: teamRef.id,
        orgId: data.orgId,
        name: data.name,
        slug,
        description: data.description ?? null,
        memberUids,
        projectIds: [],
        createdBy: caller.uid,
        createdAt: now,
        updatedAt: now,
        schemaVersion: 1,
      });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.team.created",
      targetPath: `${Collections.organizations}/${data.orgId}/teams/${teamRef.id}`,
      targetId: teamRef.id,
      after: { teamId: teamRef.id, memberCount: memberUids.length },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { teamId: teamRef.id, memberCount: memberUids.length };
  },
);

export const listMembers = defineCallable(
  { timeoutSeconds: 30 },
  listMembersSchema,
  async ({ caller, data }) => {
    const actor = requireMember(caller, data.orgId);
    // Pending-invite email addresses are only visible to admins.
    const canSeeInviteEmails = actor.roleIds.some((role) =>
      (ADMIN_ROLE_KEYS as readonly string[]).includes(role),
    );

    return queryOrgMembers({
      orgId: data.orgId,
      pageSize: data.pageSize,
      ...(data.status === undefined ? {} : { status: data.status }),
      ...(data.cursor === undefined ? {} : { cursor: data.cursor }),
      includeInviteEmails: canSeeInviteEmails,
    });
  },
);

// ---------------------------------------------------------------------------
// Organization deletion (owner only, typed slug, 30-day grace)
// ---------------------------------------------------------------------------

export const ORG_DELETION_GRACE_DAYS = 30;

const requestOrgDeletionSchema = z
  .object({ orgId: documentIdSchema(), confirmSlug: z.string().trim().min(2).max(100) })
  .strict();
const cancelOrgDeletionSchema = z.object({ orgId: documentIdSchema() }).strict();

export const requestOrgDeletion = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  requestOrgDeletionSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, [OWNER_ROLE]);
    const ref = getDb().collection(Collections.organizations).doc(data.orgId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_missing" });
    }
    const slug = readString(snap.get("slug")) ?? "";
    if (slug.toLowerCase() !== data.confirmSlug.trim().toLowerCase()) {
      throw new AurelithError("AUTH_DENIED", "Confirmation slug does not match.", { reason: "confirm_slug_mismatch" });
    }
    const current = snap.get("pendingDeletion");
    if (snap.get("status") === "pendingDeletion" && typeof current === "object" && current !== null) {
      const deleteAfterMs = Number((current as Record<string, unknown>)["deleteAfterMs"]);
      return { status: "pendingDeletion" as const, deleteAfterMs, duplicate: true };
    }
    const deleteAfterMs = nowMs + ORG_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;
    const now = new Date(nowMs);
    await ref.update({
      status: "pendingDeletion",
      pendingDeletion: {
        requestedAtMs: nowMs,
        deleteAfterMs,
        requestedBy: caller.uid,
        confirmedSlug: data.confirmSlug,
      },
      deletionRequestedAt: now,
      invitationsSuspended: true,
      updatedAt: now,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.deletion_requested",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      after: { deleteAfterMs, graceDays: ORG_DELETION_GRACE_DAYS },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    await notifyOrgAdmins({
      orgId: data.orgId,
      kind: "operations_alert",
      data: {
        job: "org-deletion",
        message: `deletion requested; data is removed after ${new Date(deleteAfterMs).toISOString()}`,
        atMs: nowMs,
      },
      idempotencyKey: `org_deletion:${data.orgId}:${nowMs}`,
      nowMs,
      correlationId,
    }).catch(() => undefined);
    return { status: "pendingDeletion" as const, deleteAfterMs, duplicate: false };
  },
);

export const cancelOrgDeletion = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  cancelOrgDeletionSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, [OWNER_ROLE]);
    const ref = getDb().collection(Collections.organizations).doc(data.orgId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_missing" });
    }
    if (snap.get("status") !== "pendingDeletion") {
      return { status: readString(snap.get("status")) ?? "active", cancelled: false, duplicate: true };
    }
    const pending = snap.get("pendingDeletion");
    const deleteAfterMs =
      typeof pending === "object" && pending !== null ? Number((pending as Record<string, unknown>)["deleteAfterMs"]) : 0;
    if (deleteAfterMs <= nowMs) {
      throw new AurelithError("DOCUMENT_INVALID", "The deletion grace period has ended.", {
        reason: "deletion_grace_expired",
      });
    }
    const now = new Date(nowMs);
    await ref.update({
      status: "active",
      pendingDeletion: FieldValue.delete(),
      deletionRequestedAt: null,
      invitationsSuspended: false,
      updatedAt: now,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.deletion_cancelled",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      after: { restoredStatus: "active" },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { status: "active" as const, cancelled: true, duplicate: false };
  },
);

// ---------------------------------------------------------------------------
// Invitation resend / cancel
// ---------------------------------------------------------------------------

const resendInvitationSchema = z
  .object({ orgId: documentIdSchema(), invitationId: documentIdSchema() })
  .strict();
const cancelInvitationSchema = z
  .object({
    orgId: documentIdSchema(),
    invitationId: documentIdSchema(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const resendInvitation = defineCallable(
  { timeoutSeconds: 30 },
  resendInvitationSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    await consumeRateLimit({ tier: "callable.write", uid: caller.uid, orgId: data.orgId, nowMs: Date.now() });
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const secret = requireInviteSigningSecret();
    const db = getDb();
    const ref = db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("invitations")
      .doc(data.invitationId);
    const token = randomBytes(24).toString("hex");
    const tokenHash = sha256Hex(token);
    const now = new Date(nowMs);
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new AurelithError("AUTH_DENIED", "Invitation not found.", { reason: "invite_missing" });
      }
      if (snap.get("status") !== "pending") {
        throw new AurelithError("DOCUMENT_INVALID", "Invitation is no longer pending.", {
          reason: "invite_not_open",
        });
      }
      const email = readString(snap.get("email")) ?? "";
      const roleIds = readRoleIds(snap.get("roleIds")) ?? [];
      const expiresAtMs = nowMs + INVITATION_TTL_MS;
      const signature = signInvitation(secret, {
        orgId: data.orgId,
        invitationId: data.invitationId,
        email,
        roleIds,
        expiresAtMs,
        tokenHash,
      });
      tx.update(ref, {
        tokenHash,
        signature,
        expiresAtMs,
        status: "pending",
        resentAt: now,
        resentBy: caller.uid,
        resendCount: (Number(snap.get("resendCount")) || 0) + 1,
        updatedAt: now,
      });
      return { email, expiresAtMs };
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.invitation.resent",
      targetPath: `${Collections.organizations}/${data.orgId}/invitations/${data.invitationId}`,
      targetId: data.invitationId,
      after: { email: result.email, expiresAtMs: result.expiresAtMs },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return {
      invitationId: data.invitationId,
      token,
      expiresAtMs: result.expiresAtMs,
      previousTokenRevoked: true,
    };
  },
);

export const cancelInvitation = defineCallable(
  { timeoutSeconds: 30 },
  cancelInvitationSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const db = getDb();
    const ref = db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("invitations")
      .doc(data.invitationId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Invitation not found.", { reason: "invite_missing" });
    }
    if (snap.get("status") === "revoked") {
      return { invitationId: data.invitationId, status: "revoked" as const, duplicate: true };
    }
    if (snap.get("status") !== "pending") {
      throw new AurelithError("DOCUMENT_INVALID", "Only pending invitations can be cancelled.", {
        reason: "invite_not_open",
      });
    }
    const now = new Date(nowMs);
    await ref.update({
      status: "revoked",
      cancelledAt: now,
      cancelledBy: caller.uid,
      cancelReason: data.reason ?? null,
      updatedAt: now,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.invitation.cancelled",
      targetPath: `${Collections.organizations}/${data.orgId}/invitations/${data.invitationId}`,
      targetId: data.invitationId,
      after: { reason: data.reason ?? null },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { invitationId: data.invitationId, status: "revoked" as const, duplicate: false };
  },
);
