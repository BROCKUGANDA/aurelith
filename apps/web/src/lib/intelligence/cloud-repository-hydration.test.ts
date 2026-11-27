import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation, Message } from "@/lib/domain/schemas";
import { installFakeCloudDb, uninstallFakeCloudDb } from "@/lib/data/__tests__/fake-cloud-db";
import { supersedeMessages } from "@/lib/data/cloud-cache";

const state = vi.hoisted(() => ({
  docs: [] as { id: string; data: () => Record<string, unknown> }[],
  local: [] as Message[],
  put: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), getDocs: vi.fn(async () => ({ docs: state.docs })),
  orderBy: vi.fn(), query: vi.fn(), where: vi.fn(),
}));
vi.mock("@/lib/firebase/firestore", () => ({ getFirestoreDb: () => ({}) }));
vi.mock("@/lib/db/database", () => ({
  getDb: () => ({
    messages: {
      where: () => ({ equals: () => ({ toArray: async () => state.local }) }),
      put: state.put,
    },
    conversations: { update: vi.fn() },
    transaction: async (_mode: string, _a: unknown, _b: unknown, operation: () => Promise<unknown>) => operation(),
  }),
}));

import { hydrateMessages } from "./cloud-repository";

const conversation: Conversation = {
  id: "22222222-2222-4222-8222-222222222222", organizationId: "11111111-1111-4111-8111-111111111111",
  projectId: null, title: "Thread", model: "m1", executionMode: "hybrid", createdBy: "u1",
  messageCount: 2, archived: false, pinned: false, tags: [],
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:02.000Z",
};
const user: Message = {
  id: "33333333-3333-4333-8333-333333333333", conversationId: conversation.id,
  organizationId: conversation.organizationId, role: "user", content: "retry me", status: "complete",
  model: null, executionId: null, tokenCount: null, errorCode: null, metadata: {},
  createdAt: "2026-01-01T00:00:01.000Z",
};
const failed: Message = {
  ...user, id: "44444444-4444-4444-8444-444444444444", role: "assistant", content: "partial",
  status: "failed", model: "m1", createdAt: "2026-01-01T00:00:02.000Z",
};

beforeEach(() => {
  installFakeCloudDb();
  state.put.mockReset();
  state.local = [failed];
  state.docs = [user, failed].map((message) => ({ id: message.id, data: () => ({
    orgId: message.organizationId, senderId: "u1", role: message.role, content: message.content,
    model: message.model, status: message.status, metadata: {}, createdAt: message.createdAt,
  }) }));
});
afterEach(() => uninstallFakeCloudDb());

describe("message hydration", () => {
  it("does not restore a locally superseded failed answer from cloud or cache", async () => {
    await supersedeMessages([{ messageId: failed.id, organizationId: conversation.organizationId, conversationId: conversation.id }]);

    const hydrated = await hydrateMessages(conversation, "u1");

    expect(hydrated.map((message) => message.id)).toEqual([user.id]);
    expect(state.put.mock.calls.flat()).toHaveLength(1);
    expect(state.put.mock.calls[0]?.[0]?.id).toBe(user.id);
  });
});
