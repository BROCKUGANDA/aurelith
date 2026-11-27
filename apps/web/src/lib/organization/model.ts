/**
 * Organization administration model.
 *
 * Mirrors `functions/src/lib/authz.ts` role definitions — the server map is the
 * single source of truth, and the UI only displays the union the server would
 * compute. No UI permission check is authoritative: every mutation is still
 * authorised by the callable and its error is rendered.
 */

export const ORG_ROLE_KEYS = [
  "org.owner",
  "org.admin",
  "org.member",
  "org.billing",
  "project.editor",
  "project.viewer",
] as const;

export type OrgRoleKey = (typeof ORG_ROLE_KEYS)[number];

export interface RoleDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
}

export const SYSTEM_ROLES: Readonly<Record<OrgRoleKey, RoleDefinition>> = {
  "org.owner": {
    key: "org.owner",
    name: "Owner",
    description: "Every permission, including ownership transfer. Exactly one active owner is required.",
    permissions: ["*"],
  },
  "org.admin": {
    key: "org.admin",
    name: "Admin",
    description: "Manages members, roles, billing, projects, knowledge, agents, integrations and audit.",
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
      "integrations.manage",
      "usage.read",
      "audit.read",
      "policy.manage",
    ],
  },
  "org.member": {
    key: "org.member",
    name: "Member",
    description: "Creates projects, knowledge and documents; runs agents.",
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
    key: "org.billing",
    name: "Billing",
    description: "Subscription and usage only. Cannot read or write workspace content.",
    permissions: ["billing.manage", "usage.read"],
  },
  "project.editor": {
    key: "project.editor",
    name: "Project editor",
    description: "Content across projects the person is assigned to.",
    permissions: [
      "project.read",
      "project.write",
      "knowledge.read",
      "knowledge.write",
      "documents.write",
    ],
  },
  "project.viewer": {
    key: "project.viewer",
    name: "Project viewer",
    description: "Read-only project and knowledge access.",
    permissions: ["project.read", "knowledge.read"],
  },
};

export const KNOWN_PERMISSIONS: readonly string[] = [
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
  "integrations.manage",
  "usage.read",
  "audit.read",
  "policy.manage",
];

export interface CustomRoleDefinition {
  readonly roleId: string;
  readonly name: string;
  readonly permissions: readonly string[];
}

export interface PermissionUnion {
  readonly permissions: readonly string[];
  readonly wildcard: boolean;
  readonly labels: readonly string[];
}

/** Union of every role a member holds, expanded to concrete permission keys. */
export function permissionUnion(
  roleIds: readonly string[],
  customRoles: readonly CustomRoleDefinition[] = [],
): PermissionUnion {
  const permissions = new Set<string>();
  let wildcard = false;
  for (const roleId of roleIds) {
    if (isOrgRoleKey(roleId)) {
      const role = SYSTEM_ROLES[roleId];
      if (role.permissions.includes("*")) wildcard = true;
      for (const permission of role.permissions) {
        if (permission !== "*") permissions.add(permission);
      }
      continue;
    }
    const custom = customRoles.find((role) => role.roleId === roleId);
    if (custom !== undefined) {
      for (const permission of custom.permissions) permissions.add(permission);
    }
  }
  return {
    permissions: [...permissions].sort(),
    wildcard,
    labels: roleIds.map(roleDisplayName),
  };
}

export function roleDisplayName(roleId: string): string {
  if (isOrgRoleKey(roleId)) return SYSTEM_ROLES[roleId].name;
  return roleId.startsWith("custom.") ? roleId.slice("custom.".length) : roleId;
}

export function isOrgRoleKey(value: string): value is OrgRoleKey {
  return (ORG_ROLE_KEYS as readonly string[]).includes(value);
}

export interface MemberLike {
  readonly uid: string | null;
  readonly roleIds: readonly string[];
  readonly status: string;
}

/**
 * Mirrors the server's last-owner guard: demoting or removing the only active
 * owner is refused with a typed error, never a silent no-op. Returning the
 * reason lets the UI explain *before* the call while the server stays the
 * authority.
 */
export function lastOwnerBlocker(
  members: readonly MemberLike[],
  targetUid: string,
  nextRoleIds: readonly string[] | "remove",
): string | null {
  const target = members.find((member) => member.uid === targetUid);
  if (target === undefined || !target.roleIds.includes("org.owner")) return null;
  const otherOwners = members.filter(
    (member) =>
      member.uid !== targetUid &&
      member.status === "active" &&
      member.roleIds.includes("org.owner"),
  );
  if (otherOwners.length > 0) return null;
  if (nextRoleIds === "remove") return "The only active owner cannot be removed.";
  if (!nextRoleIds.includes("org.owner")) {
    return "The only active owner must keep the owner role. Transfer ownership first.";
  }
  return null;
}

export interface ActionAvailability {
  readonly id: "change_roles" | "remove" | "transfer_ownership";
  readonly label: string;
  readonly enabled: boolean;
  readonly reason: string | null;
}

/** What the caller may attempt, and why a disabled control is disabled. */
export function memberActions(params: {
  readonly actorRoleIds: readonly string[];
  readonly actorUid: string;
  readonly member: MemberLike;
  readonly members: readonly MemberLike[];
}): readonly ActionAvailability[] {
  const isAdmin = params.actorRoleIds.some(
    (role) => role === "org.owner" || role === "org.admin",
  );
  const targetUid = params.member.uid;
  const lastOwner = targetUid === null ? null : lastOwnerBlocker(params.members, targetUid, "remove");
  const notAdminReason = isAdmin ? null : "Only owners and admins can manage members.";
  const selfReason = targetUid === params.actorUid ? "You cannot change your own membership." : null;
  const base = notAdminReason ?? selfReason ?? lastOwner;
  return [
    {
      id: "change_roles",
      label: "Change roles",
      enabled: base === null,
      reason: base,
    },
    {
      id: "remove",
      label: "Remove",
      enabled: base === null,
      reason: base,
    },
    {
      id: "transfer_ownership",
      label: "Transfer ownership",
      enabled:
        notAdminReason === null &&
        targetUid !== null &&
        targetUid !== params.actorUid &&
        params.member.status === "active" &&
        !params.member.roleIds.includes("org.owner"),
      reason:
        notAdminReason ??
        (targetUid === params.actorUid
          ? "Ownership transfers to another active member."
          : params.member.status !== "active"
            ? "Only an active member can receive ownership."
            : params.member.roleIds.includes("org.owner")
              ? "This member already holds the owner role."
              : null),
    },
  ];
}

export interface SeatState {
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly atLimit: boolean;
  readonly label: string;
}

export function seatState(memberCount: number, seatLimit: number): SeatState {
  const used = Math.max(0, memberCount);
  const limit = Math.max(0, seatLimit);
  const remaining = Math.max(0, limit - used);
  return {
    used,
    limit,
    remaining,
    atLimit: used >= limit,
    label: `${used} of ${limit} seats used`,
  };
}

export const DEFAULT_RETENTION_DAYS = 90;

/** The exact purge contract, shared by the slider copy and its tests. */
export function retentionEffect(retentionDays: number): string {
  const days = Math.round(retentionDays);
  return `Documents, agent runs and conversation records older than ${days} days become eligible for the purge job, which permanently deletes them in batches after the workspace retention window. The policy is stored on the organization document and read by privacy/purge.ts; lowering it makes older data eligible immediately.`;
}
