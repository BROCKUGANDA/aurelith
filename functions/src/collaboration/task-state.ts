import { AurelithError } from "../lib/errors";

export const TASK_STATUSES = ["todo", "doing", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TERMINAL_TASK_STATUSES = ["done", "cancelled"] as const;

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function isTaskTerminal(status: TaskStatus): boolean {
  return (TERMINAL_TASK_STATUSES as readonly string[]).includes(status);
}

export function canTransitionTask(
  from: TaskStatus,
  to: TaskStatus,
  context: { readonly dependenciesDone?: boolean } = {},
): boolean {
  const allowed: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
    todo: ["doing", "blocked", "cancelled"],
    doing: ["blocked", "done", "cancelled"],
    blocked: ["todo", "doing", "done", "cancelled"],
    done: [],
    cancelled: [],
  };
  return allowed[from].includes(to) && (to !== "done" || context.dependenciesDone === true);
}

export function assertTaskTransition(
  from: TaskStatus,
  to: TaskStatus,
  context: { readonly dependenciesDone?: boolean } = {},
): TaskStatus {
  if (!canTransitionTask(from, to, context)) {
    throw new AurelithError("WORKFLOW_INVALID", "Task transition is not allowed.", {
      reason: "task_transition_invalid",
      diagnostics: { from, to },
    });
  }
  return to;
}
