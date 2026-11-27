import { describe, expect, it, vi } from "vitest";
import { canAccessKnowledgeCollection, canAccessKnowledgeDocument, canEditKnowledgeCollection } from "../../src/knowledge/access";
import * as firebase from "../../src/lib/firebase";
import type { Caller } from "../../src/lib/authz";

vi.mock("../../src/lib/firebase", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/firebase")>(),
  getDb: vi.fn(),
}));

const member: Caller = {
  uid: "u1", emailVerified: true, platformAdmin: false, mfa: false,
  memberships: new Map([["org", { orgId: "org", uid: "u1", roleIds: ["org.member"], status: "active" }]]),
  roles: new Map(), permissions: new Map(),
};

describe("knowledge ACL", () => {
  it("denies an org member without a collection or document grant", async () => {
    expect(await canAccessKnowledgeCollection(member, "org", "col", { orgId: "org", shares: {} })).toBe(false);
  });

  it("honors direct and current team collection grants", async () => {
    expect(await canAccessKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { user_u1: { access: "view" } },
    })).toBe(true);
    expect(await canAccessKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { team_t1: { access: "view" } },
    }, async () => true)).toBe(true);
  });

  it("never treats a team key as a direct document grant", async () => {
    vi.mocked(firebase.getDb).mockReturnValue({
      collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({}) }) }) }),
      getAll: vi.fn().mockResolvedValue([]),
    } as never);
    expect(await canAccessKnowledgeDocument(member, "org", "doc", {
      orgId: "org", uploadedBy: "u2", shares: { team_t1: { access: "view" } },
    })).toBe(false);
  });

  it("checks current team membership and rejects non-members", async () => {
    expect(await canAccessKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { team_t1: { access: "view" } },
    }, async (teamId) => teamId === "t1")).toBe(true);
    expect(await canAccessKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { team_t1: { access: "view" } },
    }, async () => false)).toBe(false);
  });

  it("distinguishes edit grants from view grants for collection writes", async () => {
    expect(await canEditKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { user_u1: { access: "edit" } },
    })).toBe(true);
    expect(await canEditKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { user_u1: { access: "view" } },
    })).toBe(false);
    expect(await canEditKnowledgeCollection(member, "org", "col", {
      orgId: "org", shares: { team_t1: { access: "edit" } },
    }, async () => false)).toBe(false);
  });

  it("allows a document grant and uploader ownership but denies foreign documents", async () => {
    expect(await canAccessKnowledgeDocument(member, "org", "doc", {
      orgId: "org", uploadedBy: "u1", shares: {},
    })).toBe(true);
    expect(await canAccessKnowledgeDocument(member, "org", "doc", {
      orgId: "org", uploadedBy: "u2", shares: { user_u1: { access: "view" } },
    })).toBe(true);
    expect(await canAccessKnowledgeDocument(member, "org", "doc", {
      orgId: "org", uploadedBy: "u2", shares: {},
    })).toBe(false);
  });
});
