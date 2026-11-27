import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createHash } from "node:crypto";
import { getDb, getAdminStorage, defaultBucketName } from "../../src/lib/firebase";
import {
  addTaskComment,
  addTaskDependency,
  attachTaskFile,
  createTask,
  createTaskMilestone,
  transitionTask,
  updateTask,
} from "../../src/collaboration/tasks";
import { addProjectMembers, createProject, removeProjectMembers } from "../../src/collaboration/projects";
import { listProjectMembers } from "../../src/collaboration/project-members";

const ORG = "org-tasks";
const OWNER = "owner-tasks";
const MEMBER = "member-tasks";
const OTHER = "other-tasks";
const db = () => getDb();
function call(data: unknown, uid = OWNER): CallableRequest<unknown> {
  return { data, auth: { uid, token: { sub: uid }, rawToken: "t" }, rawRequest: { header: () => undefined, ip: "127.0.0.1" } } as unknown as CallableRequest<unknown>;
}
async function wipe() {
  for (const name of ["tasks", "projects", "organizations", "users", "audit_events"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((row) => db().recursiveDelete(row.ref)));
  }
  const bucket = getAdminStorage().bucket(defaultBucketName());
  await bucket.deleteFiles({ prefix: `orgs/${ORG}/` }).catch(() => undefined);
}
beforeAll(() => expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined());
beforeEach(async () => {
  await wipe();
  await db().collection("organizations").doc(ORG).set({ name: "Tasks", status: "active" });
  for (const uid of [OWNER, MEMBER, OTHER]) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({ uid, orgId: ORG, status: "active", roleIds: uid === MEMBER ? ["org.member"] : ["org.owner"] });
    await db().collection("users").doc(uid).set({ uid, email: `${uid}@example.com`, status: "active" });
  }
  await db().collection("organizations").doc("org-other").set({ name: "Other", status: "active" });
  await db().collection("organizations").doc("org-other").collection("memberships").doc(OTHER).set({ uid: OTHER, orgId: "org-other", status: "active", roleIds: ["org.owner"] });
});
afterAll(wipe);

async function task(title = "Task") {
  return (await createTask.run(call({ orgId: ORG, title, description: "Details", priority: "normal", assigneeUid: MEMBER, projectId: null }))) as { taskId: string; version: number };
}

describe("task contract", () => {
  it("persists canonical fields, guards transitions, and detects stale versions", async () => {
    const created = await task();
    const stored = await db().collection("tasks").doc(created.taskId).get();
    expect(stored.get("status")).toBe("todo");
    expect(stored.get("assigneeUid")).toBe(MEMBER);
    expect(stored.get("assigneeId")).toBeUndefined();
    await expect(transitionTask.run(call({ taskId: created.taskId, to: "done", expectedVersion: created.version }))).rejects.toMatchObject({ details: { code: "WORKFLOW_INVALID" } });
    const moved = await transitionTask.run(call({ taskId: created.taskId, to: "doing", expectedVersion: created.version })) as { version: number };
    expect(moved.version).toBe(created.version + 1);
    await expect(updateTask.run(call({ taskId: created.taskId, expectedVersion: created.version, patch: { priority: "high" } }))).rejects.toMatchObject({ details: { code: "SYNC_CONFLICT" } });
    await expect(transitionTask.run(call({ taskId: created.taskId, to: "todo", expectedVersion: moved.version }))).rejects.toMatchObject({ details: { code: "WORKFLOW_INVALID" } });
    await transitionTask.run(call({ taskId: created.taskId, to: "done", expectedVersion: moved.version }));
    await expect(transitionTask.run(call({ taskId: created.taskId, to: "doing", expectedVersion: moved.version + 1 }))).rejects.toMatchObject({ details: { code: "WORKFLOW_INVALID" } });
  });

  it("requires completed dependencies and rejects self/cross-org dependencies", async () => {
    const first = await task("First");
    const second = await task("Second");
    await addTaskDependency.run(call({ taskId: second.taskId, dependsOnTaskId: first.taskId, expectedVersion: second.version }));
    await expect(transitionTask.run(call({ taskId: second.taskId, to: "done", expectedVersion: second.version + 1 }))).rejects.toMatchObject({ details: { code: "WORKFLOW_INVALID" } });
    await transitionTask.run(call({ taskId: first.taskId, to: "doing", expectedVersion: first.version }));
    await transitionTask.run(call({ taskId: first.taskId, to: "done", expectedVersion: first.version + 1 }));
    await expect(addTaskDependency.run(call({ taskId: first.taskId, dependsOnTaskId: second.taskId, expectedVersion: first.version + 2 }))).rejects.toMatchObject({ details: { code: "WORKFLOW_INVALID" } });
    await expect(addTaskDependency.run(call({ taskId: first.taskId, dependsOnTaskId: first.taskId, expectedVersion: first.version + 2 }))).rejects.toMatchObject({ details: { code: "DOCUMENT_INVALID" } });
    await db().collection("tasks").doc("foreign").set({ orgId: "org-other", title: "Foreign", status: "todo", version: 1 });
    await expect(addTaskDependency.run(call({ taskId: first.taskId, dependsOnTaskId: "foreign", expectedVersion: first.version + 2 }))).rejects.toMatchObject({ details: { code: "AUTH_DENIED" } });
  });

  it("adds comments, milestones and verifies a real uploaded attachment", async () => {
    const created = await task();
    await addTaskComment.run(call({ taskId: created.taskId, body: "Looks good", expectedVersion: created.version }, MEMBER));
    expect((await db().collection("tasks").doc(created.taskId).collection("comments").get()).size).toBe(1);
    await createTaskMilestone.run(call({ taskId: created.taskId, title: "Review", dueAt: "2026-12-01T00:00:00.000Z", expectedVersion: created.version + 1 }));
    const storagePath = `orgs/${ORG}/documents/${created.taskId}/spec.txt`;
    await getAdminStorage().bucket(defaultBucketName()).file(storagePath).save("real bytes", { contentType: "text/plain" });
    const attachment = await attachTaskFile.run(call({ taskId: created.taskId, storagePath, fileName: "spec.txt", mimeType: "text/plain", sizeBytes: 10, checksumSha256: createHash("sha256").update("real bytes").digest("hex"), expectedVersion: created.version + 2 })) as { attachmentId: string };
    const saved = await db().collection("tasks").doc(created.taskId).collection("attachments").doc(attachment.attachmentId).get();
    expect(saved.get("storagePath")).toBe(storagePath);
    await expect(attachTaskFile.run(call({ taskId: created.taskId, storagePath: `orgs/${ORG}/documents/${created.taskId}/missing.txt`, fileName: "missing.txt", mimeType: "text/plain", sizeBytes: 1, checksumSha256: "b".repeat(64), expectedVersion: created.version + 3 }))).rejects.toMatchObject({ details: { code: "DOCUMENT_INVALID" } });
  });
});

describe("project authorization and projection", () => {
  it("uses memberUids projection and only owner/admin may change membership", async () => {
    const created = await createProject.run(call({ orgId: ORG, name: "Project" })) as { projectId: string };
    await expect(addProjectMembers.run(call({ projectId: created.projectId, memberUids: ["outsider"] }))).rejects.toMatchObject({ details: { code: "DOCUMENT_INVALID" } });
    await addProjectMembers.run(call({ projectId: created.projectId, memberUids: [MEMBER] }));
    expect((await listProjectMembers.run(call({ projectId: created.projectId })) as { members: { uid: string }[] }).members).toEqual(expect.arrayContaining([expect.objectContaining({ uid: MEMBER }), expect.objectContaining({ uid: OWNER })]));
    await expect(addProjectMembers.run(call({ projectId: created.projectId, memberUids: [OWNER] }, MEMBER))).rejects.toMatchObject({ details: { code: "AUTH_DENIED" } });
    await expect(removeProjectMembers.run(call({ projectId: created.projectId, memberUids: [MEMBER] }, MEMBER))).rejects.toMatchObject({ details: { code: "AUTH_DENIED" } });
    await removeProjectMembers.run(call({ projectId: created.projectId, memberUids: [MEMBER] }));
    expect((await listProjectMembers.run(call({ projectId: created.projectId })) as { members: { uid: string }[] }).members.map((member) => member.uid)).toEqual([OWNER]);
  });

  it("rejects team project ids outside the organization", async () => {
    await db().collection("organizations").doc(ORG).collection("teams").doc("team").set({ orgId: ORG, memberUids: [OWNER] });
    await db().collection("projects").doc("foreign-project").set({ orgId: "org-other", name: "Foreign" });
    const { updateTeam } = await import("../../src/collaboration/teams");
    await expect(updateTeam.run(call({ orgId: ORG, teamId: "team", projectIds: ["foreign-project"] }))).rejects.toMatchObject({ details: { code: "DOCUMENT_INVALID" } });
  });
});
