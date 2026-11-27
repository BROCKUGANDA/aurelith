"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { MemoryGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError } from "@/lib/domain/errors";
import { useCollections, useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { listDocuments } from "@/lib/data/repositories/knowledge";
import { buildKnowledgeGraph, isEmptyGraph } from "@/lib/knowledge/graph";

const COLUMN_WIDTH = 260;
const ROW_HEIGHT = 34;

/**
 * Relationship view built from stored links only: document → collection, plus
 * the chunk count the ingestion pipeline wrote. The SVG is a picture of the same
 * list rendered below it, which is the keyboard-navigable fallback.
 */
export function KnowledgeGraphSurface() {
  const { context, error } = useOrgContext();
  const collections = useCollections(context);
  const documents = useQuery({
    queryKey:
      context === null
        ? ["org", "none", "knowledge", "documents", "all"]
        : queryKeys.documents(context.orgId, null),
    enabled: context !== null,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return listDocuments(context, null);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Knowledge graph" description="Documents, collections and chunk counts." />
        {error === null ? <WorkspaceRequired feature="The knowledge graph" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const graph = buildKnowledgeGraph(
    documents.data?.items ?? [],
    collections.data?.items ?? [],
  );
  const loading = documents.isLoading || collections.isLoading;
  const failure = documents.error ?? collections.error;
  const height = Math.max(160, Math.max(graph.collections.length, graph.documents.length) * ROW_HEIGHT + 40);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Knowledge graph"
        description={`${context.orgName} · edges are the stored document→collection links. Semantic similarity edges are not drawn: no embeddings index is queryable from the browser.`}
        actions={
          <Badge tone="outline" size="sm">
            {graph.totals.documents} documents · {graph.totals.chunks} chunks
          </Badge>
        }
      />

      {loading ? (
        <Skeleton className="h-64" />
      ) : failure !== null ? (
        <ErrorState error={toAurelithError(failure, { context: { operation: "graph.build" } })} />
      ) : isEmptyGraph(graph) ? (
        <EmptyState
          icon={<MemoryGlyph size={20} />}
          title="Nothing to graph yet"
          description="No documents or collections exist in this organisation. The graph draws only stored relationships, so it stays empty until something is ingested."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Relationships</CardTitle>
              <CardDescription>
                Left: collections. Right: documents. A line exists only where{" "}
                <code className="font-mono">document.collectionId</code> points at that collection.
                {graph.totals.documentsWithoutReportedChunks === 0
                  ? ""
                  : ` ${graph.totals.documentsWithoutReportedChunks} document(s) have no reported chunk count yet.`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="w-full overflow-x-auto">
                <svg
                  role="img"
                  aria-label={`Knowledge graph: ${graph.totals.collections} collections, ${graph.totals.documents} documents, ${graph.edges.length} links, ${graph.totals.chunks} chunks.`}
                  width={COLUMN_WIDTH * 2 + 80}
                  height={height}
                  className="min-w-full"
                >
                  <title>Documents grouped by collection</title>
                  {graph.documents.map((document, index) => {
                    const collectionIndex = graph.collections.findIndex((node) => node.id === document.collectionId);
                    if (collectionIndex < 0) return null;
                    return (
                      <line
                        key={`edge-${document.id}`}
                        x1={COLUMN_WIDTH + 20}
                        y1={20 + index * ROW_HEIGHT + ROW_HEIGHT / 2}
                        x2={COLUMN_WIDTH + 60}
                        y2={20 + collectionIndex * ROW_HEIGHT + ROW_HEIGHT / 2}
                        stroke="var(--color-line-strong)"
                        strokeWidth={1}
                      />
                    );
                  })}
                  {graph.collections.map((node, index) => (
                    <g key={`collection-${node.id}`}>
                      <rect
                        x={0}
                        y={20 + index * ROW_HEIGHT}
                        width={COLUMN_WIDTH}
                        height={ROW_HEIGHT - 6}
                        rx={4}
                        fill="var(--color-surface-secondary)"
                        stroke="var(--color-line)"
                      />
                      <text x={10} y={20 + index * ROW_HEIGHT + 19} fontSize={12} fill="var(--color-text-secondary)">
                        {node.label} · {node.documentCount} docs · {node.chunkTotal} chunks
                      </text>
                    </g>
                  ))}
                  {graph.documents.map((document, index) => (
                    <g key={`document-${document.id}`}>
                      <rect
                        x={COLUMN_WIDTH + 60}
                        y={20 + index * ROW_HEIGHT}
                        width={COLUMN_WIDTH}
                        height={ROW_HEIGHT - 6}
                        rx={4}
                        fill="var(--color-surface-elevated)"
                        stroke="var(--color-line-subtle)"
                      />
                      <text
                        x={COLUMN_WIDTH + 70}
                        y={20 + index * ROW_HEIGHT + 19}
                        fontSize={12}
                        fill="var(--color-text-secondary)"
                      >
                        {document.label} · {document.chunkCount === null ? "chunks not reported" : `${document.chunkCount} chunks`}
                      </text>
                    </g>
                  ))}
                </svg>
              </div>
            </CardContent>
          </Card>

          <section aria-labelledby="graph-list" className="flex flex-col gap-3">
            <h2 id="graph-list" className="text-section text-ink">
              The same relationships as a list
            </h2>
            <p className="text-caption text-ink-muted">
              Every node and edge above is here in document order, so the graph is usable without a
              pointer or sight.
            </p>
            <ul className="flex flex-col gap-3">
              {graph.collections.map((node) => (
                <li key={`list-${node.id}`} className="rounded-md border border-line bg-surface p-3">
                  <p className="flex flex-wrap items-center gap-2 text-body text-ink">
                    <span className="font-medium">{node.label}</span>
                    <Badge tone="neutral" size="sm">
                      {node.documentCount} documents
                    </Badge>
                    <Badge tone="outline" size="sm">
                      {node.chunkTotal} chunks
                    </Badge>
                    {node.resolved ? null : (
                      <Badge tone="warning" size="sm">
                        collection record not readable
                      </Badge>
                    )}
                  </p>
                  {node.documentCount === 0 ? (
                    <p className="mt-1 text-caption text-ink-muted">No documents link to this collection.</p>
                  ) : (
                    <ul className="mt-2 flex flex-col gap-1">
                      {graph.documents
                        .filter((document) => document.collectionId === node.id)
                        .map((document) => (
                          <li key={`${node.id}-${document.id}`} className="text-caption">
                            <Link
                              href={`/app/documents/${document.id}`}
                              className="text-accent-ink underline underline-offset-4"
                            >
                              {document.label}
                            </Link>
                            <span className="ml-2 font-mono text-[11px] text-ink-muted">
                              {document.status} ·{" "}
                              {document.chunkCount === null ? "chunks not reported" : `${document.chunkCount} chunks`}
                            </span>
                          </li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle>What is not drawn</CardTitle>
          <CardDescription>Stated so an absent edge is not read as “no relationship”.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5 text-caption text-ink-muted">
          <p>
            · No semantic similarity edges: embeddings live in{" "}
            <code className="font-mono">knowledge_chunks</code>, and no vector index is queryable from
            the browser, so any similarity line would be invented.
          </p>
          <p>· No cross-organisation edges: the query is pinned to this organisation.</p>
          <p>
            · No agent, workflow or conversation nodes: those links are not stored on the document
            record, so drawing them would require guessing.
          </p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-3 text-caption">
        <Link href="/app/knowledge/documents" className="text-accent-ink underline underline-offset-4">
          Document index
        </Link>
        <Link href="/app/knowledge" className="text-accent-ink underline underline-offset-4">
          Collections
        </Link>
      </div>
    </div>
  );
}
