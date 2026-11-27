import { describe, expect, it } from "vitest";
import {
  TASK_STATUSES,
  assertTaskTransition,
  canTransitionTask,
  isTaskTerminal,
  type TaskStatus,
} from "../../src/collaboration/task-state";

describe("task state machine", () => {
  it("supports the canonical lifecycle and makes done/cancelled terminal", () => {
    expect(TASK_STATUSES).toEqual(["todo", "doing", "blocked", "done", "cancelled"]);
    expect(assertTaskTransition("todo", "doing")).toBe("doing");
    expect(assertTaskTransition("doing", "blocked")).toBe("blocked");
    expect(assertTaskTransition("blocked", "todo")).toBe("todo");
    expect(assertTaskTransition("doing", "done", { dependenciesDone: true })).toBe("done");
    expect(isTaskTerminal("done")).toBe(true);
    expect(isTaskTerminal("cancelled")).toBe(true);
    expect(canTransitionTask("done", "todo")).toBe(false);
    expect(canTransitionTask("cancelled", "doing")).toBe(false);
  });

  it("refuses direct completion and unresolved dependency completion", () => {
    expect(() => assertTaskTransition("todo", "done", { dependenciesDone: true })).toThrow();
    expect(canTransitionTask("doing", "done", { dependenciesDone: false })).toBe(false);
    expect(canTransitionTask("todo", "cancelled", { dependenciesDone: false })).toBe(true);
  });

  it.each<TaskStatus>(["todo", "doing", "blocked", "done", "cancelled"])(
    "refuses legacy/unknown persisted state %s at the boundary",
    (status) => {
      expect(() => assertTaskTransition(status, status)).toThrow();
    },
  );
});
