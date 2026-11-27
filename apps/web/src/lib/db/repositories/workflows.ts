"use client";

import {
  createWorkflowInputSchema,
  workflowSchema,
  workflowVersionSchema,
  type CreateWorkflowInput,
  type Workflow,
  type WorkflowVersion,
} from "@/lib/domain/schemas";
import { nowIso } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";
import { getDb } from "../database";
import { guarded } from "../guard";

export interface WorkflowContext {
  readonly organizationId: string;
  readonly createdBy: string;
}

export interface CreatedWorkflow {
  readonly workflow: Workflow;
  readonly version: WorkflowVersion;
}

export async function createWorkflow(
  input: CreateWorkflowInput,
  context: WorkflowContext,
): Promise<CreatedWorkflow> {
  const parsed = createWorkflowInputSchema.parse(input);
  const timestamp = nowIso();
  const workflowId = newId();

  const workflow = workflowSchema.parse({
    id: workflowId,
    organizationId: context.organizationId,
    name: parsed.name,
    description: parsed.description,
    trigger: parsed.trigger,
    schedule: null,
    status: "draft",
    stepCount: parsed.steps.length,
    currentVersion: 1,
    createdBy: context.createdBy,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const version = workflowVersionSchema.parse({
    id: newId(),
    workflowId,
    organizationId: context.organizationId,
    version: 1,
    steps: parsed.steps,
    changelog: "Initial version",
    createdBy: context.createdBy,
    createdAt: timestamp,
  });

  return guarded("workflow.create", async () => {
    const db = getDb();
    await db.transaction("rw", db.workflows, db.workflowVersions, async () => {
      await db.workflows.add(workflow);
      await db.workflowVersions.add(version);
    });
    return { workflow, version };
  });
}

export async function listWorkflows(organizationId: string): Promise<Workflow[]> {
  return guarded("workflow.list", async () => {
    const rows = await getDb().workflows.where("organizationId").equals(organizationId).toArray();
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function setWorkflowStatus(
  id: string,
  status: Workflow["status"],
): Promise<void> {
  await guarded("workflow.status", async () => {
    await getDb().workflows.update(id, { status, updatedAt: nowIso() });
  });
}

export async function deleteWorkflow(id: string): Promise<void> {
  await guarded("workflow.delete", async () => {
    const db = getDb();
    await db.transaction("rw", db.workflows, db.workflowVersions, async () => {
      await db.workflowVersions.where("workflowId").equals(id).delete();
      await db.workflows.delete(id);
    });
  });
}

export async function listWorkflowVersions(workflowId: string): Promise<WorkflowVersion[]> {
  return guarded("workflowVersion.list", async () => {
    const rows = await getDb().workflowVersions.where("workflowId").equals(workflowId).toArray();
    return rows.sort((a, b) => b.version - a.version);
  });
}
