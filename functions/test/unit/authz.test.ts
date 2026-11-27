import { describe, expect, it } from "vitest";
import {
  ADMIN_ROLE_KEYS,
  CONTRIBUTOR_ROLE_KEYS,
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
  assertAppCheck,
  evaluateEntitlement,
  findActiveEntitlement,
  hasAnyRole,
  hasPermission,
  isContributor,
  isCustomRoleKey,
  isEntitlementActive,
  isOrgAdmin,
  isSystemRoleKey,
  permissionsForRoleIds,
  requireAnyRole,
  requireEntitlement,
  requireMember,
  requirePermission,
  requirePlatformAdmin,
  resolveCaller,
  validateRoleIds,
  type CallerClaims,
  type EntitlementRecord,
  type MembershipRecord,
  type RoleRecord,
} from "../../src/lib/authz";
import { createInMemoryAuthzSource, type InMemoryAuthzSeed } from "../../src/lib/authz-firestore";
import { AurelithError } from "../../src/lib/errors";

const NOW = 1_800_000_000_000;

function membership(
  uid: string,
  orgId: string,
  roleIds: readonly string[],
  status: MembershipRecord["status"] = "active",
): MembershipRecord {
  return { orgId, uid, roleIds, status };
}

/** Custom roles only; system roles are code. */
const CUSTOM_ROLES: Record<string, RoleRecord> = {
  "custom.auditor": {
    id: "custom.auditor",
    key: "custom.auditor",
    name: "Auditor",
    permissionKeys: ["audit.read"],
    system: false,
  },
};

function source(options: {
  memberships?: readonly MembershipRecord[];
  users?: InMemoryAuthzSeed["users"];
  entitlements?: Record<string, readonly EntitlementRecord[]>;
  userEntitlements?: Record<string, readonly EntitlementRecord[]>;
}) {
  return createInMemoryAuthzSource({
    memberships: options.memberships ?? [],
    ...(options.users === undefined ? {} : { users: options.users }),
    roles: CUSTOM_ROLES,
    orgEntitlements: options.entitlements ?? {},
    userEntitlements: options.userEntitlements ?? {},
  });
}

function activeEntitlement(overrides: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    id: "ent-1",
    key: "agents.execute",
    scope: "org",
    orgId: "org-a",
    status: "active",
    ...overrides,
  };
}

describe("system roles are code", () => {
  it("declares exactly the six contract keys", () => {
    expect([...SYSTEM_ROLE_KEYS]).toEqual([
      "org.owner",
      "org.admin",
      "org.member",
      "org.billing",
      "project.editor",
      "project.viewer",
    ]);
    expect(Object.keys(SYSTEM_ROLES).sort()).toEqual([...SYSTEM_ROLE_KEYS].sort());
  });

  it("gives the owner the wildcard and nobody else", () => {
    expect(SYSTEM_ROLES["org.owner"].permissions).toContain("*");
    for (const key of SYSTEM_ROLE_KEYS) {
      if (key === "org.owner") continue;
      expect(SYSTEM_ROLES[key].permissions).not.toContain("*");
    }
  });

  it("keeps contributors writers and viewers read-only", () => {
    expect([...CONTRIBUTOR_ROLE_KEYS]).toEqual([
      "org.owner",
      "org.admin",
      "org.member",
      "project.editor",
    ]);
    for (const key of ["org.billing", "project.viewer"] as const) {
      expect(SYSTEM_ROLES[key].permissions).not.toContain("documents.write");
      expect(SYSTEM_ROLES[key].permissions).not.toContain("project.write");
    }
    expect([...ADMIN_ROLE_KEYS]).toEqual(["org.owner", "org.admin"]);
  });
});

describe("permission union", () => {
  it("unions permissions across every held role", () => {
    const union = permissionsForRoleIds(["org.billing", "project.viewer"], new Map());
    expect(union.has("billing.manage")).toBe(true); // from org.billing
    expect(union.has("project.read")).toBe(true); // from both
    expect(union.has("documents.write")).toBe(false);
  });

  it("takes the widest role: owner + viewer keeps the wildcard", () => {
    const union = permissionsForRoleIds(["project.viewer", "org.owner"], new Map());
    expect(union.has("*")).toBe(true);
  });

  it("authorizes nothing for an empty role set", () => {
    expect(permissionsForRoleIds([], new Map()).size).toBe(0);
  });

  it("ignores unknown roles instead of failing open", () => {
    const union = permissionsForRoleIds(["custom.ghost"], new Map());
    expect(union.size).toBe(0);
  });

  it("includes custom role permission keys", () => {
    const union = permissionsForRoleIds(
      ["custom.auditor"],
      new Map([["custom.auditor", CUSTOM_ROLES["custom.auditor"]!]]),
    );
    expect(union.has("audit.read")).toBe(true);
  });
});

describe("role id validation", () => {
  it("rejects empty and duplicate sets", () => {
    expect(validateRoleIds([])).toMatchObject({ valid: false, reason: "empty_role_ids" });
    expect(validateRoleIds(["org.member", "org.member"])).toMatchObject({
      valid: false,
      reason: "duplicate_role_ids",
    });
  });

  it("rejects unknown and malformed keys", () => {
    expect(validateRoleIds(["owner"])).toMatchObject({ valid: false, unknownKeys: ["owner"] });
    expect(validateRoleIds(["custom."])).toMatchObject({ valid: false });
    expect(validateRoleIds(["org.member", "custom.ghost"], () => false)).toMatchObject({
      valid: false,
      reason: "unknown_role_ids",
      unknownKeys: ["custom.ghost"],
    });
  });

  it("accepts system keys and existing custom keys", () => {
    expect(validateRoleIds([...SYSTEM_ROLE_KEYS])).toMatchObject({ valid: true });
    expect(validateRoleIds(["custom.auditor"], () => true)).toMatchObject({ valid: true });
  });

  it("recognizes system and custom namespaces", () => {
    expect(isSystemRoleKey("org.owner")).toBe(true);
    expect(isSystemRoleKey("owner")).toBe(false);
    expect(isCustomRoleKey("custom.auditor")).toBe(true);
    expect(isCustomRoleKey("custom.")).toBe(false);
    expect(isCustomRoleKey("org.owner")).toBe(false);
  });
});

describe("resolveCaller", () => {
  it("rejects missing claims with AUTH_REQUIRED", async () => {
    await expect(resolveCaller(null, source({}))).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await expect(resolveCaller({ uid: "" } as CallerClaims, source({}))).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });
  });

  it("keeps only active memberships and carries roleIds", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({
        memberships: [
          membership("u1", "org-a", ["org.admin", "project.editor"]),
          membership("u1", "org-b", ["org.owner"], "invited"),
          membership("u1", "org-c", ["org.member"], "suspended"),
        ],
      }),
    );
    expect([...caller.memberships.keys()]).toEqual(["org-a"]);
    expect(caller.memberships.get("org-a")?.roleIds).toEqual(["org.admin", "project.editor"]);
  });

  it("blocks pendingDeletion unless the callable opts into account recovery", async () => {
    const seed = {
      users: { u1: { uid: "u1", status: "pendingDeletion" } },
      memberships: [membership("u1", "org-a", ["org.owner"])],
    };
    await expect(resolveCaller({ uid: "u1" }, source(seed))).rejects.toMatchObject({
      code: "AUTH_DENIED",
      details: { reason: "user_pending_deletion" },
    });
    const recovered = await resolveCaller({ uid: "u1" }, source(seed), {
      allowPendingDeletion: true,
    });
    expect(recovered.uid).toBe("u1");
  });

  it("refuses disabled users", async () => {
    await expect(
      resolveCaller(
        { uid: "u1" },
        source({
          users: { u1: { uid: "u1", disabled: true } },
          memberships: [membership("u1", "org-a", ["org.owner"])],
        }),
      ),
    ).rejects.toMatchObject({ code: "AUTH_DENIED", details: { reason: "user_disabled" } });
  });

  it("takes platformAdmin from the claim only", async () => {
    const plain = await resolveCaller({ uid: "u1" }, source({ users: { u1: { uid: "u1" } } }));
    expect(plain.platformAdmin).toBe(false);
    const admin = await resolveCaller(
      { uid: "u1", platformAdmin: true },
      source({ users: { u1: { uid: "u1" } } }),
    );
    expect(admin.platformAdmin).toBe(true);
  });

  it("precomputes the per-org permission union", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["org.billing", "custom.auditor"])] }),
    );
    expect(hasPermission(caller, "org-a", "billing.manage")).toBe(true);
    expect(hasPermission(caller, "org-a", "audit.read")).toBe(true); // custom role
    expect(hasPermission(caller, "org-a", "documents.write")).toBe(false);
  });
});

describe("role gates", () => {
  it("requires an active membership", async () => {
    const caller = await resolveCaller({ uid: "u1" }, source({}));
    expect(() => requireMember(caller, "org-a")).toThrow(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
  });

  it("passes when any one role is held (union, not exact match)", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["project.viewer", "org.admin"])] }),
    );
    expect(requireAnyRole(caller, "org-a", ADMIN_ROLE_KEYS).roleIds).toEqual([
      "project.viewer",
      "org.admin",
    ]);
    expect(hasAnyRole(caller, "org-a", ["org.owner"])).toBe(false);
  });

  it("denies when the role set is empty", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", [])] }),
    );
    expect(isContributor(caller, "org-a")).toBe(false);
    expect(isOrgAdmin(caller, "org-a")).toBe(false);
    expect(hasAnyRole(caller, "org-a", CONTRIBUTOR_ROLE_KEYS)).toBe(false);
    expect(() => requireAnyRole(caller, "org-a", CONTRIBUTOR_ROLE_KEYS)).toThrow(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
  });

  it("denies unknown-only role sets", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["custom.ghost"])] }),
    );
    expect(isContributor(caller, "org-a")).toBe(false);
    expect(hasPermission(caller, "org-a", "project.read")).toBe(false);
  });

  it("fails closed on an empty allowlist", async () => {
    const caller = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["org.owner"])] }),
    );
    expect(() => requireAnyRole(caller, "org-a", [])).toThrow(
      expect.objectContaining({ code: "INTERNAL_ERROR" }),
    );
    expect(hasAnyRole(caller, "org-a", [])).toBe(false);
  });

  it("gates on permissions, with the owner wildcard", async () => {
    const owner = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["org.owner"])] }),
    );
    expect(hasPermission(owner, "org-a", "anything.at.all")).toBe(true);

    const viewer = await resolveCaller(
      { uid: "u2" },
      source({ memberships: [membership("u2", "org-a", ["project.viewer"])] }),
    );
    expect(() => requirePermission(viewer, "org-a", "documents.write")).toThrow(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
    expect(requirePermission(viewer, "org-a", "project.read").uid).toBe("u2");
  });

  it("classifies admin and contributor tiers from sets", async () => {
    const editor = await resolveCaller(
      { uid: "u1" },
      source({ memberships: [membership("u1", "org-a", ["project.editor"])] }),
    );
    expect(isContributor(editor, "org-a")).toBe(true);
    expect(isOrgAdmin(editor, "org-a")).toBe(false);
  });

  it("gates platform admin on the claim", async () => {
    const caller = await resolveCaller({ uid: "u1" }, source({}));
    expect(() => requirePlatformAdmin(caller)).toThrow(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
  });
});

describe("entitlements", () => {
  it("treats expiry and quota as part of validity", () => {
    expect(isEntitlementActive(activeEntitlement(), NOW)).toBe(true);
    expect(isEntitlementActive(activeEntitlement({ expiresAtMs: NOW - 1 }), NOW)).toBe(false);
    expect(isEntitlementActive(activeEntitlement({ quotaRemaining: 0 }), NOW)).toBe(false);
    expect(isEntitlementActive(activeEntitlement({ status: "revoked" }), NOW)).toBe(false);
  });

  it("respects requested units against remaining quota", () => {
    const records = [activeEntitlement({ quotaRemaining: 2 })];
    expect(findActiveEntitlement(records, { key: "agents.execute", units: 2 }, NOW)).toBeDefined();
    expect(findActiveEntitlement(records, { key: "agents.execute", units: 3 }, NOW)).toBeUndefined();
  });

  it("requires org membership to read org entitlements", async () => {
    const caller = await resolveCaller({ uid: "u1" }, source({}));
    await expect(
      requireEntitlement(
        caller,
        source({ entitlements: { "org-a": [activeEntitlement()] } }),
        { orgId: "org-a" },
        { key: "agents.execute" },
        NOW,
      ),
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });

  it("accepts any active member role for org entitlements", async () => {
    const src = source({
      memberships: [membership("u1", "org-a", ["project.viewer"])],
      entitlements: { "org-a": [activeEntitlement({ quotaRemaining: 10 })] },
    });
    const caller = await resolveCaller({ uid: "u1" }, src);
    const record = await requireEntitlement(
      caller,
      src,
      { orgId: "org-a" },
      { key: "agents.execute", units: 5 },
      NOW,
    );
    expect(record.quotaRemaining).toBe(10);
  });

  it("blocks cross-user entitlement reads", async () => {
    const src = source({
      userEntitlements: { u2: [activeEntitlement({ scope: "user", uid: "u2" })] },
    });
    const caller = await resolveCaller({ uid: "u1" }, src);
    await expect(
      requireEntitlement(caller, src, { uid: "u2" }, { key: "agents.execute" }, NOW),
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
  });

  it("reports why a verdict failed", () => {
    expect(evaluateEntitlement([], { key: "x" }, NOW)).toMatchObject({ allowed: false, reason: "missing" });
    expect(
      evaluateEntitlement([activeEntitlement({ status: "revoked" })], { key: "agents.execute" }, NOW),
    ).toMatchObject({ allowed: false, reason: "revoked" });
    expect(
      evaluateEntitlement([activeEntitlement({ quotaRemaining: 1 })], { key: "agents.execute", units: 2 }, NOW),
    ).toMatchObject({ allowed: false, reason: "quota_exhausted" });
    expect(
      evaluateEntitlement([activeEntitlement()], { key: "agents.execute" }, NOW),
    ).toMatchObject({ allowed: true, reason: "granted" });
  });

  it("throws a typed error when an entitlement is missing", async () => {
    const src = source({ memberships: [membership("u1", "org-a", ["org.member"])] });
    const caller = await resolveCaller({ uid: "u1" }, src);
    await expect(
      requireEntitlement(caller, src, { orgId: "org-a" }, { key: "agents.execute" }, NOW),
    ).rejects.toBeInstanceOf(AurelithError);
  });
});

describe("app check", () => {
  it("only enforces when configured to", () => {
    expect(() => assertAppCheck(undefined, false)).not.toThrow();
  });

  it("fails closed when enforcement is on", () => {
    expect(() => assertAppCheck(undefined, true)).toThrow(
      expect.objectContaining({ code: "APP_CHECK_FAILED" }),
    );
    expect(() => assertAppCheck({ appId: "app", token: "t" }, true)).not.toThrow();
  });
});
