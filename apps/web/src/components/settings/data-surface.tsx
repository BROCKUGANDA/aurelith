"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DownloadGlyph, ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/field";
import { toast } from "@/stores/toast-store";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  DATA_INVENTORY,
  EXPORT_RETENTION_MS,
  EXPORT_URL_TTL_MS,
  requestAccountDeletion,
  requestAccountExport,
  getAccountExportTask,
  type DeletionRequestResult,
  type ExportRequestResult,
} from "@/lib/settings/data";

const CONFIRMATION = "delete my account";

export function DataSettingsSurface() {
  const { context, error } = useOrgContext();
  const [exportResult, setExportResult] = useState<ExportRequestResult | null>(null);
  const [deletion, setDeletion] = useState<DeletionRequestResult | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [actionError, setActionError] = useState<AurelithError | null>(null);

  const exportMutation = useMutation({
    mutationFn: requestAccountExport,
    onSuccess: (result) => {
      setActionError(null);
      setExportResult(result);
    },
    onError: (cause: unknown) => {
      setActionError(toAurelithError(cause, { context: { operation: "privacy.export" } }));
    },
  });
  const exportTask = useQuery({
    queryKey: ["user", context?.actorUid ?? "none", "account-export", exportResult?.taskId ?? "none"],
    enabled: context !== null && exportResult !== null,
    staleTime: 0,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "completed" || status === "failed" ? false : 3_000;
    },
    queryFn: () => {
      if (context === null || exportResult === null) throw new Error("export context missing");
      return getAccountExportTask(context.actorUid, exportResult.taskId);
    },
  });


  const deletionMutation = useMutation({
    mutationFn: requestAccountDeletion,
    onSuccess: (result) => {
      setActionError(null);
      setDeletion(result);
      toast.success("Deletion scheduled", `Hard delete runs after the ${ACCOUNT_DELETION_GRACE_DAYS}-day grace window.`);
    },
    onError: (cause: unknown) => {
      setActionError(toAurelithError(cause, { context: { operation: "privacy.deletion" } }));
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Data" description="Export, deletion and what the platform stores about you." />
        {error === null ? <WorkspaceRequired feature="Account data controls" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Data"
        description={`${context.orgName} · export and deletion are server callables; this page never simulates either.`}
      />

      {actionError === null ? null : <ErrorState error={actionError} />}

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <DownloadGlyph size={18} />
          </span>
          <CardTitle>Export your account</CardTitle>
          <CardDescription>
            `requestAccountExport` queues a task and answers immediately. The worker builds a ZIP,
            writes it to your export prefix and records a signed URL with a{" "}
            {Math.round(EXPORT_URL_TTL_MS / 60_000)}-minute lifetime. Completed exports are purged after{" "}
            {Math.round(EXPORT_RETENTION_MS / 3_600_000)} hours.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button loading={exportMutation.isPending} onClick={() => exportMutation.mutate()}>
              Request export
            </Button>
            {exportResult === null ? null : (
              <span className="text-caption text-ink-muted">
                Queued — task <span className="font-mono">{exportResult.taskId}</span>.
              </span>
            )}
          </div>
          {exportResult === null ? null : (
            <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-secondary p-3 text-caption text-ink-secondary">
              {exportTask.isLoading ? <p>Checking export status…</p> : null}
              {exportTask.error !== null ? (
                <ErrorState error={toAurelithError(exportTask.error)} compact onRetry={() => void exportTask.refetch()} />
              ) : null}
              {exportTask.data === undefined ? null : (
                <>
                  <p className="font-medium text-ink">Status: {exportTask.data.status}</p>
                  {exportTask.data.status === "failed" ? (
                    <p role="alert">Export failed: {exportTask.data.errorCode ?? "unknown error"}.</p>
                  ) : null}
                  {exportTask.data.status === "completed" && exportTask.data.downloadUrl !== null &&
                  exportTask.data.downloadUrl !== undefined &&
                  (exportTask.data.downloadUrlExpiresAtMs ?? 0) > exportTask.dataUpdatedAt ? (
                    <a className="text-accent-ink underline-offset-4 hover:underline" href={exportTask.data.downloadUrl} download>
                      Download ZIP{exportTask.data.bytes === undefined ? "" : ` (${exportTask.data.bytes} bytes)`}
                    </a>
                  ) : null}
                  {exportTask.data.status === "completed" &&
                  (exportTask.data.downloadUrl == null || (exportTask.data.downloadUrlExpiresAtMs ?? 0) <= exportTask.dataUpdatedAt) ? (
                    <p>No usable signed URL is available. Request a new export to generate a fresh link.</p>
                  ) : null}
                  <Button size="sm" variant="secondary" onClick={() => void exportTask.refetch()}>
                    Refresh status
                  </Button>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Delete your account</CardTitle>
          <CardDescription>
            Sets <code className="font-mono">status: pendingDeletion</code>, revokes refresh tokens
            best-effort and schedules the hard delete {ACCOUNT_DELETION_GRACE_DAYS} days out. There is
            no cancel callable: once requested, the only route is support before the scheduled date.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {deletion === null ? (
            <>
              <p className="text-caption text-ink-muted">
                The hard delete runs {ACCOUNT_DELETION_GRACE_DAYS} days after the server records the
                request; the exact UTC date is returned by the callable and shown below once you
                confirm. The purge job runs daily at 04:30.
              </p>
              <Input
                label={`Type “${CONFIRMATION}” to confirm`}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                hint="A typed phrase is required because this action has a 30-day tail with no in-product cancel."
              />
              <div>
                <Button
                  variant="destructive"
                  loading={deletionMutation.isPending}
                  disabled={confirmation.trim().toLowerCase() !== CONFIRMATION}
                  onClick={() => deletionMutation.mutate()}
                >
                  Request account deletion
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-1.5 text-caption text-ink-secondary">
              <p>
                Status <span className="font-mono">{deletion.status}</span>; hard delete scheduled for{" "}
                <span className="font-mono">
                  {new Date(deletion.deletionScheduledAtMs).toISOString().slice(0, 10)}
                </span>{" "}
                (UTC).
              </p>
              <p>
                Refresh tokens revoked: {deletion.tokensRevoked ? "yes" : "no — the server logged the failure"}.
              </p>
              <p className="text-ink-muted">
                Cancellation is not available in the product: no cancel callable exists in
                functions/src/privacy. Contact support before the date above.
              </p>
            </div>
          )}
          <p className="text-[11px] text-ink-muted">
            The scheduled date comes from the callable&apos;s response; this page does not compute its
            own deadline. The same 30-day window is stated in the privacy policy.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What exists about you</CardTitle>
          <CardDescription>
            Read from the collection layout and the rules. Nothing here is a count; counts would need
            reads this page does not perform.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="w-full overflow-x-auto rounded-md border border-line">
            <table className="w-full min-w-[42rem] border-collapse text-left text-body">
              <caption className="sr-only">Stored data inventory</caption>
              <thead className="border-b border-line bg-surface-secondary/60">
                <tr>
                  {["Category", "Where", "Note"].map((column) => (
                    <th key={column} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {DATA_INVENTORY.map((row) => (
                  <tr key={row.category} className="align-top">
                    <th scope="row" className="px-3 py-2.5 text-label font-normal text-ink-secondary">
                      {row.category}
                    </th>
                    <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">{row.where}</td>
                    <td className="px-3 py-2.5 text-caption text-ink-muted">{row.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <p className="flex items-center gap-2 text-caption text-ink-muted">
        <ShieldGlyph size={14} />
        Deletion is logical and runs as a scheduled job; the policy page states the same 30-day window.
        <Link href="/legal/privacy" className="text-accent-ink underline underline-offset-4">
          Privacy policy
        </Link>
      </p>
    </div>
  );
}
