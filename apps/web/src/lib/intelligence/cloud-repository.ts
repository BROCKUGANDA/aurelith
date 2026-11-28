"use client";

import { collection, getDocs, orderBy, query, where } from "firebase/firestore";
import { z } from "zod";
import { conversationSchema, messageSchema, type Conversation, type Message } from "@/lib/domain/schemas";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { callFunction } from "@/lib/firebase/functions";
import { LOCAL_ACTOR_ID, useAuthStore } from "@/stores/auth-store";
import { getDb } from "@/lib/db/database";
import { listSupersededMessages, readCache, writeCache } from "@/lib/data/cloud-cache";
import { enqueueOutbox, replayOutbox } from "@/lib/data/outbox";
import { mapFirestoreError, toIso } from "@/lib/data/firestore-map";
import { conversationCacheKey, messageCacheKey, visibleMessages } from "./conversation";

export function toCloudConversation(conversation: Conversation): Record<string, unknown> {
  return {
    id: conversation.id, orgId: conversation.organizationId, projectId: conversation.projectId ?? null,
    title: conversation.title, model: conversation.model, executionMode: conversation.executionMode,
    createdBy: conversation.createdBy, archived: conversation.archived, pinned: conversation.pinned,
    tags: conversation.tags, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt,
  };
}

export function toCloudMessage(message: Message, actorUid: string): Record<string, unknown> {
  return {
    orgId: message.organizationId, senderId: actorUid,
    contentType: message.role === "assistant" ? "markdown" : "text",
    role: message.role, content: message.content, model: message.model ?? null,
    status: message.status, metadata: message.metadata, createdAt: message.createdAt,
    clientMutationId: message.id,
  };
}

const cloudConversationSchema = z.object({
  id: z.string(), orgId: z.string(), title: z.string(), model: z.string(),
  executionMode: z.enum(["local", "cloud", "hybrid"]).default("hybrid"),
  projectId: z.string().nullish(), createdBy: z.string(), archived: z.boolean().default(false),
  pinned: z.boolean().default(false), tags: z.array(z.string()).default([]),
  createdAt: z.union([z.string(), z.object({ toDate: () => Date })]),
  updatedAt: z.union([z.string(), z.object({ toDate: () => Date })]),
});
const cloudMessageSchema = z.object({
  id: z.string(), orgId: z.string(), senderId: z.string(), role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string().min(1), model: z.string().nullish(), status: z.string().default("complete"),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  createdAt: z.union([z.string(), z.object({ toDate: () => Date })]),
});

type CloudCommit = (input: Record<string, unknown>) => Promise<{ replayed?: boolean }>;
let commitForTests: CloudCommit | null = null;
export function setConversationCommitForTests(commit: CloudCommit | null): void { commitForTests = commit; }

function commit(): CloudCommit {
  if (commitForTests !== null) return commitForTests;
  return (input) => callFunction<Record<string, unknown>, { replayed?: boolean }>("commitConversationMutation", input);
}

async function send(input: Record<string, unknown>): Promise<void> {
  const auth = useAuthStore.getState();
  const actorUid = typeof input.actorUid === "string" ? input.actorUid : (auth.user?.uid ?? LOCAL_ACTOR_ID);
  try {
    await commit()({ ...input, actorUid });
  } catch (error) {
    const normalized = toAurelithError(error);
    if (normalized.code === "NETWORK_UNAVAILABLE" || normalized.code === "NETWORK_INTERRUPTED") {
      const path = String(input.path);
      await enqueueOutbox({
        orgId: String(input.orgId), actorUid, sessionGeneration: auth.sessionGeneration,
        path, operation: input.operation as "set" | "update" | "delete",
        data: input.data as Record<string, unknown> | null,
        idempotencyKey: String(input.idempotencyKey),
        consumer: "conversation-callable",
      });
      return;
    }
    throw normalized;
  }
}

export async function syncConversation(conversation: Conversation, actorUid: string): Promise<void> {
  await send({ actorUid, orgId: conversation.organizationId, path: `conversations/${conversation.id}`,
    operation: "set", data: toCloudConversation(conversation), idempotencyKey: `conversation:${conversation.id}` });
}

export async function syncMessage(message: Message, actorUid: string): Promise<void> {
  await send({ actorUid, orgId: message.organizationId,
    path: `conversations/${message.conversationId}/messages/${message.id}`, operation: "set",
    data: toCloudMessage(message, actorUid), idempotencyKey: `message:${message.id}` });
}

export async function replayConversationOutbox(row: {
  orgId: string; actorUid: string; path: string; operation: "set" | "update" | "delete";
  data: Record<string, unknown> | null; idempotencyKey: string;
}): Promise<void> {
  try {
    // Replay already owns a durable row: never enqueue it again on transport failure.
    await commit()({ ...row, actorUid: row.actorUid });
  } catch (error) {
    throw toAurelithError(error);
  }
}

export function mergeSnapshots<T extends { id: string }>(local: readonly T[], remote: readonly T[]): T[] {
  const rows = new Map(remote.map((row) => [row.id, row]));
  for (const row of local) rows.set(row.id, row);
  return [...rows.values()];
}

export async function hydrateConversations(orgId: string, actorUid: string): Promise<Conversation[]> {
  const key = conversationCacheKey(orgId, actorUid);
  let remote: Conversation[];
  try {
    const snapshot = await getDocs(query(collection(getFirestoreDb(), "conversations"), where("orgId", "==", orgId)));
    remote = snapshot.docs.map((entry) => {
      const parsed = cloudConversationSchema.parse({ id: entry.id, ...entry.data() });
      return conversationSchema.parse({ ...parsed, organizationId: parsed.orgId,
        createdAt: toIso(parsed.createdAt), updatedAt: toIso(parsed.updatedAt) });
    });
    await writeCache(orgId, key, remote);
  } catch (error) {
    const normalized = mapFirestoreError(error, "conversations.hydrate");
    if (normalized.code !== "NETWORK_UNAVAILABLE" && normalized.code !== "DATABASE_UNAVAILABLE") throw normalized;
    const cached = await readCache<Conversation[]>(orgId, key, (value) => {
      if (!Array.isArray(value)) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "cache_shape" } });
      return value.map((row) => conversationSchema.parse(row));
    });
    if (cached === null) throw normalized;
    remote = cached.data;
  }
  const local = await getDb().conversations.where("organizationId").equals(orgId).toArray();
  const merged = mergeSnapshots(local, remote);
  await getDb().transaction("rw", getDb().conversations, async () => {
    await Promise.all(merged.map((row) => getDb().conversations.put(row)));
  });
  return merged.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function hydrateMessages(conversation: Conversation, actorUid: string): Promise<Message[]> {
  const key = messageCacheKey(conversation.organizationId, conversation.id, actorUid);
  const supersededIds = new Set(await listSupersededMessages(conversation.organizationId, conversation.id));
  let remote: Message[];
  try {
    const snapshot = await getDocs(query(collection(getFirestoreDb(), `conversations/${conversation.id}/messages`), orderBy("createdAt", "asc")));
    remote = snapshot.docs.map((entry) => {
      const parsed = cloudMessageSchema.parse({ id: entry.id, ...entry.data() });
      if (parsed.orgId !== conversation.organizationId) throw new AurelithError("AUTH_DENIED", { context: { reason: "tenant_mismatch" } });
      return messageSchema.parse({ ...parsed, conversationId: conversation.id,
        organizationId: parsed.orgId, createdAt: toIso(parsed.createdAt) });
    });
    remote = visibleMessages(remote, supersededIds);
    await writeCache(conversation.organizationId, key, remote);
  } catch (error) {
    const normalized = mapFirestoreError(error, "messages.hydrate");
    if (normalized.code !== "NETWORK_UNAVAILABLE" && normalized.code !== "DATABASE_UNAVAILABLE") throw normalized;
    const cached = await readCache<Message[]>(conversation.organizationId, key, (value) => {
      if (!Array.isArray(value)) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "cache_shape" } });
      return value.map((row) => messageSchema.parse(row));
    });
    if (cached === null) throw normalized;
    remote = cached.data;
  }
  const local = await getDb().messages.where("conversationId").equals(conversation.id).toArray();
  const merged = visibleMessages(mergeSnapshots(local, remote), supersededIds)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  await getDb().transaction("rw", getDb().messages, getDb().conversations, async () => {
    await Promise.all(merged.map((row) => getDb().messages.put(row)));
    await getDb().conversations.update(conversation.id, { messageCount: merged.length });
  });
  return merged;
}

export async function replayQueuedConversations(orgId: string, actorUid: string): Promise<void> {
  await replayOutbox({ orgId, actorUid, sessionGeneration: useAuthStore.getState().sessionGeneration,
    consumer: "conversation-callable", write: replayConversationOutbox });
}
