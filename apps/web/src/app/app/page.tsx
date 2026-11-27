"use client";

import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowRight,
  Bot,
  Gauge,
  Library,
  MessageSquare,
  Sparkles,
  Workflow as WorkflowIcon,
} from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { ExecutionIndicator } from "@/components/ui/indicators";
import { IdentityPanel } from "@/components/identity-scene/identity-panel";
import type { ExecutionSummary } from "@/components/identity-scene/mapping";
import { toAurelithError } from "@/lib/domain/errors";
import { PLAN_CATALOG, evaluateEntitlement, formatEntitlementLimit } from "@/lib/domain/entitlements";
import type { Conversation } from "@/lib/domain/schemas";
import { getDb } from "@/lib/db/database";
import { useInferenceAvailability } from "@/lib/hooks/use-inference-availability";
import { useActiveWorkspace } from "@/stores/shell-store";
import { useExecutionStore } from "@/stores/execution-store";
import { formatNumber, formatRelativeTime } from "@/lib/utils/date";

interface DashboardData {
  readonly counts: {
    conversations: number;
    messages: number;
    collections: number;
    agents: number;
    workflows: number;
    inferencesThisMonth: number;
  };
  readonly recent: Conversation[];
  /** Newest local execution, for the identity scene's state mapping. */
  readonly lastExecution: ExecutionSummary | null;
}

function StatCard({
  label,
  value,
  icon,
  hint,
  href,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  hint: string;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="group rounded-lg border border-line bg-surface-elevated p-4 transition-colors duration-fast hover:border-line-strong hover:bg-surface-secondary"
    >
      <div className="flex items-center justify-between">
        <span className="text-caption text-ink-muted">{label}</span>
        <span className="text-ink-muted transition-colors duration-fast group-hover:text-accent-ink">
          {icon}
        </span>
      </div>
      <p className="mt-2 font-mono text-numeric tabular-nums text-ink">{formatNumber(value)}</p>
      <p className="mt-1 text-[11px] text-ink-muted">{hint}</p>
    </Link>
  );
}

export default function DashboardPage() {
  const workspace = useActiveWorkspace();
  const mode = useExecutionStore((state) => state.mode);
  const availability = useInferenceAvailability();
  const plan = PLAN_CATALOG.get(workspace.planId);
  const planName = plan?.displayName ?? workspace.planId;

  const dashboard = useLiveQuery(async () => {
    try {
      const db = getDb();
      const monthPrefix = new Date().toISOString().slice(0, 7);

      const [conversations, messages, collections, agents, workflows, executions, rows] =
        await Promise.all([
          db.conversations.where("organizationId").equals(workspace.id).count(),
          db.messages.where("organizationId").equals(workspace.id).count(),
          db.collections.where("organizationId").equals(workspace.id).count(),
          db.agents.where("organizationId").equals(workspace.id).count(),
          db.workflows.where("organizationId").equals(workspace.id).count(),
          db.executions.where("organizationId").equals(workspace.id).toArray(),
          db.conversations.where("organizationId").equals(workspace.id).toArray(),
        ]);

      const newest = executions
        .slice()
        .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];

      const data: DashboardData = {
        counts: {
          conversations,
          messages,
          collections,
          agents,
          workflows,
          inferencesThisMonth: executions.filter((execution) =>
            execution.startedAt.startsWith(monthPrefix),
          ).length,
        },
        recent: rows
          .slice()
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 5),
        lastExecution:
          newest === undefined
            ? null
            : {
                id: newest.id,
                requestedMode: newest.requestedMode,
                status: newest.status,
                errorCode: newest.errorCode ?? null,
              },
      };

      return { ok: true as const, data };
    } catch (error) {
      return { ok: false as const, error: toAurelithError(error) };
    }
  }, [workspace.id]);

  const agentLimit = evaluateEntitlement({
    planId: workspace.planId,
    key: "agents.create",
    usage: dashboard?.ok === true ? dashboard.data.counts.agents : 0,
  });
  const collectionLimit = evaluateEntitlement({
    planId: workspace.planId,
    key: "knowledge.storage",
    usage: dashboard?.ok === true ? dashboard.data.counts.collections : 0,
  });
  const inferenceLimit = evaluateEntitlement({
    planId: workspace.planId,
    key: "intelligence.cloud",
    usage: dashboard?.ok === true ? dashboard.data.counts.inferencesThisMonth : 0,
  });
  const workflowLimit = evaluateEntitlement({
    planId: workspace.planId,
    key: "workflows.create",
    usage: dashboard?.ok === true ? dashboard.data.counts.workflows : 0,
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Dashboard"
        description={`${workspace.name} · ${planName} plan · ${workspace.role}. Local-first records on this device.`}
        actions={
          <>
            <Link
              href="/app/knowledge"
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label font-medium text-ink transition-colors duration-fast hover:bg-surface-elevated"
            >
              <Library aria-hidden="true" className="size-4" />
              Collections
            </Link>
            <Link
              href="/app/intelligence"
              className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-3 text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
            >
              <Sparkles aria-hidden="true" className="size-4" />
              New conversation
            </Link>
          </>
        }
      />

      {dashboard === undefined ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-28" label="Loading workspace metrics" />
          ))}
        </div>
      ) : dashboard.ok ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="Conversations"
            value={dashboard.data.counts.conversations}
            icon={<MessageSquare aria-hidden="true" className="size-4" />}
            hint="Stored in this browser"
            href="/app/intelligence"
          />
          <StatCard
            label="Messages"
            value={dashboard.data.counts.messages}
            icon={<Sparkles aria-hidden="true" className="size-4" />}
            hint="Across all conversations"
            href="/app/intelligence"
          />
          <StatCard
            label="Collections"
            value={dashboard.data.counts.collections}
            icon={<Library aria-hidden="true" className="size-4" />}
            hint={`${formatEntitlementLimit(collectionLimit.limit)} on ${planName}`}
            href="/app/knowledge"
          />
          <StatCard
            label="Agents"
            value={dashboard.data.counts.agents}
            icon={<Bot aria-hidden="true" className="size-4" />}
            hint={`${formatEntitlementLimit(agentLimit.limit)} on ${planName}`}
            href="/app/agents"
          />
        </div>
      ) : (
        <ErrorState error={dashboard.error} />
      )}

      <IdentityPanel
        mode={mode}
        lastExecution={dashboard?.ok === true ? dashboard.data.lastExecution : null}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Recent conversations</CardTitle>
              <CardDescription>The five most recently updated threads.</CardDescription>
            </div>
            <Link
              href="/app/intelligence"
              className="inline-flex items-center gap-1 text-caption text-accent-ink underline-offset-4 hover:underline"
            >
              Open intelligence <ArrowRight aria-hidden="true" className="size-3" />
            </Link>
          </CardHeader>
          <CardContent>
            {dashboard === undefined ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : !dashboard.ok ? (
              <ErrorState error={dashboard.error} compact />
            ) : dashboard.data.recent.length === 0 ? (
              <EmptyState
                compact
                icon={<Sparkles aria-hidden="true" />}
                title="No conversations yet"
                description="Start a thread to exercise hybrid inference. Messages are written to IndexedDB as they complete."
                action={
                  <Link
                    href="/app/intelligence"
                    className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink transition-colors duration-fast hover:bg-surface-elevated"
                  >
                    Open Intelligence
                  </Link>
                }
              />
            ) : (
              <ul className="flex flex-col divide-y divide-line-subtle">
                {dashboard.data.recent.map((conversation) => (
                  <li key={conversation.id}>
                    <Link
                      href={`/app/intelligence?c=${conversation.id}`}
                      className="flex items-center justify-between gap-3 py-2.5 transition-colors duration-fast hover:bg-surface-secondary/50"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-body text-ink">{conversation.title}</span>
                        <span className="text-caption text-ink-muted">
                          {conversation.model} · {conversation.messageCount} messages ·{" "}
                          {formatRelativeTime(conversation.updatedAt)}
                        </span>
                      </span>
                      <Badge tone="neutral" size="sm">
                        {conversation.executionMode}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Execution</CardTitle>
              <CardDescription>Requested mode and measured availability.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <ExecutionIndicator
                mode={mode}
                {...(availability === null ? {} : { availability })}
              />
              <p className="text-caption text-ink-muted">
                {availability === null
                  ? "Checking local runtime and Firebase configuration…"
                  : availability.cloud.available
                    ? "Cloud path is configured. Local generation is not wired in this phase."
                    : "No cloud configuration detected. Local generation is not wired in this phase, so inference will report unavailability rather than invent an answer."}
              </p>
              <Link
                href="/app/intelligence"
                className="text-caption text-accent-ink underline-offset-4 hover:underline"
              >
                Open intelligence surface
              </Link>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Entitlements</CardTitle>
              <CardDescription>
                Evaluated from the {planName} plan, not hardcoded in the UI.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Progress
                label="Inference this month"
                value={
                  inferenceLimit.limit === "unlimited" || inferenceLimit.limit === null
                    ? null
                    : (dashboard?.ok === true ? dashboard.data.counts.inferencesThisMonth : 0)
                }
                max={
                  typeof inferenceLimit.limit === "number" ? inferenceLimit.limit : 100
                }
                showValue={typeof inferenceLimit.limit === "number"}
              />
              <div className="flex items-center justify-between text-caption">
                <span className="text-ink-muted">Monthly inference limit</span>
                <span className="font-mono text-ink-secondary">
                  {formatEntitlementLimit(inferenceLimit.limit)}
                </span>
              </div>
              <div className="flex items-center justify-between text-caption">
                <span className="text-ink-muted">Agents</span>
                <span className="font-mono text-ink-secondary">
                  {dashboard?.ok === true ? dashboard.data.counts.agents : 0} /{" "}
                  {formatEntitlementLimit(agentLimit.limit)}
                </span>
              </div>
              <div className="flex items-center justify-between text-caption">
                <span className="text-ink-muted">Workflows</span>
                <span className="font-mono text-ink-secondary">
                  {dashboard?.ok === true ? dashboard.data.counts.workflows : 0} /{" "}
                  {formatEntitlementLimit(workflowLimit.limit)}
                </span>
              </div>
              <Link
                href="/pricing"
                className="inline-flex items-center gap-1 text-caption text-accent-ink underline-offset-4 hover:underline"
              >
                <Gauge aria-hidden="true" className="size-3" />
                Compare plans
              </Link>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Workflows</CardTitle>
              <WorkflowIcon aria-hidden="true" className="size-4 text-ink-muted" />
            </CardHeader>
            <CardContent>
              {dashboard !== undefined && dashboard.ok && dashboard.data.counts.workflows === 0 ? (
                <p className="text-caption text-ink-muted">
                  No workflows defined. A workflow needs at least one step before it can be saved.
                </p>
              ) : (
                <p className="text-caption text-ink-muted">
                  {dashboard?.ok === true ? dashboard.data.counts.workflows : 0} definition(s) on
                  this device.
                </p>
              )}
              <Link
                href="/app/workflows"
                className="mt-2 inline-block text-caption text-accent-ink underline-offset-4 hover:underline"
              >
                Manage workflows
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
