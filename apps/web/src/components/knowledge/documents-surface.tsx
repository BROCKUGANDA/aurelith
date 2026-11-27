"use client";

import { useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { DatabaseGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError } from "@/lib/domain/errors";
import { useCollections, useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { listDocuments } from "@/lib/data/repositories/knowledge";
import {
  DOCUMENT_INDEX_STATUSES,
  DOCUMENT_KINDS,
  KIND_LABEL,
  filterDocuments,
  kindOf,
  parseDocumentFilters,
  type DocumentKind,
} from "@/lib/knowledge/document-index";
import { formatBytes, formatRelativeTime } from "@/lib/utils/date";

const STATUS_TONE: Readonly<Record<string, "success" | "warning" | "danger" | "neutral" | "accent">> = {
  indexed: "success",
  processing: "accent",
  uploaded: "neutral",
  metadata_only: "neutral",
  entitlement_limited: "warning",
  failed: "danger",
};

export function KnowledgeDocumentsSurface() {
  const { context, error } = useOrgContext();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const filters = useMemo(() => parseDocumentFilters(new URLSearchParams(params.toString())), [params]);
  const collections = useCollections(context);

  const documents = useQuery({
    queryKey:
      context === null
        ? ["org", "none", "knowledge", "documents", "all"]
        : queryKeys.documents(context.orgId, filters.collectionId),
    enabled: context !== null,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return listDocuments(context, filters.collectionId);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Documents" description="Every document in this organisation, across collections." />
        {error === null ? <WorkspaceRequired feature="The document index" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const rows = filterDocuments(documents.data?.items ?? [], filters);
  const loaded = documents.data?.items.length ?? 0;

  const update = (key: "kind" | "status" | "collection", value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value === "") next.delete(key);
    else next.set(key, value);
    router.replace(`${pathname}${next.toString().length === 0 ? "" : `?${next.toString()}`}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Documents"
        description={`${context.orgName} · cross-collection index. Kind is derived from the stored MIME type; statuses are the ones the ingestion pipeline writes.`}
        actions={
          <Badge tone="outline" size="sm">
            {rows.length} of {loaded} loaded
          </Badge>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          label="Kind"
          value={filters.kind ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            update("kind", (DOCUMENT_KINDS as readonly string[]).includes(value) ? value : "");
          }}
          options={[
            { value: "", label: "All kinds" },
            ...DOCUMENT_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] })),
          ]}
        />
        <Select
          label="Status"
          value={filters.status ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            update("status", (DOCUMENT_INDEX_STATUSES as readonly string[]).includes(value) ? value : "");
          }}
          options={[
            { value: "", label: "All statuses" },
            ...DOCUMENT_INDEX_STATUSES.map((status) => ({ value: status, label: status })),
          ]}
        />
        <Select
          label="Collection"
          value={filters.collectionId ?? ""}
          onChange={(event) => update("collection", event.target.value)}
          options={[
            { value: "", label: "All collections" },
            ...(collections.data?.items ?? []).map((collection) => ({
              value: collection.id,
              label: collection.name,
            })),
          ]}
          hint="Applied by Firestore; the other two filters run in this browser."
        />
      </div>

      <p className="text-caption text-ink-muted">
        Collection is a Firestore predicate. Kind and status are applied in the browser to the loaded
        page (the list is capped at 200 rows and there is no composite index for{" "}
        <code className="font-mono">orgId + status</code> here), so “{rows.length} of {loaded}” is the
        honest count.
      </p>

      {documents.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : documents.error !== null ? (
        <ErrorState error={toAurelithError(documents.error, { context: { operation: "documents.index" } })} />
      ) : loaded === 0 ? (
        <EmptyState
          icon={<DatabaseGlyph size={20} />}
          title="No documents"
          description="Upload through Knowledge or Quick capture; nothing is seeded here."
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<DatabaseGlyph size={20} />}
          title="No loaded documents match these filters"
          description="Kind and status filter the loaded page. Clear a filter or change the collection."
        />
      ) : (
        <div className="w-full overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[48rem] border-collapse text-left text-body">
            <caption className="sr-only">Documents across collections</caption>
            <thead className="border-b border-line bg-surface-secondary/60">
              <tr>
                {["Document", "Kind", "Collection", "Status", "Chunks", "Size", "Updated"].map((column) => (
                  <th key={column} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((document) => (
                <tr key={document.id} className="hover:bg-surface-secondary/40">
                  <th scope="row" className="px-3 py-2.5 text-label font-normal text-ink-secondary">
                    <Link
                      href={`/app/documents/${document.id}`}
                      className="text-accent-ink underline underline-offset-4"
                    >
                      {document.fileName}
                    </Link>
                  </th>
                  <td className="px-3 py-2.5 text-caption text-ink-muted">
                    {KIND_LABEL[kindOf(document.mimeType) as DocumentKind]}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">{document.collectionId}</td>
                  <td className="px-3 py-2.5">
                    <Badge tone={STATUS_TONE[document.status] ?? "neutral"} size="sm">
                      {document.status}
                    </Badge>
                    {document.failureCode === null ? null : (
                      <span className="mt-1 block font-mono text-[11px] text-ink-muted">
                        {document.failureCode}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                    {document.chunkCount === null ? "not reported" : document.chunkCount}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                    {formatBytes(document.sizeBytes)}
                  </td>
                  <td className="px-3 py-2.5 text-caption text-ink-muted">
                    {document.updatedAt === null ? "not reported" : formatRelativeTime(document.updatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap gap-3 text-caption">
        <Link href="/app/knowledge/graph" className="text-accent-ink underline underline-offset-4">
          Relationship graph
        </Link>
        <Link href="/app/knowledge" className="text-accent-ink underline underline-offset-4">
          Collections and upload
        </Link>
        <Button variant="ghost" size="sm" onClick={() => router.replace(pathname)}>
          Clear filters
        </Button>
      </div>
      <p className="text-caption text-ink-muted">
        Status “metadata_only” means the file was ingested without extracted text (for example an image
        with no OCR); “entitlement_limited” means the plan refused extraction. Neither is a failure.
      </p>
    </div>
  );
}
