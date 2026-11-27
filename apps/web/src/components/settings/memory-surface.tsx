"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MemoryGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/stores/toast-store";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { useOutboxStore } from "@/lib/data/outbox";
import { clearLocalConversationCache, summariseLocalCache } from "@/lib/settings/memory";
import { formatRelativeTime } from "@/lib/utils/date";

export function MemorySettingsSurface() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const [confirmClear, setConfirmClear] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const pending = useOutboxStore((state) => state.pending);
  const failed = useOutboxStore((state) => state.failed);
  const dropped = useOutboxStore((state) => state.dropped);
  const lastError = useOutboxStore((state) => state.lastError);
  const lastSyncedAt = useOutboxStore((state) => state.lastSyncedAt);
  const droppedRows = useOutboxStore((state) => state.droppedRows);
  const failedRows = useOutboxStore((state) => state.failedRows);
  const refreshOutbox = useOutboxStore((state) => state.refresh);

  const cache = useQuery({
    queryKey: context === null ? ["org", "none", "memory", "local"] : ["org", context.orgId, "memory", "local"],
    enabled: context !== null,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return summariseLocalCache(context.orgId);
    },
  });

  useEffect(() => {
    if (context === null) return;
    void refreshOutbox({ orgId: context.orgId, actorUid: context.actorUid });
  }, [context, refreshOutbox]);

  const clear = useMutation({
    mutationFn: async () => {
      if (context === null) throw new Error("org context missing");
      return clearLocalConversationCache(context.orgId);
    },
    onSuccess: async (result) => {
      setActionError(null);
      setConfirmClear(false);
      toast.success(
        "Local cache cleared",
        `${result.conversations} conversations and ${result.messages} messages deleted from this browser.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["org", context?.orgId ?? "", "memory", "local"] });
    },
    onError: (cause: unknown) => {
      const normalized = toAurelithError(cause, { context: { operation: "memory.clear" } });
      setActionError(`${normalized.definition.title}: ${normalized.definition.explanation}`);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Memory" description="Local cache, the write outbox, and what is server-side." />
        {error === null ? <WorkspaceRequired feature="Memory settings" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Memory"
        description={`${context.orgName} · this page manages the local browser cache and shows the write outbox. It does not manage server conversation memory, because there is no separate memory store.`}
      />

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <MemoryGlyph size={18} />
          </span>
          <CardTitle>Local conversation cache</CardTitle>
          <CardDescription>
            IndexedDB tables <code className="font-mono">conversations</code> and{" "}
            <code className="font-mono">messages</code>, filtered by this organisation&apos;s id.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {cache.isLoading ? (
            <Skeleton className="h-16" />
          ) : cache.error !== null ? (
            <ErrorState error={toAurelithError(cache.error, { context: { operation: "memory.summary" } })} />
          ) : cache.data === undefined ? null : (
            <dl className="grid gap-3 text-caption sm:grid-cols-3">
              <div>
                <dt className="text-ink-muted">Conversations</dt>
                <dd className="font-mono text-body text-ink">{cache.data.conversations}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Messages</dt>
                <dd className="font-mono text-body text-ink">{cache.data.messages}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Message characters</dt>
                <dd className="font-mono text-body text-ink">
                  {cache.data.characters.toLocaleString("en-US")}
                </dd>
              </div>
            </dl>
          )}
          {cache.data === undefined ? null : (
            <p className="text-caption text-ink-muted">
              Other organisations in this browser profile: {cache.data.otherOrgConversations}{" "}
              conversations, {cache.data.otherOrgMessages} messages. They are not touched by the clear
              action below.
            </p>
          )}
          {actionError === null ? null : (
            <p role="alert" className="text-caption text-danger">
              {actionError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {confirmClear ? (
              <>
                <Button
                  variant="destructive"
                  size="sm"
                  loading={clear.isPending}
                  onClick={() => clear.mutate()}
                >
                  Yes, delete this organisation&apos;s local copy
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
                  Keep it
                </Button>
              </>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => setConfirmClear(true)}>
                Clear local conversation cache
              </Button>
            )}
          </div>
          <p className="text-caption text-ink-muted">
            Clearing is local only: the server copy in{" "}
            <code className="font-mono">conversations</code> and{" "}
            <code className="font-mono">conversations/{"{id}"}/messages</code> stays until you delete it
            through account deletion.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Write outbox</CardTitle>
          <CardDescription>
            Writes that failed on transport are queued in IndexedDB and replayed on reconnect by the
            provider bridge, scoped to this organisation and actor.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={pending === 0 ? "outline" : "accent"} size="sm">
              {pending} pending
            </Badge>
            <Badge tone={failed === 0 ? "outline" : "warning"} size="sm">
              {failed} failed
            </Badge>
            <Badge tone={dropped === 0 ? "outline" : "warning"} size="sm">
              {dropped} dropped
            </Badge>
            <span className="text-caption text-ink-muted">
              Last synced: {lastSyncedAt === null ? "never" : formatRelativeTime(lastSyncedAt)}
            </span>
          </div>
          {lastError === null ? null : (
            <p className="text-caption text-ink-muted">Last error: {lastError}</p>
          )}
          {droppedRows.length === 0 ? null : (
            <div className="flex flex-col gap-1 text-caption text-ink-muted">
              <p className="text-ink-secondary">Dropped rows (never replayed under another account):</p>
              <ul className="flex flex-col gap-0.5 font-mono text-[11px]">
                {droppedRows.map((row) => (
                  <li key={`${row.path}-${row.at}`}>
                    {row.path} · actor {row.actorUid.slice(0, 8)} · {row.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {failedRows.length === 0 ? null : (
            <div className="flex flex-col gap-1 text-caption text-ink-muted">
              <p className="text-ink-secondary">Permanently failed rows (still queued):</p>
              <ul className="flex flex-col gap-0.5 font-mono text-[11px]">
                {failedRows.map((row) => (
                  <li key={`${row.path}-${row.at}`}>
                    {row.path} · {row.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-caption text-ink-muted">
            Replay is automatic; there is no manual replay button here because the bridge already runs
            on mount and on reconnect. A full outbox (50 rows) refuses new writes with{" "}
            <code className="font-mono">SYNC_FAILED</code> instead of dropping them.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Server-side conversation memory</CardTitle>
          <CardDescription>
            There is no dedicated memory store to manage. Conversations and messages live in{" "}
            <code className="font-mono">conversations</code> and{" "}
            <code className="font-mono">conversations/{"{id}"}/messages</code>; embeddings exist only in{" "}
            <code className="font-mono">knowledge_chunks</code> for retrieval. This page does not invent
            a “memory” collection.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3 text-caption">
          <Link href="/app/settings/data" className="text-accent-ink underline underline-offset-4">
            Export or delete server data
          </Link>
          <Link href="/app/settings/privacy" className="text-accent-ink underline underline-offset-4">
            Retention and consent
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
