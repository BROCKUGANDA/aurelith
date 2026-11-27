import { describe, expect, it } from "vitest";
import { buildKnowledgeGraph, isEmptyGraph } from "@/lib/knowledge/graph";
import type { CloudCollectionRecord, CloudDocumentRecord } from "@/lib/data/repositories/knowledge";

function collection(id: string, name: string): CloudCollectionRecord {
  return { id, orgId: "o_1", name, description: "", scope: "org", egressPolicy: "allow-cloud", status: "queryable", chunkCount: 0, createdBy: "u_1", createdAt: null, updatedAt: null } as CloudCollectionRecord;
}

function document(overrides: Partial<CloudDocumentRecord> & Pick<CloudDocumentRecord, "id">): CloudDocumentRecord {
  return {
    orgId: "o_1",
    collectionId: "c_1",
    fileName: "note.md",
    mimeType: "text/markdown",
    sizeBytes: 10,
    status: "indexed",
    checksum: null,
    chunkCount: 3,
    pageCount: null,
    failureCode: null,
    indexedAt: null,
    uploadedBy: "u_1",
    createdAt: null,
    updatedAt: null,
    ...overrides,
  } as CloudDocumentRecord;
}

describe("knowledge graph projection", () => {
  it("builds nodes and edges from the seeded fixture", () => {
    const graph = buildKnowledgeGraph(
      [
        document({ id: "d_1", collectionId: "c_1", fileName: "a.md", chunkCount: 4 }),
        document({ id: "d_2", collectionId: "c_1", fileName: "b.pdf", chunkCount: 6 }),
        document({ id: "d_3", collectionId: "c_2", fileName: "c.csv", chunkCount: null }),
      ],
      [collection("c_1", "Research"), collection("c_2", "Operations")],
    );

    expect(graph.totals).toEqual({
      collections: 2,
      documents: 3,
      chunks: 10,
      documentsWithoutReportedChunks: 1,
    });
    expect(graph.edges).toHaveLength(3);
    expect(graph.edges.find((edge) => edge.documentId === "d_2")).toEqual({
      documentId: "d_2",
      collectionId: "c_1",
    });
    const research = graph.collections.find((node) => node.id === "c_1");
    expect(research).toMatchObject({ documentCount: 2, chunkTotal: 10, resolved: true });
    const operations = graph.collections.find((node) => node.id === "c_2");
    expect(operations).toMatchObject({ documentCount: 1, chunkTotal: 0 });
  });

  it("keeps an unresolved collection node when a document references one that is not listed", () => {
    const graph = buildKnowledgeGraph([document({ id: "d_9", collectionId: "c_missing" })], []);
    expect(graph.collections).toHaveLength(1);
    expect(graph.collections[0]).toMatchObject({ id: "c_missing", resolved: false, documentCount: 1 });
  });

  it("includes empty collections as isolated nodes", () => {
    const graph = buildKnowledgeGraph([], [collection("c_3", "Empty")]);
    expect(graph.collections[0]).toMatchObject({ id: "c_3", documentCount: 0, chunkTotal: 0 });
    expect(graph.edges).toHaveLength(0);
    expect(isEmptyGraph(graph)).toBe(false);
  });

  it("reports an empty graph when there is no data at all", () => {
    const graph = buildKnowledgeGraph([], []);
    expect(isEmptyGraph(graph)).toBe(true);
    expect(graph.totals.documents).toBe(0);
  });
});
