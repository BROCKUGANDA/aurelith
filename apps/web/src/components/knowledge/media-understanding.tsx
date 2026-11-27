"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { describeKnowledgeImage, extractBrowserVideoFrames, extractFramesForKnowledge, ingestVideoFrameImage } from "@/lib/knowledge/media";
import { callFunction } from "@/lib/firebase/functions";
import type { OrgContext } from "@/lib/data/org-context";
import { toAurelithError } from "@/lib/domain/errors";
import { useState } from "react";
import { Textarea } from "@/components/ui/field";

export function ImageUnderstandingPanel({ orgId, documentId }: { orgId: string; documentId: string }) {
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return <Card>
    <CardHeader><CardTitle>Understand image</CardTitle><CardDescription>Uses the configured Vertex vision provider. Disabled deployments return an explicit error.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-3">
      <Textarea label="Question" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} maxLength={2000} />
      <Button size="sm" disabled={busy} loading={busy} onClick={async () => {
        setBusy(true); setError(null); setAnswer(null);
        try { const result = await describeKnowledgeImage({ orgId, documentId, ...(prompt.trim() === "" ? {} : { prompt: prompt.trim() }) }); setAnswer(result.text); }
        catch (cause) { setError(cause); } finally { setBusy(false); }
      }}>Analyze image</Button>
      {error === null ? null : <ErrorState compact error={toAurelithError(error)} />}
      {answer === null ? null : <p className="whitespace-pre-wrap text-body-sm text-ink-secondary">{answer}</p>}
    </CardContent>
  </Card>;
}

export function VideoUnderstandingPanel({ context, documentId, collectionId }: { context: OrgContext; documentId: string; collectionId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  return <Card><CardHeader><CardTitle>Understand video frames</CardTitle><CardDescription>Decodes frames in your browser, ingests each image, then stores real vision descriptions with timestamp citations.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-3">
      <input id={`video-file-${documentId}`} type="file" accept="video/mp4,video/webm" aria-label="Video file" onChange={async (event) => {
        const file = event.currentTarget.files?.[0];
        if (file === undefined) return;
        setBusy(true); setError(null); setMessage("Extracting browser frames…");
        try {
          const frames = await extractBrowserVideoFrames(file);
          setMessage(`Ingesting ${frames.length} frames…`);
          const result = await extractFramesForKnowledge({ orgId: context.orgId, documentId, collectionId, frames }, {
            understand: (orgId, imageDocumentId, prompt) => describeKnowledgeImage({ orgId, documentId: imageDocumentId, prompt }),
            ingestImage: (frame) => ingestVideoFrameImage(context, collectionId, documentId, frame),
            attach: (request) => callFunction<unknown, { status: string; frameCount: number }>("attachVideoFrames", request),
          });
          setMessage(`Indexed ${result.frameCount} frame(s).`);
        } catch (cause) { setError(cause); } finally { setBusy(false); event.currentTarget.value = ""; }
      }} />
      <Button size="sm" loading={busy} disabled={busy} onClick={() => document.getElementById(`video-file-${documentId}`)?.click()}>Choose video</Button>
      {message === null ? null : <p role="status" className="text-caption text-ink-secondary">{message}</p>}
      {error === null ? null : <ErrorState compact error={toAurelithError(error)} />}
    </CardContent></Card>;
}

export function DocumentVersionPanel({ orgId, documentId }: { orgId: string; documentId: string }) {
  const history = useQuery({ queryKey: ["org", orgId, "knowledge", "document-history", documentId], queryFn: () => import("@/lib/knowledge/document-history").then((module) => module.loadDocumentHistory(documentId)) });
  return <Card><CardHeader><CardTitle>Version history</CardTitle><CardDescription>Previous chunks are retained; retrieval uses only the current version.</CardDescription></CardHeader>
    <CardContent>{history.isLoading ? <Skeleton className="h-20" /> : history.error !== null ? <ErrorState compact error={toAurelithError(history.error)} /> :
      <ul className="flex flex-col gap-2">{(history.data?.versions ?? []).map((version) => <li key={version.version} className="flex justify-between border-b border-line-subtle py-2 text-caption">
        <span>v{version.version}{version.current ? " (current)" : ""}</span><span>{version.chunkCount} chunks · {version.indexedAt ?? "time unavailable"}</span>
      </li>)}</ul>}
    </CardContent></Card>;
}
