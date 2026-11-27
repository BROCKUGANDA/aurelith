"use client";

import {
  agentSchema,
  agentVersionSchema,
  createAgentInputSchema,
  type Agent,
  type AgentVersion,
  type CreateAgentInput,
} from "@/lib/domain/schemas";
import { nowIso } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";
import { getDb } from "../database";
import { guarded } from "../guard";

export interface AgentContext {
  readonly organizationId: string;
  readonly createdBy: string;
}

export interface CreatedAgent {
  readonly agent: Agent;
  readonly version: AgentVersion;
}

/**
 * Creating an agent always produces version 1, so an agent is never persisted
 * without an executable definition.
 */
export async function createAgent(
  input: CreateAgentInput,
  context: AgentContext,
): Promise<CreatedAgent> {
  const parsed = createAgentInputSchema.parse(input);
  const timestamp = nowIso();
  const agentId = newId();

  const agent = agentSchema.parse({
    id: agentId,
    organizationId: context.organizationId,
    name: parsed.name,
    role: parsed.role,
    description: parsed.description,
    model: parsed.model,
    executionMode: parsed.executionMode,
    status: "draft",
    capabilities: parsed.capabilities,
    currentVersion: 1,
    createdBy: context.createdBy,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const version = agentVersionSchema.parse({
    id: newId(),
    agentId,
    organizationId: context.organizationId,
    version: 1,
    systemPrompt: parsed.systemPrompt,
    model: parsed.model,
    tools: [],
    changelog: "Initial version",
    createdBy: context.createdBy,
    createdAt: timestamp,
  });

  return guarded("agent.create", async () => {
    const db = getDb();
    await db.transaction("rw", db.agents, db.agentVersions, async () => {
      await db.agents.add(agent);
      await db.agentVersions.add(version);
    });
    return { agent, version };
  });
}

export async function listAgents(organizationId: string): Promise<Agent[]> {
  return guarded("agent.list", async () => {
    const rows = await getDb().agents.where("organizationId").equals(organizationId).toArray();
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function setAgentStatus(
  id: string,
  status: Agent["status"],
): Promise<void> {
  await guarded("agent.status", async () => {
    await getDb().agents.update(id, { status, updatedAt: nowIso() });
  });
}

export async function deleteAgent(id: string): Promise<void> {
  await guarded("agent.delete", async () => {
    const db = getDb();
    await db.transaction("rw", db.agents, db.agentVersions, async () => {
      await db.agentVersions.where("agentId").equals(id).delete();
      await db.agents.delete(id);
    });
  });
}

export async function listAgentVersions(agentId: string): Promise<AgentVersion[]> {
  return guarded("agentVersion.list", async () => {
    const rows = await getDb().agentVersions.where("agentId").equals(agentId).toArray();
    return rows.sort((a, b) => b.version - a.version);
  });
}
