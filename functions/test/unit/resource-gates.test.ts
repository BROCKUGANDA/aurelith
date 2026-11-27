import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  agentDraftCreateSchema,
  agentDefinitionId,
} from "../../src/modules/agent-definitions";
import {
  workflowDraftCreateSchema,
  workflowDefinitionId,
} from "../../src/modules/workflow-definitions";

const draft = {
  name: "Draft workflow",
  description: "",
  trigger: "manual",
  nodes: [
    { id: "start", type: "trigger.manual", config: {} },
    { id: "out", type: "output.return", config: {} },
  ],
  edges: [{ id: "edge", from: "start", to: "out" }],
  variables: {},
  inputs: [],
  outputs: [],
  limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
};

describe("resource-gate request contracts", () => {
  it("derives stable, tenant-scoped definition ids from idempotency keys", () => {
    const expected = createHash("sha256")
      .update("agents\norg-a\nrequest-1")
      .digest("hex")
      .slice(0, 32);
    expect(agentDefinitionId("org-a", "request-1")).toBe(expected);
    expect(agentDefinitionId("org-a", "request-1")).toBe(
      agentDefinitionId("org-a", "request-1"),
    );
    expect(agentDefinitionId("org-b", "request-1")).not.toBe(expected);
    expect(workflowDefinitionId("org-a", "request-1")).toBe(
      createHash("sha256").update("workflows\norg-a\nrequest-1").digest("hex").slice(0, 32),
    );
  });

  it("accepts only bounded draft payloads and rejects server-owned fields", () => {
    const agent = {
      orgId: "org-a",
      idempotencyKey: "request-1",
      name: " Support agent ",
      description: "Handles support",
      instructions: "Help the user",
      toolPermissions: ["knowledge.read"],
      memoryScope: "project",
    };
    expect(agentDraftCreateSchema.parse(agent)).toEqual({
      ...agent,
      name: "Support agent",
      instructions: "Help the user",
    });
    expect(() => agentDraftCreateSchema.parse({ ...agent, status: "active" })).toThrow();
    expect(() => agentDraftCreateSchema.parse({ ...agent, createdBy: "forged" })).toThrow();
    expect(() => agentDraftCreateSchema.parse({ ...agent, idempotencyKey: "x" })).toThrow();
    expect(workflowDraftCreateSchema.parse({ orgId: "org-a", idempotencyKey: "request-1", draft }))
      .toEqual({ orgId: "org-a", idempotencyKey: "request-1", draft });
    expect(() => workflowDraftCreateSchema.parse({
      orgId: "org-a", idempotencyKey: "request-1", draft: { ...draft, orgId: "org-b" },
    })).toThrow();
  });
});
