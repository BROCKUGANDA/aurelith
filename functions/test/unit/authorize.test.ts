import { describe, expect, it } from "vitest";
import { z } from "zod";
import { authorizeToolCall, resolveOrgScope } from "../../src/orchestration/authorize";
import {
  createToolRegistry,
  type ToolDefinition,
} from "../../src/orchestration/tool-registry";
import { TOOL_REGISTRY } from "../../src/orchestration/tools";
import { resolveCaller, type Caller, type EntitlementRecord, type MembershipRecord } from "../../src/lib/authz";
import { createInMemoryAuthzSource, type InMemoryAuthzSeed } from "../../src/lib/authz-firestore";

const NOW = 1_800_000_000_000;
const ORG = "org-a";

/** Custom roles only; system roles (`org.*`, `project.*`) are code. */
const CUSTOM_ROLES = {
  "custom.auditor": {
    id: "custom.auditor",
    key: "custom.auditor",
    name: "Auditor",
    permissionKeys: ["audit.read"],
    system: false as const,
  },
};

function membership(
  uid: string,
  roleIds: readonly string[],
  orgId = ORG,
  status: MembershipRecord["status"] = "active",
): MembershipRecord {
  return { orgId, uid, roleIds, status };
}

function entitlement(overrides: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    id: "ent-1",
    key: "organization.members",
    scope: "org",
    orgId: ORG,
    status: "active",
    ...overrides,
  };
}

async function callerFor(seed: InMemoryAuthzSeed, uid = "u1"): Promise<{ caller: Caller; source: ReturnType<typeof createInMemoryAuthzSource> }> {
  const source = createInMemoryAuthzSource({ roles: CUSTOM_ROLES, ...seed });
  const caller = await resolveCaller({ uid }, source);
  return { caller, source };
}

const deps = (source: ReturnType<typeof createInMemoryAuthzSource>) => ({
  registry: TOOL_REGISTRY,
  authz: source,
});

describe("resolveOrgScope", () => {
  it("only accepts a non-empty string", () => {
    expect(resolveOrgScope({ orgId: ORG })).toBe(ORG);
    expect(resolveOrgScope({ orgId: "   " })).toBeUndefined();
    expect(resolveOrgScope({})).toBeUndefined();
    expect(resolveOrgScope({ orgId: 5 })).toBeUndefined();
  });
});

describe("authorizeToolCall", () => {
  it("allows an org member to read usage (happy path)", async () => {
    const { caller, source } = await callerFor({ memberships: [membership("u1", ["org.member"])] });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "usage.summary",
      { orgId: ORG },
      NOW,
    );
    expect(verdict.decision).toBe("ALLOWED");
    if (verdict.decision === "ALLOWED") {
      expect(verdict.input["orgId"]).toBe(ORG);
      expect(verdict.tool.toolId).toBe("usage.summary");
    }
  });

  it("denies an unknown tool instead of inventing a capability", async () => {
    const { caller, source } = await callerFor({ memberships: [membership("u1", ["org.owner"])] });
    const verdict = await authorizeToolCall(deps(source), caller, "shell.exec", { orgId: ORG }, NOW);
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "unknown_tool" });
  });

  it("denies invalid input and reports the field, not the value", async () => {
    const { caller, source } = await callerFor({ memberships: [membership("u1", ["org.member"])] });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "usage.summary",
      { orgId: ORG, period: "not-a-month" },
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "invalid_input" });
    if (verdict.decision === "DENIED") {
      expect(verdict.diagnostics["field"]).toBe("period");
      expect(JSON.stringify(verdict.diagnostics)).not.toContain("not-a-month");
    }
  });

  it("rejects input that omits the required org scope at the schema gate", async () => {
    const { caller, source } = await callerFor({ memberships: [membership("u1", ["org.member"])] });
    const verdict = await authorizeToolCall(deps(source), caller, "usage.summary", {}, NOW);
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "invalid_input" });
    if (verdict.decision === "DENIED") expect(verdict.diagnostics["field"]).toBe("orgId");
  });

  it("denies a missing org scope rather than falling back to personal", async () => {
    // A tool whose schema permits an absent orgId must still be denied: no
    // implicit "personal scope" fallback exists.
    const permissive: ToolDefinition = {
      toolId: "test.permissive",
      name: "Permissive",
      description: "Accepts input without an org scope.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }),
      requiredPermissions: { roles: ["org.member"] },
      executionEnvironment: "server",
      timeoutMs: 1_000,
      retryPolicy: { maxAttempts: 1, backoffMs: 0 },
      idempotencyPolicy: "none",
      requiresApproval: false,
      auditPolicy: { auditInput: true, auditOutput: false },
    };
    const { caller, source } = await callerFor({ memberships: [membership("u1", ["org.member"])] });
    const verdict = await authorizeToolCall(
      { registry: createToolRegistry([permissive]), authz: source },
      caller,
      "test.permissive",
      {},
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "missing_org_scope" });
  });

  it("denies a non-member of the requested org (cross-tenant)", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.owner"], "org-b")],
    });
    const verdict = await authorizeToolCall(deps(source), caller, "usage.summary", { orgId: ORG }, NOW);
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "not_a_member" });
  });

  it("denies a suspended membership", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.admin"], ORG, "suspended")],
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG },
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "not_a_member" });
  });

  it("denies a viewer for an admin-only tool", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["project.viewer"])],
      orgEntitlements: { [ORG]: [entitlement()] },
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG },
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "insufficient_role" });
  });

  it("denies an admin who lacks the tool's entitlement", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.admin"])],
      orgEntitlements: { [ORG]: [] },
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG },
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "missing_entitlement" });
  });

  it("denies when the entitlement has expired", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.owner"])],
      orgEntitlements: { [ORG]: [entitlement({ expiresAtMs: NOW - 1 })] },
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG },
      NOW,
    );
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "missing_entitlement" });
  });

  it("allows an admin who holds the entitlement", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.admin"])],
      orgEntitlements: { [ORG]: [entitlement()] },
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG, pageSize: 10 },
      NOW,
    );
    expect(verdict.decision).toBe("ALLOWED");
  });

  it("applies schema defaults to the allowed input", async () => {
    const { caller, source } = await callerFor({
      memberships: [membership("u1", ["org.owner"])],
      orgEntitlements: { [ORG]: [entitlement()] },
    });
    const verdict = await authorizeToolCall(
      deps(source),
      caller,
      "org.members.list",
      { orgId: ORG },
      NOW,
    );
    expect(verdict.decision).toBe("ALLOWED");
    if (verdict.decision === "ALLOWED") expect(verdict.input["pageSize"]).toBe(25);
  });

  it("never grants on a platformAdmin claim alone", async () => {
    const source = createInMemoryAuthzSource({ roles: CUSTOM_ROLES });
    const caller = await resolveCaller({ uid: "ops", platformAdmin: true }, source);
    const verdict = await authorizeToolCall(deps(source), caller, "usage.summary", { orgId: ORG }, NOW);
    expect(verdict).toMatchObject({ decision: "DENIED", reason: "not_a_member" });
  });
});
