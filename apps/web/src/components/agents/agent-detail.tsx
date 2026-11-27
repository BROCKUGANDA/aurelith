"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronGlyph, ExecutorGlyph, ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableShell } from "@/components/ui/table";
import { AurelithError, toAurelithError, type AurelithError as AurelithErrorType } from "@/lib/domain/errors";
import { useAgent, useOrgContext } from "@/lib/data/hooks";
import { agentRunGateway, watchRun } from "@/lib/data/repositories/agents";
import {
  EMPTY_RUN_VIEW,
  applyRunSnapshot,
  applyRunSubscriptionError,
  approvalAvailable,
  startRunView,
  type RunViewState,
} from "@/lib/agents/run-view";
import {
  budgetUsage,
  deniedSteps,
  pendingApproval,
  phaseView,
  toolRequirement,
  TOOL_REQUIREMENTS,
} from "@/lib/agents/phase-view";
import { toast } from "@/stores/toast-store";
import { formatRelativeTime } from "@/lib/utils/date";
import { plannerModeLabel, validatePlannerSelection, type PlannerSelection } from "@/lib/agents/planner-view";

interface PlanDraftStep {
  readonly id: string;
  readonly toolId: string;
  readonly inputJson: string;
}

function defaultInput(toolId: string, orgId: string): string {
  if (toolId === "org.members.list") return JSON.stringify({ orgId, pageSize: 25 }, null, 2);
  if (toolId === "knowledge.retrieve") return JSON.stringify({ orgId, query: "policy", k: 8 }, null, 2);
  if (toolId === "documents.summarize") return JSON.stringify({ orgId, documentId: "document-id" }, null, 2);
  if (toolId === "integration.webhook.deliver") return JSON.stringify({ orgId, event: "agent.run.failed", sourceId: "run-id", data: { runId: "run-id" } }, null, 2);
  return JSON.stringify({ orgId }, null, 2);
}

export function AgentDetail() {
  const params = useParams<{ id: string }>();
  const agentId = typeof params.id === "string" ? params.id : "";
  const { context, error: contextError } = useOrgContext();
  const agent = useAgent(context, agentId);

  const [objective, setObjective] = useState("");
  const [planner, setPlanner] = useState<PlannerSelection>({ mode: "caller", modelId: "gemini-3.8-flash" });
  const [steps, setSteps] = useState<PlanDraftStep[]>([
    { id: "step-1", toolId: "usage.summary", inputJson: "{}" },
  ]);
  const [startError, setStartError] = useState<AurelithErrorType | null>(null);
  const [starting, setStarting] = useState(false);
  const [runState, setRunState] = useState<RunViewState>(EMPTY_RUN_VIEW);
  const [note, setNote] = useState("");
  const [deciding, setDeciding] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  useEffect(() => {
    if (context === null || runState.runId === null) return;
    return watchRun(context, runState.runId, {
      onData: (next) =>
        setRunState((current) =>
          next === null
            ? applyRunSubscriptionError(
                current,
                new AurelithError("DOCUMENT_INVALID", {
                  context: { reason: "run_document_missing", runId: current.runId },
                }),
              )
            : applyRunSnapshot(current, next),
        ),
      onError: (error) => setRunState((current) => applyRunSubscriptionError(current, error)),
    });
  }, [context, runState.runId]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Agent" description="Agent definition and run history." />
        {contextError === null ? <WorkspaceRequired feature="Agent detail" /> : <ErrorState error={contextError} />}
      </div>
    );
  }

  const ctx = context;
  const record = agent.data ?? null;
  const run = runState.run;
  const pendingRun = runState.pending;
  const runError = runState.error;
  const view = run === null ? null : phaseView(run.phase);
  const approval = run === null || runState.pendingSync ? null : pendingApproval(run);
  const denied = run === null ? [] : deniedSteps(run);
  const budgets = run === null ? null : budgetUsage(run);

  const addStep = () => {
    const toolId = "usage.summary";
    setSteps((current) => [
      ...current,
      { id: `step-${current.length + 1}`, toolId, inputJson: defaultInput(toolId, ctx.orgId) },
    ]);
  };

  const start = async () => {
    if (record === null) return;
    setStartError(null);

    if (record.status !== "active") {
      setStartError(
        new AurelithError("AGENT_PERMISSION_DENIED", {
          context: { reason: "agent_not_active", status: record.status },
        }),
      );
      return;
    }

    const plannerError = validatePlannerSelection(planner);
    if (plannerError !== null) {
      setStartError(new AurelithError("DOCUMENT_INVALID", { context: { reason: "invalid_planner_selection" } }));
      return;
    }
    const plan: { toolId: string; input: unknown }[] = [];
    for (const step of planner.mode === "caller" ? steps : []) {
      try {
        const parsed = JSON.parse(step.inputJson) as Record<string, unknown>;
        // An empty object means "use the tool's required input"; filling orgId
        // here keeps the operator's JSON literal and the tool schema in sync.
        const input = Object.keys(parsed).length === 0 ? { orgId: ctx.orgId } : parsed;
        plan.push({ toolId: step.toolId, input });
      } catch {
        setStartError(
          new AurelithError("DOCUMENT_INVALID", {
            context: { reason: "invalid_step_json", stepId: step.id },
          }),
        );
        return;
      }
    }

    setStarting(true);
    try {
      const response = await agentRunGateway.start(ctx, {
        agentId: record.id,
        objective,
        plan,
        planner: planner.mode === "model"
          ? { mode: "model", modelId: planner.modelId.trim() }
          : { mode: "caller" },
      });
      toast.success("Run started", `${plannerModeLabel(planner)} · ${response.status} · ${response.phase}`);
      setRunState(startRunView(response, new Date().toISOString()));
    } catch (error) {
      setStartError(toAurelithError(error));
    } finally {
      setStarting(false);
    }
  };

  const decide = async (decision: "approve" | "deny") => {
    if (run === null || approval === null || !approvalAvailable(runState)) return;
    setDeciding(true);
    try {
      await agentRunGateway.approve(ctx, {
        runId: run.id,
        approvalId: approval.approvalId,
        decision,
        ...(note.length === 0 ? {} : { note }),
      });
      setNote("");
      toast.success(decision === "approve" ? "Step approved" : "Step denied");
    } catch (error) {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
      setRunState((current) => ({ ...current, error: normalized }));
    } finally {
      setDeciding(false);
    }
  };

  const cancel = async () => {
    if (run === null) return;
    try {
      await agentRunGateway.cancel(ctx, {
        runId: run.id,
        ...(cancelReason.length === 0 ? {} : { reason: cancelReason }),
      });
      toast.success("Cancellation requested");
    } catch (error) {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={record?.name ?? "Agent"}
        description="Definitions are server records. Runs are server-only writes; this page observes them and asks the callables to act."
        breadcrumbs={[{ label: "Agents", href: "/app/agents" }, { label: record?.name ?? agentId }]}
        actions={
          <>
            <Link
              href="/app/agents"
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
            >
              <ChevronGlyph size={14} className="rotate-180" />
              Agents
            </Link>
            {record === null ? null : <StatusBadge status={record.status} />}
          </>
        }
      />

      {agent.isLoading ? (
        <Skeleton className="h-24" />
      ) : agent.error !== null ? (
        <ErrorState error={agent.error} />
      ) : record === null ? (
        <EmptyState
          icon={<ExecutorGlyph size={20} />}
          title="Agent not found"
          description="It may have been deleted, or it belongs to another organization."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>Definition</CardTitle>
              <CardDescription>
                {record.status === "active"
                  ? "Active: runs may start."
                  : "Only an active agent can run; activation is admin-only."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-caption text-ink-secondary">
              <p>{record.description.length === 0 ? "No description." : record.description}</p>
              <p className="text-ink-muted">
                created by {record.createdBy} · updated {formatRelativeTime(record.updatedAt ?? record.createdAt ?? "")}
              </p>
              <div className="flex flex-wrap gap-1">
                {TOOL_REQUIREMENTS.map((tool) => {
                  const config = record.config as { toolPermissions?: unknown };
                  const allowed =
                    Array.isArray(config.toolPermissions) &&
                    config.toolPermissions.some((entry) => entry === tool.toolId);
                  return (
                    <Badge key={tool.toolId} tone={allowed ? "accent" : "outline"} size="sm">
                      {tool.toolId}
                      {tool.requiresApproval ? " · approval" : ""}
                    </Badge>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Start a run</CardTitle>
              <CardDescription>
                Choose model planning or an explicit caller plan. The server validates every step and re-authorizes every call.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {startError === null ? null : <ErrorState error={startError} />}
              <Textarea
                label="Objective"
                value={objective}
                onChange={(event) => setObjective(event.currentTarget.value)}
                rows={2}
                maxLength={2_000}
                hint="Human intent stored on the run. In model mode it is sent to the configured server provider."
              />
              <Select
                label="Planner mode"
                value={planner.mode}
                onChange={(event) => setPlanner((current) => ({ ...current, mode: event.currentTarget.value as PlannerSelection["mode"] }))}
                options={[
                  { value: "caller", label: "Caller-supplied plan (no model)" },
                  { value: "model", label: "Model planning (server Vertex)" },
                ]}
              />
              {planner.mode === "model" ? (
                <Input
                  label="Model ID"
                  required
                  value={planner.modelId}
                  onChange={(event) => setPlanner((current) => ({ ...current, modelId: event.currentTarget.value }))}
                  maxLength={128}
                  hint="Must be enabled for the server's Vertex project. A disabled provider returns a real error; no caller-plan fallback occurs."
                />
              ) : null}
              <p className="text-caption text-ink-muted">{plannerModeLabel(planner)}</p>
              {planner.mode === "caller" ? <div className="flex flex-col gap-2">
                {steps.map((step, index) => {
                  const requirement = toolRequirement(step.toolId);
                  return (
                    <div key={step.id} className="rounded-sm border border-line p-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] text-ink-muted">#{index + 1}</span>
                        <Select
                          aria-label={`Step ${index + 1} tool`}
                          value={step.toolId}
                          onChange={(event) => {
                            const toolId = event.currentTarget.value;
                            setSteps((current) =>
                              current.map((entry) =>
                                entry.id === step.id
                                  ? { ...entry, toolId, inputJson: defaultInput(toolId, ctx.orgId) }
                                  : entry,
                              ),
                            );
                          }}
                          options={TOOL_REQUIREMENTS.map((tool) => ({
                            value: tool.toolId,
                            label: `${tool.label}${tool.requiresApproval ? " (approval)" : ""}`,
                          }))}
                          containerClassName="w-56"
                        />
                        {requirement === null ? null : (
                          <Badge tone={requirement.requiresApproval ? "warning" : "neutral"} size="sm">
                            {requirement.requiresApproval ? "approval required" : "no approval"}
                          </Badge>
                        )}
                      </div>
                      {requirement === null ? null : (
                        <p className="mt-1 text-[11px] text-ink-muted">{requirement.summary}</p>
                      )}
                      <Textarea
                        aria-label={`Step ${index + 1} input JSON`}
                        value={step.inputJson}
                        onChange={(event) =>
                          setSteps((current) =>
                            current.map((entry) =>
                              entry.id === step.id ? { ...entry, inputJson: event.currentTarget.value } : entry,
                            ),
                          )
                        }
                        rows={3}
                        className="mt-1 font-mono text-caption"
                      />
                    </div>
                  );
                })}
              </div> : null}
              <div className="flex flex-wrap items-center gap-2">
                {planner.mode === "caller" ? <Button size="sm" variant="secondary" onClick={addStep} disabled={steps.length >= 20}>
                  Add step
                </Button> : null}
                <Button
                  size="sm"
                  loading={starting}
                  disabled={objective.trim().length === 0 || record.status !== "active"}
                  onClick={() => void start()}
                  leadingIcon={<ExecutorGlyph size={14} />}
                >
                  Start run
                </Button>
                {record.status !== "active" ? (
                  <span className="text-caption text-ink-muted">Activate this agent first.</span>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle>Run</CardTitle>
                <CardDescription>
                  Live document from <code className="font-mono">agent_runs</code>; phase is
                  authoritative, status is the six-value projection.
                </CardDescription>
              </div>
              {view === null ? null : <Badge tone={view.tone} size="sm">{view.label}</Badge>}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {runError === null ? null : <ErrorState error={runError} />}
              {pendingRun === null ? null : (
                <div className="rounded-md border border-line bg-surface-secondary p-3">
                  <p className="flex items-center gap-2 text-body font-medium text-ink">
                    <ShieldGlyph size={16} /> Run accepted — awaiting the server snapshot
                  </p>
                  <p className="mt-1 text-caption text-ink-secondary">
                    <span className="font-mono">{pendingRun.runId}</span> · phase{" "}
                    <span className="font-mono">{pendingRun.phase}</span> · {pendingRun.status}.
                    Limits, steps and approval details appear only when the run document arrives;
                    nothing is assumed in the meantime.
                  </p>
                  {pendingRun.pendingApprovalId === null ? null : (
                    <p className="mt-1 text-caption text-ink-muted">
                      The server flagged approval <span className="font-mono">{pendingRun.pendingApprovalId}</span>{" "}
                      — the tool and its description load with the snapshot.
                    </p>
                  )}
                </div>
              )}
              {run === null ? (
                pendingRun === null ? (
                  <EmptyState
                    compact
                    icon={<ShieldGlyph size={20} />}
                    title="No run selected"
                    description="Starting a run returns its id; the panel then follows the run document and its approval gates."
                  />
                ) : null
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-caption text-ink-muted">
                    <span className="font-mono">{run.id}</span>
                    <Badge tone="outline" size="sm">
                      phase {run.phase}
                    </Badge>
                    <StatusBadge status={run.status} />
                    {run.errorCode === null ? null : (
                      <Badge tone="danger" size="sm">
                        {run.errorCode}
                      </Badge>
                    )}
                  </div>

                  {budgets === null ? null : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Progress
                        label={`Steps ${run.stepCount}/${run.limits.maxSteps}`}
                        value={Math.round(budgets.steps * 100)}
                        size="sm"
                      />
                      <Progress
                        label={`Tool calls ${run.toolCallCount}/${run.limits.maxToolCalls}`}
                        value={Math.round(budgets.tools * 100)}
                        size="sm"
                      />
                    </div>
                  )}

                  {approval === null ? null : (
                    <div className="rounded-md border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-3">
                      <p className="flex items-center gap-2 text-body font-medium text-ink">
                        <ShieldGlyph size={16} />
                        Approval required for step {approval.stepIndex + 1}
                      </p>
                      <p className="mt-1 text-caption text-ink-secondary">
                        Tool <code className="font-mono">{approval.toolId}</code> ·{" "}
                        {approval.requirement?.summary ?? "No client-side description for this tool."}
                      </p>
                      <p className="mt-1 text-[11px] text-ink-muted">
                        Expires {approval.expiresAt === null ? "unknown" : formatRelativeTime(approval.expiresAt)} ·
                        single-use · admin only
                      </p>
                      <div className="mt-2 flex flex-col gap-2">
                        <Input
                          label="Note (optional)"
                          value={note}
                          onChange={(event) => setNote(event.currentTarget.value)}
                          maxLength={500}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            loading={deciding}
                            disabled={!ctx.isAdmin}
                            onClick={() => void decide("approve")}
                          >
                            Approve step
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            loading={deciding}
                            disabled={!ctx.isAdmin}
                            onClick={() => void decide("deny")}
                          >
                            Deny step
                          </Button>
                          {!ctx.isAdmin ? (
                            <span className="text-caption text-ink-muted">
                              Approvals are admin-only; the callable re-checks this.
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  )}

                  {denied.length === 0 ? null : (
                    <ErrorState
                      error={
                        new AurelithError("AGENT_PERMISSION_DENIED", {
                          context: {
                            reason: "tool_call_denied",
                            steps: denied.map((step) => step.index).join(","),
                          },
                        })
                      }
                    />
                  )}

                  {run.steps.length === 0 ? (
                    <p className="text-caption text-ink-muted">
                      No steps recorded yet. The server appends them as the run advances.
                    </p>
                  ) : (
                    <TableShell label="Run steps">
                      <TableHead>
                        <tr>
                          <TableHeaderCell>#</TableHeaderCell>
                          <TableHeaderCell>Kind</TableHeaderCell>
                          <TableHeaderCell>Tool</TableHeaderCell>
                          <TableHeaderCell>Status</TableHeaderCell>
                          <TableHeaderCell>Duration</TableHeaderCell>
                          <TableHeaderCell>Error</TableHeaderCell>
                        </tr>
                      </TableHead>
                      <TableBody>
                        {run.steps.map((step) => (
                          <TableRow key={step.index}>
                            <TableCell className="font-mono">{step.index}</TableCell>
                            <TableCell>{step.kind}</TableCell>
                            <TableCell className="font-mono text-caption">{step.toolKey ?? "—"}</TableCell>
                            <TableCell>
                              <StatusBadge status={step.status} />
                            </TableCell>
                            <TableCell className="font-mono">{step.durationMs} ms</TableCell>
                            <TableCell className="font-mono text-caption">{step.errorCode ?? "—"}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </TableShell>
                  )}

                  {view?.terminal === true ? null : (
                    <div className="flex flex-wrap items-end gap-2">
                      <Input
                        label="Cancel reason (optional)"
                        value={cancelReason}
                        onChange={(event) => setCancelReason(event.currentTarget.value)}
                        maxLength={300}
                        containerClassName="max-w-sm"
                      />
                      <Button size="sm" variant="secondary" onClick={() => void cancel()}>
                        Cancel run
                      </Button>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
