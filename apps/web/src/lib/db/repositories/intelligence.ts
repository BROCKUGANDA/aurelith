"use client";

import { AurelithError } from "@/lib/domain/errors";
import {
  conversationSchema,
  createConversationInputSchema,
  inferenceExecutionSchema,
  MAX_MESSAGE_CHARS,
  messageSchema,
  type Conversation,
  type CreateConversationInput,
  type InferenceExecution,
  type Message,
  type MessageRole,
  type MessageStatus,
  type Metadata,
} from "@/lib/domain/schemas";
import { nowIso } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";
import { getDb } from "../database";
import { guarded } from "../guard";

export interface ActorContext {
  readonly organizationId: string;
  readonly createdBy: string;
}

export interface AppendMessageInput {
  readonly conversationId: string;
  readonly organizationId: string;
  readonly role: MessageRole;
  readonly content: string;
  readonly status?: MessageStatus;
  readonly model?: string | null;
  readonly executionId?: string | null;
  readonly errorCode?: string | null;
  readonly tokenCount?: number | null;
  readonly metadata?: Metadata;
}

export async function createConversation(
  input: CreateConversationInput,
  context: ActorContext,
): Promise<Conversation> {
  const parsed = createConversationInputSchema.parse(input);
  const timestamp = nowIso();

  const conversation = conversationSchema.parse({
    id: newId(),
    organizationId: context.organizationId,
    projectId: parsed.projectId ?? null,
    title: parsed.title,
    model: parsed.model,
    executionMode: parsed.executionMode,
    createdBy: context.createdBy,
    messageCount: 0,
    archived: false,
    pinned: false,
    tags: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  return guarded("conversation.create", async () => {
    await getDb().conversations.add(conversation);
    return conversation;
  });
}

export async function listConversations(organizationId: string): Promise<Conversation[]> {
  return guarded("conversation.list", async () => {
    const rows = await getDb().conversations.where("organizationId").equals(organizationId).toArray();
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
}

export async function getConversation(id: string): Promise<Conversation | null> {
  return guarded("conversation.get", async () => (await getDb().conversations.get(id)) ?? null);
}

export async function renameConversation(id: string, title: string): Promise<void> {
  const clean = title.trim().slice(0, 140);
  if (clean.length === 0) return;

  await guarded("conversation.rename", async () => {
    await getDb().conversations.update(id, { title: clean, updatedAt: nowIso() });
  });
}

export async function deleteConversation(id: string): Promise<void> {
  await guarded("conversation.delete", async () => {
    const db = getDb();
    await db.transaction("rw", db.conversations, db.messages, async () => {
      await db.messages.where("conversationId").equals(id).delete();
      await db.conversations.delete(id);
    });
  });
}

export async function appendMessage(input: AppendMessageInput): Promise<Message> {
  const content = input.content.slice(0, MAX_MESSAGE_CHARS);
  if (content.trim().length === 0) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "empty_message_rejected", conversationId: input.conversationId },
    });
  }

  const message = messageSchema.parse({
    id: newId(),
    conversationId: input.conversationId,
    organizationId: input.organizationId,
    role: input.role,
    content,
    status: input.status ?? "complete",
    model: input.model ?? null,
    executionId: input.executionId ?? null,
    tokenCount: input.tokenCount ?? null,
    errorCode: input.errorCode ?? null,
    metadata: input.metadata ?? {},
    createdAt: nowIso(),
  });

  return guarded("message.append", async () => {
    const db = getDb();
    await db.transaction("rw", db.messages, db.conversations, async () => {
      await db.messages.add(message);
      const conversation = await db.conversations.get(input.conversationId);
      if (conversation !== undefined) {
        await db.conversations.update(input.conversationId, {
          messageCount: conversation.messageCount + 1,
          updatedAt: message.createdAt,
        });
      }
    });
    return message;
  });
}

export async function listMessages(conversationId: string): Promise<Message[]> {
  return guarded("message.list", async () => {
    const rows = await getDb().messages.where("conversationId").equals(conversationId).toArray();
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  });
}

/** Rewrite one user turn and discard its old answer/future in one Dexie transaction. */
export async function editUserMessage(
  conversationId: string,
  messageId: string,
  content: string,
): Promise<void> {
  const clean = content.slice(0, MAX_MESSAGE_CHARS);
  if (clean.trim().length === 0) throw new AurelithError("DOCUMENT_INVALID", {
    context: { reason: "empty_message_rejected" },
  });
  await guarded("message.edit", async () => {
    const db = getDb();
    await db.transaction("rw", db.messages, db.conversations, async () => {
      const target = await db.messages.get(messageId);
      if (target === undefined || target.conversationId !== conversationId || target.role !== "user") {
        throw new AurelithError("SYNC_CONFLICT", { context: { reason: "user_message_missing" } });
      }
      const rows = (await db.messages.where("conversationId").equals(conversationId).toArray())
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const index = rows.findIndex((row) => row.id === messageId);
      const kept = rows.slice(0, index + 1);
      await Promise.all(rows.slice(index + 1).map((row) => db.messages.delete(row.id)));
      await db.messages.update(messageId, { content: clean });
      await db.conversations.update(conversationId, {
        messageCount: kept.length,
        updatedAt: nowIso(),
      });
    });
  });
}

/** Keep the selected user prompt and prior turns, removing its answer and descendants. */
export async function truncateMessagesAfter(conversationId: string, messageId: string): Promise<void> {
  await guarded("message.truncate", async () => {
    const db = getDb();
    await db.transaction("rw", db.messages, db.conversations, async () => {
      const target = await db.messages.get(messageId);
      if (target === undefined || target.conversationId !== conversationId || target.role !== "user") {
        throw new AurelithError("SYNC_CONFLICT", { context: { reason: "user_message_missing" } });
      }
      const rows = (await db.messages.where("conversationId").equals(conversationId).toArray())
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const index = rows.findIndex((row) => row.id === messageId);
      const removed = rows.slice(index + 1);
      await Promise.all(removed.map((row) => db.messages.delete(row.id)));
      await db.conversations.update(conversationId, {
        messageCount: rows.length - removed.length,
        updatedAt: nowIso(),
      });
    });
  });
}

/** Copy a thread into an independent branch; source messages remain immutable. */
export async function forkConversation(
  sourceId: string,
  input: CreateConversationInput,
  context: ActorContext,
): Promise<Conversation> {
  const parsed = createConversationInputSchema.parse(input);
  const timestamp = nowIso();
  return guarded("conversation.fork", async () => {
    const db = getDb();
    return db.transaction("rw", db.conversations, db.messages, async () => {
      const source = await db.conversations.get(sourceId);
      if (source === undefined) throw new AurelithError("SYNC_CONFLICT", {
        context: { reason: "conversation_missing" },
      });
      const fork = conversationSchema.parse({
        ...source,
        id: newId(),
        ...parsed,
        organizationId: context.organizationId,
        createdBy: context.createdBy,
        messageCount: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      const rows = await db.messages.where("conversationId").equals(sourceId).toArray();
      await db.conversations.add(fork);
      if (rows.length > 0) {
        await db.messages.bulkAdd(rows.map((row) => messageSchema.parse({
          ...row,
          id: newId(),
          conversationId: fork.id,
          organizationId: context.organizationId,
        })));
        await db.conversations.update(fork.id, { messageCount: rows.length });
      }
      return fork;
    });
  });
}

export async function saveExecution(execution: InferenceExecution): Promise<InferenceExecution> {
  const parsed = inferenceExecutionSchema.parse(execution);
  return guarded("execution.save", async () => {
    await getDb().executions.add(parsed);
    return parsed;
  });
}

export async function listExecutions(
  organizationId: string,
  limit = 20,
): Promise<InferenceExecution[]> {
  return guarded("execution.list", async () => {
    const rows = await getDb().executions.where("organizationId").equals(organizationId).toArray();
    return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
  });
}
