"use client";

import { useMemo } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { MonitoringGlyph, ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { useExecutions } from "@/lib/data/use-executions";
import {
  MODE_OPTIONS,
  PROVIDER_OPTIONS,
  STATUS_OPTIONS,
  filterExecutions,
  formatLatency,
  formatTimestamp,
  formatTokens,
  parseExecutionQuery,
} from "@/lib/executions/format";
import {
  EXECUTION_RANGES,
  RANGE_LABEL,
  isExecutionMode,
  isExecutionProvider,
  isExecutionStatus,
  type ExecutionRange,
} from "@/lib/executions/schema";

const STATUS_TONE: Readonly<Record<string, "success" | "warning" | "danger" | "neutral" | "accent">> = {
  succeeded: "success",
  failed: "danger",
  cancelled: "neutral",
  TIMED_OUT: "warning",
  RUNNING: "accent",
};

export function ExecutionsSurface() {
  const { context, error } = useOrgContext();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const query = useMemo(() => parseExecutionQuery(new URLSearchParams(params.toString())), [params]);
  const executions = useExecutions(query.range, query.filters);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Executions"
          description="Inference executions recorded by the server, with reservation and token accounting."
        />
        {error === null ? <WorkspaceRequired feature="Executions" /> : <ErrorState error={error} />}
      </div>
    );
  }

  if (!executions.canRead) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Executions"
          description="Inference executions recorded by the server, with reservation and token accounting."
        />
        <Card>
          <CardHeader>
            <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
              <ShieldGlyph size={18} />
            </span>
            <CardTitle>Execution records are admin-only</CardTitle>
            <CardDescription>
              firestore.rules allows reading <code className="font-mono">inference_executions</code>{" "}
              only for a platform admin or an org owner/admin of the execution&apos;s org. Your roles
              here: {context.roleIds.join(", ") || "none"}. This page does not fall back to a
              member-wide view, because the rules would refuse it.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const loaded = executions.data?.pages.flatMap((page) => page.items) ?? [];
  const rows = filterExecutions(loaded, query.filters);
  const filtersActive =
    query.filters.mode !== null || query.filters.provider !== null || query.filters.status !== null;

  const updateParam = (key: "range" | "mode" | "provider" | "status", value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value === "") next.delete(key);
    else next.set(key, value);
    router.replace(`${pathname}${next.toString().length === 0 ? "" : `?${next.toString()}`}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Executions"
        description={`${context.orgName} · one row per inference execution. This list is org-scoped; it never spans organisations.`}
        actions={
          <Badge tone="outline" size="sm">
            {RANGE_LABEL[query.range]}
          </Badge>
        }
      />

      {query.range === "7d" ? (
        <p className="text-caption text-ink-muted">
          Saved view: <code className="font-mono">/app/executions/history</code> redirects to this
          list with the last 7 days selected, because a second list would duplicate this one.
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          label="Range"
          value={query.range}
          onChange={(event) => {
            const value = event.target.value;
            if (EXECUTION_RANGES.includes(value as ExecutionRange)) updateParam("range", value);
          }}
          options={EXECUTION_RANGES.map((range) => ({ value: range, label: RANGE_LABEL[range] }))}
        />
        <Select
          label="Mode"
          value={query.filters.mode ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            updateParam("mode", isExecutionMode(value) ? value : "");
          }}
          options={[{ value: "", label: "All modes" }, ...MODE_OPTIONS]}
        />
        <Select
          label="Provider"
          value={query.filters.provider ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            updateParam("provider", isExecutionProvider(value) ? value : "");
          }}
          options={[{ value: "", label: "All providers" }, ...PROVIDER_OPTIONS]}
        />
        <Select
          label="Status"
          value={query.filters.status ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            updateParam("status", isExecutionStatus(value) ? value : "");
          }}
          options={[{ value: "", label: "All statuses" }, ...STATUS_OPTIONS]}
        />
      </div>

      <p className="text-caption text-ink-muted">
        The date range is applied by Firestore. Mode, provider and status are applied in this browser
        to the pages loaded so far, because this deployment has no composite index for{" "}
        <code className="font-mono">orgId + status + startedAtMs</code>. {rows.length} of {loaded.length}{" "}
        loaded rows match.
      </p>

      {executions.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : executions.error !== null ? (
        <ErrorState error={toAurelithError(executions.error, { context: { operation: "executions.list" } })} />
      ) : loaded.length === 0 ? (
        <EmptyState
          icon={<MonitoringGlyph size={20} />}
          title="No executions in this range"
          description="Executions appear here when an inference starts. Nothing is seeded, and a local execution that never completed may be absent."
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<MonitoringGlyph size={20} />}
          title="No loaded rows match these filters"
          description={
            filtersActive
              ? "Filters are applied to the pages loaded so far. Load more rows, or clear a filter."
              : "This range has rows, but none survived the filter."
          }
        />
      ) : (
        <div className="w-full overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[52rem] border-collapse text-left text-body">
            <caption className="sr-only">Inference executions</caption>
            <thead className="border-b border-line bg-surface-secondary/60">
              <tr>
                {["Status", "Mode", "Provider", "Model", "Started", "Latency", "Tokens", "Error"].map(
                  (column) => (
                    <th key={column} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                      {column}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((row) => (
                <tr key={row.executionId} className="hover:bg-surface-secondary/40">
                  <td className="px-3 py-2.5">
                    <Badge tone={STATUS_TONE[row.status] ?? "neutral"} size="sm">
                      {row.status}
                    </Badge>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-secondary">{row.mode}</td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-secondary">{row.provider}</td>
                  <td className="px-3 py-2.5 text-caption text-ink-secondary">
                    <Link
                      href={`/app/executions/${row.executionId}`}
                      className="text-accent-ink underline underline-offset-4"
                    >
                      {row.modelId}
                    </Link>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                    {formatTimestamp(row.startedAtMs)}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">{formatLatency(row.latencyMs)}</td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                    {formatTokens(row.totalTokens)}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                    {row.errorCode ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={!executions.hasNextPage || executions.isFetchingNextPage}
          loading={executions.isFetchingNextPage}
          onClick={() => void executions.fetchNextPage()}
        >
          Load more
        </Button>
        {filtersActive ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => router.replace(pathname === null ? "/app/executions" : pathname)}
          >
            Clear attribute filters
          </Button>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>What this list does not do</CardTitle>
          <CardDescription>
            Stated here so the absence is not mistaken for an empty result.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5 text-caption text-ink-muted">
          <p>· No export: there is no CSV or JSON download for executions.</p>
          <p>· No cross-org view: the query is pinned to this organisation, even for platform admins.</p>
          <p>
            · Personal executions (<code className="font-mono">orgId: null</code>) are not readable by
            their owner: the rule requires an org admin of <code className="font-mono">resource.data.orgId</code>,
            which is null for personal scope.
          </p>
          <p>
            · A local execution recorded by the client can be missing if the tab closed before{" "}
            <code className="font-mono">completeInferenceExecution</code> ran; the reconciler only
            closes holds it can see.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
