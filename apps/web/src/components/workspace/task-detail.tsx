"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, Skeleton } from "@/components/ui";
import { useOrgContext } from "@/lib/data/hooks";
import { getTask } from "@/lib/data/workspace-repo";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { TaskCollaboration } from "./task-collaboration";

export function TaskDetail({ taskId }: { readonly taskId: string }) {
  const { context } = useOrgContext();
  const task = useQuery({
    queryKey: ["org", context?.orgId ?? "none", "task", taskId],
    queryFn: () => getTask(context!.orgId, taskId),
    enabled: context !== null,
  });

  if (context === null) return <Skeleton className="h-64" />;
  return (
    <div className="flex flex-col gap-4">
      <Link href="/app/tasks" className="text-body-sm text-accent-ink underline underline-offset-4">Back to tasks</Link>
      {task.isLoading ? <Skeleton className="h-64" /> : null}
      {task.isError ? <ErrorState error={toAurelithError(task.error, { context: { operation: "tasks.get" } })} onRetry={() => task.refetch()} /> : null}
      {task.data === null ? <ErrorState error={new AurelithError("DOCUMENT_INVALID", { context: { reason: "task_missing" } })} /> : null}
      {task.data !== undefined && task.data !== null ? (
        <Card>
          <CardHeader>
            <CardTitle>{task.data.title}</CardTitle>
            <CardDescription>{task.data.description || "No description provided."}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Badge tone="outline">{task.data.status}</Badge>
              <Badge tone="outline">{task.data.priority} priority</Badge>
              <Badge tone="outline">version {task.data.version}</Badge>
            </div>
            <dl className="grid gap-3 text-body-sm sm:grid-cols-2">
              <div><dt className="text-ink-muted">Assignee</dt><dd>{task.data.assigneeUid ?? "Unassigned"}</dd></div>
              <div><dt className="text-ink-muted">Project</dt><dd>{task.data.projectId ?? "No project"}</dd></div>
              <div><dt className="text-ink-muted">Created by</dt><dd>{task.data.createdBy ?? "Unknown"}</dd></div>
              <div><dt className="text-ink-muted">Dependencies</dt><dd>{task.data.dependencyIds.length === 0 ? "None" : task.data.dependencyIds.join(", ")}</dd></div>
            </dl>
            <TaskCollaboration task={task.data} version={task.data.version} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
