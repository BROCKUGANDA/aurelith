import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MAX_TOOL_ATTEMPTS,
  MAX_TOOL_TIMEOUT_MS,
  ToolRegistryError,
  createToolRegistry,
  type ToolDefinition,
} from "../../src/orchestration/tool-registry";
import {
  TOOL_EXECUTORS,
  TOOL_IDS,
  TOOL_REGISTRY,
} from "../../src/orchestration/tools";

function definition(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    toolId: "test.echo",
    name: "Echo",
    description: "Echoes a value.",
    inputSchema: z.object({ orgId: z.string(), value: z.string() }),
    outputSchema: z.object({ echo: z.string() }),
    requiredPermissions: { roles: ["org.member"] },
    executionEnvironment: "server",
    timeoutMs: 5_000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0 },
    idempotencyPolicy: "none",
    requiresApproval: false,
    auditPolicy: { auditInput: true, auditOutput: false },
    ...overrides,
  };
}

describe("registry contract validation", () => {
  it("accepts a valid definition", () => {
    const registry = createToolRegistry([definition()]);
    expect(registry.get("test.echo")?.name).toBe("Echo");
  });

  it("throws on duplicate ids at load", () => {
    expect(() => createToolRegistry([definition(), definition()])).toThrow(ToolRegistryError);
    expect(() => createToolRegistry([definition(), definition()])).toThrow(/duplicate tool id/);
  });

  it("rejects timeouts above the 30s platform ceiling", () => {
    expect(() =>
      createToolRegistry([definition({ timeoutMs: MAX_TOOL_TIMEOUT_MS + 1 })]),
    ).toThrow(/exceeds/);
    expect(() => createToolRegistry([definition({ timeoutMs: 0 })])).toThrow(/invalid timeout/);
  });

  it("caps retry attempts at 2", () => {
    expect(() =>
      createToolRegistry([definition({ retryPolicy: { maxAttempts: MAX_TOOL_ATTEMPTS + 1, backoffMs: 0 } })]),
    ).toThrow(/maxAttempts/);
    expect(() =>
      createToolRegistry([definition({ retryPolicy: { maxAttempts: 0, backoffMs: 0 } })]),
    ).toThrow(/maxAttempts/);
    expect(() =>
      createToolRegistry([definition({ retryPolicy: { maxAttempts: 1, backoffMs: -1 } })]),
    ).toThrow(/backoffMs/);
  });

  it("refuses tools with no permissions (fail closed)", () => {
    expect(() => createToolRegistry([definition({ requiredPermissions: {} })])).toThrow(
      /declares no permissions/,
    );
  });

  it("refuses malformed ids and empty metadata", () => {
    expect(() => createToolRegistry([definition({ toolId: "echo" })])).toThrow(/invalid tool id/);
    expect(() => createToolRegistry([definition({ toolId: "Test.Echo" })])).toThrow(
      /invalid tool id/,
    );
    expect(() => createToolRegistry([definition({ name: " " })])).toThrow(/name and description/);
  });

  it("refuses non-server execution environments", () => {
    expect(() =>
      createToolRegistry([
        definition({ executionEnvironment: "browser" as unknown as "server" }),
      ]),
    ).toThrow(/server-side/);
  });
});

describe("builtin tools", () => {
  it("registers the five executable tools", () => {
    expect([...TOOL_IDS].sort()).toEqual([
      "documents.summarize",
      "integration.webhook.deliver",
      "knowledge.retrieve",
      "org.members.list",
      "usage.summary",
    ]);
    expect(TOOL_REGISTRY.size).toBe(5);
    expect(TOOL_EXECUTORS.size).toBe(5);
  });

  it("wires an executor for every definition and vice versa", () => {
    for (const id of TOOL_REGISTRY.keys()) expect(TOOL_EXECUTORS.has(id)).toBe(true);
    for (const id of TOOL_EXECUTORS.keys()) expect(TOOL_REGISTRY.has(id)).toBe(true);
  });

  it("declares server execution, bounded timeouts and max 2 attempts", () => {
    for (const tool of TOOL_REGISTRY.values()) {
      expect(tool.executionEnvironment).toBe("server");
      expect(tool.timeoutMs).toBeGreaterThan(0);
      expect(tool.timeoutMs).toBeLessThanOrEqual(MAX_TOOL_TIMEOUT_MS);
      expect(tool.retryPolicy.maxAttempts).toBeGreaterThanOrEqual(1);
      expect(tool.retryPolicy.maxAttempts).toBeLessThanOrEqual(MAX_TOOL_ATTEMPTS);
      expect(tool.idempotencyPolicy === "required" || tool.idempotencyPolicy === "none").toBe(true);
      expect(typeof tool.auditPolicy.auditInput).toBe("boolean");
      expect(typeof tool.auditPolicy.auditOutput).toBe("boolean");
    }
  });

  it("usage.summary needs only an org role and no approval", () => {
    const tool = TOOL_REGISTRY.get("usage.summary");
    expect(tool?.requiresApproval).toBe(false);
    expect(tool?.requiredPermissions.roles).toContain("org.member");
    expect(tool?.requiredPermissions.entitlements).toBeUndefined();
  });

  it("org.members.list requires the entitlement, an admin role and approval", () => {
    const tool = TOOL_REGISTRY.get("org.members.list");
    expect(tool?.requiresApproval).toBe(true);
    expect(tool?.requiredPermissions.entitlements).toEqual(["organization.members"]);
    expect(tool?.requiredPermissions.roles).toEqual(["org.owner", "org.admin"]);
  });

  it("knowledge and summary tools require knowledge.read and preserve caller ACLs", () => {
    for (const id of ["knowledge.retrieve", "documents.summarize"]) {
      expect(TOOL_REGISTRY.get(id)?.requiredPermissions.entitlements).toEqual(["knowledge.read"]);
      expect(TOOL_REGISTRY.get(id)?.requiredPermissions.roles).toContain("org.member");
      expect(TOOL_REGISTRY.get(id)?.requiresApproval).toBe(false);
    }
  });

  it("webhook delivery is admin-only, entitled, approved and idempotent", () => {
    const tool = TOOL_REGISTRY.get("integration.webhook.deliver");
    expect(tool?.requiredPermissions.entitlements).toEqual(["integrations.connect"]);
    expect(tool?.requiredPermissions.roles).toEqual(["org.owner", "org.admin"]);
    expect(tool?.requiresApproval).toBe(true);
    expect(tool?.idempotencyPolicy).toBe("required");
    expect(tool?.auditPolicy).toEqual({ auditInput: false, auditOutput: false });
  });
});
