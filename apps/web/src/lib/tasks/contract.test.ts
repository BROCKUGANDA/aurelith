import { describe, expect, it } from "vitest";
import { availableTaskTransitions, taskDocumentSchema } from "./contract";

describe("canonical web task contract", () => {
  it("rejects legacy statuses and field names", () => {
    expect(taskDocumentSchema.safeParse({ title: "x", status: "queued" }).success).toBe(false);
    expect(taskDocumentSchema.safeParse({ title: "x", status: "todo", assigneeId: "u" }).success).toBe(false);
    const parsed = taskDocumentSchema.parse({ title: "x", status: "todo", assigneeUid: "u" });
    expect(parsed.assigneeUid).toBe("u");
    expect(parsed.version).toBe(1);
  });
  it("offers no reopening transitions for terminal tasks", () => {
    expect(availableTaskTransitions("done")).toEqual([]);
    expect(availableTaskTransitions("cancelled")).toEqual([]);
    expect(availableTaskTransitions("todo")).not.toContain("done");
    expect(availableTaskTransitions("doing")).toContain("done");
  });
});
