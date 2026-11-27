"use client";

import Dexie, { type Table } from "dexie";
import { AurelithError } from "@/lib/domain/errors";
import type {
  Agent,
  AgentVersion,
  AuditEvent,
  Collection,
  Conversation,
  DocumentRecord,
  InferenceExecution,
  Message,
  Workflow,
  WorkflowVersion,
} from "@/lib/domain/schemas";

/**
 * Local-first store. Every table is client-only: it lives in IndexedDB and is
 * opened lazily so server rendering never touches `indexedDB`.
 *
 * Indexes are declared for the queries the UI actually performs. ISO-8601
 * timestamps are indexed directly — they sort lexicographically in UTC.
 */
export class AurelithDatabase extends Dexie {
  conversations!: Table<Conversation, string>;
  messages!: Table<Message, string>;
  collections!: Table<Collection, string>;
  documents!: Table<DocumentRecord, string>;
  agents!: Table<Agent, string>;
  agentVersions!: Table<AgentVersion, string>;
  workflows!: Table<Workflow, string>;
  workflowVersions!: Table<WorkflowVersion, string>;
  executions!: Table<InferenceExecution, string>;
  auditEvents!: Table<AuditEvent, string>;

  constructor() {
    super("aurelith");

    this.version(1).stores({
      conversations: "id, organizationId, updatedAt, archived, pinned",
      messages: "id, conversationId, organizationId, [conversationId+createdAt], createdAt",
      collections: "id, organizationId, updatedAt",
      documents: "id, collectionId, status",
      agents: "id, organizationId, status, updatedAt",
      agentVersions: "id, agentId, [agentId+version]",
      workflows: "id, organizationId, status, updatedAt",
      workflowVersions: "id, workflowId, [workflowId+version]",
      executions: "id, organizationId, conversationId, status, startedAt",
      auditEvents: "id, organizationId, occurredAt",
    });
  }
}

let instance: AurelithDatabase | null = null;

export function getDb(): AurelithDatabase {
  if (typeof indexedDB === "undefined") {
    throw new AurelithError("DATABASE_UNAVAILABLE", {
      context: { reason: "indexeddb_not_available_in_this_runtime" },
    });
  }
  instance ??= new AurelithDatabase();
  return instance;
}

/** Test seam: closes and forgets the handle. */
export async function closeDb(): Promise<void> {
  if (instance !== null) {
    instance.close();
    instance = null;
  }
}

/**
 * Permanently deletes every local table. Used by the privacy surface after an
 * explicit confirmation; the caller reloads so no in-memory cache survives.
 */
export async function eraseDatabase(): Promise<void> {
  if (typeof indexedDB === "undefined") {
    throw new AurelithError("DATABASE_UNAVAILABLE", {
      context: { reason: "indexeddb_not_available_in_this_runtime" },
    });
  }
  if (instance !== null) {
    instance.close();
    instance = null;
  }
  await Dexie.delete("aurelith");
}
