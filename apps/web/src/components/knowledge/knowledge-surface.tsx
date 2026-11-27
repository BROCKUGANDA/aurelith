"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import {
  ContextGlyph,
  DatabaseGlyph,
  MemoryGlyph,
  PlusGlyph,
  SearchGlyph,
  UploadGlyph,
} from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, SearchInput, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/slider";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import {
  AurelithError,
  toAurelithError,
  type AurelithError as AurelithErrorType,
} from "@/lib/domain/errors";
import type { OrgContext } from "@/lib/data/org-context";
import { useCollections, useDocuments, useOrgContext } from "@/lib/data/hooks";
import {
  createCollection,
  deleteCollection,
  deleteDocument,
  getDocument,
  renameCollection,
} from "@/lib/data/repositories/knowledge";
import { documentStoragePath, reconcileDocumentUpload, sha256Hex, uploadDocumentWithMetadata } from "@/lib/knowledge/upload";
import {
  buildGroundedPrompt,
  citationLinks,
  degradedReasonLabels,
  retrieveKnowledge,
  type RetrievalMode,
} from "@/lib/knowledge/retrieve";
import { resolveRetrievalEgress, type EnforcedRetrievalResponse } from "@/lib/inference/egress";
import { hybridInferenceClient } from "@/lib/inference/hybrid-client";
import { useExecutionStore } from "@/stores/execution-store";
import { toast } from "@/stores/toast-store";
import { useActorId } from "@/stores/auth-store";
import { formatBytes, formatRelativeTime } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";
import { cn } from "@/lib/utils/cn";

interface UploadItem {
  readonly id: string;
  readonly file: File;
  status: "queued" | "uploading" | "processing" | "indexed" | "metadata_only" | "entitlement_limited" | "failed" | "cancelled";
  progress: number;
  error: AurelithErrorType | null;
  cancel: (() => void) | null;
}

const RETRIEVAL_OPTIONS = [
  { value: "auto" as const, label: "Auto" },
  { value: "lexical" as const, label: "Lexical" },
  { value: "semantic" as const, label: "Semantic" },
];

export function KnowledgeSurface({
  initialCollectionId = null,
}: {
  initialCollectionId?: string | null;
}) {
  const { context, error: contextError } = useOrgContext();
  const actorUid = useActorId();
  const queryClient = useQueryClient();
  const executionMode = useExecutionStore((state) => state.mode);

  const collections = useCollections(context);
  const [selectedCollection, setSelectedCollection] = useState<string | null>(initialCollectionId);
  const documents = useDocuments(context, selectedCollection);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [egress, setEgress] = useState<"local-only" | "allow-cloud">("allow-cloud");
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const uploadInput = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState("documents");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<RetrievalMode>("auto");
  const [retrieval, setRetrieval] = useState<EnforcedRetrievalResponse | null>(null);
  const [retrievalError, setRetrievalError] = useState<AurelithErrorType | null>(null);
  const [searching, setSearching] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const retrievalBusyRef = useRef(false);
  const retrievalRunRef = useRef(0);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["org", requireContext().orgId, "knowledge"] });
  };

  const requireContext = (): OrgContext => {
    if (context === null) {
      throw new AurelithError("AUTH_DENIED", { context: { reason: "no_org_context" } });
    }
    return context;
  };

  const createMutation = useMutation({
    mutationFn: () =>
      createCollection(requireContext(), { name, description, egressPolicy: egress }),
    onSuccess: async (result) => {
      setCreateOpen(false);
      setName("");
      setDescription("");
      setSelectedCollection(result.id);
      await invalidate();
      toast.success(
        result.queued ? "Collection queued" : "Collection created",
        result.queued ? "Firestore was unreachable; the write is in the outbox." : name,
      );
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      setFormError(`${normalized.definition.title}. ${normalized.definition.recovery}`);
    },
  });

  const renameMutation = useMutation({
    mutationFn: () => {
      if (renameTarget === null) throw new Error("no target");
      return renameCollection(requireContext(), renameTarget.id, renameValue);
    },
    onSuccess: async () => {
      setRenameTarget(null);
      await invalidate();
      toast.success("Collection renamed");
    },
    onError: (error: unknown) => toast.error(toAurelithError(error).definition.title),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (deleteTarget === null) throw new Error("no target");
      return deleteCollection(requireContext(), deleteTarget.id);
    },
    onSuccess: async (result) => {
      setDeleteTarget(null);
      setDeleteReason("");
      setSelectedCollection(null);
      await invalidate();
      toast.success(result.queued ? "Delete queued" : "Collection deleted");
    },
    onError: (error: unknown) => {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  const startUploads = (files: FileList | null) => {
    if (files === null || files.length === 0) return;
    if (selectedCollection === null) {
      toast.warning("Select a collection", "Documents belong to exactly one collection.");
      return;
    }

    const collectionId = selectedCollection;
    for (const file of Array.from(files)) {
      const id = newId();
      const item: UploadItem = {
        id,
        file,
        status: "queued",
        progress: 0,
        error: null,
        cancel: null,
      };
      setUploads((current) => [...current, item]);
      void runUpload(item, collectionId);
    }
  };

  const runUpload = async (item: UploadItem, collectionId: string) => {
    const documentId = newId();
    const set = (patch: Partial<UploadItem>) =>
      setUploads((current) =>
        current.map((entry) => (entry.id === item.id ? { ...entry, ...patch } : entry)),
      );

    try {
      const checksum = await sha256Hex(item.file);
      const storagePath = documentStoragePath(ctx.orgId, documentId, item.file.name, item.file.type);
      const metadata = {
        documentId, collectionId, fileName: item.file.name, mimeType: item.file.type,
        sizeBytes: item.file.size, checksum, storagePath, uploadedBy: actorUid, orgId: ctx.orgId,
      };
      let uploadedStatus: "processing" | "indexed" = "processing";
      try {
        await uploadDocumentWithMetadata(metadata, item.file,
          (fraction) => set({ status: "uploading", progress: fraction }));
      } catch {
        // The object may have finalized even when the client observed a failure.
        // Reconcile by durable id/path instead of starting a duplicate upload.
        const recovered = await reconcileDocumentUpload<{ status: string }>(metadata);
        if (recovered.status === "indexed") uploadedStatus = "indexed";
      }
      set({ status: uploadedStatus, progress: 1 });
      await invalidate();
      if (uploadedStatus === "indexed") return;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const record = await getDocument(ctx, documentId);
        if (record === null) continue;
        if (record.status === "indexed" || record.status === "metadata_only" || record.status === "entitlement_limited") {
          set({ status: record.status });
          await invalidate();
          return;
        }
        if (record.status === "failed") {
          set({ status: "failed", error: new AurelithError("DOCUMENT_PROCESSING_FAILED", { context: { documentId, failureCode: record.failureCode } }) });
          return;
        }
      }
      toast.info("Document is still processing", "The backend has not reported a terminal status yet; refresh the document index to check again.");
    } catch (error) {
      set({ status: "failed", error: toAurelithError(error) });
    }
  };

  const runRetrieval = async (withAnswer: boolean) => {
    if (query.trim().length < 2 || retrievalBusyRef.current) return;
    retrievalBusyRef.current = true;
    const runId = ++retrievalRunRef.current;
    const isCurrent = () => runId === retrievalRunRef.current;
    setSearching(true);
    setRetrievalError(null);
    setRetrieval(null);
    setAnswer(withAnswer ? "" : null);

    try {
      const response = await retrieveKnowledge({
        orgId: ctx.orgId,
        query,
        mode,
        k: 8,
        ...(selectedCollection === null ? {} : { collectionId: selectedCollection }),
      });
      if (!isCurrent()) return;
      // Fail closed: if any contributing chunk's collection policy cannot be
      // established, nothing grounds an answer — the request is refused before
      // a prompt is built.
      const enforced = await resolveRetrievalEgress({ orgId: ctx.orgId, response });
      if (!isCurrent()) return;
      if (!enforced.ok) {
        setRetrievalError(enforced.error);
        return;
      }
      setRetrieval(enforced.value);

      if (withAnswer) {
        if (enforced.value.results.length === 0) {
          setAnswer("No chunks matched, so there is nothing to ground an answer in.");
          return;
        }
        setAnswering(true);
        const controller = new AbortController();
        abortRef.current = controller;
        const result = await hybridInferenceClient.generateStream(
          {
            prompt: buildGroundedPrompt({ question: query, results: enforced.value.results }),
            model: "gemini-3.8-flash",
            mode: executionMode,
            // Local-only content pins the run to the on-device model; cloud is
            // never attempted, and `recording` makes the server the gate.
            egress: enforced.value.egress,
            recording: { orgId: ctx.orgId },
            signal: controller.signal,
            systemInstruction:
              "You answer strictly from the provided numbered context and cite with [n]. Never add facts that are not in the ctx.",
          },
          (delta) => {
            if (isCurrent()) setAnswer((current) => `${current ?? ""}${delta}`);
          },
        );
        if (!isCurrent()) return;
        if (!result.ok) {
          setRetrievalError(result.error);
          setAnswer(null);
        }
      }
    } catch (error) {
      if (isCurrent()) setRetrievalError(toAurelithError(error));
    } finally {
      if (isCurrent()) {
        retrievalBusyRef.current = false;
        setSearching(false);
        setAnswering(false);
        abortRef.current = null;
      }
    }
  };

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Knowledge"
          description="Collections, documents and grounded retrieval for this workspace."
        />
        {contextError === null ? (
          <WorkspaceRequired feature="Knowledge" />
        ) : (
          <ErrorState error={contextError} />
        )}
      </div>
    );
  }

  const ctx = context;

  const documentNames = new Map((documents.data?.items ?? []).map((doc) => [doc.id, doc.fileName]));
  const citations = retrieval === null ? [] : citationLinks(retrieval);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Knowledge"
        description={`${ctx.orgName} · collections and documents are server records; ingestion runs on the backend.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/app/knowledge/documents">
              <Button size="sm" variant="secondary">
                Document index
              </Button>
            </Link>
            <Link href="/app/knowledge/graph">
              <Button size="sm" variant="secondary">
                Graph
              </Button>
            </Link>
            <Button
              size="sm"
              onClick={() => setCreateOpen(true)}
              disabled={!ctx.isContributor}
              leadingIcon={<PlusGlyph size={16} />}
            >
              New collection
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        <Card className="flex max-h-[70dvh] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-line-subtle px-3 py-2">
            <span className="text-caption font-medium text-ink-secondary">Collections</span>
            <span className="font-mono text-[11px] text-ink-muted">
              {collections.data?.items.length ?? "—"}
            </span>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {collections.isLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : collections.error !== null ? (
              <ErrorState error={collections.error} compact />
            ) : (collections.data?.items.length ?? 0) === 0 ? (
              <p className="px-2 py-6 text-center text-caption text-ink-muted">
                No collections yet. A contributor can create one.
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                <li>
                  <button
                    type="button"
                    onClick={() => setSelectedCollection(null)}
                    aria-current={selectedCollection === null ? "true" : undefined}
                    className={cn(
                      "w-full rounded-sm px-2 py-2 text-left text-body",
                      selectedCollection === null
                        ? "bg-accent-selected text-ink"
                        : "text-ink-secondary hover:bg-surface-secondary",
                    )}
                  >
                    All documents
                  </button>
                </li>
                {(collections.data?.items ?? []).map((collection) => (
                  <li key={collection.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => setSelectedCollection(collection.id)}
                      aria-current={selectedCollection === collection.id ? "true" : undefined}
                      className={cn(
                        "w-full rounded-sm px-2 py-2 pr-14 text-left",
                        selectedCollection === collection.id
                          ? "bg-accent-selected"
                          : "hover:bg-surface-secondary",
                      )}
                    >
                      <span className="block truncate text-body text-ink">{collection.name}</span>
                      <span className="block text-[11px] text-ink-muted">
                        {collection.chunkCount} chunks · {collection.status}
                      </span>
                    </button>
                    <span className="absolute top-2 right-1 flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                      <IconButton
                        label={`Rename ${collection.name}`}
                        size="sm"
                        icon={<ContextGlyph size={14} />}
                        disabled={!ctx.isContributor}
                        onClick={() => {
                          setRenameTarget({ id: collection.id, name: collection.name });
                          setRenameValue(collection.name);
                        }}
                      />
                      <IconButton
                        label={`Delete ${collection.name}`}
                        size="sm"
                        icon={<Trash2 aria-hidden="true" className="size-4" />}
                        disabled={!ctx.isAdmin}
                        onClick={() =>
                          setDeleteTarget({ id: collection.id, name: collection.name })
                        }
                      />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {collections.data?.fromCache === true ? (
            <p className="border-t border-line-subtle px-3 py-2 text-[11px] text-ink-muted">
              <Badge tone="warning" size="sm">
                cached
              </Badge>{" "}
              Firestore unreachable
              {collections.data.cachedAt === null
                ? ""
                : ` · cached ${formatRelativeTime(collections.data.cachedAt)}`}
            </p>
          ) : null}
        </Card>

        <div className="flex flex-col gap-4">
          <Tabs
            ariaLabel="Knowledge views"
            value={tab}
            onValueChange={setTab}
            panelId="knowledge-panel"
            items={[
              { id: "documents", label: "Documents", icon: <MemoryGlyph size={14} /> },
              { id: "retrieval", label: "Search & Ask", icon: <SearchGlyph size={14} /> },
            ]}
          />

          {tab === "documents" ? (
            <>
              <Card>
                <CardHeader className="flex-row items-start justify-between gap-3">
                  <div>
                    <CardTitle>Upload</CardTitle>
                    <CardDescription>
                      PDF, DOCX, XLSX, TXT, MD, CSV, PNG, JPEG, WEBP · under 50 MiB ·
                      <code className="ml-1 font-mono">
                        orgs/{"{org}"}/documents/{"{id}"}/{"{file}"}
                      </code>
                    </CardDescription>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => uploadInput.current?.click()}
                    disabled={!ctx.isContributor || selectedCollection === null}
                    leadingIcon={<UploadGlyph size={16} />}
                  >
                    Choose files
                  </Button>
                  <input
                    ref={uploadInput}
                    type="file"
                    multiple
                    className="sr-only"
                    tabIndex={-1}
                    onChange={(event) => {
                      startUploads(event.currentTarget.files);
                      event.currentTarget.value = "";
                    }}
                  />
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {selectedCollection === null ? (
                    <p className="text-caption text-ink-muted">
                      Select a collection first — a document must belong to exactly one.
                    </p>
                  ) : null}
                  {uploads.length === 0 ? (
                    <p className="text-caption text-ink-muted">
                      Uploads go directly to Storage; the backend triggers extraction, chunking and
                      embedding, then moves the status to indexed or failed.
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {uploads.map((item) => (
                        <li key={item.id} className="rounded-sm border border-line p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-caption text-ink">{item.file.name}</span>
                            <span className="flex items-center gap-2">
                              <StatusBadge status={item.status} />
                              <span className="font-mono text-[11px] text-ink-muted">
                                {formatBytes(item.file.size)}
                              </span>
                            </span>
                          </div>
                          {item.status === "uploading" ? (
                            <Progress
                              label="Uploading"
                              value={Math.round(item.progress * 100)}
                              size="sm"
                              className="mt-2"
                            />
                          ) : null}
                          {item.error === null ? null : (
                            <ErrorState error={item.error} compact className="mt-2" />
                          )}
                          {item.status === "uploading" && item.cancel !== null ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="mt-1"
                              onClick={() => item.cancel?.()}
                            >
                              Cancel
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex-row items-center justify-between">
                  <div>
                    <CardTitle>Documents</CardTitle>
                    <CardDescription>
                      Status is written by the ingestion pipeline, never by the client.
                    </CardDescription>
                  </div>
                  <DatabaseGlyph size={16} className="text-ink-muted" />
                </CardHeader>
                <CardContent>
                  {documents.isLoading ? (
                    <Skeleton className="h-10" />
                  ) : documents.error !== null ? (
                    <ErrorState error={documents.error} />
                  ) : (documents.data?.items.length ?? 0) === 0 ? (
                    <EmptyState
                      compact
                      icon={<MemoryGlyph size={20} />}
                      title="No documents"
                      description="Upload a supported file into a collection. The row appears immediately with status uploaded, then processing."
                    />
                  ) : (
                    <ul className="flex flex-col divide-y divide-line-subtle">
                      {(documents.data?.items ?? []).map((document) => (
                        <li
                          key={document.id}
                          className="flex items-center justify-between gap-3 py-2"
                        >
                          <Link
                            href={`/app/documents/${document.id}`}
                            className="flex min-w-0 flex-col rounded-sm hover:underline"
                          >
                            <span className="truncate text-body text-ink">{document.fileName}</span>
                            <span className="text-[11px] text-ink-muted">
                              {formatBytes(document.sizeBytes)} · {document.mimeType} ·{" "}
                              {document.chunkCount ?? 0} chunks ·{" "}
                              {document.indexedAt === null
                                ? formatRelativeTime(document.createdAt ?? "")
                                : `indexed ${formatRelativeTime(document.indexedAt)}`}
                            </span>
                          </Link>
                          <div className="flex shrink-0 items-center gap-2">
                            {document.failureCode === null ? null : (
                              <Badge tone="danger" size="sm">
                                {document.failureCode}
                              </Badge>
                            )}
                            <StatusBadge status={document.status} />
                            <IconButton
                              label={`Delete ${document.fileName}`}
                              size="sm"
                              icon={<Trash2 aria-hidden="true" className="size-4" />}
                              disabled={!ctx.isAdmin}
                              onClick={() => {
                                void deleteDocument(context, document.id)
                                  .then(async () => {
                                    await invalidate();
                                    toast.success("Document deleted");
                                  })
                                  .catch((error: unknown) => {
                                    const normalized = toAurelithError(error);
                                    toast.error(
                                      normalized.definition.title,
                                      normalized.definition.recovery,
                                    );
                                  });
                              }}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>Retrieve</CardTitle>
                  <CardDescription>
                    Calls <code className="font-mono">retrieveKnowledge</code>. Auto degrades to
                    lexical when embeddings are missing, and says so.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <SearchInput
                    label="Query"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    onClear={() => setQuery("")}
                    placeholder="e.g. termination notice period"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <SegmentedControl
                      ariaLabel="Retrieval mode"
                      size="sm"
                      options={RETRIEVAL_OPTIONS}
                      value={mode}
                      onValueChange={setMode}
                    />
                    <Button
                      size="sm"
                      loading={searching}
                      disabled={query.trim().length < 2 || searching || answering}
                      onClick={() => void runRetrieval(false)}
                    >
                      Search
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={answering}
                      disabled={query.trim().length < 2 || searching || answering}
                      onClick={() => void runRetrieval(true)}
                    >
                      Search + Ask
                    </Button>
                    {answering ? (
                      <Button size="sm" variant="ghost" onClick={() => abortRef.current?.abort()}>
                        Stop
                      </Button>
                    ) : null}
                  </div>
                  {retrievalError === null ? null : <ErrorState error={retrievalError} />}
                  {retrievalError?.context["egress"] === "local-only" ? (
                    <p className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2 text-caption text-ink">
                      The matching chunks include a local-only collection, so cloud models are not
                      available for this answer and nothing was sent to one. Install/start the
                      on-device model (Chrome 138+ Prompt API) and set execution mode to hybrid or
                      local to ask again.
                    </p>
                  ) : null}
                  {retrieval === null ? null : (
                    <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
                      <Badge tone={retrieval.mode === "semantic" ? "accent" : "neutral"} size="sm">
                        {retrieval.mode}
                      </Badge>
                      {retrieval.egress === "local-only" ? (
                        <Badge tone="warning" size="sm">
                          local-only egress
                        </Badge>
                      ) : null}
                      <span>
                        {retrieval.results.length} of {retrieval.candidateCount} chunks ·{" "}
                        {retrieval.embeddedCount} embedded
                      </span>
                      {retrieval.degraded ? (
                        <Badge tone="warning" size="sm">
                          degraded: {retrieval.reason ?? "unknown"}
                        </Badge>
                      ) : null}
                    </div>
                  )}
                  {retrieval?.degraded === true ? (
                    <p className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2 text-caption text-ink">
                      {degradedReasonLabels[retrieval.reason ?? ""] ??
                        "Retrieval ran in a reduced mode."}{" "}
                      Results below are real, but ranking is weaker.
                    </p>
                  ) : null}
                </CardContent>
              </Card>

              {answer === null ? null : (
                <Card>
                  <CardHeader className="flex-row items-center justify-between">
                    <CardTitle>Grounded answer</CardTitle>
                    <Badge tone="outline" size="sm">
                      cites {citations.length} chunks
                    </Badge>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <p className="text-body whitespace-pre-wrap text-ink">{answer}</p>
                    <ol className="flex flex-col gap-1 text-caption">
                      {citations.map((citation) => (
                        <li key={citation.chunkId}>
                          <Link
                            href={citation.href}
                            className="text-accent-ink underline underline-offset-4"
                          >
                            [{citation.index}]{" "}
                            {documentNames.get(citation.documentId) ?? citation.documentId}
                            {citation.page === null
                              ? ` · chars ${citation.charStart}–${citation.charEnd}`
                              : ` · page ${citation.page}`}
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle>Ranked chunks</CardTitle>
                  <span className="text-caption text-ink-muted">
                    {retrieval?.results.length ?? 0}
                  </span>
                </CardHeader>
                <CardContent>
                  {retrieval === null ? (
                    <EmptyState
                      compact
                      icon={<SearchGlyph size={20} />}
                      title="No query yet"
                      description="Search returns scored chunks with a deep link to the exact document offset."
                    />
                  ) : retrieval.results.length === 0 ? (
                    <EmptyState
                      compact
                      icon={<SearchGlyph size={20} />}
                      title="No matching chunks"
                      description="Try a broader query, a different mode, or confirm ingestion finished for this collection."
                    />
                  ) : (
                    <ol className="flex flex-col gap-2">
                      {retrieval.results.map((result, index) => (
                        <li key={result.chunkId} className="rounded-sm border border-line p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Link
                              href={`/app/documents/${result.documentId}#chunk-${result.chunkId}`}
                              className="text-caption font-medium text-accent-ink underline underline-offset-4"
                            >
                              [{index + 1}]{" "}
                              {documentNames.get(result.documentId) ?? result.documentId}
                            </Link>
                            <span className="flex items-center gap-2 font-mono text-[11px] text-ink-muted">
                              <Tooltip content="BM25 or cosine score from the server">
                                <span>score {result.score.toFixed(4)}</span>
                              </Tooltip>
                              {result.page === undefined ? (
                                <span>
                                  chars {result.charStart}–{result.charEnd}
                                </span>
                              ) : (
                                <span>page {result.page}</span>
                              )}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-4 text-caption text-ink-secondary">
                            {result.text}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New collection"
        description="Collections are org-scoped; egress policy decides whether chunks may reach a cloud model."
        size="md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              loading={createMutation.isPending}
              onClick={() => createMutation.mutate()}
            >
              Create collection
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Name"
            required
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            {...(formError === null ? {} : { error: formError })}
            maxLength={80}
          />
          <Textarea
            label="Description"
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            rows={3}
            maxLength={400}
          />
          <Select
            label="Egress policy"
            value={egress}
            onChange={(event) =>
              setEgress(event.currentTarget.value as "local-only" | "allow-cloud")
            }
            options={[
              { value: "allow-cloud", label: "Allow cloud models" },
              { value: "local-only", label: "Local-only egress" },
            ]}
            hint="Enforced by retrieval/answering; the UI does not police it alone."
          />
        </div>
      </Dialog>

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        title="Rename collection"
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              loading={renameMutation.isPending}
              onClick={() => renameMutation.mutate()}
            >
              Rename
            </Button>
          </>
        }
      >
        <Input
          label="Name"
          value={renameValue}
          onChange={(event) => setRenameValue(event.currentTarget.value)}
          maxLength={80}
        />
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete collection"
        description={deleteTarget === null ? "" : `“${deleteTarget.name}” — admin only per rules.`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate()}
            >
              Delete
            </Button>
          </>
        }
      >
        <Textarea
          label="Reason (recorded locally for the operator)"
          value={deleteReason}
          onChange={(event) => setDeleteReason(event.currentTarget.value)}
          rows={2}
          maxLength={300}
        />
        <p className="mt-2 text-caption text-ink-muted">
          Chunks and the index are removed by the backend cleanup trigger. Documents are not deleted
          by this action.
        </p>
      </Dialog>
    </div>
  );
}
