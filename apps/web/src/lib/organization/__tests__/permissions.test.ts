import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import { describeMemberError } from "@/lib/data/organization-repo";
import {
  SYSTEM_ROLES,
  lastOwnerBlocker,
  memberActions,
  permissionUnion,
  retentionEffect,
  roleDisplayName,
  seatState,
  type MemberLike,
} from "@/lib/organization/model";

const active = (uid: string, roleIds: string[]): MemberLike => ({
  uid,
  roleIds,
  status: "active",
});

describe("permission union", () => {
  it("expands the owner wildcard and never lists '*' as a permission", () => {
    const union = permissionUnion(["org.owner"]);
    expect(union.wildcard).toBe(true);
    expect(union.permissions).not.toContain("*");
    expect(union.labels).toEqual(["Owner"]);
  });

  it("unions every held role without duplicates", () => {
    const union = permissionUnion(["org.member", "project.viewer"]);
    expect(union.wildcard).toBe(false);
    expect(union.permissions).toEqual(
      [...SYSTEM_ROLES["org.member"].permissions, ...SYSTEM_ROLES["project.viewer"].permissions]
        .filter((value, index, all) => all.indexOf(value) === index)
        .sort(),
    );
    expect(new Set(union.permissions).size).toBe(union.permissions.length);
  });

  it("grants nothing for an unknown role instead of guessing", () => {
    const union = permissionUnion(["custom.missing"]);
    expect(union.wildcard).toBe(false);
    expect(union.permissions).toEqual([]);
  });

  it("resolves custom role documents when supplied", () => {
    const union = permissionUnion(["custom.auditor"], [
      { roleId: "custom.auditor", name: "Auditor", permissions: ["audit.read"] },
    ]);
    expect(union.permissions).toEqual(["audit.read"]);
  });

  it("labels custom roles by their id suffix", () => {
    expect(roleDisplayName("custom.auditor")).toBe("auditor");
  });
});

describe("last-owner guard", () => {
  it("blocks demoting the only active owner", () => {
    const members = [active("owner-1", ["org.owner"]), active("member-1", ["org.member"])];
    expect(lastOwnerBlocker(members, "owner-1", ["org.admin"])).toContain("only active owner");
  });

  it("blocks removing the only active owner", () => {
    const members = [active("owner-1", ["org.owner"])];
    expect(lastOwnerBlocker(members, "owner-1", "remove")).toContain("cannot be removed");
  });

  it("allows a demotion once another active owner exists", () => {
    const members = [
      active("owner-1", ["org.owner"]),
      active("owner-2", ["org.owner"]),
    ];
    expect(lastOwnerBlocker(members, "owner-1", ["org.admin"])).toBeNull();
  });

  it("ignores suspended owners when counting", () => {
    const members = [
      active("owner-1", ["org.owner"]),
      { uid: "owner-2", roleIds: ["org.owner"], status: "suspended" },
    ];
    expect(lastOwnerBlocker(members, "owner-1", "remove")).not.toBeNull();
  });

  it("does not block members who are not owners", () => {
    const members = [active("owner-1", ["org.owner"]), active("member-1", ["org.member"])];
    expect(lastOwnerBlocker(members, "member-1", ["org.viewer" as string])).toBeNull();
  });

  it("keeps the owner role an owner already holds", () => {
    const members = [active("owner-1", ["org.owner"])];
    expect(lastOwnerBlocker(members, "owner-1", ["org.owner"])).toBeNull();
  });
});

describe("member actions", () => {
  const members = [active("owner-1", ["org.owner"]), active("member-1", ["org.member"])];

  it("disables every action for a non-admin with the server reason", () => {
    const actions = memberActions({
      actorRoleIds: ["org.member"],
      actorUid: "member-1",
      member: members[1]!,
      members,
    });
    expect(actions.every((action) => !action.enabled)).toBe(true);
    expect(actions[0]!.reason).toContain("Only owners and admins");
  });

  it("prevents changing your own membership", () => {
    const actions = memberActions({
      actorRoleIds: ["org.owner"],
      actorUid: "owner-1",
      member: members[0]!,
      members,
    });
    expect(actions[0]!.enabled).toBe(false);
    expect(actions[0]!.reason).toContain("your own membership");
  });

  it("permits an admin to manage another member but not transfer to an owner", () => {
    const actions = memberActions({
      actorRoleIds: ["org.admin"],
      actorUid: "admin-9",
      member: members[1]!,
      members,
    });
    expect(actions[0]!.enabled).toBe(true);
    expect(actions[1]!.enabled).toBe(true);
    expect(actions[2]!.enabled).toBe(true);
  });
});

describe("seats and policy copy", () => {
  it("reports remaining seats and the at-limit flag", () => {
    expect(seatState(5, 5)).toMatchObject({ remaining: 0, atLimit: true });
    expect(seatState(3, 5)).toMatchObject({ remaining: 2, atLimit: false, label: "3 of 5 seats used" });
  });

  it("names the exact retention effect and the configured number of days", () => {
    expect(retentionEffect(30)).toContain("older than 30 days");
    expect(retentionEffect(30)).toContain("privacy/purge.ts");
  });
});

describe("member error mapping", () => {
  it("renders the last-owner refusal as a typed explanation, not a silent no-op", () => {
    const error = new AurelithError("AUTH_DENIED", { context: { reason: "last_owner" } });
    expect(describeMemberError(error, "fallback")).toContain("must keep one active owner");
  });

  it("falls back to the taxonomy message for other errors", () => {
    const error = new AurelithError("NETWORK_UNAVAILABLE");
    expect(describeMemberError(error, "fallback")).toBe(error.definition.explanation);
  });
});
