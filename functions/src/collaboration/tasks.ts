import { z } from "zod";
import { createHash } from "node:crypto";
import { getAdminStorage, getDb, defaultBucketName } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { CONTRIBUTOR_ROLE_KEYS, requireAnyRole } from "../lib/authz";
import { readString } from "../lib/values";
import { assertTaskTransition, isTaskStatus } from "./task-state";

const id = documentIdSchema();
const version = z.number().int().nonnegative();
const taskRef = (taskId: string) => getDb().collection("tasks").doc(taskId);
const priority = z.enum(["low", "normal", "high", "urgent"]);

async function loadTask(taskId: string) {
  const snap = await taskRef(taskId).get();
  if (!snap.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
  return snap;
}

function orgOf(snap: { get(field: string): unknown }): string {
  const orgId = readString(snap.get("orgId"));
  if (orgId === undefined) throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "task_malformed" });
  return orgId;
}

function checkVersion(snap: { get(field: string): unknown }, expected: number): void {
  const current = snap.get("version");
  if (current !== expected) {
    throw new AurelithError("SYNC_CONFLICT", "Task changed. Reload before retrying.", {
      reason: "task_version_conflict", diagnostics: { expected, current: typeof current === "number" ? String(current) : "missing" },
    });
  }
}

async function validateProject(orgId: string, projectId: string | null): Promise<void> {
  if (projectId === null) return;
  const snap = await getDb().collection("projects").doc(projectId).get();
  if (!snap.exists || snap.get("orgId") !== orgId || snap.get("status") === "archived") {
    throw new AurelithError("DOCUMENT_INVALID", "Project is not available in this organization.", { reason: "project_invalid" });
  }
}

async function validateAssignee(orgId: string, uid: string | null): Promise<void> {
  if (uid === null) return;
  const snap = await getDb().collection("organizations").doc(orgId).collection("memberships").doc(uid).get();
  if (!snap.exists || snap.get("status") !== "active") {
    throw new AurelithError("DOCUMENT_INVALID", "Assignee must be an active organization member.", { reason: "assignee_invalid" });
  }
}

export const createTask = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({
  orgId: id, title: z.string().trim().min(1).max(300), description: z.string().max(4000).default(""),
  priority: priority.default("normal"), assigneeUid: id.nullable().default(null), projectId: id.nullable().default(null),
  dueAt: z.string().datetime().nullable().default(null),
}).strict(), async ({ caller, data }) => {
  requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
  await validateProject(data.orgId, data.projectId);
  await validateAssignee(data.orgId, data.assigneeUid);
  const ref = taskRef(`tsk_${crypto.randomUUID()}`);
  const now = new Date();
  await ref.create({ ...data, id: ref.id, status: "todo", version: 1, createdBy: caller.uid, createdAt: now, updatedAt: now, updatedBy: caller.uid, milestoneIds: [], dependencyIds: [] });
  return { taskId: ref.id, version: 1 };
});

export const updateTask = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({
  taskId: id, expectedVersion: version,
  patch: z.object({ title: z.string().trim().min(1).max(300).optional(), description: z.string().max(4000).optional(), priority: priority.optional(), assigneeUid: id.nullable().optional(), projectId: id.nullable().optional(), dueAt: z.string().datetime().nullable().optional() }).strict().refine((p) => Object.keys(p).length > 0),
}).strict(), async ({ caller, data, nowMs }) => {
  const snap = await loadTask(data.taskId);
  const orgId = orgOf(snap);
  requireAnyRole(caller, orgId, CONTRIBUTOR_ROLE_KEYS);
  checkVersion(snap, data.expectedVersion);
  if (data.patch.projectId !== undefined) await validateProject(orgId, data.patch.projectId);
  if (data.patch.assigneeUid !== undefined) await validateAssignee(orgId, data.patch.assigneeUid);
  await getDb().runTransaction(async (tx) => {
    const current = await tx.get(snap.ref);
    if (!current.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
    checkVersion(current, data.expectedVersion);
    tx.update(current.ref, { ...data.patch, version: data.expectedVersion + 1, updatedAt: new Date(nowMs), updatedBy: caller.uid });
  });
  return { taskId: data.taskId, version: data.expectedVersion + 1 };
});

export const transitionTask = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ taskId: id, to: z.enum(["todo", "doing", "blocked", "done", "cancelled"]), expectedVersion: version }).strict(), async ({ caller, data, nowMs }) => {
  const result = await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(taskRef(data.taskId));
    if (!snap.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
    const orgId = orgOf(snap);
    const actor = requireAnyRole(caller, orgId, CONTRIBUTOR_ROLE_KEYS);
    checkVersion(snap, data.expectedVersion);
    const from = snap.get("status");
    if (!isTaskStatus(from) || !isTaskStatus(data.to)) throw new AurelithError("DOCUMENT_INVALID", "Invalid task status.", { reason: "task_status_invalid" });
    const dependencies = (snap.get("dependencyIds") as unknown[] ?? []).filter((v): v is string => typeof v === "string");
    const depSnaps = await Promise.all(dependencies.map((dep) => tx.get(taskRef(dep))));
    const dependenciesDone = depSnaps.every((dep) => dep.exists && dep.get("orgId") === orgId && dep.get("status") === "done");
    assertTaskTransition(from, data.to, { dependenciesDone });
    const terminal = data.to === "done" || data.to === "cancelled";
    tx.update(snap.ref, { status: data.to, version: data.expectedVersion + 1, updatedAt: new Date(nowMs), updatedBy: caller.uid, ...(data.to === "done" ? { completedAt: new Date(nowMs) } : {}), ...(terminal ? { closedBy: caller.uid } : {}) });
    return { actor, from, to: data.to };
  });
  void result.actor;
  return { taskId: data.taskId, version: data.expectedVersion + 1, status: data.to };
});

export const addTaskDependency = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ taskId: id, dependsOnTaskId: id, expectedVersion: version }).strict(), async ({ caller, data, nowMs }) => {
  if (data.taskId === data.dependsOnTaskId) throw new AurelithError("DOCUMENT_INVALID", "A task cannot depend on itself.", { reason: "dependency_self" });
  const result = await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(taskRef(data.taskId));
    const dep = await tx.get(taskRef(data.dependsOnTaskId));
    if (!snap.exists || !dep.exists) throw new AurelithError("DOCUMENT_INVALID", "Dependency task not found.", { reason: "dependency_missing" });
    const orgId = orgOf(snap);
    requireAnyRole(caller, orgId, CONTRIBUTOR_ROLE_KEYS);
    if (orgOf(dep) !== orgId) throw new AurelithError("AUTH_DENIED", "Dependency belongs to another organization.", { reason: "dependency_cross_org" });
    checkVersion(snap, data.expectedVersion);
    const seen = new Set<string>([data.taskId]);
    const queue = [data.dependsOnTaskId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === data.taskId) throw new AurelithError("WORKFLOW_INVALID", "Dependency would create a cycle.", { reason: "dependency_cycle" });
      if (seen.has(current)) continue;
      seen.add(current);
      const currentSnap = await tx.get(taskRef(current));
      if (!currentSnap.exists || orgOf(currentSnap) !== orgId) throw new AurelithError("DOCUMENT_INVALID", "Invalid dependency graph.", { reason: "dependency_invalid" });
      const next = currentSnap.get("dependencyIds");
      if (Array.isArray(next)) queue.push(...next.filter((v): v is string => typeof v === "string"));
    }
    const old = snap.get("dependencyIds");
    const dependencyIds = [...new Set([...(Array.isArray(old) ? old.filter((v): v is string => typeof v === "string") : []), data.dependsOnTaskId])];
    tx.update(snap.ref, { dependencyIds, version: data.expectedVersion + 1, updatedAt: new Date(nowMs), updatedBy: caller.uid });
    return dependencyIds;
  });
  return { taskId: data.taskId, dependencyIds: result, version: data.expectedVersion + 1 };
});

export const addTaskComment = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ taskId: id, body: z.string().trim().min(1).max(4000), expectedVersion: version }).strict(), async ({ caller, data, nowMs }) => {
  const result = await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(taskRef(data.taskId));
    if (!snap.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
    requireAnyRole(caller, orgOf(snap), CONTRIBUTOR_ROLE_KEYS);
    checkVersion(snap, data.expectedVersion);
    const ref = snap.ref.collection("comments").doc();
    tx.create(ref, { commentId: ref.id, taskId: data.taskId, orgId: orgOf(snap), body: data.body, authorUid: caller.uid, createdAt: new Date(nowMs) });
    tx.update(snap.ref, { version: data.expectedVersion + 1, updatedAt: new Date(nowMs) });
    return ref.id;
  });
  return { commentId: result, version: data.expectedVersion + 1 };
});

export const createTaskMilestone = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({ taskId: id, title: z.string().trim().min(1).max(200), dueAt: z.string().datetime().nullable().default(null), expectedVersion: version }).strict(), async ({ caller, data, nowMs }) => {
  const result = await getDb().runTransaction(async (tx) => {
    const snap = await tx.get(taskRef(data.taskId));
    if (!snap.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
    requireAnyRole(caller, orgOf(snap), CONTRIBUTOR_ROLE_KEYS);
    checkVersion(snap, data.expectedVersion);
    const ref = snap.ref.collection("milestones").doc();
    tx.create(ref, { milestoneId: ref.id, title: data.title, dueAt: data.dueAt, completedAt: null, createdBy: caller.uid, createdAt: new Date(nowMs) });
    tx.update(snap.ref, { milestoneIds: [...(snap.get("milestoneIds") as string[] ?? []), ref.id], version: data.expectedVersion + 1, updatedAt: new Date(nowMs) });
    return ref.id;
  });
  return { milestoneId: result, version: data.expectedVersion + 1 };
});

export const attachTaskFile = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, z.object({
  taskId: id, storagePath: z.string().max(1024), fileName: z.string().min(1).max(255), mimeType: z.string().min(1).max(120), sizeBytes: z.number().int().positive().max(50 * 1024 * 1024 - 1), checksumSha256: z.string().regex(/^[a-f0-9]{64}$/), expectedVersion: version,
}).strict(), async ({ caller, data, nowMs }) => {
  const snap = await loadTask(data.taskId);
  const orgId = orgOf(snap);
  requireAnyRole(caller, orgId, CONTRIBUTOR_ROLE_KEYS);
  checkVersion(snap, data.expectedVersion);
  const prefix = `orgs/${orgId}/documents/${data.taskId}/`;
  if (!data.storagePath.startsWith(prefix) || data.storagePath.slice(prefix.length).includes("/")) {
    throw new AurelithError("AUTH_DENIED", "Attachment path is outside this task.", { reason: "attachment_path_invalid" });
  }
  const [file] = await getAdminStorage().bucket(defaultBucketName()).file(data.storagePath).get({ generation: 1 }).catch(() => []);
  if (file === undefined) throw new AurelithError("DOCUMENT_INVALID", "Upload the file before attaching it.", { reason: "attachment_not_uploaded" });
  const metadata = file.metadata;
  if (Number(metadata.size) !== data.sizeBytes || metadata.contentType !== data.mimeType) {
    throw new AurelithError("DOCUMENT_INVALID", "Attachment metadata does not match the upload.", { reason: "attachment_metadata_mismatch" });
  }
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    file.createReadStream().on("data", (chunk: Buffer) => hash.update(chunk)).on("end", resolve).on("error", reject);
  });
  if (hash.digest("hex") !== data.checksumSha256) {
    throw new AurelithError("DOCUMENT_INVALID", "Attachment checksum does not match its bytes.", { reason: "attachment_checksum_mismatch" });
  }
  const ref = snap.ref.collection("attachments").doc();
  await getDb().runTransaction(async (tx) => {
    const current = await tx.get(snap.ref);
    if (!current.exists) throw new AurelithError("DOCUMENT_INVALID", "Task not found.", { reason: "task_missing" });
    checkVersion(current, data.expectedVersion);
    tx.create(ref, { ...data, attachmentId: ref.id, orgId, uploadedBy: caller.uid, createdAt: new Date(nowMs) });
    tx.update(snap.ref, { version: data.expectedVersion + 1, updatedAt: new Date(nowMs) });
  });
  return { attachmentId: ref.id, version: data.expectedVersion + 1 };
});
