"use client";

import { getDb } from "@/lib/db/database";

/**
 * Local conversation/message cache, measured from Dexie directly.
 *
 * Only the local tables exist here: the server keeps `conversations` and
 * `conversations/{id}/messages`, and there is **no separate "memory" collection**
 * on either side. This module never claims to manage server memory.
 */
export interface LocalCacheSummary {
  readonly conversations: number;
  readonly messages: number;
  /** Sum of message content lengths; a size proxy that needs no serialisation. */
  readonly characters: number;
  /** Rows that belong to other organisations in the same browser profile. */
  readonly otherOrgConversations: number;
  readonly otherOrgMessages: number;
}

export async function summariseLocalCache(orgId: string): Promise<LocalCacheSummary> {
  const db = getDb();
  const [conversations, messages, allConversations, allMessages] = await Promise.all([
    db.conversations.where("organizationId").equals(orgId).count(),
    db.messages.where("organizationId").equals(orgId).count(),
    db.conversations.count(),
    db.messages.count(),
  ]);
  const rows = await db.messages.where("organizationId").equals(orgId).toArray();
  const characters = rows.reduce((total, row) => total + (row.content?.length ?? 0), 0);
  return {
    conversations,
    messages,
    characters,
    otherOrgConversations: Math.max(0, allConversations - conversations),
    otherOrgMessages: Math.max(0, allMessages - messages),
  };
}

/** Deletes this organisation's local conversations and messages, nothing else. */
export async function clearLocalConversationCache(orgId: string): Promise<{ conversations: number; messages: number }> {
  const db = getDb();
  return db.transaction("rw", db.conversations, db.messages, async () => {
    const removedMessages = await db.messages.where("organizationId").equals(orgId).delete();
    const removedConversations = await db.conversations.where("organizationId").equals(orgId).delete();
    return { conversations: removedConversations, messages: removedMessages };
  });
}
