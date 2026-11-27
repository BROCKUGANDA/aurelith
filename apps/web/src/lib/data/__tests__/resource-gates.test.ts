import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as FirestoreIo from "../firestore-io";

const { callFunction, writeOrgDocument, newId } = vi.hoisted(() => ({
  callFunction: vi.fn(),
  writeOrgDocument: vi.fn(),
  newId: vi.fn(() => "request-1"),
}));
vi.mock("@/lib/firebase/functions", () => ({ callFunction }));
vi.mock("@/lib/utils/id", () => ({ newId }));
vi.mock("@/lib/data/firestore-io", async (importOriginal) => ({
  ...await importOriginal<typeof FirestoreIo>(),
  writeOrgDocument,
}));

import { createAgent } from "../repositories/agents";
import { saveWorkflowDraft } from "@/lib/workflows/remote";
import type { OrgContext } from "@/lib/data/org-context";
import type { WorkflowDraft } from "@/lib/workflows/graph";

const context: OrgContext = {
  orgId: "org-a",
  orgName: "A",
  actorUid: "user-a",
  roleIds: ["org.member"],
  isAdmin: false,
  isContributor: true,
};

const draft: WorkflowDraft = {
  name: "Draft workflow",
  description: "",
  trigger: "manual",
  nodes: [{ id: "start", type: "trigger.manual", config: {} }],
  edges: [],
  variables: {},
  inputs: [],
  outputs: [],
  limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("definition create payloads", () => {
  it("creates agent drafts through the callable with a stable retry key", async () => {
    callFunction.mockResolvedValue({ agentId: "agent-1", duplicate: false });
    const input = {
      name: " Support agent ",
      description: " Support ",
      instructions: " Help ",
      toolPermissions: ["knowledge.read"],
      memoryScope: "project" as const,
    };
    await expect(createAgent(context, input)).resolves.toEqual({ id: "agent-1", queued: false });
    expect(callFunction).toHaveBeenCalledWith("createAgentDraft", {
      orgId: "org-a",
      idempotencyKey: "request-1",
      name: "Support agent",
      description: "Support",
      instructions: "Help",
      toolPermissions: ["knowledge.read"],
      memoryScope: "project",
    });
    await createAgent(context, { ...input, idempotencyKey: "request-1" });
    expect(newId).toHaveBeenCalledTimes(1);
    expect(writeOrgDocument).not.toHaveBeenCalled();
  });

  it("creates workflow drafts through the callable for contributors", async () => {
    callFunction.mockResolvedValue({ workflowId: "workflow-1", duplicate: false });
    await expect(saveWorkflowDraft(context, { workflowId: null, draft }))
      .resolves.toEqual({ workflowId: "workflow-1" });
    expect(callFunction).toHaveBeenCalledWith("createWorkflowDraft", {
      orgId: "org-a",
      idempotencyKey: "request-1",
      draft,
    });
    expect(writeOrgDocument).not.toHaveBeenCalled();
  });

  it("surfaces a clear connectivity error rather than claiming an offline queue", async () => {
    callFunction.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(createAgent(context, {
      name: "Agent", description: "", instructions: "Help", toolPermissions: [], memoryScope: "none",
    })).rejects.toMatchObject({ code: "NETWORK_UNAVAILABLE" });
    expect(writeOrgDocument).not.toHaveBeenCalled();
  });
});
