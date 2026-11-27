import { z } from "zod";

export const TASK_STATUSES = ["todo", "doing", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskRecord {
  readonly id: string;
  readonly orgId: string;
  readonly title: string;
  readonly description: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly assigneeUid: string | null;
  readonly projectId: string | null;
  readonly createdBy: string | null;
  readonly updatedAtMs: number | null;
  readonly version: number;
  readonly dependencyIds: readonly string[];
  readonly milestoneIds: readonly string[];
}

export const taskDocumentSchema = z.object({
  title: z.string(),
  description: z.string().default(""),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES).default("normal"),
  assigneeUid: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  createdBy: z.string().optional(),
  version: z.number().int().nonnegative().default(1),
  dependencyIds: z.array(z.string()).default([]),
  milestoneIds: z.array(z.string()).default([]),
  updatedAt: z.unknown().optional(),
}).passthrough().superRefine((value, context) => {
  if ("assigneeId" in value) {
    context.addIssue({ code: "custom", path: ["assigneeId"], message: "Use assigneeUid." });
  }
});

export function availableTaskTransitions(from: TaskStatus): readonly TaskStatus[] {
  const edges: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
    todo: ["doing", "blocked", "cancelled"],
    doing: ["blocked", "done", "cancelled"],
    blocked: ["todo", "doing", "done", "cancelled"],
    done: [],
    cancelled: [],
  };
  return edges[from].filter((to) => to !== "done" || from !== "todo");
}
