import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation, Message } from "@/lib/domain/schemas";

const state = vi.hoisted(() => ({ conversations: [] as Conversation[], messages: [] as Message[] }));
vi.mock("../database", () => ({
  getDb: () => ({
    conversations: {
      get: async (id: string) => state.conversations.find((row) => row.id === id),
      add: async (row: Conversation) => { state.conversations.push(row); },
      update: async (id: string, patch: Partial<Conversation>) => {
        state.conversations = state.conversations.map((row) => row.id === id ? { ...row, ...patch } : row);
      },
    },
    messages: {
      get: async (id: string) => state.messages.find((row) => row.id === id),
      add: async (row: Message) => { state.messages.push(row); },
      delete: async (id: string) => { state.messages = state.messages.filter((row) => row.id !== id); },
      bulkAdd: async (rows: Message[]) => { state.messages.push(...rows); },
      update: async (id: string, patch: Partial<Message>) => {
        state.messages = state.messages.map((row) => row.id === id ? { ...row, ...patch } : row);
      },
      where: () => ({ equals: (conversationId: string) => ({
        toArray: async () => state.messages.filter((row) => row.conversationId === conversationId),
        delete: async () => { state.messages = state.messages.filter((row) => row.conversationId !== conversationId); },
      }) }),
    },
    transaction: async (_mode: string, _a: unknown, _b: unknown, operation: () => Promise<unknown>) => operation(),
  }),
}));

import { editUserMessage, forkConversation, truncateMessagesAfter } from "./intelligence";

const conversation: Conversation = {
  id: "22222222-2222-4222-8222-222222222222", organizationId: "11111111-1111-4111-8111-111111111111", projectId: null, title: "Original", model: "m1",
  executionMode: "hybrid", createdBy: "u1", messageCount: 4, archived: false,
  pinned: false, tags: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:04.000Z",
};
const msg = (label: string, role: "user" | "assistant", at: string): Message => ({
  id: label === "u1" ? "33333333-3333-4333-8333-333333333333" : label === "a1" ? "44444444-4444-4444-8444-444444444444" : label === "u2" ? "55555555-5555-4555-8555-555555555555" : "66666666-6666-4666-8666-666666666666", conversationId: "22222222-2222-4222-8222-222222222222", organizationId: "11111111-1111-4111-8111-111111111111", role, content: label, status: "complete",
  model: null, executionId: null, tokenCount: null, errorCode: null, metadata: {}, createdAt: at,
});
beforeEach(() => {
  state.conversations = [{ ...conversation }];
  state.messages = [msg("u1", "user", "2026-01-01T00:00:01.000Z"), msg("a1", "assistant", "2026-01-01T00:00:02.000Z"), msg("u2", "user", "2026-01-01T00:00:03.000Z"), msg("a2", "assistant", "2026-01-01T00:00:04.000Z")];
});

describe("durable conversation edits", () => {
  it("edits a user message and removes later turns in one transaction", async () => {
    await editUserMessage("22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "revised");
    expect(state.messages.map((row) => [row.id, row.content])).toEqual([["33333333-3333-4333-8333-333333333333", "revised"]]);
    expect(state.conversations[0]?.messageCount).toBe(1);
  });
  it("rejects assistant edits without changing history", async () => {
    await expect(editUserMessage("22222222-2222-4222-8222-222222222222", "44444444-4444-4444-8444-444444444444", "bad")).rejects.toThrow();
    expect(state.messages).toHaveLength(4);
  });
  it("regeneration truncates after the user turn and keeps the prompt once", async () => {
    await truncateMessagesAfter("22222222-2222-4222-8222-222222222222", "55555555-5555-4555-8555-555555555555");
    expect(state.messages.map((row) => row.id)).toEqual(["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"]);
    expect(state.conversations[0]?.messageCount).toBe(3);
  });
  it("forks all history into a distinct durable conversation", async () => {
    const fork = await forkConversation("22222222-2222-4222-8222-222222222222", { title: "Branch", model: "m1", executionMode: "hybrid", projectId: null }, { organizationId: "11111111-1111-4111-8111-111111111111", createdBy: "u1" });
    expect(fork.id).not.toBe("22222222-2222-4222-8222-222222222222");
    expect(state.messages.filter((row) => row.conversationId === fork.id)).toHaveLength(4);
    expect(state.messages.filter((row) => row.conversationId === "22222222-2222-4222-8222-222222222222")).toHaveLength(4);
    expect(state.conversations.find((row) => row.id === fork.id)?.messageCount).toBe(4);
  });
});
