/**
 * `org.members.list` — paginated member directory for an organization.
 *
 * Approval-gated on purpose: it exposes staff identities and pending-invite
 * addresses. The permission check (`organization.members` + owner/admin) is not
 * enough to run it unattended, so a human must approve each step.
 */

import { z } from "zod";
import { AurelithError } from "../../lib/errors";
import { documentIdSchema } from "../../lib/validation";
import { queryOrgMembers } from "../../lib/members";
import type { ToolDefinition, ToolExecutor } from "../tool-registry";

const inputSchema = z
  .object({
    orgId: documentIdSchema(),
    status: z.enum(["active", "invited", "suspended", "removed"]).optional(),
    pageSize: z.number().int().min(1).max(100).default(25),
    cursor: documentIdSchema().optional(),
  })
  .strict();

const memberRowSchema = z
  .object({
    memberId: z.string(),
    uid: z.string().nullable(),
    email: z.string().nullable(),
    roleIds: z.array(z.string()),
    status: z.string(),
    invitationExpiresAtMs: z.number().nullable(),
  })
  .strict();

const outputSchema = z
  .object({
    orgId: z.string(),
    members: z.array(memberRowSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const orgMembersListTool: ToolDefinition = {
  toolId: "org.members.list",
  name: "List organization members",
  description:
    "Lists organization members and pending invitations. Requires the organization.members entitlement and an owner/admin role; human approval is mandatory.",
  inputSchema,
  outputSchema,
  requiredPermissions: {
    entitlements: ["organization.members"],
    // Set semantics: holding either admin role is sufficient.
    roles: ["org.owner", "org.admin"],
  },
  executionEnvironment: "server",
  timeoutMs: 10_000,
  retryPolicy: { maxAttempts: 1, backoffMs: 0 },
  idempotencyPolicy: "none",
  requiresApproval: true,
  auditPolicy: { auditInput: true, auditOutput: false },
};

export const executeOrgMembersList: ToolExecutor = {
  async execute(rawInput, context) {
    const input = inputSchema.parse(rawInput);
    // Defence in depth: the authorized scope and the payload must agree.
    if (input.orgId !== context.orgId) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, {
        reason: "org_scope_mismatch",
      });
    }
    const page = await queryOrgMembers({
      orgId: input.orgId,
      pageSize: input.pageSize,
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      // Admins already hold the entitlement this tool requires.
      includeInviteEmails: true,
    });
    return {
      orgId: page.orgId,
      members: page.members.map((member) => ({ ...member })),
      nextCursor: page.nextCursor,
    };
  },
};

export const orgMembersListSchemas = { inputSchema, outputSchema };

/** Re-exported for tests that assert the approval gate is real. */
export const ORG_MEMBERS_TOOL_ID = orgMembersListTool.toolId;
