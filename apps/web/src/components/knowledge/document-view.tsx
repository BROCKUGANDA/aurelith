"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ChevronGlyph, MemoryGlyph, RestrictedAccessGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/field";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCell, TableHeaderCell, TableShell } from "@/components/ui/table";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import type { OrgContext } from "@/lib/data/org-context";
import { useChunks, useDocument, useOrgContext } from "@/lib/data/hooks";
import { deleteDocument } from "@/lib/data/repositories/knowledge";
import { getDocumentDownloadUrl } from "@/lib/knowledge/upload";
import { toast } from "@/stores/toast-store";
import { formatBytes, formatTimestamp } from "@/lib/utils/date";
import { cn } from "@/lib/utils/cn";
import { DocumentVersionPanel, ImageUnderstandingPanel, VideoUnderstandingPanel } from "@/components/knowledge/media-understanding";

const PREVIEWABLE: Readonly<Record<string, true>> = {
  "application/pdf": true,
  "image/png": true,
  "image/jpeg": true,
  "image/webp": true,
};
const CHUNKS_PER_PAGE = 20;

export function DocumentView() {
  const params = useParams<{ id: string }>();
  const documentId = typeof params.id === "string" ? params.id : "";
  const { context, error: contextError } = useOrgContext();
  const queryClient = useQueryClient();

  const document = useDocument(context, documentId);
  const chunks = useChunks(context, documentId);

  const [page, setPage] = useState(1);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reason, setReason] = useState("");

  useEffect(() => {
    const record = document.data;
    if (record === null || record === undefined || record.storagePath === undefined) return;
    if (PREVIEWABLE[record.mimeType] !== true) return;
    let cancelled = false;
    void getDocumentDownloadUrl(record.storagePath)
      .then((url) => {
        if (!cancelled) setPreviewUrl(url);
      })
      .catch((error: unknown) => {
        if (!cancelled) setPreviewError(toAurelithError(error).definition.title);
      });
    return () => {
      cancelled = true;
    };
  }, [document.data]);

  const requireContext = (): OrgContext => {
    if (context === null) {
      throw new AurelithError("AUTH_DENIED", { context: { reason: "no_org_context" } });
    }
    return context;
  };

  const removeMutation = useMutation({
    mutationFn: () => deleteDocument(requireContext(), documentId),
    onSuccess: async (result) => {
      setDeleteOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["org", requireContext().orgId, "knowledge"] });
      toast.success(result.queued ? "Delete queued" : "Document deleted");
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Document" description="Document metadata, extracted text and preview." />
        {contextError === null ? (
          <WorkspaceRequired feature="Document view" />
        ) : (
          <ErrorState error={contextError} />
        )}
      </div>
    );
  }

  const record = document.data ?? null;
  const allChunks = chunks.data ?? [];
  const pageCount = Math.max(1, Math.ceil(allChunks.length / CHUNKS_PER_PAGE));
  const visible = allChunks.slice((page - 1) * CHUNKS_PER_PAGE, page * CHUNKS_PER_PAGE);
  const canPreview = record !== null && PREVIEWABLE[record.mimeType] === true;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={record?.fileName ?? "Document"}
        description="Metadata is server-owned; the client cannot change status, checksum or ingestion results."
        breadcrumbs={[
          { label: "Knowledge", href: "/app/knowledge" },
          { label: record?.fileName ?? documentId },
        ]}
        actions={
          <>
            <Link
              href="/app/knowledge"
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
            >
              <ChevronGlyph size={14} className="rotate-180" />
              Collections
            </Link>
            <Button
              variant="destructive"
              size="sm"
              disabled={!context.isAdmin}
              onClick={() => setDeleteOpen(true)}
              leadingIcon={<Trash2 aria-hidden="true" className="size-4" />}
            >
              Delete
            </Button>
          </>
        }
      />

      {document.isLoading ? (
        <Skeleton className="h-32" />
      ) : document.error !== null ? (
        <ErrorState error={document.error} />
      ) : record === null ? (
        <EmptyState
          icon={<RestrictedAccessGlyph size={20} />}
          title="Document not found"
          description="It may have been deleted, or it belongs to an organization you are not a member of."
        />
      ) : (
        <>
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-3">
              <div>
                <CardTitle>Metadata</CardTitle>
                <CardDescription>Written by the upload path and the ingestion pipeline.</CardDescription>
              </div>
              <StatusBadge status={record.status} />
            </CardHeader>
            <CardContent>
              <TableShell label="Document metadata">
                <tbody className="divide-y divide-line-subtle">
                  {[
                    ["Type", record.mimeType],
                    ["Size", formatBytes(record.sizeBytes)],
                    ["Collection", record.collectionId],
                    ["Checksum", record.checksum ?? "not recorded"],
                    ["Uploaded by", record.uploadedBy ?? "unknown"],
                    ["Created", record.createdAt === null ? "—" : formatTimestamp(record.createdAt)],
                    ["Last updated", record.updatedAt === null ? "—" : formatTimestamp(record.updatedAt)],
                    ["Chunks", String(record.chunkCount ?? allChunks.length)],
                    ["Indexed", record.indexedAt === null ? "not yet" : formatTimestamp(record.indexedAt)],
                    ["Failure code", record.failureCode ?? "none"],
                  ].map(([label, value]) => (
                    <tr key={label}>
                      <TableHeaderCell scope="row" className="w-40 text-ink-secondary">
                        {label}
                      </TableHeaderCell>
                      <TableCell className="font-mono text-caption break-all">{value}</TableCell>
                    </tr>
                  ))}
                </tbody>
              </TableShell>
              {record.status === "failed" ? (
                <div className="mt-3">
                  <ErrorState
                    compact
                    error={toAurelithError(
                      new Error(`Ingestion failed with ${record.failureCode ?? "an unknown code"}`),
                    )}
                  />
                  <p className="mt-2 text-caption text-ink-muted">
                    Re-ingestion is triggered by uploading the file again: the backend pipeline starts
                    on object finalize, and no client-side “retry ingest” exists. Re-uploading replaces
                    the object under the same document.
                  </p>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <DocumentVersionPanel orgId={context.orgId} documentId={documentId} />
            {record.mimeType.startsWith("image/") ? <ImageUnderstandingPanel orgId={context.orgId} documentId={documentId} /> : null}
            {record.mimeType.startsWith("video/") ? <VideoUnderstandingPanel context={context} documentId={documentId} collectionId={record.collectionId} /> : null}
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
            <Card className="flex flex-col">
              <CardHeader className="flex-row items-center justify-between">
                <div>
                  <CardTitle>Extracted text</CardTitle>
                  <CardDescription>
                    {allChunks.length} chunk(s), {CHUNKS_PER_PAGE} per page. Citations deep-link to
                    these anchors.
                  </CardDescription>
                </div>
                <MemoryGlyph size={16} className="text-ink-muted" />
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                {chunks.isLoading ? (
                  <Skeleton className="h-40" />
                ) : chunks.error !== null ? (
                  <ErrorState error={chunks.error} />
                ) : allChunks.length === 0 ? (
                  <EmptyState
                    compact
                    icon={<MemoryGlyph size={20} />}
                    title="No chunks yet"
                    description={
                      record.status === "indexed"
                        ? "The document is marked indexed but no chunks were returned — this is a contract breach worth reporting."
                        : "Extraction and chunking run after upload. Until then there is no text to show."
                    }
                  />
                ) : (
                  <>
                    <ol className="flex flex-col gap-2">
                      {visible.map((chunk) => (
                        <li
                          key={chunk.id}
                          id={`chunk-${chunk.id}`}
                          className={cn(
                            "scroll-mt-24 rounded-sm border border-line p-2.5",
                            "target:border-line-focus",
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                            <span className="font-mono">
                              #{chunk.ordinal ?? "?"} · {chunk.page === null ? "no page" : `page ${chunk.page}`}
                              {chunk.charStart === null || chunk.charEnd === null
                                ? ""
                                : ` · chars ${chunk.charStart}–${chunk.charEnd}`}
                            </span>
                            <a
                              href={`#chunk-${chunk.id}`}
                              className="text-accent-ink underline underline-offset-4"
                            >
                              anchor
                            </a>
                          </div>
                          <p className="mt-1 text-caption whitespace-pre-wrap text-ink-secondary">
                            {chunk.text}
                          </p>
                        </li>
                      ))}
                    </ol>
                    {pageCount > 1 ? (
                      <nav aria-label="Chunk pages" className="flex items-center justify-between gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={page <= 1}
                          onClick={() => setPage((current) => Math.max(1, current - 1))}
                        >
                          Previous
                        </Button>
                        <span className="font-mono text-caption text-ink-muted">
                          {page} / {pageCount}
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={page >= pageCount}
                          onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
                        >
                          Next
                        </Button>
                      </nav>
                    ) : null}
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Raw preview</CardTitle>
                <CardDescription>
                  Short-lived download URL; Storage rules allow member reads only.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {!canPreview ? (
                  <div className="rounded-sm border border-line bg-surface-secondary p-3 text-caption text-ink-secondary">
                    <p className="font-medium text-ink">No inline preview for this format.</p>
                    <p className="mt-1">
                      {record.mimeType} is not rendered in the browser. The extracted text on the left
                      is the readable representation; DOCX/XLSX conversion happens server-side during
                      ingestion.
                    </p>
                  </div>
                ) : previewError !== null ? (
                  <p className="text-caption text-danger">{previewError}</p>
                ) : previewUrl === null ? (
                  <Skeleton className="h-40" />
                ) : record.mimeType === "application/pdf" ? (
                  <object
                    data={previewUrl}
                    type="application/pdf"
                    aria-label={`PDF preview of ${record.fileName}`}
                    className="h-[420px] w-full rounded-sm border border-line"
                  >
                    <p className="p-3 text-caption text-ink-secondary">
                      The browser cannot render this PDF inline.{" "}
                      <a href={previewUrl} className="text-accent-ink underline underline-offset-4">
                        Open it directly
                      </a>
                      .
                    </p>
                  </object>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- signed Blob URL, not an optimizable asset
                  <img
                    src={previewUrl}
                    alt={`Preview of ${record.fileName}`}
                    className="max-h-[420px] w-full rounded-sm border border-line object-contain"
                  />
                )}
                <p className="text-[11px] text-ink-muted">
                  Preview URLs expire; regenerate by reloading this page.
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <Dialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete document"
        description="Admin only. The cleanup trigger removes chunks and the index; the Storage object is not removed by this action."
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={removeMutation.isPending}
              onClick={() => removeMutation.mutate()}
            >
              Delete document
            </Button>
          </>
        }
      >
        <Textarea
          label="Reason"
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          rows={2}
          maxLength={300}
          hint="Recorded with the operator's intent; the backend audit owns the authoritative log."
        />
        <p className="mt-2 flex items-center gap-1.5 text-caption text-ink-muted">
          <Badge tone="warning" size="sm">
            irreversible
          </Badge>
          This cannot be undone from the UI.
        </p>
      </Dialog>
    </div>
  );
}
