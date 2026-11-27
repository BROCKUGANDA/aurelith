import { describe, expect, it } from "vitest";
import type { Conversation, Message } from "@/lib/domain/schemas";
import {
  buildInferencePrompt,
  conversationCacheKey,
  conversationIdFromSearch,
  exportConversation,
  messageCacheKey,
  regenerateFrom,
  replaceUserMessage,
  supersedeRetryMessages,
  visibleMessages,
} from "./conversation";
import { installFakeCloudDb, uninstallFakeCloudDb } from "@/lib/data/__tests__/fake-cloud-db";
import { listSupersededMessages } from "@/lib/data/cloud-cache";

const conversation: Conversation = {
  id: "c1", organizationId: "o1", projectId: null, title: "Thread", model: "m1",
  executionMode: "hybrid", createdBy: "u1", messageCount: 4, archived: false,
  pinned: false, tags: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:04.000Z",
};
const message = (id: string, role: "user" | "assistant", content: string, createdAt: string): Message => ({
  id, conversationId: "c1", organizationId: "o1", role, content, createdAt,
  status: "complete", model: role === "assistant" ? "m1" : null, executionId: null,
  tokenCount: null, errorCode: null, metadata: {},
});
const history: Message[] = [
  message("m1", "user", "first", "2026-01-01T00:00:01.000Z"),
  message("m2", "assistant", "one", "2026-01-01T00:00:02.000Z"),
  message("m3", "user", "second", "2026-01-01T00:00:03.000Z"),
  message("m4", "assistant", "two", "2026-01-01T00:00:04.000Z"),
];

describe("conversation cache scope", () => {
  it("includes the organization in conversation and message cache keys", () => {
    expect(conversationCacheKey("org_a", "u1")).toBe("conversations:intelligence:org_a:u1");
    expect(messageCacheKey("org_a", "c1", "u1")).toBe("conversations:org_a:c1:messages:u1");
    expect(conversationCacheKey("org_a", "u1")).not.toBe(conversationCacheKey("org_b", "u1"));
    expect(messageCacheKey("org_a", "c1", "u1")).not.toBe(messageCacheKey("org_b", "c1", "u1"));
  });
});

describe("retry supersession", () => {
  it("tombstones every removed turn before a retry truncates the branch", async () => {
    installFakeCloudDb();
    try {
      const failed: Message = { ...message("m4", "assistant", "two", "2026-01-01T00:00:04.000Z"), status: "failed" };
      const removed = await supersedeRetryMessages([...history.slice(0, 3), failed], "m3");
      expect(removed.map((row) => row.id)).toEqual([failed.id]);
      expect(await listSupersededMessages("o1", "c1")).toEqual([failed.id]);
    } finally {
      uninstallFakeCloudDb();
    }
  });

  it("keeps superseded failed answers out of hydrated history", () => {
    const failed: Message = { ...message("m4", "assistant", "two", "2026-01-01T00:00:04.000Z"), status: "failed" };
    expect(visibleMessages([...history.slice(0, 3), failed], new Set([failed.id])).map((row) => row.id))
      .toEqual(["m1", "m2", "m3"]);
  });
});

describe("conversation deep links", () => {
  it("prefers the canonical search parameter and accepts the legacy alias", () => {
    expect(conversationIdFromSearch("chat/1", "old")).toBe("chat/1");
    expect(conversationIdFromSearch(null, "old")).toBe("old");
    expect(conversationIdFromSearch("", "old")).toBe("old");
    expect(conversationIdFromSearch(null, null)).toBeNull();
  });
});

describe("conversation context", () => {
  it("sends ordered prior turns rather than only the current prompt", () => {
    expect(buildInferencePrompt(history, "next")).toBe(
      "User: first\nAssistant: one\nUser: second\nAssistant: two\nUser: next",
    );
  });
  it("uses an explicit bounded context window", () => {
    expect(buildInferencePrompt(history, "next", 2)).toBe("User: second\nAssistant: two\nUser: next");
  });
});

describe("conversation editing", () => {
  it("edits a user turn by removing that answer and everything after it", () => {
    expect(replaceUserMessage(history, "m1", "changed").map((row) => row.id)).toEqual(["m1"]);
  });
  it("rejects editing a non-user or missing turn", () => {
    expect(() => replaceUserMessage(history, "m2", "changed")).toThrow();
    expect(() => replaceUserMessage(history, "missing", "changed")).toThrow();
  });
  it("regenerates from a user turn without duplicating it", () => {
    expect(regenerateFrom(history, "m3").map((row) => row.id)).toEqual(["m1", "m2", "m3"]);
  });
  it("exports the visible branch as readable markdown", () => {
    expect(exportConversation(conversation, history)).toContain("# Thread");
    expect(exportConversation(conversation, history)).toContain("**You:** second");
    expect(exportConversation(conversation, history)).toContain("**AURELITH:** two");
  });
});
