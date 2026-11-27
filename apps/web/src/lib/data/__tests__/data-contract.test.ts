import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import { parseDoc, mapFirestoreError, toIso } from "@/lib/data/firestore-map";
import { resolveOrgContext } from "@/lib/data/org-context";
import { agentSchema, cloudDocumentSchema } from "@/lib/data/schemas";
import type { OrganizationMembership } from "@/stores/auth-store";

const membership = (overrides: Partial<OrganizationMembership>): OrganizationMembership => ({
  orgId: "org_a",
  name: "Northwind",
  slug: "northwind",
  plan: "pro",
  roleIds: ["org.member"],
  status: "active",
  ...overrides,
});

describe("org resolution fails closed", () => {
  it("refuses when there is no active membership", () => {
    expect(() => resolveOrgContext([], "uid_1")).toThrowError(
      expect.objectContaining({ code: "AUTH_DENIED" }),
    );
    expect(() =>
      resolveOrgContext([membership({ status: "invited" })], "uid_1"),
    ).toThrowError(expect.objectContaining({ code: "AUTH_DENIED" }));
  });

  it("refuses an org id the caller does not belong to", () => {
    expect(() =>
      resolveOrgContext([membership({})], "uid_1", "org_other"),
    ).toThrowError(expect.objectContaining({ code: "AUTH_DENIED" }));
  });

  it("resolves the requested org and derives admin/contributor from roles", () => {
    const organizations = [
      membership({ orgId: "org_a" }),
      membership({ orgId: "org_b", name: "Other", roleIds: ["org.admin"] }),
    ];
    const context = resolveOrgContext(organizations, "uid_1", "org_b");
    expect(context.orgId).toBe("org_b");
    expect(context.actorUid).toBe("uid_1");
    expect(context.isAdmin).toBe(true);
    expect(context.isContributor).toBe(true);
  });

  it("treats a viewer as neither admin nor contributor", () => {
    const context = resolveOrgContext([membership({ roleIds: ["project.viewer"] })], "uid_1");
    expect(context.isAdmin).toBe(false);
    expect(context.isContributor).toBe(false);
  });
});

describe("Firestore reads are parsed, never cast", () => {
  it("converts Timestamp-like values to ISO", () => {
    expect(toIso({ toDate: () => new Date("2026-01-02T03:04:05.000Z") })).toBe(
      "2026-01-02T03:04:05.000Z",
    );
    expect(toIso(1_700_000_000_000)).toBe(new Date(1_700_000_000_000).toISOString());
    expect(toIso("nonsense")).toBeNull();
  });

  it("parses a valid document and keeps the id", () => {
    const parsed = parseDoc(cloudDocumentSchema, {
      id: "doc_1",
      schemaName: "documents",
      data: {
        orgId: "org_a",
        collectionId: "col_1",
        fileName: "contract.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        status: "indexed",
        chunkCount: 3,
        createdAt: { toDate: () => new Date("2026-01-01T00:00:00.000Z") },
        extraField: "ignored",
      },
    });
    expect(parsed.id).toBe("doc_1");
    expect(parsed.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(parsed.failureCode).toBeNull();
  });

  it("surfaces a schema mismatch as a typed error listing field paths only", () => {
    try {
      parseDoc(agentSchema, {
        id: "agent_1",
        schemaName: "agents",
        data: { orgId: "org_a", name: "x", status: "published", createdBy: "u" },
      });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AurelithError);
      const typed = error as AurelithError;
      expect(typed.code).toBe("INTERNAL_ERROR");
      expect(typed.context["reason"]).toBe("schema_mismatch");
      expect(typed.context["schema"]).toBe("agents");
      expect(String(typed.context["fields"])).toContain("status");
      // Values never leak into the context.
      expect(JSON.stringify(typed.context)).not.toContain("published");
    }
  });

  it("maps transport errors without inventing codes", () => {
    expect(mapFirestoreError({ code: "unavailable" }, "list").code).toBe("NETWORK_UNAVAILABLE");
    expect(mapFirestoreError({ code: "permission-denied" }, "list").code).toBe("AUTH_DENIED");
    expect(mapFirestoreError({ code: "failed-precondition" }, "list").context["reason"]).toBe(
      "missing_index",
    );
    expect(mapFirestoreError(new Error("boom"), "list").code).toBe("INTERNAL_ERROR");
  });
});
