"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrgContext } from "@/lib/data/hooks";
import { analyticsMetricRows, defaultAnalyticsRange, formatPercent, getOrgAnalytics } from "@/lib/analytics/repository";
import { toAurelithError } from "@/lib/domain/errors";

export function AnalyticsSurface() {
  const { context, error } = useOrgContext();
  const [days, setDays] = useState(30);
  const [granularity, setGranularity] = useState<"day" | "week">("day");
  const [toMs, setToMs] = useState(() => Date.now());
  const range = defaultAnalyticsRange(toMs, days);
  const analytics = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "analytics", range.fromMs, range.toMs, granularity],
    queryFn: () => getOrgAnalytics(context!.orgId, range, granularity),
    enabled: context !== null,
  });

  if (context === null) {
    return <div className="flex flex-col gap-6"><PageHeader title="Analytics" description="Organization activity, reliability and quota." />{error === null ? <WorkspaceRequired feature="Analytics" /> : <ErrorState error={error} />}</div>;
  }

  const data = analytics.data;
  const rows = analyticsMetricRows([
    { label: "Inference requests", value: data?.totals.inference.requests ?? null },
    { label: "Succeeded", value: data?.totals.inference.succeeded ?? null },
    { label: "Failed", value: data?.totals.inference.failed ?? null },
    { label: "Billed tokens", value: data?.totals.inference.tokens ?? null },
    { label: "Agent runs", value: data?.totals.runs.agents.total ?? null },
    { label: "Workflow runs", value: data?.totals.runs.workflows.total ?? null },
    { label: "Documents", value: data?.totals.documents.total ?? null },
    { label: "Usage units", value: data?.totals.usage.total ?? null },
  ]);
  const max = Math.max(1, ...(data?.series.inferenceRequests ?? []));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Analytics" description={`${context.orgName} · server-aggregated organization activity.`} actions={<Badge tone="outline">Admin only</Badge>} />
      <div className="flex flex-wrap items-end gap-3">
        <Select label="Range" value={String(days)} onChange={(event) => { setDays(Number(event.target.value)); setToMs(Date.now()); }} options={[7, 30, 90].map((value) => ({ value: String(value), label: `${value} days` }))} />
        <Select label="Grouping" value={granularity} onChange={(event) => { if (event.target.value === "day" || event.target.value === "week") setGranularity(event.target.value); }} options={[{ value: "day", label: "Daily" }, { value: "week", label: "Weekly" }]} />
        <Button variant="secondary" loading={analytics.isFetching} onClick={() => { setToMs(Date.now()); void analytics.refetch(); }}>Refresh</Button>
      </div>
      {data?.truncated === true ? <p role="status" className="rounded-md border border-[var(--color-state-warning-border)] p-3 text-body-sm">Results are truncated at the server scan limit. Narrow the date range.</p> : null}
      {analytics.isLoading ? <Skeleton className="h-64" /> : null}
      {analytics.isError ? <ErrorState error={toAurelithError(analytics.error, { context: { operation: "getOrgAnalytics" } })} /> : null}
      {data === undefined ? null : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {rows.map((row) => <Card key={row.label}><CardContent className="p-4"><p className="text-caption text-ink-muted">{row.label}</p><p className="mt-1 text-numeric text-section text-ink">{row.display}</p></CardContent></Card>)}
          </div>
          <Card>
            <CardHeader><CardTitle>Inference requests</CardTitle><CardDescription>UTC buckets from {new Date(range.fromMs).toISOString()} to {new Date(range.toMs).toISOString()} (exclusive).</CardDescription></CardHeader>
            <CardContent>
              <ul className="flex h-48 items-end gap-1" aria-label="Inference requests by period">
                {(data.series.buckets.length === 0 ? [""] : data.series.buckets).map((bucket, index) => {
                  const value = data.series.inferenceRequests[index] ?? 0;
                  return <li key={`${bucket}-${index}`} className="flex h-full min-w-2 flex-1 flex-col justify-end gap-1" title={`${bucket}: ${value}`}><div className="w-full rounded-t bg-action" style={{ height: `${Math.round(value / max * 100)}%` }} /><span className="sr-only">{bucket}: {value}</span></li>;
                })}
              </ul>
              {data.series.buckets.length === 0 ? <p className="mt-2 text-caption text-ink-muted">No buckets in this range.</p> : null}
            </CardContent>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><CardHeader><CardTitle>Reliability</CardTitle></CardHeader><CardContent><dl className="grid grid-cols-2 gap-3 text-body-sm"><div><dt className="text-ink-muted">Error rate</dt><dd>{formatPercent(data.totals.inference.errorRate)}</dd></div><div><dt className="text-ink-muted">Agent success</dt><dd>{formatPercent(data.totals.runs.agents.successRate)}</dd></div><div><dt className="text-ink-muted">Workflow success</dt><dd>{formatPercent(data.totals.runs.workflows.successRate)}</dd></div><div><dt className="text-ink-muted">p95 latency</dt><dd>{data.totals.inference.latencyMs.p95 === null ? "no data" : `${data.totals.inference.latencyMs.p95} ms`}</dd></div></dl></CardContent></Card>
            <Card><CardHeader><CardTitle>Billing quota · {data.quota.period}</CardTitle></CardHeader><CardContent>{data.quota.metrics.length === 0 ? <p className="text-caption text-ink-muted">No quota counters recorded.</p> : <ul className="flex flex-col gap-2 text-body-sm">{data.quota.metrics.map((metric) => <li key={metric.metric} className="flex justify-between gap-3 border-b border-line-subtle py-1"><span>{metric.metric}</span><span>{metric.committed} committed + {metric.reserved} reserved / {metric.limit ?? "unlimited"}</span></li>)}</ul>}</CardContent></Card>
          </div>
        </>
      )}
    </div>
  );
}
