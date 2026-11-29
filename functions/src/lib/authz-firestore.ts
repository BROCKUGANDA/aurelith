/**
 * Firestore-backed adapter for the pure `AuthzDataSource` port.
 *
 * All trust decisions stay in `authz.ts`; this file only reads documents and
 * narrows them. Malformed documents fail closed (treated as absent), because a
 * half-written membership must never authorize anything.
 */

import { Collections, getDb } from "./firebase";
import {
  readBoolean,
  readMillis,
  readNumber,
  readString,
} from "./values";
import {
  isMembershipStatus,
  type AuthzDataSource,
  type EntitlementRecord,
  type MembershipRecord,
  type RoleRecord,
  type UserRecord,
} from "./authz";

/** Firestore document data: every field is untrusted until narrowed. */
type LooseDoc = Record<string, unknown>;

function toUserRecord(uid: string, data: LooseDoc): UserRecord {
  const record: {
    uid: string;
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
    disabled?: boolean;
    status?: string;
  } = { uid };

  const email = readString(data["email"]);
  if (email !== undefined) record.email = email;
  const emailVerified = readBoolean(data["emailVerified"]);
  if (emailVerified !== undefined) record.emailVerified = emailVerified;
  const displayName = readString(data["displayName"]);
  if (displayName !== undefined) record.displayName = displayName;
  const disabled = readBoolean(data["disabled"]);
  if (disabled !== undefined) record.disabled = disabled;
  const status = readString(data["status"]);
  if (status !== undefined) record.status = status;
  return record;
}

function toMembershipRecord(orgId: string, uid: string, data: LooseDoc): MembershipRecord | null {
  const rawRoleIds = data["roleIds"];
  const status = readString(data["status"]);
  if (!Array.isArray(rawRoleIds) || status === undefined || !isMembershipStatus(status)) {
    // A scalar legacy `roleId` (or a malformed array) fails closed: it grants
    // nothing until migrated to the multi-role shape.
    return null;
  }
  const roleIds = rawRoleIds.filter((entry): entry is string => typeof entry === "string");
  const updatedAtMs = readMillis(data["updatedAt"]);
  const invitedBy = readString(data["invitedBy"]);
  return {
    orgId,
    uid,
    roleIds,
    status,
    ...(invitedBy === undefined ? {} : { invitedBy }),
    ...(updatedAtMs === undefined ? {} : { updatedAtMs }),
  };
}

/** Custom role documents only (system roles are code, never documents). */
function toRoleRecord(roleId: string, data: LooseDoc): RoleRecord | null {
  const key = readString(data["key"]) ?? roleId;
  const name = readString(data["name"]);
  if (name === undefined) return null;
  const permissionKeys = Array.isArray(data["permissionKeys"])
    ? data["permissionKeys"].filter((entry): entry is string => typeof entry === "string")
    : [];
  return { id: roleId, key, name, permissionKeys, system: false };
}

function toEntitlementRecord(id: string, data: LooseDoc): EntitlementRecord | null {
  const key = readString(data["key"]);
  const scope = readString(data["scope"]);
  const status = readString(data["status"]);
  if (key === undefined || status === undefined) return null;
  if (status !== "active" && status !== "revoked" && status !== "expired") return null;

  const expiresAtMs =
    readMillis(data["expiresAt"]) ?? readNumber(data["expiresAtMs"]);
  const quotaRemaining = readNumber(data["quotaRemaining"]);
  const orgId = readString(data["orgId"]);
  const uid = readString(data["uid"]);
  const source = readString(data["source"]);
  const planId = readString(data["planId"]);

  return {
    id,
    key,
    scope: scope === "user" ? "user" : "org",
    status,
    ...(orgId === undefined ? {} : { orgId }),
    ...(uid === undefined ? {} : { uid }),
    ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
    ...(quotaRemaining === undefined ? {} : { quotaRemaining }),
    ...(source === undefined ? {} : { source }),
    ...(planId === undefined ? {} : { planId }),
  };
}

export function createFirestoreAuthzSource(): AuthzDataSource {
  const db = getDb();

  return {
    async getUser(uid: string): Promise<UserRecord | null> {
      const snap = await db.collection(Collections.users).doc(uid).get();
      if (!snap.exists) return null;
      return toUserRecord(uid, snap.data() ?? {});
    },

    async listMemberships(uid: string): Promise<readonly MembershipRecord[]> {
      const snap = await db
        .collectionGroup("memberships")
        .where("uid", "==", uid)
        .get();
      const records: MembershipRecord[] = [];
      for (const doc of snap.docs) {
        const orgRef = doc.ref.parent.parent;
        if (orgRef === null) continue;
        const record = toMembershipRecord(orgRef.id, uid, doc.data());
        if (record !== null) records.push(record);
      }
      return records;
    },

    async getRole(orgId: string, roleKey: string): Promise<RoleRecord | null> {
      // Custom roles are addressed by their namespaced key; the document id is
      // derived from it so a rename cannot silently repoint privilege.
      const snap = await db.collection(Collections.roles(orgId)).doc(roleKey).get();
      if (!snap.exists) return null;
      return toRoleRecord(roleKey, snap.data() ?? {});
    },

    async getEntitlementsForOrg(orgId: string): Promise<readonly EntitlementRecord[]> {
      const snap = await db
        .collection(Collections.entitlements)
        .where("scope", "==", "org")
        .where("orgId", "==", orgId)
        .get();
      return snap.docs
        .map((doc) => toEntitlementRecord(doc.id, doc.data()))
        .filter((record): record is EntitlementRecord => record !== null);
    },

    async getEntitlementsForUser(uid: string): Promise<readonly EntitlementRecord[]> {
      const snap = await db
        .collection(Collections.entitlements)
        .where("scope", "==", "user")
        .where("uid", "==", uid)
        .get();
      return snap.docs
        .map((doc) => toEntitlementRecord(doc.id, doc.data()))
        .filter((record): record is EntitlementRecord => record !== null);
    },
  };
}

/** In-memory port for tests and for the emulator smoke path. */
export interface InMemoryAuthzSeed {
  readonly users?: Readonly<Record<string, UserRecord>>;
  readonly memberships?: readonly MembershipRecord[];
  readonly roles?: Readonly<Record<string, RoleRecord>>;
  readonly orgEntitlements?: Readonly<Record<string, readonly EntitlementRecord[]>>;
  readonly userEntitlements?: Readonly<Record<string, readonly EntitlementRecord[]>>;
}

export function createInMemoryAuthzSource(seed: InMemoryAuthzSeed): AuthzDataSource {
  return {
    async getUser(uid) {
      return seed.users?.[uid] ?? null;
    },
    async listMemberships(uid) {
      return (seed.memberships ?? []).filter((membership) => membership.uid === uid);
    },
    async getRole(_orgId, roleId) {
      return seed.roles?.[roleId] ?? null;
    },
    async getEntitlementsForOrg(orgId) {
      return seed.orgEntitlements?.[orgId] ?? [];
    },
    async getEntitlementsForUser(uid) {
      return seed.userEntitlements?.[uid] ?? [];
    },
  };
}
