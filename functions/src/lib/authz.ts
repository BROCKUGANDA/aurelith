/**
 * Authorization core (contract v1 §2, §3.3, ruling D-3).
 *
 * Identity of privilege: a membership holds `roleIds: string[]`. System roles are
 * code, not documents (`SYSTEM_ROLES`), so a privilege change is a reviewed
 * diff. Custom roles live at `organizations/{orgId}/roles/{roleId}` with
 * `permissionKeys` and always `system: false`.
 *
 * Effective permissions are the **union** over all of a member's roles. An empty
 * `roleIds` authorizes nothing, and an unknown role key contributes nothing —
 * fail closed in both directions.
 *
 * Everything here is pure: state arrives through `AuthzDataSource`.
 */

import { AurelithError } from "./errors";

/** The only system role keys (ruling D-3). */
export const SYSTEM_ROLE_KEYS = [
  "org.owner",
  "org.admin",
  "org.member",
  "org.billing",
  "project.editor",
  "project.viewer",
] as const;

export type SystemRoleKey = (typeof SYSTEM_ROLE_KEYS)[number];

/**
 * Permission keys granted by each system role. `*` is the owner's wildcard.
 * This map is the single source of truth for system privilege; tests assert the
 * union semantics against it.
 */
export const SYSTEM_ROLES: Readonly<
  Record<SystemRoleKey, { readonly name: string; readonly permissions: readonly string[] }>
> = {
  "org.owner": {
    name: "Owner",
    permissions: ["*"],
  },
  "org.admin": {
    name: "Admin",
    permissions: [
      "org.manage",
      "member.invite",
      "member.manage",
      "role.manage",
      "billing.manage",
      "project.manage",
      "project.read",
      "project.write",
      "knowledge.read",
      "knowledge.write",
      "knowledge.manage",
      "documents.write",
      "agents.manage",
      "agents.run",
      "integrations.connect",
      "usage.read",
      "audit.read",
      "policy.manage",
    ],
  },
  "org.member": {
    name: "Member",
    permissions: [
      "project.read",
      "project.write",
      "knowledge.read",
      "knowledge.write",
      "documents.write",
      "agents.run",
      "usage.read",
    ],
  },
  "org.billing": {
    name: "Billing",
    permissions: ["billing.manage", "usage.read"],
  },
  "project.editor": {
    name: "Project editor",
    permissions: ["project.read", "project.write", "knowledge.read", "knowledge.write", "documents.write"],
  },
  "project.viewer": {
    name: "Project viewer",
    permissions: ["project.read", "knowledge.read"],
  },
};

/** Contributor tier: may create content (viewers and billing-only are excluded). */
export const CONTRIBUTOR_ROLE_KEYS = [
  "org.owner",
  "org.admin",
  "org.member",
  "project.editor",
] as const;

/** Administration tier. */
export const ADMIN_ROLE_KEYS = ["org.owner", "org.admin"] as const;

/** Any active membership at all. */
export const ANY_MEMBER_ROLE_KEYS = SYSTEM_ROLE_KEYS;

export const MEMBERSHIP_STATUSES = ["invited", "active", "suspended", "removed"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export function isSystemRoleKey(value: string): value is SystemRoleKey {
  return (SYSTEM_ROLE_KEYS as readonly string[]).includes(value);
}

export function isMembershipStatus(value: string): value is MembershipStatus {
  return (MEMBERSHIP_STATUSES as readonly string[]).includes(value);
}

/** Custom role keys are namespaced and may never shadow a system key. */
export const CUSTOM_ROLE_PREFIX = "custom.";

export function isCustomRoleKey(value: string): boolean {
  return /^custom\.[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(value);
}

export interface RoleIdsValidation {
  readonly valid: boolean;
  readonly reason?: string;
  readonly unknownKeys: readonly string[];
}

/**
 * Shape validation for `memberships.roleIds` / `invitations.roleIds`:
 * non-empty, no duplicates, every key either a system key or a well-formed
 * custom key that exists (when a resolver is supplied).
 */
export function validateRoleIds(
  roleIds: readonly string[],
  customRoleExists?: (key: string) => boolean,
): RoleIdsValidation {
  if (roleIds.length === 0) {
    return { valid: false, reason: "empty_role_ids", unknownKeys: [] };
  }
  if (new Set(roleIds).size !== roleIds.length) {
    return { valid: false, reason: "duplicate_role_ids", unknownKeys: [] };
  }
  const unknown: string[] = [];
  for (const key of roleIds) {
    if (isSystemRoleKey(key)) continue;
    if (!isCustomRoleKey(key)) {
      unknown.push(key);
      continue;
    }
    if (customRoleExists !== undefined && !customRoleExists(key)) {
      unknown.push(key);
    }
  }
  if (unknown.length > 0) {
    return { valid: false, reason: "unknown_role_ids", unknownKeys: unknown };
  }
  return { valid: true, unknownKeys: [] };
}

export interface MembershipRecord {
  readonly orgId: string;
  readonly uid: string;
  readonly roleIds: readonly string[];
  readonly status: MembershipStatus;
  readonly invitedBy?: string;
  readonly updatedAtMs?: number;
}

export interface UserRecord {
  readonly uid: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly displayName?: string;
  readonly disabled?: boolean;
  readonly status?: string;
}

/** Custom role document (`organizations/{orgId}/roles/{roleId}`). */
export interface RoleRecord {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly permissionKeys: readonly string[];
  readonly system: false;
}

export interface EntitlementRecord {
  readonly id: string;
  readonly key: string;
  readonly scope: "org" | "user";
  readonly orgId?: string;
  readonly uid?: string;
  readonly status: "active" | "revoked" | "expired";
  readonly expiresAtMs?: number;
  readonly quotaRemaining?: number;
  readonly source?: string;
  readonly planId?: string;
}

/** Narrow port implemented by the Firestore adapter (and by test fixtures). */
export interface AuthzDataSource {
  getUser(uid: string): Promise<UserRecord | null>;
  listMemberships(uid: string): Promise<readonly MembershipRecord[]>;
  getRole(orgId: string, roleKey: string): Promise<RoleRecord | null>;
  getEntitlementsForOrg(orgId: string): Promise<readonly EntitlementRecord[]>;
  getEntitlementsForUser(uid: string): Promise<readonly EntitlementRecord[]>;
}

export interface CallerClaims {
  readonly uid: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly platformAdmin?: boolean;
  readonly mfa?: boolean;
  readonly authTime?: number;
}

export interface Caller {
  readonly uid: string;
  readonly email?: string;
  readonly emailVerified: boolean;
  readonly platformAdmin: boolean;
  readonly mfa: boolean;
  readonly authTime?: number;
  readonly memberships: ReadonlyMap<string, MembershipRecord>;
  /** Custom role docs by key, for every org the caller belongs to. */
  readonly roles: ReadonlyMap<string, RoleRecord>;
  /** Precomputed union of permission keys, per org. `*` means everything. */
  readonly permissions: ReadonlyMap<string, ReadonlySet<string>>;
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code: unknown = error.code;
  return code === 5 || code === "not-found";
}

/** Union of permission keys for a role set (pure, testable in isolation). */
export function permissionsForRoleIds(
  roleIds: readonly string[],
  customRoles: ReadonlyMap<string, RoleRecord>,
): Set<string> {
  const permissions = new Set<string>();
  for (const key of roleIds) {
    if (isSystemRoleKey(key)) {
      for (const permission of SYSTEM_ROLES[key].permissions) permissions.add(permission);
      continue;
    }
    const custom = customRoles.get(key);
    if (custom !== undefined) {
      for (const permission of custom.permissionKeys) permissions.add(permission);
    }
    // Unknown keys contribute nothing: an orphaned custom role grants no access.
  }
  return permissions;
}

export interface CallerResolutionOptions {
  /**
   * Account-recovery only (e.g. cancelling a pending deletion). Never set this
   * for callables that read or write tenant data: a deleting account must stay
   * locked out everywhere else.
   */
  readonly allowPendingDeletion?: boolean;
}

export async function resolveCaller(
  claims: CallerClaims | null | undefined,
  source: AuthzDataSource,
  options: CallerResolutionOptions = {},
): Promise<Caller> {
  if (claims === null || claims === undefined || claims.uid === "") {
    throw new AurelithError("AUTH_REQUIRED");
  }

  const [user, memberships] = await Promise.all([
    source.getUser(claims.uid).catch((error: unknown) => {
      // A user document may legitimately not exist yet (pre-bootstrap); any
      // other failure is a real backend problem and must not be swallowed.
      if (isNotFound(error)) return null;
      throw error;
    }),
    source.listMemberships(claims.uid),
  ]);

  // Any non-active profile state blocks use. Token revocation is best-effort, so
  // the profile status is the authoritative gate for suspended/disabled/deleting
  // accounts. `pendingDeletion` stays blocked unless the callable opts in as an
  // account-recovery surface (`allowPendingDeletion`).
  const blockedStatuses = new Set(["disabled", "suspended"]);
  const pendingDeletionBlocked =
    user?.status === "pendingDeletion" && options.allowPendingDeletion !== true;
  if (
    user?.disabled === true ||
    (user?.status !== undefined && blockedStatuses.has(user.status)) ||
    pendingDeletionBlocked
  ) {
    throw new AurelithError("AUTH_DENIED", undefined, {
      reason: user?.status === "pendingDeletion" ? "user_pending_deletion" : "user_disabled",
    });
  }

  const activeMemberships = new Map<string, MembershipRecord>();
  for (const membership of memberships) {
    if (membership.status === "active") activeMemberships.set(membership.orgId, membership);
  }

  // Load custom roles referenced by any active membership (system keys are code).
  const customKeys = new Set<string>();
  for (const membership of activeMemberships.values()) {
    for (const key of membership.roleIds) {
      if (!isSystemRoleKey(key) && isCustomRoleKey(key)) customKeys.add(key);
    }
  }
  const roles = new Map<string, RoleRecord>();
  const orgIds = [...activeMemberships.keys()];
  await Promise.all(
    orgIds.map(async (orgId) => {
      const keysHere = new Set(
        [...(activeMemberships.get(orgId)?.roleIds ?? [])].filter(
          (key) => !isSystemRoleKey(key) && isCustomRoleKey(key),
        ),
      );
      await Promise.all(
        [...keysHere].map(async (key) => {
          const role = await source.getRole(orgId, key);
          if (role !== null) roles.set(`${orgId}:${role.key}`, role);
        }),
      );
    }),
  );

  const permissions = new Map<string, ReadonlySet<string>>();
  for (const [orgId, membership] of activeMemberships) {
    const customForOrg = new Map<string, RoleRecord>();
    for (const role of roles.values()) {
      customForOrg.set(role.key, role);
    }
    permissions.set(orgId, permissionsForRoleIds(membership.roleIds, customForOrg));
  }

  return {
    uid: claims.uid,
    email: claims.email ?? user?.email,
    emailVerified: claims.emailVerified === true || user?.emailVerified === true,
     platformAdmin: claims.platformAdmin === true,
     mfa: claims.mfa === true,
    ...(claims.authTime === undefined ? {} : { authTime: claims.authTime }),
     memberships: activeMemberships,
    roles,
    permissions,
  };
}

/** Union membership in `orgId`. A missing/suspended membership fails closed. */
export function requireMember(caller: Caller, orgId: string): MembershipRecord {
  if (orgId.trim() === "") {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "missing_org_scope" });
  }
  const membership = caller.memberships.get(orgId);
  if (membership === undefined) {
    throw new AurelithError("AUTH_DENIED", undefined, {
      reason: "not_a_member",
      diagnostics: { orgId },
    });
  }
  return membership;
}

export function hasAnyRole(caller: Caller, orgId: string, roleKeys: readonly string[]): boolean {
  const membership = caller.memberships.get(orgId);
  if (membership === undefined) return false;
  if (roleKeys.length === 0) return false; // fail closed
  return membership.roleIds.some((key) => roleKeys.includes(key));
}

/** Requires at least one of `roleKeys`. Empty allowlist = programming error. */
export function requireAnyRole(
  caller: Caller,
  orgId: string,
  roleKeys: readonly string[],
): MembershipRecord {
  if (roleKeys.length === 0) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "empty_role_allowlist" });
  }
  const membership = requireMember(caller, orgId);
  if (!membership.roleIds.some((key) => roleKeys.includes(key))) {
    throw new AurelithError("AUTH_DENIED", undefined, {
      reason: "insufficient_role",
      diagnostics: { orgId, requiredRoles: roleKeys.join("|") },
    });
  }
  return membership;
}

export function isContributor(caller: Caller, orgId: string): boolean {
  return hasAnyRole(caller, orgId, CONTRIBUTOR_ROLE_KEYS);
}

export function isOrgAdmin(caller: Caller, orgId: string): boolean {
  return hasAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
}

export function permissionSetFor(caller: Caller, orgId: string): ReadonlySet<string> {
  return caller.permissions.get(orgId) ?? new Set<string>();
}

export function hasPermission(caller: Caller, orgId: string, permission: string): boolean {
  const permissions = permissionSetFor(caller, orgId);
  return permissions.has("*") || permissions.has(permission);
}

export function requirePermission(
  caller: Caller,
  orgId: string,
  permission: string,
): MembershipRecord {
  const membership = requireMember(caller, orgId);
  if (!hasPermission(caller, orgId, permission)) {
    throw new AurelithError("AUTH_DENIED", undefined, {
      reason: "missing_permission",
      diagnostics: { orgId, permission },
    });
  }
  return membership;
}

export function requirePlatformAdmin(caller: Caller): void {
  if (!caller.platformAdmin) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "platform_admin_required" });
  }
}

export function requireVerifiedEmail(caller: Caller): void {
  if (!caller.emailVerified) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "email_not_verified" });
  }
}

/**
 * App Check gate. `enforced` comes from validated config; when it is true a
 * missing app-check token is a hard failure (never "assume verified").
 */
export function assertAppCheck(
  app: { readonly appId?: string; readonly token?: unknown } | undefined,
  enforced: boolean,
): void {
  if (!enforced) return;
  if (app === undefined || app.token === undefined || app.token === "") {
    throw new AurelithError("APP_CHECK_FAILED", undefined, { reason: "missing_app_check_token" });
  }
}

/** Pure entitlement validity: status, expiry, and remaining quota. */
export function isEntitlementActive(record: EntitlementRecord, nowMs: number): boolean {
  if (record.status !== "active") return false;
  if (record.expiresAtMs !== undefined && record.expiresAtMs <= nowMs) return false;
  if (record.quotaRemaining !== undefined && record.quotaRemaining <= 0) return false;
  return true;
}

export interface EntitlementRequirement {
  readonly key: string;
  /** Units required this call; defaults to 1. */
  readonly units?: number;
}

export function findActiveEntitlement(
  records: readonly EntitlementRecord[],
  requirement: EntitlementRequirement,
  nowMs: number,
): EntitlementRecord | undefined {
  const units = requirement.units ?? 1;
  return records.find(
    (record) =>
      record.key === requirement.key &&
      isEntitlementActive(record, nowMs) &&
      (record.quotaRemaining === undefined || record.quotaRemaining >= units),
  );
}

/**
 * Org-scoped entitlement gate for flows that have *already* authorized `orgId`
 * (an active membership, a verified SSO state, or a public domain lookup that
 * only starts a login). It is not a substitute for membership checks; freezing
 * a downgraded org out of its stored data is explicitly not the intent — only
 * new capability use is gated.
 */
export async function requireOrgEntitlement(
  source: AuthzDataSource,
  orgId: string,
  key: string,
  nowMs: number = Date.now(),
): Promise<EntitlementRecord> {
  const records = await source.getEntitlementsForOrg(orgId);
  const found = findActiveEntitlement(records, { key }, nowMs);
  if (found === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: `missing_${key}`,
      diagnostics: { key, scope: "org" },
    });
  }
  return found;
}

/**
 * Resolves entitlements for either an org scope or a user scope.
 * Org scope requires an active membership — a browser-supplied org id alone is
 * never sufficient.
 */
export async function requireEntitlement(
  caller: Caller,
  source: AuthzDataSource,
  scope: { orgId?: string; uid?: string },
  requirement: EntitlementRequirement,
  nowMs: number = Date.now(),
): Promise<EntitlementRecord> {
  const effectiveOrgId = scope.orgId;
  const effectiveUid = scope.uid ?? caller.uid;

  if (effectiveOrgId !== undefined) {
    requireMember(caller, effectiveOrgId);
  } else if (effectiveUid !== caller.uid && !caller.platformAdmin) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "cross_user_entitlement_read" });
  }

  const records =
    effectiveOrgId !== undefined
      ? await source.getEntitlementsForOrg(effectiveOrgId)
      : await source.getEntitlementsForUser(effectiveUid);

  const found = findActiveEntitlement(records, requirement, nowMs);
  if (found === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_entitlement",
      diagnostics: { key: requirement.key, scope: effectiveOrgId !== undefined ? "org" : "user" },
    });
  }
  return found;
}

/** Stateless read used by `checkEntitlement` (returns a verdict, not a throw). */
export function evaluateEntitlement(
  records: readonly EntitlementRecord[],
  requirement: EntitlementRequirement,
  nowMs: number,
): { readonly allowed: boolean; readonly reason: string; readonly entitlement?: EntitlementRecord } {
  const units = requirement.units ?? 1;
  const matching = records.filter((record) => record.key === requirement.key);
  if (matching.length === 0) return { allowed: false, reason: "missing" };

  const active = matching.find((record) => isEntitlementActive(record, nowMs));
  if (active === undefined) {
    const revoked = matching.some((record) => record.status === "revoked");
    const expired = matching.some(
      (record) => record.expiresAtMs !== undefined && record.expiresAtMs <= nowMs,
    );
    return { allowed: false, reason: revoked ? "revoked" : expired ? "expired" : "inactive" };
  }

  if (active.quotaRemaining !== undefined && active.quotaRemaining < units) {
    return { allowed: false, reason: "quota_exhausted", entitlement: active };
  }
  return { allowed: true, reason: "granted", entitlement: active };
}
