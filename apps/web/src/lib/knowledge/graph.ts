import type { CloudCollectionRecord, CloudDocumentRecord } from "@/lib/data/repositories/knowledge";

/**
 * Relationship projection for the knowledge graph.
 *
 * Edges come from exactly two real facts: `document.collectionId` (the stored
 * link) and the chunk count the ingestion pipeline wrote. Nothing here computes
 * similarity, distance or "related" edges — no embeddings index is queryable
 * from the browser, so such an edge would be invented.
 */
export interface GraphCollectionNode {
  readonly id: string;
  readonly label: string;
  /** False when a document references a collection that is not in the list. */
  readonly resolved: boolean;
  readonly documentCount: number;
  readonly chunkTotal: number;
}

export interface GraphDocumentNode {
  readonly id: string;
  readonly label: string;
  readonly collectionId: string;
  /** `null` means the pipeline has not reported a chunk count yet. */
  readonly chunkCount: number | null;
  readonly status: string;
}

export interface GraphEdge {
  readonly documentId: string;
  readonly collectionId: string;
}

export interface KnowledgeGraph {
  readonly collections: readonly GraphCollectionNode[];
  readonly documents: readonly GraphDocumentNode[];
  readonly edges: readonly GraphEdge[];
  readonly totals: {
    readonly collections: number;
    readonly documents: number;
    readonly chunks: number;
    readonly documentsWithoutReportedChunks: number;
  };
}

export function buildKnowledgeGraph(
  documents: readonly CloudDocumentRecord[],
  collections: readonly CloudCollectionRecord[],
): KnowledgeGraph {
  const byId = new Map<string, CloudCollectionRecord>();
  for (const collection of collections) byId.set(collection.id, collection);

  const documentNodes: GraphDocumentNode[] = documents
    .map((document) => ({
      id: document.id,
      label: document.fileName,
      collectionId: document.collectionId,
      chunkCount: document.chunkCount,
      status: document.status,
    }))
    .sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));

  const collectionIds = new Set<string>([...collections.map((collection) => collection.id)]);
  for (const document of documents) collectionIds.add(document.collectionId);

  const collectionNodes: GraphCollectionNode[] = [...collectionIds]
    .map((id) => {
      const known = byId.get(id);
      const members = documentNodes.filter((document) => document.collectionId === id);
      const chunkTotal = members.reduce((total, document) => total + (document.chunkCount ?? 0), 0);
      return {
        id,
        label: known?.name ?? id,
        resolved: known !== undefined,
        documentCount: members.length,
        chunkTotal,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));

  const edges: GraphEdge[] = documentNodes.map((document) => ({
    documentId: document.id,
    collectionId: document.collectionId,
  }));

  const chunks = documentNodes.reduce((total, document) => total + (document.chunkCount ?? 0), 0);
  const documentsWithoutReportedChunks = documentNodes.filter((document) => document.chunkCount === null).length;

  return {
    collections: collectionNodes,
    documents: documentNodes,
    edges,
    totals: {
      collections: collectionNodes.length,
      documents: documentNodes.length,
      chunks,
      documentsWithoutReportedChunks,
    },
  };
}

export function isEmptyGraph(graph: KnowledgeGraph): boolean {
  return graph.documents.length === 0 && graph.collections.length === 0;
}
