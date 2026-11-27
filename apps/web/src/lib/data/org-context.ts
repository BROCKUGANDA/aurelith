import { AurelithError } from "@/lib/domain/errors";
import type { OrganizationMembership } from "@/stores/auth-store";

/** Roles that may delete/destroy org-scoped resources (firestore.rules `isOrgAdmin`). */
export const ADMIN_ROLE_KEYS = ["org.owner", "org.admin"] as const;
/** Roles that may create and update knowledge/agents (rules `isContributor`). */
export const CONTRIBUTOR_ROLE_KEYS = [
  "org.owner",
  "org.admin",
  "org.member",
  "project.editor",
] as const;

export interface OrgContext {
  readonly orgId: string;
  readonly orgName: string;
  readonly actorUid: string;
  readonly roleIds: readonly string[];
  readonly isAdmin: boolean;
  readonly isContributor: boolean;
}

/**
 * Resolves the tenant from the authenticated memberships — never from a route
 * param. A requested id that the caller does not actively belong to fails closed
 * with AUTH_DENIED before any query is issued.
 */
export function resolveOrgContext(
  memberships: readonly OrganizationMembership[],
  actorUid: string,
  requestedOrgId?: string | null,
): OrgContext {
  const active = memberships.filter((membership) => membership.status === "active");

  if (active.length === 0) {
    throw new AurelithError("AUTH_DENIED", {
      context: { reason: "no_active_membership", operation: "org.resolve" },
    });
  }

  const selected =
    requestedOrgId === undefined || requestedOrgId === null || requestedOrgId.length === 0
      ? (active.find((membership) => membership.roleIds.length > 0) ?? active[0])
      : active.find((membership) => membership.orgId === requestedOrgId);

  if (selected === undefined) {
    throw new AurelithError("AUTH_DENIED", {
      context: {
        reason: "org_not_a_membership",
        requestedOrgId: requestedOrgId ?? null,
        operation: "org.resolve",
      },
    });
  }

  return {
    orgId: selected.orgId,
    orgName: selected.name,
    actorUid,
    roleIds: selected.roleIds,
    isAdmin: selected.roleIds.some((role) => (ADMIN_ROLE_KEYS as readonly string[]).includes(role)),
    isContributor: selected.roleIds.some((role) =>
      (CONTRIBUTOR_ROLE_KEYS as readonly string[]).includes(role),
    ),
  };
}

export function requireContributor(context: OrgContext, operation: string): void {
  if (!context.isContributor) {
    throw new AurelithError("AUTH_DENIED", {
      context: { reason: "requires_contributor", operation, roleIds: context.roleIds.join(",") },
    });
  }
}

export function requireAdmin(context: OrgContext, operation: string): void {
  if (!context.isAdmin) {
    throw new AurelithError("AUTH_DENIED", {
      context: { reason: "requires_org_admin", operation, roleIds: context.roleIds.join(",") },
    });
  }
}
