import { z } from "zod";
import { planIdSchema } from "./billing";
import { idSchema, localeSchema, metadataSchema, opaqueIdSchema, slugSchema, timestampSchema } from "./common";

/* -------------------------------------------------------------------------- */
/* Roles and permissions                                                      */
/* -------------------------------------------------------------------------- */

export const ROLES = ["owner", "admin", "editor", "member", "viewer", "auditor"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const PERMISSIONS = [
  "workspace.read",
  "workspace.manage",
  "workspace.billing",
  "member.invite",
  "member.remove",
  "member.role.update",
  "project.create",
  "project.update",
  "project.delete",
  "intelligence.use",
  "intelligence.model.premium",
  "knowledge.read",
  "knowledge.write",
  "knowledge.delete",
  "agent.read",
  "agent.create",
  "agent.publish",
  "agent.execute",
  "workflow.read",
  "workflow.create",
  "workflow.publish",
  "workflow.execute",
  "audit.read",
  "export.data",
] as const;
export const permissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof permissionSchema>;

/**
 * Data-driven role → permission map. UI never hardcodes a permission check; it
 * asks the policy engine. Roles are additive and `auditor` is read-only by
 * design (it can read audit events but never mutate).
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  owner: PERMISSIONS,
  admin: [
    "workspace.read",
    "workspace.manage",
    "member.invite",
    "member.remove",
    "member.role.update",
    "project.create",
    "project.update",
    "project.delete",
    "intelligence.use",
    "intelligence.model.premium",
    "knowledge.read",
    "knowledge.write",
    "knowledge.delete",
    "agent.read",
    "agent.create",
    "agent.publish",
    "agent.execute",
    "workflow.read",
    "workflow.create",
    "workflow.publish",
    "workflow.execute",
    "audit.read",
    "export.data",
  ],
  editor: [
    "workspace.read",
    "project.create",
    "project.update",
    "intelligence.use",
    "knowledge.read",
    "knowledge.write",
    "agent.read",
    "agent.create",
    "agent.execute",
    "workflow.read",
    "workflow.create",
    "workflow.execute",
    "export.data",
  ],
  member: [
    "workspace.read",
    "intelligence.use",
    "knowledge.read",
    "knowledge.write",
    "agent.read",
    "agent.execute",
    "workflow.read",
    "workflow.execute",
    "export.data",
  ],
  viewer: ["workspace.read", "intelligence.use", "knowledge.read", "agent.read", "workflow.read"],
  auditor: ["workspace.read", "knowledge.read", "agent.read", "workflow.read", "audit.read"],
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

/* -------------------------------------------------------------------------- */
/* User                                                                       */
/* -------------------------------------------------------------------------- */

export const USER_STATUSES = ["active", "invited", "suspended", "deleted"] as const;
export const userStatusSchema = z.enum(USER_STATUSES);

export const userSchema = z.object({
  id: opaqueIdSchema,
  email: z.email().max(254),
  displayName: z.string().trim().min(1).max(120),
  avatarUrl: z.url().nullish(),
  locale: localeSchema.default("en"),
  timezone: z.string().min(1).max(64).default("UTC"),
  status: userStatusSchema.default("active"),
  mfaEnrolled: z.boolean().default(false),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  lastAuthenticatedAt: timestampSchema.nullish(),
});
export type User = z.infer<typeof userSchema>;

/* -------------------------------------------------------------------------- */
/* Organization                                                               */
/* -------------------------------------------------------------------------- */

export const DATA_REGIONS = ["us", "eu", "uk", "me", "af"] as const;
export const dataRegionSchema = z.enum(DATA_REGIONS);

export const organizationSettingsSchema = z.object({
  retentionDays: z.number().int().min(0).max(3650).default(90),
  requireMfa: z.boolean().default(false),
  allowLocalInference: z.boolean().default(true),
  allowCloudInference: z.boolean().default(true),
  auditRetentionDays: z.number().int().min(0).max(3650).default(365),
});
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;

export const organizationSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(2).max(80),
  slug: slugSchema,
  ownerId: opaqueIdSchema,
  planId: planIdSchema,
  dataRegion: dataRegionSchema.default("eu"),
  settings: organizationSettingsSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Organization = z.infer<typeof organizationSchema>;

/* -------------------------------------------------------------------------- */
/* Membership                                                                 */
/* -------------------------------------------------------------------------- */

export const MEMBERSHIP_STATUSES = ["active", "invited", "suspended", "removed"] as const;
export const membershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);

export const membershipSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  userId: opaqueIdSchema,
  role: roleSchema,
  status: membershipStatusSchema.default("invited"),
  invitedBy: opaqueIdSchema.nullish(),
  metadata: metadataSchema.default({}),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Membership = z.infer<typeof membershipSchema>;

/** Field limits shared by forms and server validation. */
export const ORGANIZATION_NAME_MAX = 80;
export const ORGANIZATION_NAME_MIN = 2;
