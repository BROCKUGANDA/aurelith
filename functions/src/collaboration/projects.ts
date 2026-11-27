/**
 * Project management.
 *
 * A project carries `ownerUid` and `memberUids` (cap 200, explicit refusal). All
 * mutations are org-membership scoped and audited; `orgId` is immutable.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import {
  ADMIN_ROLE_KEYS,
  CONTRIBUTOR_ROLE_KEYS,
  requireAnyRole,
  requireMember,
} from "../lib/authz";
import { readString } from "../lib/values";

async function requireProjectManager(caller: Parameters<typeof requireMember>[0], project: Record<string, unknown>, orgId: string): Promise<ReturnType<typeof requireMember>> {
  const actor = requireMember(caller, orgId);
  if (project["ownerUid"] !== caller.uid && !caller.platformAdmin) {
    requireAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
  }
  return actor;
}

export const MAX_PROJECT_MEMBERS = 200;

const createSchema = z
  .object({
    orgId: documentIdSchema(),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).optional(),
  })
  .strict();

const updateSchema = z
  .object({
    projectId: documentIdSchema(),
    /** Optional for legacy callers; the loaded version is checked transactionally. */
    expectedVersion: z.number().int().nonnegative().optional(),
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .strict();

const projectIdSchema = z.object({ projectId: documentIdSchema() }).strict();

const membersSchema = z
  .object({
    projectId: documentIdSchema(),
    memberUids: z.array(documentIdSchema()).min(1).max(MAX_PROJECT_MEMBERS),
  })
  .strict();

const transferSchema = z
  .object({ projectId: documentIdSchema(), newOwnerUid: documentIdSchema() })
  .strict();

async function loadProject(projectId: string): Promise<Record<string, unknown>> {
  const snap = await getDb().collection(Collections.projects).doc(projectId).get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Project not found.", { reason: "project_missing" });
  }
  return snap.data() ?? {};
}

function readUids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function projectVersion(project: Record<string, unknown>): number {
  const raw = project["version"];
  // Projects created before optimistic versioning start at version zero.
  if (raw === undefined) return 0;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
    throw new AurelithError("SYNC_CONFLICT", "Project version is invalid; reload it.", {
      reason: "project_version_invalid",
    });
  }
  return raw;
}

function checkProjectVersion(project: Record<string, unknown>, expected: number): void {
  const current = projectVersion(project);
  if (current !== expected) {
    throw new AurelithError("SYNC_CONFLICT", "Project changed; reload it.", {
      reason: "project_version_conflict",
      diagnostics: { expected, current },
    });
  }
}

export const createProject = defineCallable(
  { timeoutSeconds: 30 },
  createSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
    const db = getDb();
    const ref = db.collection(Collections.projects).doc();
    const now = new Date(nowMs);
    await ref.create({
      projectId: ref.id,
      orgId: data.orgId,
      name: data.name,
      description: data.description ?? null,
      status: "active",
      version: 1,
      ownerUid: caller.uid,
      memberUids: [caller.uid],
      createdBy: caller.uid,
      createdAt: now,
      updatedAt: now,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "project.created",
      targetPath: `${Collections.projects}/${ref.id}`,
      targetId: ref.id,
      after: { name: data.name },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: ref.id, version: 1 };
  },
);

export const updateProject = defineCallable(
  { timeoutSeconds: 30 },
  updateSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const project = await loadProject(data.projectId);
    const orgId = readString(project["orgId"]);
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    }
    const actor = await requireProjectManager(caller, project, orgId);
    const expectedVersion = data.expectedVersion ?? projectVersion(project);
    const db = getDb();
    const ref = db.collection(Collections.projects).doc(data.projectId);
    const version = await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (!current.exists || current.get("orgId") !== orgId) {
        throw new AurelithError("SYNC_CONFLICT", "Project changed; reload it.", { reason: "project_changed" });
      }
      const currentProject = current.data() ?? {};
      // Re-check manager authorization in case ownership changed after the load.
      await requireProjectManager(caller, currentProject, orgId);
      checkProjectVersion(currentProject, expectedVersion);
      tx.update(ref, {
        ...(data.name === undefined ? {} : { name: data.name }),
        ...(data.description === undefined ? {} : { description: data.description }),
        version: expectedVersion + 1,
        updatedAt: new Date(nowMs),
        updatedBy: caller.uid,
      });
      return expectedVersion + 1;
    });
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "project.updated",
      targetPath: `${Collections.projects}/${data.projectId}`,
      targetId: data.projectId,
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: data.projectId, version };
  },
);

export const archiveProject = defineCallable(
  { timeoutSeconds: 30 },
  projectIdSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const project = await loadProject(data.projectId);
    const orgId = readString(project["orgId"]);
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    }
    const isOwner = project["ownerUid"] === caller.uid;
    if (!isOwner && !caller.platformAdmin) {
      requireAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
    }
    await getDb()
      .collection(Collections.projects)
      .doc(data.projectId)
      .set({ status: "archived", archivedAt: new Date(nowMs), updatedAt: new Date(nowMs) }, { merge: true });
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user" },
      action: "project.archived",
      targetPath: `${Collections.projects}/${data.projectId}`,
      targetId: data.projectId,
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: data.projectId, status: "archived" as const };
  },
);

export const addProjectMembers = defineCallable(
  { timeoutSeconds: 30 },
  membersSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const project = await loadProject(data.projectId);
    const orgId = readString(project["orgId"]);
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    }
    const actor = requireMember(caller, orgId);
    await requireProjectManager(caller, project, orgId);
    const db = getDb();
    const membershipSnaps = await db.getAll(
      ...data.memberUids.map((uid) => db.collection(Collections.memberships(orgId)).doc(uid)),
    );
    for (const snap of membershipSnaps) {
      if (!snap.exists || readString(snap.get("status")) !== "active") {
        throw new AurelithError("DOCUMENT_INVALID", "Project members must be active org members.", { reason: "project_member_invalid" });
      }
    }
    let memberCount = 0;
    await db.runTransaction(async (tx) => {
      const current = await tx.get(db.collection(Collections.projects).doc(data.projectId));
      if (!current.exists || current.get("orgId") !== orgId) {
        throw new AurelithError("SYNC_CONFLICT", "Project changed; reload it.", { reason: "project_changed" });
      }
      const merged = [...new Set([...readUids(current.get("memberUids")), ...data.memberUids])];
      if (merged.length > MAX_PROJECT_MEMBERS) {
        throw new AurelithError("DOCUMENT_TOO_LARGE", "Project member cap exceeded.", { reason: "project_member_cap" });
      }
      tx.update(current.ref, { memberUids: merged, updatedAt: new Date(nowMs) });
      memberCount = merged.length;
    });
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "project.members_added",
      targetPath: `${Collections.projects}/${data.projectId}`,
      targetId: data.projectId,
      after: { added: data.memberUids.length, total: memberCount },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: data.projectId, memberCount };
  },
);

export const removeProjectMembers = defineCallable(
  { timeoutSeconds: 30 },
  membersSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const project = await loadProject(data.projectId);
    const orgId = readString(project["orgId"]);
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    }
    const actor = requireMember(caller, orgId);
    await requireProjectManager(caller, project, orgId);
    const remove = new Set(data.memberUids);
    // An owner may remove anyone else, but not themselves without transferring.
    if (project["ownerUid"] === caller.uid && remove.has(caller.uid)) {
      throw new AurelithError("WORKFLOW_INVALID", "Transfer ownership before leaving.", {
        reason: "owner_cannot_be_removed",
      });
    }
    const db = getDb();
    let memberCount = 0;
    await db.runTransaction(async (tx) => {
      const current = await tx.get(db.collection(Collections.projects).doc(data.projectId));
      if (!current.exists || current.get("orgId") !== orgId) {
        throw new AurelithError("SYNC_CONFLICT", "Project changed; reload it.", { reason: "project_changed" });
      }
      const remaining = readUids(current.get("memberUids")).filter((uid) => !remove.has(uid));
      tx.update(current.ref, { memberUids: remaining, updatedAt: new Date(nowMs) });
      memberCount = remaining.length;
    });
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "project.members_removed",
      targetPath: `${Collections.projects}/${data.projectId}`,
      targetId: data.projectId,
      after: { removed: data.memberUids.length, total: memberCount },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: data.projectId, memberCount };
  },
);

export const transferProjectOwnership = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  transferSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const project = await loadProject(data.projectId);
    const orgId = readString(project["orgId"]);
    if (orgId === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    }
    const isOwner = project["ownerUid"] === caller.uid;
    if (!isOwner && !caller.platformAdmin) requireAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
    const target = await getDb()
      .collection(Collections.memberships(orgId))
      .doc(data.newOwnerUid)
      .get();
    if (!target.exists || readString(target.get("status")) !== "active") {
      throw new AurelithError("DOCUMENT_INVALID", "New owner must be an active member.", {
        reason: "target_not_active",
      });
    }
    await getDb()
      .collection(Collections.projects)
      .doc(data.projectId)
      .set(
        {
          ownerUid: data.newOwnerUid,
          memberUids: [...new Set([...readUids(project["memberUids"]), data.newOwnerUid])],
          updatedAt: new Date(nowMs),
        },
        { merge: true },
      );
    await appendAuditEvent({
      orgId,
      actor: { uid: caller.uid, type: "user" },
      action: "project.ownership_transferred",
      targetPath: `${Collections.projects}/${data.projectId}`,
      targetId: data.projectId,
      before: { ownerUid: project["ownerUid"] ?? null },
      after: { ownerUid: data.newOwnerUid },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { projectId: data.projectId, ownerUid: data.newOwnerUid };
  },
);
