import { describe, expect, it } from "vitest";
import { documentStoragePath, reconcileDocumentUpload, uploadDocumentWithMetadata } from "../upload";

describe("durable upload ordering", () => {
  it("routes images to the existing image ingestion prefix", () => {
    expect(documentStoragePath("org", "doc", "receipt.png", "image/png")).toBe("orgs/org/images/doc/receipt.png");
  });
  it("writes complete metadata before starting the Storage upload", async () => {
    const events: string[] = [];
    await uploadDocumentWithMetadata({
      documentId: "doc-1", orgId: "org-1", collectionId: "col-1", fileName: "a.md",
      mimeType: "text/markdown", sizeBytes: 10, checksum: "a".repeat(64), uploadedBy: "u1",
      storagePath: "orgs/org-1/documents/doc-1/a.md",
    }, new File(["hello"], "a.md", { type: "text/markdown" }), undefined,
    async () => { events.push("upload"); return { storagePath: "orgs/org-1/documents/doc-1/a.md", bytes: 10 }; },
    async () => { events.push("metadata"); });
    expect(events).toEqual(["metadata", "upload"]);
  });

  it("retries a finalized object whose metadata was missing", async () => {
    const result = await reconcileDocumentUpload({
      documentId: "doc-1", orgId: "org-1", collectionId: "col-1", fileName: "a.md",
      mimeType: "text/markdown", sizeBytes: 10, checksum: "a".repeat(64), uploadedBy: "u1",
      storagePath: "orgs/org-1/documents/doc-1/a.md",
    }, async () => ({ status: "indexed" }));
    expect(result).toEqual({ status: "indexed" });
  });
});
