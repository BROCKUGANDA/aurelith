/**
 * Team management (org admin only). Teams group members for project access; they
 * never grant roles. Removing a member from a team therefore must not change any
 * membership or role — asserted by the integration suite.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, requireAnyRole } from "../lib/authz";
import { readString } from "../lib/values";

const MAX_TEAM_MEMBERS = 100;

const teamSchema = z
  .object({
    orgId: documentIdSchema(),
    teamId: documentIdSchema(),
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    projectIds: z.array(documentIdSchema()).max(100).optional(),
  })
  .strict();

const teamMembersSchema = z
  .object({
    orgId: documentIdSchema(),
    teamId: documentIdSchema(),
    memberUids: z.array(documentIdSchema()).min(1).max(MAX_TEAM_MEMBERS),
  })
  .strict();

const deleteTeamSchema = z
  .object({ orgId: documentIdSchema(), teamId: documentIdSchema() })
  .strict();

async function loadTeam(orgId: string, teamId: string): Promise<Record<string, unknown>> {
  const snap = await getDb()
    .collection(Collections.organizations)
    .doc(orgId)
    .collection("teams")
    .doc(teamId)
    .get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Team not found.", { reason: "team_missing" });
  }
  if (readString(snap.get("orgId")) !== orgId) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "team_org_mismatch" });
  }
  return snap.data() ?? {};
}

function readUids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export const updateTeam = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  teamSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await loadTeam(data.orgId, data.teamId);
    const db = getDb();
    const now = new Date(nowMs);

    if (data.projectIds !== undefined) {
      const projectSnaps = await db.getAll(
        ...data.projectIds.map((id) => db.collection(Collections.projects).doc(id)),
      );
      for (const snap of projectSnaps) {
        if (!snap.exists || readString(snap.get("orgId")) !== data.orgId) {
          throw new AurelithError("DOCUMENT_INVALID", "Project is not in this org.", {
            reason: "project_not_in_org",
          });
        }
      }
    }

    await db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("teams")
      .doc(data.teamId)
      .set(
        {
          ...(data.name === undefined ? {} : { name: data.name }),
          ...(data.description === undefined ? {} : { description: data.description }),
          ...(data.projectIds === undefined ? {} : { projectIds: data.projectIds }),
          updatedAt: now,
          updatedBy: caller.uid,
        },
        { merge: true },
      );

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "team.updated",
      targetPath: `organizations/${data.orgId}/teams/${data.teamId}`,
      targetId: data.teamId,
      after: {
        ...(data.name === undefined ? {} : { name: data.name }),
        projectIds: data.projectIds?.length ?? null,
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { orgId: data.orgId, teamId: data.teamId };
  },
);

export const deleteTeam = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  deleteTeamSchema,
  async ({ caller, data, correlationId, ip }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await loadTeam(data.orgId, data.teamId);
    await getDb()
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("teams")
      .doc(data.teamId)
      .delete();
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "team.deleted",
      targetPath: `organizations/${data.orgId}/teams/${data.teamId}`,
      targetId: data.teamId,
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { orgId: data.orgId, teamId: data.teamId, deleted: true };
  },
);

export const addTeamMembers = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  teamMembersSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const team = await loadTeam(data.orgId, data.teamId);
    const db = getDb();
    const memberships = await db.getAll(
      ...data.memberUids.map((uid) => db.collection(Collections.memberships(data.orgId)).doc(uid)),
    );
    for (const snap of memberships) {
      if (!snap.exists || readString(snap.get("status")) !== "active") {
        throw new AurelithError("DOCUMENT_INVALID", "All team members must be active members.", {
          reason: "team_member_invalid",
        });
      }
    }
    const merged = [...new Set([...readUids(team["memberUids"]), ...data.memberUids])];
    if (merged.length > MAX_TEAM_MEMBERS) {
      // Explicit refusal: never truncate silently.
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Team member cap exceeded.", {
        reason: "team_member_cap",
        diagnostics: { limit: MAX_TEAM_MEMBERS, requested: merged.length },
      });
    }
    await db
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("teams")
      .doc(data.teamId)
      .set({ memberUids: merged, updatedAt: new Date(nowMs), updatedBy: caller.uid }, { merge: true });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "team.members_added",
      targetPath: `organizations/${data.orgId}/teams/${data.teamId}`,
      targetId: data.teamId,
      after: { added: data.memberUids.length, total: merged.length },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { orgId: data.orgId, teamId: data.teamId, memberCount: merged.length };
  },
);

export const removeTeamMembers = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  teamMembersSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const team = await loadTeam(data.orgId, data.teamId);
    const remove = new Set(data.memberUids);
    const remaining = readUids(team["memberUids"]).filter((uid) => !remove.has(uid));
    // Only the team document changes: memberships, roles and entitlements are
    // untouched, so role-granted access survives (asserted by tests).
    await getDb()
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("teams")
      .doc(data.teamId)
      .set({ memberUids: remaining, updatedAt: new Date(nowMs), updatedBy: caller.uid }, { merge: true });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "team.members_removed",
      targetPath: `organizations/${data.orgId}/teams/${data.teamId}`,
      targetId: data.teamId,
      after: { removed: data.memberUids.length, total: remaining.length },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { orgId: data.orgId, teamId: data.teamId, memberCount: remaining.length };
  },
);
