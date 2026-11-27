"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ErrorState, Skeleton } from "@/components/ui";
import { Input } from "@/components/ui/field";
import { toAurelithError } from "@/lib/domain/errors";
import { sha256Hex, uploadDocumentObject } from "@/lib/knowledge/upload";
import { getDocumentDownloadUrl } from "@/lib/knowledge/upload";
import {
  addTaskComment, addTaskDependency, attachTaskFile, createTaskMilestone,
  listTaskAttachments, listTaskComments, listTaskMilestones, type TaskRecord,
} from "@/lib/data/workspace-repo";

import { useAuthStore } from "@/stores/auth-store";
export function TaskCollaboration({ task, version }: { readonly task: TaskRecord; readonly version: number }) {
  const queryClient = useQueryClient();
  const actorUid = useAuthStore((state) => state.user?.uid ?? "");
  const [body, setBody] = useState("");
  const [milestone, setMilestone] = useState("");
  const [dependency, setDependency] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const key = ["org", task.orgId, "task-collaboration", task.id, version];
  const comments = useQuery({ queryKey: [...key, "comments"], queryFn: () => listTaskComments(task.id) });
  const milestones = useQuery({ queryKey: [...key, "milestones"], queryFn: () => listTaskMilestones(task.id) });
  const attachments = useQuery({ queryKey: [...key, "attachments"], queryFn: () => listTaskAttachments(task.id) });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    await queryClient.invalidateQueries({ queryKey: ["org"] });
  };
  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await operation(); await refresh(); }
    catch (caught) { setError(caught); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex w-full flex-col gap-3 border-t border-line pt-3">
      {error === null ? null : <ErrorState error={toAurelithError(error, { context: { operation: "task.collaboration" } })} />}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void run(async () => { await addTaskComment(task.id, body.trim(), version); setBody(""); }); }}>
        <Input label="Comment" value={body} onChange={(event) => setBody(event.target.value)} maxLength={4000} />
        <Button type="submit" size="sm" loading={busy} disabled={body.trim() === ""}>Comment</Button>
      </form>
      {comments.isLoading ? <Skeleton className="h-12" /> : null}
      <ul className="text-body-sm">{(comments.data ?? []).map((comment) => <li key={comment.id}><strong>{comment.authorUid}</strong>: {comment.body}</li>)}</ul>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void run(async () => { await createTaskMilestone(task.id, milestone.trim(), null, version); setMilestone(""); }); }}>
        <Input label="Milestone" value={milestone} onChange={(event) => setMilestone(event.target.value)} maxLength={200} />
        <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={milestone.trim() === ""}>Add milestone</Button>
      </form>
      <ul className="text-body-sm">{(milestones.data ?? []).map((row) => <li key={row.id}>{row.title}{row.dueAt === null ? "" : ` · due ${row.dueAt}`}</li>)}</ul>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void run(async () => { await addTaskDependency(task.id, dependency.trim(), version); setDependency(""); }); }}>
        <Input label="Depends on task id" value={dependency} onChange={(event) => setDependency(event.target.value)} />
        <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={dependency.trim() === ""}>Add dependency</Button>
      </form>
      <p className="text-caption text-ink-muted">Dependencies: {task.dependencyIds.length === 0 ? "none" : task.dependencyIds.join(", ")}</p>
      <label className="flex flex-col gap-1 text-body-sm">
        <span>Attachment (uploaded through document storage)</span>
        <input type="file" disabled={busy} onChange={(event) => {
          const file = event.target.files?.[0];
          if (file === undefined) return;
          void run(async () => {
            const checksumSha256 = await sha256Hex(file);
            const handle = uploadDocumentObject({ orgId: task.orgId, documentId: task.id, uploadedBy: actorUid, file });
            const uploaded = await handle.promise;
            await attachTaskFile({ taskId: task.id, storagePath: uploaded.storagePath, fileName: file.name, mimeType: file.type, sizeBytes: uploaded.bytes, checksumSha256, expectedVersion: version });
          });
        }} />
      </label>
      {attachments.isLoading ? <Skeleton className="h-12" /> : null}
      <ul className="text-body-sm">{(attachments.data ?? []).map((row) => <li key={row.id}><button type="button" className="underline" onClick={() => void getDocumentDownloadUrl(row.storagePath).then((url) => window.open(url, "_blank", "noopener,noreferrer"))}>{row.fileName}</button> · {row.mimeType} · {row.sizeBytes} bytes</li>)}</ul>
    </div>
  );
}
