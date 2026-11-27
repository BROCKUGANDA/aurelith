"use client";

import { collection, doc, getDoc, getDocs, where } from "firebase/firestore";
import { z } from "zod";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { getOrgDocument, listOrgDocuments, type ServerSlice } from "@/lib/data/firestore-io";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  taskDocumentSchema,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from "@/lib/tasks/contract";

export { TASK_PRIORITIES, TASK_STATUSES };
export type { TaskPriority, TaskRecord, TaskStatus };

function millisOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  const fn = Reflect.get(value, "toMillis");
  return typeof fn === "function" ? fn.call(value) as number : null;
}

function toTask(id: string, data: z.infer<typeof taskDocumentSchema>): TaskRecord {
  return {
    id, orgId: String(Reflect.get(data, "orgId")), title: data.title, description: data.description, status: data.status, priority: data.priority,
    assigneeUid: data.assigneeUid, projectId: data.projectId, createdBy: data.createdBy ?? null,
    updatedAtMs: millisOf(data.updatedAt), version: data.version, dependencyIds: data.dependencyIds,
    milestoneIds: data.milestoneIds,
  };
}

export function taskCacheKey(orgId: string, projectId: string | null): string {
  return `tasks:${orgId}:${projectId ?? "all"}`;
}

export async function listTasks(params: { readonly orgId: string; readonly projectId?: string | null }): Promise<ServerSlice<TaskRecord>> {
  const projectId = params.projectId ?? null;
  const slice = await listOrgDocuments<z.infer<typeof taskDocumentSchema> & { id: string }>({
    orgId: params.orgId, collectionPath: "tasks", schema: taskDocumentSchema,
    cacheKey: taskCacheKey(params.orgId, projectId), max: 100,
    ...(projectId === null ? {} : { constraints: [where("projectId", "==", projectId)] }),
  });
  return { ...slice, items: slice.items.map((record) => {
    const id = Reflect.get(record, "id");
    if (typeof id !== "string") throw new Error("task_id_missing");
    return toTask(id, record);
  }) };
}

export async function getTask(orgId: string, taskId: string): Promise<TaskRecord | null> {
  const record = await getOrgDocument<z.infer<typeof taskDocumentSchema> & { id: string }>({
    orgId,
    collectionPath: "tasks",
    id: taskId,
    schema: taskDocumentSchema,
    schemaName: "tasks",
  });
  return record === null ? null : toTask(taskId, record);
}

export async function createTask(input: {
  readonly orgId: string; readonly title: string; readonly description: string;
  readonly priority: TaskPriority; readonly assigneeUid: string | null; readonly projectId: string | null;
}): Promise<void> {
  await callFunction("createTask", input);
}

export async function transitionTask(input: { readonly taskId: string; readonly to: TaskStatus; readonly expectedVersion: number }): Promise<{ version: number }> {
  return callFunction("transitionTask", input);
}

export async function updateTask(input: {
  readonly taskId: string; readonly expectedVersion: number;
  readonly patch: { readonly title?: string; readonly description?: string; readonly priority?: TaskPriority; readonly assigneeUid?: string | null; readonly projectId?: string | null };
}): Promise<{ version: number }> {
  return callFunction("updateTask", input);
}

export async function addTaskComment(taskId: string, body: string, expectedVersion: number): Promise<void> {
  await callFunction("addTaskComment", { taskId, body, expectedVersion });
}

export async function createTaskMilestone(taskId: string, title: string, dueAt: string | null, expectedVersion: number): Promise<void> {
  await callFunction("createTaskMilestone", { taskId, title, dueAt, expectedVersion });
}

export async function addTaskDependency(taskId: string, dependsOnTaskId: string, expectedVersion: number): Promise<void> {
  await callFunction("addTaskDependency", { taskId, dependsOnTaskId, expectedVersion });
}

export async function attachTaskFile(input: {
  readonly taskId: string; readonly storagePath: string; readonly fileName: string; readonly mimeType: string;
  readonly sizeBytes: number; readonly checksumSha256: string; readonly expectedVersion: number;
}): Promise<void> {
  await callFunction("attachTaskFile", input);
}

export interface TaskComment { readonly id: string; readonly body: string; readonly authorUid: string; readonly createdAtMs: number | null }
export interface TaskMilestone { readonly id: string; readonly title: string; readonly dueAt: string | null; readonly completedAtMs: number | null }
export interface TaskAttachment { readonly id: string; readonly fileName: string; readonly mimeType: string; readonly storagePath: string; readonly sizeBytes: number }
export interface ProjectMemberRow { readonly uid: string; readonly roleIds: readonly string[]; readonly status: unknown }

export async function listTaskComments(taskId: string): Promise<readonly TaskComment[]> {
  const snap = await getDocs(collection(getFirestoreDb(), "tasks", taskId, "comments"));
  return snap.docs.map((row) => ({ id: row.id, body: String(row.get("body")), authorUid: String(row.get("authorUid")), createdAtMs: millisOf(row.get("createdAt")) }));
}
export async function listTaskMilestones(taskId: string): Promise<readonly TaskMilestone[]> {
  const snap = await getDocs(collection(getFirestoreDb(), "tasks", taskId, "milestones"));
  return snap.docs.map((row) => ({ id: row.id, title: String(row.get("title")), dueAt: typeof row.get("dueAt") === "string" ? row.get("dueAt") : null, completedAtMs: millisOf(row.get("completedAt")) }));
}
export async function listTaskAttachments(taskId: string): Promise<readonly TaskAttachment[]> {
  const snap = await getDocs(collection(getFirestoreDb(), "tasks", taskId, "attachments"));
  return snap.docs.map((row) => ({ id: row.id, fileName: String(row.get("fileName")), mimeType: String(row.get("mimeType")), storagePath: String(row.get("storagePath")), sizeBytes: Number(row.get("sizeBytes")) }));
}

export interface ProjectRecord {
  readonly id: string; readonly name: string; readonly description: string; readonly status: string;
  readonly createdBy: string | null; readonly updatedAtMs: number | null; readonly ownerUid: string | null; readonly memberUids: readonly string[];
}
const projectSchema = z.object({
  name: z.string(), description: z.string().default(""), status: z.string().optional(),
  createdBy: z.string().optional(), ownerUid: z.string().optional(),
  memberUids: z.array(z.string()).default([]), updatedAt: z.unknown().optional(),
}).passthrough();

export async function listProjects(orgId: string): Promise<readonly ProjectRecord[]> {
  const slice = await listOrgDocuments<z.infer<typeof projectSchema> & { id: string }>({ orgId, collectionPath: "projects", schema: projectSchema, cacheKey: `projects:${orgId}`, max: 100 });
  return slice.items.map((record) => ({ id: String(Reflect.get(record, "id")), name: record.name, description: record.description, status: record.status ?? "active", createdBy: record.createdBy ?? null, updatedAtMs: millisOf(record.updatedAt), ownerUid: record.ownerUid ?? null, memberUids: record.memberUids })).sort((a, b) => a.name.localeCompare(b.name));
}
export async function getProject(orgId: string, projectId: string): Promise<ProjectRecord | null> {
  const snap = await getDoc(doc(getFirestoreDb(), "projects", projectId));
  if (!snap.exists()) return null;
  const data = snap.data();
  if (data["orgId"] !== orgId) return null;
  return { id: snap.id, name: typeof data["name"] === "string" ? data["name"] : "(unnamed)", description: typeof data["description"] === "string" ? data["description"] : "", status: typeof data["status"] === "string" ? data["status"] : "active", createdBy: typeof data["createdBy"] === "string" ? data["createdBy"] : null, updatedAtMs: millisOf(data["updatedAt"]), ownerUid: typeof data["ownerUid"] === "string" ? data["ownerUid"] : null, memberUids: Array.isArray(data["memberUids"]) ? data["memberUids"].filter((v): v is string => typeof v === "string") : [] };
}
export async function listProjectMembers(projectId: string): Promise<readonly ProjectMemberRow[]> {
  const result = await callFunction<{ projectId: string }, { members: readonly ProjectMemberRow[] }>("listProjectMembers", { projectId });
  return result.members;
}
export async function createProject(input: { readonly orgId: string; readonly name: string; readonly description?: string }): Promise<void> { await callFunction("createProject", input); }
export async function updateProject(input: { readonly projectId: string; readonly name?: string; readonly description?: string }): Promise<void> { await callFunction("updateProject", input); }
export async function archiveProject(projectId: string): Promise<void> { await callFunction("archiveProject", { projectId }); }
export async function addProjectMembers(projectId: string, memberUids: readonly string[]): Promise<void> { await callFunction("addProjectMembers", { projectId, memberUids: [...memberUids] }); }
export async function removeProjectMembers(projectId: string, memberUids: readonly string[]): Promise<void> { await callFunction("removeProjectMembers", { projectId, memberUids: [...memberUids] }); }
