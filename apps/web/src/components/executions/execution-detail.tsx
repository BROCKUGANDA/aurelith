"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { MonitoringGlyph, ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { AurelithError, isErrorCode, toAurelithError, type AurelithError as AurelithErrorType } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { getExecution } from "@/lib/data/repositories/executions";
import {
  formatLatency,
  formatTimestamp,
  formatTokens,
  reservationExplanation,
  tokenBreakdown,
} from "@/lib/executions/format";
import { useAuthStore } from "@/stores/auth-store";

const STATUS_TONE: Readonly<Record<string, "success" | "warning" | "danger" | "neutral" | "accent">> = {
  succeeded: "success",
  failed: "danger",
  cancelled: "neutral",
  TIMED_OUT: "warning",
  RUNNING: "accent",
};

/** Unknown codes are shown verbatim; a taxonomy entry exists only for known codes. */
function taxonomyError(code: string | null): AurelithErrorType | null {
  if (code === null || !isErrorCode(code)) return null;
  return new AurelithError(code);
}

export function ExecutionDetail() {
  const params = useParams<{ id: string }>();
  const executionId = typeof params.id === "string" ? params.id : "";
  const { context, error: contextError } = useOrgContext();
  const platformAdmin = useAuthStore((state) => state.claims?.platformAdmin === true);
  const canRead = context !== null && (context.isAdmin || platformAdmin);

  const execution = useQuery({
    queryKey:
      context === null
        ? ["org", "none", "execution", executionId]
        : queryKeys.execution(context.orgId, executionId),
    enabled: canRead && executionId.length > 0,
    retry: false,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return getExecution(context, executionId, platformAdmin);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Execution" description="One inference execution and its accounting." />
        {contextError === null ? <WorkspaceRequired feature="Execution records" /> : <ErrorState error={contextError} />}
      </div>
    );
  }

  if (!canRead) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Execution" description="One inference execution and its accounting." />
        <Card>
          <CardHeader>
            <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
              <ShieldGlyph size={18} />
            </span>
            <CardTitle>Execution records are admin-only</CardTitle>
            <CardDescription>
              Reading <code className="font-mono">inference_executions</code> requires a platform admin
              or an org owner/admin of the execution&apos;s org. Your roles here:{" "}
              {context.roleIds.join(", ") || "none"}.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (execution.isLoading) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  if (execution.error !== null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Execution" description="One inference execution and its accounting." />
        <ErrorState error={toAurelithError(execution.error, { context: { operation: "executions.get" } })} />
      </div>
    );
  }

  const row = execution.data ?? null;
  if (row === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Execution" description="One inference execution and its accounting." />
        <EmptyState
          icon={<MonitoringGlyph size={20} />}
          title="Execution not found"
          description="No document exists at this id in your organisation. It may belong to another tenant, or the id may be wrong."
        />
        <Link href="/app/executions" className="text-caption text-accent-ink underline underline-offset-4">
          Back to executions
        </Link>
      </div>
    );
  }

  const tokens = tokenBreakdown(row);
  const reservation = reservationExplanation(row);
  const errorEntry = taxonomyError(row.errorCode);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={row.modelId}
        description={`Execution ${row.executionId} · ${row.mode} request, ${row.provider} provider.`}
        breadcrumbs={[
          { label: "Executions", href: "/app/executions" },
          { label: row.executionId },
        ]}
        actions={
          <Badge tone={STATUS_TONE[row.status] ?? "neutral"} size="sm">
            {row.status}
          </Badge>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Provenance</CardTitle>
          <CardDescription>Who asked, what ran, and the identifiers that tie it together.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-caption sm:grid-cols-2 lg:grid-cols-3">
            {[
              ["Mode", row.mode],
              ["Provider", row.provider],
              ["Model id", row.modelId],
              ["Actor uid", row.uid],
              ["Correlation id", row.correlationId ?? "not recorded"],
              ["SDK version", "not recorded by this deployment"],
              ["Entitlement key", row.entitlementKey ?? "not recorded"],
              ["Organisation", row.orgId ?? "personal scope (orgId null)"],
              ["Project", row.projectId ?? "none"],
              ["Conversation", row.conversationId ?? "none"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-ink-muted">{label}</dt>
                <dd className="font-mono break-all text-ink-secondary">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 flex flex-wrap gap-3 text-caption">
            {row.projectId === null ? null : (
              <Link
                href={`/app/projects/${row.projectId}`}
                className="text-accent-ink underline underline-offset-4"
              >
                Open project
              </Link>
            )}
            {row.conversationId === null ? null : (
              <Link href="/app/intelligence" className="text-accent-ink underline underline-offset-4">
                Conversation {row.conversationId} — open Intelligence (no per-conversation route exists)
              </Link>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Timing</CardTitle>
          <CardDescription>All times are UTC; latency is what the completion call reported.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-caption sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">Started</dt>
              <dd className="font-mono text-ink-secondary">{formatTimestamp(row.startedAtMs)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Completed</dt>
              <dd className="font-mono text-ink-secondary">{formatTimestamp(row.completedAtMs)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Latency</dt>
              <dd className="font-mono text-ink-secondary">{formatLatency(row.latencyMs)}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tokens</CardTitle>
          <CardDescription>
            Reported usage and what the meter committed. A missing figure is shown as “not reported”,
            never as zero.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <dl className="grid gap-3 text-caption sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-ink-muted">Input</dt>
              <dd className="font-mono text-ink-secondary">{tokens.input}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Output</dt>
              <dd className="font-mono text-ink-secondary">{tokens.output}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Total observed</dt>
              <dd className="font-mono text-ink-secondary">{tokens.total}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Committed to the meter</dt>
              <dd className="font-mono text-ink-secondary">{tokens.billed}</dd>
            </div>
          </dl>
          {tokens.observed ? null : (
            <p className="text-caption text-ink-muted">
              The provider or client reported no token usage for this execution. The committed figure
              above comes from the completion call; nothing was estimated to fill the gap.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reservation</CardTitle>
          <CardDescription>
            A hold is taken before the call and settled after it. “Released” is what went back to the
            period; “committed” is what the meter kept.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-body font-medium text-ink">{reservation.headline}</p>
          <p className="text-caption text-ink-muted">{reservation.detail}</p>
          <dl className="mt-1 grid gap-3 text-caption sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">Estimated (pre-run)</dt>
              <dd className="font-mono text-ink-secondary">{formatTokens(row.estimatedTokens)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Released on settle</dt>
              <dd className="font-mono text-ink-secondary">{formatTokens(row.releasedReservedTokens)}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">overReserved</dt>
              <dd className="font-mono text-ink-secondary">{row.overReserved ?? "not recorded"}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Outcome</CardTitle>
          <CardDescription>
            The error code is the taxonomy code the completion call stored. Unknown codes are shown
            verbatim rather than mapped to a friendlier one.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {row.errorCode === null ? (
            <p className="text-caption text-ink-muted">No error code recorded.</p>
          ) : errorEntry === null ? (
            <p className="text-caption text-ink-muted">
              Recorded code <code className="font-mono">{row.errorCode}</code> is not in this
              client&apos;s taxonomy.
            </p>
          ) : (
            <ErrorState error={errorEntry} />
          )}
          <p className="text-caption text-ink-muted">
            Usage event: <span className="font-mono">{row.usageEventId ?? "not recorded"}</span> ·
            metric <span className="font-mono">{row.usageMetric ?? "not recorded"}</span> · period{" "}
            <span className="font-mono">{row.period ?? "not recorded"}</span>
          </p>
        </CardContent>
      </Card>

      <Link href="/app/executions" className="text-caption text-accent-ink underline underline-offset-4">
        Back to executions
      </Link>
    </div>
  );
}
