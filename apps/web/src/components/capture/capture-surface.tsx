"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { UploadGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { FileDropzone } from "@/components/ui/file-dropzone";
import { Input, Textarea } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { useCollections, useOrgContext } from "@/lib/data/hooks";
import { getDocument } from "@/lib/data/repositories/knowledge";
import type { CloudDocumentStatus } from "@/lib/data/schemas";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  documentStoragePath,
  reconcileDocumentUpload,
  sha256Hex,
  uploadDocumentWithMetadata,
} from "@/lib/knowledge/upload";
import {
  CAPTURE_BODY_MAX_CHARS,
  INITIAL_CAPTURE_STATE,
  captureReducer,
  isCaptureBusy,
  validateCaptureDraft,
} from "@/lib/capture/machine";
import { formatBytes } from "@/lib/utils/date";
import { newId } from "@/lib/utils/id";

const POLL_INTERVAL_MS = 2_000;
const POLL_ATTEMPTS = 45;

const STATUS_COPY: Readonly<Record<CloudDocumentStatus, string>> = {
  uploaded: "Uploaded — the Storage finalize trigger has not reported progress yet.",
  processing: "Processing — extraction, chunking and embedding are running on the server.",
  indexed: "Indexed — chunks are searchable in this collection.",
  metadata_only: "Metadata only — the file was recorded without extracted text (for example an image with no OCR).",
  entitlement_limited: "Entitlement limited — the plan refused extraction; the file is stored, not indexed.",
  failed: "Failed — the ingestion trigger reported a failure code below.",
};

export function CaptureSurface() {
  const { context, error } = useOrgContext();
  const collections = useCollections(context);
  const [state, dispatch] = useReducer(captureReducer, INITIAL_CAPTURE_STATE);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [collectionId, setCollectionId] = useState<string>("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const pollTimer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  useEffect(
    () => () => {
      alive.current = false;
      clearTimeout(pollTimer.current);
    },
    [],
  );

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Quick capture"
          description="Add a note or a file to a knowledge collection and follow its ingestion status."
        />
        {error === null ? <WorkspaceRequired feature="Quick capture" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const collectionItems = collections.data?.items ?? [];
  const busy = isCaptureBusy(state);

  const trackIngestion = async (documentId: string, attempts: number) => {
    if (!alive.current) return;
    try {
      const record = await getDocument(context, documentId);
      if (record === null) {
        dispatch({
          type: "failed",
          error: toAurelithError(new Error("document record disappeared"), {
            context: { operation: "capture.track", documentId },
          }),
        });
        return;
      }
      dispatch({ type: "status", status: record.status, failureCode: record.failureCode });
      if (record.status === "uploaded" || record.status === "processing") {
        if (attempts >= POLL_ATTEMPTS) {
          dispatch({
            type: "failed",
            error: toAurelithError(new Error("ingestion did not settle"), {
              context: { operation: "capture.track", reason: "ingestion_timeout", documentId },
            }),
          });
          return;
        }
        pollTimer.current = window.setTimeout(() => {
          void trackIngestion(documentId, attempts + 1);
        }, POLL_INTERVAL_MS);
      }
    } catch (cause) {
      dispatch({
        type: "failed",
        error: toAurelithError(cause, { context: { operation: "capture.track", documentId } }),
      });
    }
  };

  const save = async () => {
    if (busy) return;
    setValidationError(null);
    dispatch({ type: "submit" });
    const validation = validateCaptureDraft({
      title,
      body,
      file,
      collectionId: collectionId.length === 0 ? null : collectionId,
    });
    if (!validation.ok) {
      setValidationError(validation.message);
      dispatch({ type: "reset" });
      return;
    }
    dispatch({ type: "validated" });
    const documentId = newId();
    try {
      const checksum = await sha256Hex(validation.file);
      const storagePath = documentStoragePath(context.orgId, documentId, validation.fileName, validation.file.type);
      const metadata = {
        documentId,
        orgId: context.orgId,
        collectionId,
        fileName: validation.fileName,
        mimeType: validation.file.type,
        sizeBytes: validation.file.size,
        checksum,
        storagePath,
        uploadedBy: context.actorUid,
      };
      try {
        await uploadDocumentWithMetadata(metadata, validation.file,
          (fraction) => dispatch({ type: "upload-progress", fraction }));
      } catch (error) {
        const recovered = await reconcileDocumentUpload<{ status: string }>(metadata);
        if (!["uploaded", "processing", "indexed", "metadata_only", "entitlement_limited", "skipped"].includes(recovered.status)) {
          throw error;
        }
      }
      dispatch({ type: "uploaded", storagePath });
      dispatch({ type: "recorded", documentId });
      setTitle("");
      setBody("");
      setFile(null);
      void trackIngestion(documentId, 0);
    } catch (cause) {
      const normalized: AurelithError = toAurelithError(cause, {
        context: { operation: "capture.save", documentId },
      });
      dispatch({ type: "failed", error: normalized });
    }
  };

  const reset = () => {
    clearTimeout(pollTimer.current);
    dispatch({ type: "reset" });
    setValidationError(null);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Quick capture"
        description={`${context.orgName} · a note becomes a Markdown document; a file is uploaded as-is. Ingestion status comes from the document record, not from this page.`}
        actions={
          <Badge tone="outline" size="sm">
            ⌘/Ctrl + Enter saves
          </Badge>
        }
      />

      {state.phase === "idle" ? (
        <Card>
          <CardHeader>
            <CardTitle>New document</CardTitle>
            <CardDescription>
              One composer: text or a file, never both. Uploads are limited to 50 MiB and the media
              types in storage.rules.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {collectionItems.length === 0 ? (
              <EmptyState
                icon={<UploadGlyph size={20} />}
                title="No collection yet"
                description="A document belongs to a collection. Create one in Knowledge first, then capture here."
              />
            ) : (
              <Select
                label="Collection"
                value={collectionId}
                onChange={(event) => setCollectionId(event.target.value)}
                options={[
                  { value: "", label: "Choose a collection" },
                  ...collectionItems.map((item) => ({ value: item.id, label: item.name })),
                ]}
                hint="Required: the document record is scoped to exactly one collection."
              />
            )}

            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void save();
                }
              }}
            >
              <Input
                label="Title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                hint={
                  file === null
                    ? "Used as the document name and the Markdown heading."
                    : "Ignored while a file is attached; the file name is used."
                }
              />
              <Textarea
                label="Body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={8}
                disabled={file !== null}
                hint={
                  file === null
                    ? `${body.length.toLocaleString("en-US")} / ${CAPTURE_BODY_MAX_CHARS.toLocaleString("en-US")} characters. Saved as a Markdown document.`
                    : "Disabled while a file is attached."
                }
                {...(body.length > CAPTURE_BODY_MAX_CHARS
                  ? { error: "Text is over the quick-capture bound; drop a file instead." }
                  : {})}
              />
              <FileDropzone
                accept={ALLOWED_UPLOAD_MIME_TYPES}
                onFiles={(files) => {
                  const first = files[0] ?? null;
                  setFile(first);
                  if (first !== null && title.trim().length === 0) setTitle(first.name);
                }}
                onReject={(rejected) => {
                  setValidationError(
                    `${rejected.definition.title}: ${rejected.definition.explanation}`,
                  );
                }}
                hint={
                  file === null
                    ? "Optional. Drop a file instead of typing a body."
                    : `${file.name} · ${formatBytes(file.size)} · ${file.type || "unknown type"}`
                }
                disabled={busy}
              />
              {validationError === null ? null : (
                <p role="alert" className="text-caption text-danger">
                  {validationError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" loading={busy} disabled={collectionItems.length === 0}>
                  Save to knowledge
                </Button>
                {file === null ? null : (
                  <Button type="button" variant="ghost" onClick={() => setFile(null)}>
                    Remove file
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Ingestion</CardTitle>
            <CardDescription>
              The finalize trigger owns this status. This page polls the document record; it does not
              invent progress.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Progress
              label={
                state.phase === "uploading"
                  ? "Uploading"
                  : state.phase === "recording"
                    ? "Writing the document record"
                    : state.phase === "done"
                      ? "Indexed"
                      : state.phase === "failed"
                        ? "Ingestion stopped"
                        : "Processing"
              }
              value={state.phase === "uploading" ? state.progress : null}
              showValue={state.phase === "uploading"}
            />
            <dl className="grid gap-2 text-caption sm:grid-cols-2">
              <div>
                <dt className="text-ink-muted">Document id</dt>
                <dd className="font-mono text-ink-secondary">{state.documentId ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Storage path</dt>
                <dd className="font-mono break-all text-ink-secondary">{state.storagePath ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Status</dt>
                <dd className="text-ink-secondary">
                  {state.status === null ? "—" : STATUS_COPY[state.status]}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">Failure code</dt>
                <dd className="font-mono text-ink-secondary">{state.failureCode ?? "none"}</dd>
              </div>
            </dl>
            {state.phase === "failed" && state.error !== null ? <ErrorState error={state.error} /> : null}
            <div className="flex flex-wrap items-center gap-2">
              {state.documentId === null ? null : (
                <Link href={`/app/documents/${state.documentId}`}>
                  <Button variant="secondary" size="sm">
                    Open document
                  </Button>
                </Link>
              )}
              <Button variant="ghost" size="sm" onClick={reset}>
                Capture another
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
