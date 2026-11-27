import type { Conversation, Message } from "@/lib/domain/schemas";
import { supersedeMessages } from "@/lib/data/cloud-cache";

export function conversationIdFromSearch(canonical: string | null, legacy: string | null): string | null {
  const value = canonical?.trim() || legacy?.trim();
  return value === undefined || value === "" ? null : value;
}

export function conversationCacheKey(orgId: string, actorUid: string): string {
  return `conversations:intelligence:${orgId}:${actorUid}`;
}

export function messageCacheKey(orgId: string, conversationId: string, actorUid: string): string {
  return `conversations:${orgId}:${conversationId}:messages:${actorUid}`;
}

/** Tombstones are local branch cuts: a retry removes those turns from every later hydration. */
export function visibleMessages(
  messages: readonly Message[],
  supersededMessageIds: ReadonlySet<string>,
): Message[] {
  return messages.filter((message) => !supersededMessageIds.has(message.id));
}

/** Render the visible conversation branch in chronological order. */
export function buildInferencePrompt(
  messages: readonly Message[],
  prompt: string,
  contextMessages = 20,
): string {
  const budget = Math.max(0, contextMessages);
  return [...messages.slice(-budget).map((message) =>
    `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`,
  ), `User: ${prompt}`].join("\n");
}

export function replaceUserMessage(
  messages: readonly Message[],
  messageId: string,
  content: string,
): Message[] {
  const index = messages.findIndex((message) => message.id === messageId);
  const target = messages[index];
  if (target === undefined || target.role !== "user") throw new Error("User message not found");
  if (content.trim().length === 0) throw new Error("Message cannot be empty");
  return [...messages.slice(0, index), { ...target, content }];
}

export function regenerateFrom(messages: readonly Message[], messageId: string): Message[] {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0 || messages[index]?.role !== "user") throw new Error("User message not found");
  return messages.slice(0, index + 1);
}

/** Record the branch cut durably before the local repository deletes the old turns. */
export async function supersedeRetryMessages(
  messages: readonly Message[],
  messageId: string,
): Promise<Message[]> {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0 || messages[index]?.role !== "user") throw new Error("User message not found");
  const removed = messages.slice(index + 1);
  await supersedeMessages(removed.map((message) => ({
    messageId: message.id,
    organizationId: message.organizationId,
    conversationId: message.conversationId,
  })));
  return removed;
}

export function exportConversation(conversation: Conversation, messages: readonly Message[]): string {
  const turns = messages.map((message) =>
    `**${message.role === "user" ? "You" : "AURELITH"}:** ${message.content}`,
  ).join("\n\n");
  return `# ${conversation.title}\n\nModel: ${conversation.model}\n\n${turns}\n`;
}
