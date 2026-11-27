import { describe, expect, it } from "vitest";
import { reconcileUploadedObject } from "../../src/knowledge/reconcile";
import { createDocumentVersion, isVersionedChunkId } from "../../src/knowledge/versions";

describe("upload reconciliation", () => {
  it("records finalize-before-metadata as pending and completes when metadata arrives", async () => {
    const writes: Record<string, unknown>[] = [];
    const first = await reconcileUploadedObject({
      documentId: "doc", orgId: "org", storagePath: "orgs/org/documents/doc/a.md",
      document: null, write: async (data) => { writes.push(data); },
    });
    expect(first).toEqual({ status: "pending_metadata" });
    const second = await reconcileUploadedObject({
      documentId: "doc", orgId: "org", storagePath: "orgs/org/documents/doc/a.md",
      document: { orgId: "org", status: "uploaded" },
      write: async (data) => { writes.push(data); },
    });
    expect(second).toEqual({ status: "ready" });
    expect(writes[0]).toMatchObject({ status: "uploaded", failureCode: "UPLOAD_PENDING_METADATA" });
  });
});

describe("document versions", () => {
  it("allocates the next version and keeps v1 chunk ids compatible", () => {
    expect(createDocumentVersion(undefined)).toBe(1);
    expect(createDocumentVersion(1)).toBe(2);
    expect(isVersionedChunkId("doc:0", 1)).toBe(true);
    expect(isVersionedChunkId("doc:v2:0", 2)).toBe(true);
    expect(isVersionedChunkId("doc:v1:0", 2)).toBe(false);
  });
});
