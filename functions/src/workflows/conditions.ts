/**
 * Safe condition evaluation (no `eval`, no `Function`).
 *
 * A condition is `{left, op, right}` where each side is a literal or a path into
 * the run scope (`inputs.<name>`, `nodes.<nodeId>`). Semantics are deliberately
 * small and documented here, because the workflow editor exposes them:
 *
 *   - `eq`/`neq`: if BOTH sides parse as finite numbers they compare numerically;
 *     otherwise they compare as strings (booleans compare as "true"/"false").
 *   - `gt|gte|lt|lte`: numeric only; a side that is not numeric makes the
 *     comparison `false` (never a silent string comparison).
 *   - `contains`/`startsWith`: string only; a non-string side yields `false`.
 *   - `exists`: true when the path resolves to a non-undefined, non-null value.
 *     A literal always exists.
 *
 * Missing paths resolve to `undefined` and never throw.
 */

import { AurelithError } from "../lib/errors";
import { conditionSchema, type Condition, type ConditionValue } from "./types";

export type ConditionScope = Readonly<Record<string, unknown>>;

/** Reads `a.b.c` from the scope without trusting intermediate shapes. */
export function resolvePath(scope: ConditionScope, path: string): unknown {
  const segments = path.split(".").filter((segment) => segment.length > 0);
  if (segments.length === 0) return undefined;
  let cursor: unknown = scope;
  for (const segment of segments) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    if (!(segment in cursor)) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

export function resolveValue(scope: ConditionScope, value: ConditionValue): unknown {
  return value.type === "literal" ? value.value : resolvePath(scope, value.path);
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function asComparableString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return undefined;
}

export function evaluateCondition(condition: Condition, scope: ConditionScope): boolean {
  if (condition.op === "exists") {
    return resolveValue(scope, condition.left) !== undefined && resolveValue(scope, condition.left) !== null;
  }

  const right = condition.right;
  if (right === undefined) {
    throw new AurelithError("WORKFLOW_INVALID", "Condition operator requires a right side.", {
      reason: "condition_missing_right",
      diagnostics: { op: condition.op },
    });
  }

  const left = resolveValue(scope, condition.left);
  const rightValue = resolveValue(scope, right);

  switch (condition.op) {
    case "eq":
    case "neq": {
      const leftNumber = asFiniteNumber(left);
      const rightNumber = asFiniteNumber(rightValue);
      const equal =
        leftNumber !== undefined && rightNumber !== undefined
          ? leftNumber === rightNumber
          : asComparableString(left) === asComparableString(rightValue) &&
            asComparableString(left) !== undefined;
      return condition.op === "eq" ? equal : !equal;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const leftNumber = asFiniteNumber(left);
      const rightNumber = asFiniteNumber(rightValue);
      if (leftNumber === undefined || rightNumber === undefined) return false;
      if (condition.op === "gt") return leftNumber > rightNumber;
      if (condition.op === "gte") return leftNumber >= rightNumber;
      if (condition.op === "lt") return leftNumber < rightNumber;
      return leftNumber <= rightNumber;
    }
    case "contains": {
      const leftString = asComparableString(left);
      const rightString = asComparableString(rightValue);
      if (leftString === undefined || rightString === undefined) return false;
      return leftString.includes(rightString);
    }
    case "startsWith": {
      const leftString = asComparableString(left);
      const rightString = asComparableString(rightValue);
      if (leftString === undefined || rightString === undefined) return false;
      return leftString.startsWith(rightString);
    }
    default:
      return false;
  }
}

/** Parses + evaluates; malformed conditions disable the branch (fail closed). */
export function evaluateConditionInput(raw: unknown, scope: ConditionScope): boolean {
  const parsed = conditionSchema.safeParse(raw);
  if (!parsed.success) return false;
  return evaluateCondition(parsed.data, scope);
}
