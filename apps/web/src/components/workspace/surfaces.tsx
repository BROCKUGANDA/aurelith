"use client";

/**
 * Tasks and projects surfaces.
 *
 * Task writes are rule-backed; the error shown is the rules decision. Project
 * writes are callables. Reads: tasks/projects are org-scoped rule-backed queries
 * because no list callable exists (stated in-product).
 */

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/shell/page-header";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Skeleton,
} from "@/components/ui";
import { Input } from "@/components/ui/field";
import { CachedBanner } from "@/components/ui/cached-banner";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { listMemberPage } from "@/lib/data/organization-repo";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  addProjectMembers,
  archiveProject,
  createProject,
  createTask,
  getProject,
  listProjectMembers,
  listProjects,
  listTasks,
  removeProjectMembers,
  transitionTask,
  updateProject,
  type ProjectRecord,
  type TaskRecord,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/data/workspace-repo";
import { availableTaskTransitions } from "@/lib/tasks/contract";
import { formatRelativeTime } from "@/lib/utils/date";
import { TaskCollaboration } from "./task-collaboration";

const container = "flex flex-col gap-6";
const muted = "text-body-sm text-ink-muted";

function TaskError({ error, operation }: { error: unknown; operation: string }): ReactNode {
  return <ErrorState error={toAurelithError(error, { context: { operation } })} />;
}

const statusTone: Readonly<Record<TaskStatus, "neutral" | "info" | "warning" | "success" | "danger">> = {
  todo: "neutral",
  doing: "info",
  blocked: "warning",
  done: "success",
  cancelled: "danger",
};

// ---------------------------------------------------------------------- tasks

export function TasksPage() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const tasks = useQuery({
    queryKey: queryKeys.tasks(context?.orgId ?? "none"),
    queryFn: () => listTasks({ orgId: context!.orgId }),
    enabled: context !== null,
  });
  const members = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "members-all"],
    queryFn: () => listMemberPage({ orgId: context!.orgId, pageSize: 100 }),
    enabled: context !== null,
  });

  const [statusFilter, setStatusFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [projectId, setProjectId] = useState("");
  const [assigneeUid, setAssigneeUid] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [optimistic, setOptimistic] = useState<Readonly<Record<string, { status: TaskStatus; version: number }>>>({});

  const activeMembers = (members.data?.members ?? []).filter((member) => member.status === "active");
  const rows = useMemo(() => {
    return (tasks.data?.items ?? []).filter((task) => {
      if (statusFilter !== "" && task.status !== statusFilter) return false;
      if (assigneeFilter !== "" && task.assigneeUid !== assigneeFilter) return false;
      if (projectFilter !== "" && task.projectId !== projectFilter) return false;
      return true;
    });
  }, [tasks.data, statusFilter, assigneeFilter, projectFilter]);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Tasks" description="Org-scoped tasks." />
        {error === null ? <Skeleton className="h-64 w-full" /> : <TaskError error={error} operation="tasks" />}
      </div>
    );
  }

  const create = async (): Promise<void> => {
    setBusy("create");
    setMessage(null);
    try {
      await createTask({
        orgId: context.orgId,
        title: title.trim(),
        description: description.trim(),
        priority,
        assigneeUid: assigneeUid === "" ? null : assigneeUid,
        projectId: projectId === "" ? null : projectId,
      });
      setTitle("");
      setDescription("");
      setMessage({ kind: "ok", text: "Task created." });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(context.orgId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "tasks.create" } });
      setMessage({ kind: "error", text: `${normalized.definition.explanation} ${normalized.recovery}`.trim() });
    } finally {
      setBusy(null);
    }
  };

  const changeStatus = async (task: TaskRecord, next: TaskStatus): Promise<void> => {
    setOptimistic((current) => ({ ...current, [task.id]: { status: next, version: task.version + 1 } }));
    setMessage(null);
    try {
      const result = await transitionTask({ taskId: task.id, to: next, expectedVersion: task.version });
      setOptimistic((current) => ({ ...current, [task.id]: { status: next, version: result.version } }));
      setMessage({ kind: "ok", text: `Status saved for “${task.title}”.` });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(context.orgId) });
    } catch (caught) {
      // Roll back the optimistic value: the rules decided otherwise.
      setOptimistic((current) => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      const normalized = toAurelithError(caught, { context: { operation: "tasks.status" } });
      setMessage({ kind: "error", text: `Rejected by rules: ${normalized.definition.explanation}` });
    }
  };

  const projects = tasks.data?.items ?? [];
  const projectIds = [...new Set(projects.map((task) => task.projectId).filter((id): id is string => id !== null))];

  return (
    <div className={container}>
      <PageHeader title="Tasks" description="Canonical task workflow with server-validated transitions and version checks." />

      {message === null ? null : (
        <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "rounded-md border border-[var(--color-state-error-border)] p-3 text-body-sm" : "rounded-md border border-line bg-surface-secondary p-3 text-body-sm"}>
          {message.text}
        </p>
      )}

      <Card>
        <CardHeader><CardTitle>New task</CardTitle></CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <Input label="Title" required value={title} onChange={(event) => setTitle(event.target.value)} maxLength={300} />
            <Input label="Description" value={description} onChange={(event) => setDescription(event.target.value)} />
            <div className="flex flex-wrap gap-3">
              <label className="flex flex-col gap-1 text-body-sm">
                <span className="text-ink-muted">Priority</span>
                <select value={priority} onChange={(event) => setPriority(event.target.value as TaskPriority)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                  {TASK_PRIORITIES.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-body-sm">
                <span className="text-ink-muted">Assignee (optional)</span>
                <select value={assigneeUid} onChange={(event) => setAssigneeUid(event.target.value)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                  <option value="">Unassigned</option>
                  {activeMembers.map((member) => (
                    <option key={member.uid ?? member.memberId} value={member.uid ?? ""} disabled={member.uid === null}>
                      {member.email ?? member.uid}
                    </option>
                  ))}
                </select>
              </label>
              <Input label="Project id (optional)" value={projectId} onChange={(event) => setProjectId(event.target.value)} />
            </div>
            <Button type="submit" loading={busy === "create"} disabled={title.trim().length < 2}>
              Create task
            </Button>
          </form>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
            <option value="">All</option>
            {TASK_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Assignee</span>
          <select value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
            <option value="">Anyone</option>
            {activeMembers.map((member) => (
              <option key={member.uid ?? member.memberId} value={member.uid ?? ""} disabled={member.uid === null}>
                {member.email ?? member.uid}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Project</span>
          <select value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
            <option value="">Any project</option>
            {projectIds.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
      </div>

      {tasks.isLoading ? <Skeleton className="h-48 w-full" /> : null}
      {tasks.isError ? <TaskError error={tasks.error} operation="tasks.list" /> : null}
      {tasks.data === undefined ? null : (
        <CachedBanner fromCache={tasks.data.fromCache} cachedAt={tasks.data.cachedAt} />
      )}
      {tasks.data !== undefined && rows.length === 0 ? (
        <EmptyState title="No tasks in this view" description="Filters can hide every task; clear them to see all tasks you can read." />
      ) : null}

      <ul className="flex flex-col gap-2">
        {rows.map((task) => {
          const pending = optimistic[task.id];
          const status = pending?.status ?? task.status;
          const version = pending?.version ?? task.version;
          return (
            <li key={task.id}>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-body">{task.title}</CardTitle>
                    <CardDescription>
                      {task.priority} · {task.assigneeUid ?? "unassigned"} ·{" "}
                      {task.updatedAtMs === null ? "unknown update" : formatRelativeTime(new Date(task.updatedAtMs).toISOString())}
                    </CardDescription>
                  </div>
                  <Badge tone={statusTone[status]}>{status}</Badge>
                </CardHeader>
                {task.description === "" ? null : (
                  <CardContent><p className="text-body-sm text-ink-secondary">{task.description}</p></CardContent>
                )}
                <CardContent className="flex flex-wrap items-center gap-2">
                  <TaskCollaboration task={task} version={version} />
                </CardContent>
                <CardContent className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-body-sm">
                    <span className="text-ink-muted">Status</span>
                    <select
                      disabled={busy !== null || availableTaskTransitions(status).length === 0}
                      value={status}
                      onChange={(event) => void changeStatus(task, event.target.value as TaskStatus)}
                      className="h-8 rounded-md border border-line bg-input px-2 text-body-sm"
                    >
                      {availableTaskTransitions(status).map((value) => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
      <p className={muted}>
        Task mutations use authenticated callables. Terminal tasks cannot reopen; stale versions return a conflict.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------- projects

export function ProjectsPage() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const projects = useQuery({
    queryKey: queryKeys.projects(context?.orgId ?? "none"),
    queryFn: () => listProjects(context!.orgId),
    enabled: context !== null,
  });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Projects" description="Org-scoped projects." />
        {error === null ? <Skeleton className="h-64 w-full" /> : <TaskError error={error} operation="projects" />}
      </div>
    );
  }

  return (
    <div className={container}>
      <PageHeader title="Projects" description="Create, update, archive and manage members." />
      <p className={muted}>
        The read path is a rule-backed org query (<code>projects</code>), not a callable: there is no{" "}
        <code>listProjects</code> callable in <code>functions/src/collaboration/projects.ts</code>.
        Project deletion is not offered; the only terminal action is archive.
      </p>
      {message === null ? null : <p role="status" className="text-body-sm">{message}</p>}
      <Card>
        <CardHeader><CardTitle>New project</CardTitle></CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              setMessage(null);
              void createProject({ orgId: context.orgId, name: name.trim(), description })
                .then(async () => {
                  setName("");
                  setDescription("");
                  setMessage("Project created by callable.");
                  await queryClient.invalidateQueries({ queryKey: queryKeys.projects(context.orgId) });
                })
                .catch((caught: unknown) => {
                  const normalized = toAurelithError(caught, { context: { operation: "createProject" } });
                  setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
                })
                .finally(() => setBusy(false));
            }}
          >
            <Input label="Name" required value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={120} />
            <Input label="Description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
            <Button type="submit" loading={busy} disabled={name.trim().length < 2}>Create project</Button>
          </form>
        </CardContent>
      </Card>

      {projects.isLoading ? <Skeleton className="h-40 w-full" /> : null}
      {projects.isError ? <TaskError error={projects.error} operation="projects.list" /> : null}
      {projects.data !== undefined && projects.data.length === 0 ? (
        <EmptyState title="No projects yet" description="Create one above; the list is org-scoped and rule-backed." />
      ) : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {(projects.data ?? []).map((project) => (
          <li key={project.id}>
            <ProjectCard project={project} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProjectCard({ project }: { project: ProjectRecord }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-body">{project.name}</CardTitle>
        <CardDescription>{project.status} · {project.description === "" ? "no description" : project.description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Link href={`/app/projects/${encodeURIComponent(project.id)}`} className="text-body-sm underline underline-offset-2">
          Open project
        </Link>
      </CardContent>
    </Card>
  );
}

export function ProjectDetail({ projectId }: { readonly projectId: string }) {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const project = useQuery({
    queryKey: queryKeys.project(context?.orgId ?? "none", projectId),
    queryFn: () => getProject(context!.orgId, projectId),
    enabled: context !== null,
  });
  const members = useQuery({
    queryKey: queryKeys.projectMembers(context?.orgId ?? "none", projectId),
    queryFn: () => listProjectMembers(projectId),
    enabled: context !== null,
  });
  const rollup = useQuery({
    queryKey: queryKeys.tasksForProject(context?.orgId ?? "none", projectId),
    queryFn: () => listTasks({ orgId: context!.orgId, projectId }),
    enabled: context !== null,
  });
  const [name, setName] = useState("");
  const [uidInput, setUidInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Project" description="Project detail." />
        {error === null ? <Skeleton className="h-64 w-full" /> : <TaskError error={error} operation="project" />}
      </div>
    );
  }

  const record = project.data;
  const run = async (operation: string, task: () => Promise<void>): Promise<void> => {
    setBusy(operation);
    setMessage(null);
    try {
      await task();
      setMessage(`${operation} confirmed by the server.`);
      await queryClient.invalidateQueries({ queryKey: queryKeys.project(context!.orgId, projectId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.projectMembers(context!.orgId, projectId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={container}>
      <PageHeader
        title={record === undefined || record === null ? "Project" : record.name}
        description={projectId}
      />
      {project.isLoading ? <Skeleton className="h-48 w-full" /> : null}
      {project.isError ? <TaskError error={project.error} operation="getProject" /> : null}
      {record === null && !project.isLoading ? (
        <EmptyState title="Project not found" description="It may belong to another workspace; that case renders identically." />
      ) : null}

      {record === undefined || record === null ? null : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Project</CardTitle>
              <CardDescription>{record.status} · owner {record.ownerUid ?? "unknown"} · created by {record.createdBy ?? "unknown"}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-body-sm text-ink-secondary">{record.description === "" ? "No description." : record.description}</p>
              <div className="flex flex-wrap items-end gap-2">
                <Input label="Rename" value={name} onChange={(event) => setName(event.target.value)} containerClassName="min-w-48 flex-1" />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={name.trim().length < 2}
                  loading={busy === "updateProject"}
                  onClick={() => void run("updateProject", () => updateProject({ projectId, name: name.trim() }))}
                >
                  Save name
                </Button>
              </div>
              <Button
                size="sm"
                variant="destructive"
                loading={busy === "archiveProject"}
                onClick={() => void run("archiveProject", () => archiveProject(projectId))}
              >
                Archive project
              </Button>
              <p className={muted}>
                Archive is the terminal action. Project deletion is not offered: no delete callable exists,
                and hiding the data is not the same as deleting it.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Members</CardTitle>
              <CardDescription>
                Add/remove through owner/admin-authorized callables. The server caps a project at 200 members;
                membership is projected from the canonical memberUids list.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {members.isLoading ? <Skeleton className="h-16 w-full" /> : null}
              {members.isError ? <TaskError error={members.error} operation="project.members" /> : null}
              <ul className="flex flex-wrap gap-2">
                {(members.data ?? []).length === 0 ? <li className={muted}>No members recorded.</li> : null}
                {(members.data ?? []).map((member) => (
                  <li key={member.uid} className="flex items-center gap-2 rounded-md border border-line px-2 py-1 text-caption">
                    {member.uid}
                    <button
                      type="button"
                      className="text-danger underline-offset-2 hover:underline disabled:opacity-50"
                      disabled={busy !== null}
                      aria-label={`Remove ${member.uid} from the project`}
                      onClick={() => void run("removeProjectMembers", () => removeProjectMembers(projectId, [member.uid]))}
                    >
                      remove
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-end gap-2">
                <Input label="Member uid" value={uidInput} onChange={(event) => setUidInput(event.target.value)} containerClassName="min-w-64 flex-1" />
                <Button
                  size="sm"
                  disabled={uidInput.trim() === ""}
                  loading={busy === "addProjectMembers"}
                  onClick={() => void run("addProjectMembers", () => addProjectMembers(projectId, [uidInput.trim()]))}
                >
                  Add member
                </Button>
              </div>
              {message === null ? null : (
                <p role="status" className="rounded-md border border-line bg-surface-secondary p-2 text-body-sm">{message}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Task rollup</CardTitle>
              <CardDescription>Tasks whose projectId is this project.</CardDescription>
            </CardHeader>
            <CardContent>
              {rollup.isLoading ? <Skeleton className="h-16 w-full" /> : null}
              {rollup.isError ? <TaskError error={rollup.error} operation="project.tasks" /> : null}
              {rollup.data !== undefined && rollup.data.items.length === 0 ? (
                <p className={muted}>No tasks reference this project yet.</p>
              ) : null}
              <ul className="flex flex-col gap-1 text-body-sm">
                {(rollup.data?.items ?? []).map((task) => (
                  <li key={task.id} className="flex justify-between border-b border-line-subtle py-1">
                    <span>{task.title}</span>
                    <Badge tone={statusTone[task.status]}>{task.status}</Badge>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
