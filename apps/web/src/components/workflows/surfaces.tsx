"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { WorkflowGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableShell } from "@/components/ui/table";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import {
  callableWorkflowGateway,
  getWorkflow,
  getWorkflowRun,
  listWorkflows,
  watchWorkflowRun,
  type WorkflowRunRecord,
} from "@/lib/workflows/remote";
import { NODE_STATUS_TONE, projectRun } from "@/lib/workflows/projection";
import type { WorkflowDraft } from "@/lib/workflows/graph";
import { formatRelativeTime } from "@/lib/utils/date";
import { toast } from "@/stores/toast-store";

export function WorkflowList() {
  const { context, error } = useOrgContext();
  const workflows = useQuery({
    queryKey: queryKeys.workflows(context?.orgId ?? "none"),
    enabled: context !== null,
    queryFn: async () => {
      if (context === null) return [];
      return listWorkflows(context);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Workflows" description="Graph definitions, publishing and runs." />
        {error === null ? <WorkspaceRequired feature="Workflows" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Workflows"
        description={`${context.orgName} · definitions are admin-authored, versions are immutable and runs are server-written.`}
        actions={
          <Link
            href="/app/workflows/builder"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-3 text-label font-medium text-accent-fg hover:bg-accent-hover"
          >
            <WorkflowGlyph size={14} />
            New workflow
          </Link>
        }
      />

      {workflows.isLoading ? (
        <Skeleton className="h-40" />
      ) : workflows.error !== null ? (
        <ErrorState error={toAurelithError(workflows.error)} />
      ) : (workflows.data ?? []).length === 0 ? (
        <EmptyState
          icon={<WorkflowGlyph size={20} />}
          title="No workflows"
          description="Author a graph, validate it on the server, then publish an immutable version before any run can start."
          action={
            <Link
              href="/app/workflows/builder"
              className="inline-flex h-8 items-center rounded-sm bg-accent px-3 text-label text-accent-fg hover:bg-accent-hover"
            >
              Open the builder
            </Link>
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {(workflows.data ?? []).map((workflow) => (
            <li key={workflow.id} className="rounded-md border border-line bg-surface-elevated p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <Link href={`/app/workflows/${workflow.id}`} className="text-body font-medium text-ink hover:underline">
                    {workflow.name}
                  </Link>
                  <span className="text-caption text-ink-muted">
                    {workflow.description.length === 0 ? "No description." : workflow.description}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={workflow.status} />
                  <Badge tone="outline" size="sm">
                    v{workflow.publishedVersion ?? 0}
                  </Badge>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                <Link href={`/app/workflows/builder?id=${workflow.id}`} className="text-accent-ink underline underline-offset-4">
                  Edit draft
                </Link>
                <span>updated {formatRelativeTime(workflow.updatedAt ?? workflow.createdAt ?? "")}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "published" || status === "completed"
      ? "success"
      : status === "disabled" || status === "paused" || status === "awaiting_approval" || status === "timed_out"
        ? "warning"
        : status === "failed" || status === "rejected"
          ? "danger"
          : status === "running"
            ? "accent"
            : "neutral";
  return (
    <Badge tone={tone} size="sm">
      {status}
    </Badge>
  );
}

export function WorkflowDetail() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const workflowId = typeof params.id === "string" ? params.id : "";
  const { context, error: contextError } = useOrgContext();
  const [runId, setRunId] = useState<string | null>(search.get("run"));
  const [run, setRun] = useState<WorkflowRunRecord | null>(null);
  const [runError, setRunError] = useState<AurelithError | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [note, setNote] = useState("");
  const [deciding, setDeciding] = useState(false);
  const [localError, setLocalError] = useState<AurelithError | null>(null);

  const workflowQuery = useQuery({
    queryKey: queryKeys.workflow(context?.orgId ?? "none", workflowId),
    enabled: context !== null && workflowId.length > 0,
    queryFn: async () => {
      if (context === null) return null;
      return getWorkflow(context, workflowId);
    },
  });

  const record = workflowQuery.data ?? null;

  // Subscribe after mount and after reload (run id comes from the URL).
  useEffect(() => {
    if (context === null || runId === null) return undefined;
    return watchWorkflowRun(context, runId, {
      onData: (next) => setRun(next),
      onError: (error) => setRunError(error),
    });
  }, [context, runId]);

  useEffect(() => {
    if (context === null || runId === null) return;
    void getWorkflowRun(context, runId)
      .then((fetched) => setRun(fetched))
      .catch((cause: unknown) => setRunError(toAurelithError(cause)));
  }, [context, runId]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Workflow" description="Definition, publishing and runs." />
        {contextError === null ? <WorkspaceRequired feature="Workflow" /> : <ErrorState error={contextError} />}
      </div>
    );
  }
  const ctx = context;
  const draft = (record?.draft ?? null) as WorkflowDraft | null;
  const projection = run === null ? null : projectRun({ run, draft });
  const declaredInputs = draft?.inputs ?? [];

  const publish = async () => {
    setPublishing(true);
    try {
      const result = await callableWorkflowGateway.publish(workflowId);
      toast.success(`Published v${result.version}`, result.versionId);
      await workflowQuery.refetch();
    } catch (cause) {
      setLocalError(toAurelithError(cause));
    } finally {
      setPublishing(false);
    }
  };

  const start = async () => {
    setStarting(true);
    setLocalError(null);
    try {
      const payload: Record<string, unknown> = {};
      for (const input of declaredInputs) {
        const raw = inputs[input.name] ?? "";
        if (raw.length === 0) continue;
        if (input.kind === "json") {
          try {
            payload[input.name] = JSON.parse(raw) as unknown;
          } catch {
            throw new Error(`Input "${input.name}" must be valid JSON.`);
          }
        } else {
          payload[input.name] = raw;
        }
      }
      const result = await callableWorkflowGateway.start(workflowId, payload);
      setRunId(result.runId);
      toast.success("Run started", `${result.status} · ${result.phase}`);
    } catch (cause) {
      setLocalError(toAurelithError(cause));
    } finally {
      setStarting(false);
    }
  };

  const decide = async (decision: "approve" | "deny") => {
    if (run === null || projection?.pendingApproval === null || projection === null) return;
    setDeciding(true);
    try {
      await callableWorkflowGateway.approve({
        runId: run.id,
        nodeId: projection.pendingApproval.nodeId,
        decision,
        ...(note.length === 0 ? {} : { note }),
      });
      setNote("");
      toast.success(
        decision === "approve" ? "Step approved" : "Step denied",
        decision === "deny"
          ? "The run moves to REJECTED with AGENT_PERMISSION_DENIED; no retry loop."
          : "The run resumes from the checkpoint; a repeat decision is idempotent.",
      );
    } catch (cause) {
      setLocalError(toAurelithError(cause));
    } finally {
      setDeciding(false);
    }
  };

  const cancel = async () => {
    if (run === null) return;
    try {
      await callableWorkflowGateway.cancel({ runId: run.id });
      toast.success("Cancellation requested");
    } catch (cause) {
      setLocalError(toAurelithError(cause));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={record?.name ?? "Workflow"}
        description="Draft edits never touch a published version; runs pin the version they started with."
        breadcrumbs={[{ label: "Workflows", href: "/app/workflows" }, { label: record?.name ?? workflowId }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {record === null ? null : <StatusBadge status={record.status} />}
            <Link
              href={`/app/workflows/builder?id=${workflowId}`}
              className="inline-flex h-8 items-center rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
            >
              Edit draft
            </Link>
            <Button
              size="sm"
              loading={publishing}
              disabled={!ctx.isAdmin || record === null}
              onClick={() => void publish()}
            >
              Publish
            </Button>
          </div>
        }
      />

      {localError === null ? null : <ErrorState error={localError} />}
      {runError === null ? null : <ErrorState error={runError} />}

      {workflowQuery.isLoading ? (
        <Skeleton className="h-40" />
      ) : workflowQuery.error !== null ? (
        <ErrorState error={toAurelithError(workflowQuery.error)} />
      ) : record === null ? (
        <EmptyState icon={<WorkflowGlyph size={20} />} title="Workflow not found" description="It may have been deleted or belongs to another organization." />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle as="h2">Published version</CardTitle>
              <CardDescription>
                {record.publishedVersion === null
                  ? "Not published yet. Runs require a published version."
                  : `v${record.publishedVersion} · immutable. A new publish creates the next version; this draft never mutates it.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
              <Badge tone="outline" size="sm">
                {record.publishedVersionId ?? "no published version"}
              </Badge>
              <span>{draft?.nodes.length ?? 0} nodes · {draft?.edges.length ?? 0} edges</span>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle as="h2">Start a run</CardTitle>
                <CardDescription>
                  Inputs are derived from the definition&apos;s input contract. The server validates and executes.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {declaredInputs.length === 0 ? (
                  <p className="text-caption text-ink-muted">
                    This workflow declares no inputs; the run starts with an empty object.
                  </p>
                ) : (
                  declaredInputs.map((input) => (
                    <Input
                      key={input.name}
                      label={`${input.name}${input.required === true ? " (required)" : ""}`}
                      hint={input.kind === "json" ? "JSON value" : input.kind}
                      value={inputs[input.name] ?? ""}
                      onChange={(event) =>
                        setInputs((current) => ({ ...current, [input.name]: event.currentTarget.value }))
                      }
                    />
                  ))
                )}
                <Button
                  size="sm"
                  loading={starting}
                  disabled={record.status !== "published" || !ctx.isContributor}
                  onClick={() => void start()}
                >
                  Start run
                </Button>
                {record.status !== "published" ? (
                  <p className="text-[11px] text-ink-muted">Publish before running: unpublished workflows are refused by the callable.</p>
                ) : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <div>
                  <CardTitle as="h2">Run</CardTitle>
                  <CardDescription>
                    {run === null
                      ? "No run selected. A run id in the URL survives a reload."
                      : `${run.id} · ${run.phase}`}
                  </CardDescription>
                </div>
                {projection?.pendingApproval === null || projection === null ? null : (
                  <Badge tone="warning" size="sm">
                    awaiting approval
                  </Badge>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {projection === null ? (
                  <p className="text-caption text-ink-muted">Start a run to see per-node state from workflow_runs.</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
                      <StatusBadge status={run?.status === "paused" ? "paused" : run?.status === "completed" ? "completed" : run?.status === "failed" ? "failed" : run?.status === "cancelled" ? "cancelled" : "running"} />
                      <span className="font-mono">{run?.phase}</span>
                      {run?.errorCode === null || run?.errorCode === undefined ? null : (
                        <Badge tone="danger" size="sm">
                          {run.errorCode}
                        </Badge>
                      )}
                    </div>
                    <Progress label={`Steps ${projection.stepsUsed}/${projection.stepBudget}`} value={Math.round((projection.stepsUsed / Math.max(1, projection.stepBudget)) * 100)} size="sm" />
                    {projection.elapsedMs === null ? null : (
                      <Progress label={`Elapsed ${Math.round(projection.elapsedMs / 1000)}s / ${Math.round(projection.wallClockBudgetMs / 1000)}s`} value={Math.round((projection.elapsedMs / Math.max(1, projection.wallClockBudgetMs)) * 100)} size="sm" />
                    )}

                    {projection.pendingApproval === null ? null : (
                      <div className="rounded-md border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2.5">
                        <p className="text-body font-medium text-ink">Approval required for {projection.pendingApproval.nodeId}</p>
                        <p className="mt-1 text-[11px] text-ink-muted">
                          Expires {projection.pendingApproval.expiresAtMs === null ? "unknown" : formatRelativeTime(new Date(projection.pendingApproval.expiresAtMs).toISOString())} · single-use.
                          Expiry is TIMED_OUT with AGENT_TIMEOUT; a repeat decision is idempotent and changes nothing.
                        </p>
                        <Input label="Decision note" value={note} onChange={(event) => setNote(event.currentTarget.value)} maxLength={500} />
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button size="sm" loading={deciding} disabled={!ctx.isAdmin} onClick={() => void decide("approve")}>
                            Approve step
                          </Button>
                          <Button size="sm" variant="destructive" loading={deciding} disabled={!ctx.isAdmin} onClick={() => void decide("deny")}>
                            Deny step
                          </Button>
                        </div>
                      </div>
                    )}

                    <TableShell label="Node states">
                      <TableHead>
                        <tr>
                          <TableHeaderCell>Node</TableHeaderCell>
                          <TableHeaderCell>State</TableHeaderCell>
                          <TableHeaderCell>Attempts</TableHeaderCell>
                          <TableHeaderCell>Duration</TableHeaderCell>
                          <TableHeaderCell>Error</TableHeaderCell>
                        </tr>
                      </TableHead>
                      <TableBody>
                        {projection.nodes.map((node) => (
                          <TableRow key={node.nodeId}>
                            <TableCell className="text-caption">{node.label}</TableCell>
                            <TableCell>
                              <Badge tone={NODE_STATUS_TONE[node.status]} size="sm">
                                {node.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono">{node.attempts}</TableCell>
                            <TableCell className="font-mono">{node.durationMs === null ? "—" : `${node.durationMs} ms`}</TableCell>
                            <TableCell className="font-mono text-caption">{node.errorCode ?? "—"}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </TableShell>

                    {projection.terminal ? null : (
                      <Button size="sm" variant="secondary" onClick={() => void cancel()}>
                        Cancel run
                      </Button>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
