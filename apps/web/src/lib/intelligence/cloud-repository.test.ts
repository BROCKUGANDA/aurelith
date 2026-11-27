import { afterEach, describe, expect, it } from "vitest";
import type { Conversation, Message } from "@/lib/domain/schemas";
import { AurelithError } from "@/lib/domain/errors";
import { enqueueOutbox, listOutbox, replayOutbox } from "@/lib/data/outbox";
import { installFakeCloudDb, uninstallFakeCloudDb } from "@/lib/data/__tests__/fake-cloud-db";
import {
  replayConversationOutbox,
  setConversationCommitForTests,
  toCloudConversation,
  toCloudMessage,
} from "./cloud-repository";

const conversation: Conversation = {
  id: "22222222-2222-4222-8222-222222222222", organizationId: "11111111-1111-4111-8111-111111111111",
  projectId: null, title: "Thread", model: "m1", executionMode: "hybrid", createdBy: "u1",
  messageCount: 1, archived: false, pinned: false, tags: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
};
const message: Message = {
  id: "33333333-3333-4333-8333-333333333333", conversationId: conversation.id,
  organizationId: conversation.organizationId, role: "assistant", content: "hello", status: "complete",
  model: "m1", executionId: null, tokenCount: null, errorCode: null, metadata: {},
  createdAt: "2026-01-01T00:00:01.000Z",
};
describe("Firestore conversation wire contract", () => {
  it("maps a local message to the immutable fields accepted by server rules", () => {
    expect(toCloudMessage(message, "u1")).toEqual({
      orgId: conversation.organizationId, senderId: "u1", contentType: "markdown",
      role: "assistant", content: "hello", model: "m1", status: "complete",
      metadata: {}, createdAt: "2026-01-01T00:00:01.000Z", clientMutationId: message.id,
    });
  });
  it("keeps conversation ownership and tenant binding", () => {
    expect(toCloudConversation(conversation)).toMatchObject({ id: conversation.id, orgId: conversation.organizationId, createdBy: "u1" });
  });
});

describe("conversation outbox replay", () => {
  afterEach(() => {
    setConversationCommitForTests(null);
    uninstallFakeCloudDb();
  });

  it("propagates a transport failure without enqueueing a duplicate", async () => {
    installFakeCloudDb();
    setConversationCommitForTests(async () => { throw new AurelithError("NETWORK_UNAVAILABLE"); });
    const row = {
      orgId: conversation.organizationId, actorUid: "u1", sessionGeneration: 1,
      path: `conversations/${conversation.id}/messages/${message.id}`, operation: "set" as const,
      data: toCloudMessage(message, "u1"), idempotencyKey: `message:${message.id}`,
    };
    await enqueueOutbox({ ...row, consumer: "conversation-callable" });

    await expect(replayConversationOutbox(row)).rejects.toMatchObject({ code: "NETWORK_UNAVAILABLE" });
    expect(await listOutbox()).toHaveLength(1);
  });

  it("retains the original row when replay cannot reach the cloud", async () => {
    installFakeCloudDb();
    setConversationCommitForTests(async () => { throw new AurelithError("NETWORK_UNAVAILABLE"); });
    await enqueueOutbox({
      orgId: conversation.organizationId, actorUid: "u1", sessionGeneration: 1,
      path: `conversations/${conversation.id}/messages/${message.id}`, operation: "set",
      data: toCloudMessage(message, "u1"), idempotencyKey: `message:${message.id}`,
      consumer: "conversation-callable",
    });

    const result = await replayOutbox({ write: replayConversationOutbox });

    expect(result.stoppedOn?.code).toBe("NETWORK_UNAVAILABLE");
    expect(result.replayed).toBe(0);
    expect(await listOutbox()).toHaveLength(1);
  });
});
