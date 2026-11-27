/**
 * Agent-run state machine.
 *
 * Fifteen states, an explicit transition table, and guards that must hold for
 * the privileged edges (approval granted, verifier passed, re-auth completed).
 * Terminal states cannot be left — the table simply has no outgoing edges, and
 * `assertTransition` refuses even if a caller tries.
 *
 * `CLASSIFYING` and `PLANNING` are structural: with no model in the trust path
 * they pass through deterministically today, but they exist so a future planner
 * plugs into a contract that already has the right phases.
 */

import { AurelithError } from "../lib/errors";

export const RUN_STATES = [
  "CREATED",
  "VALIDATING",
  "CLASSIFYING",
  "POLICY_CHECK",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
  "TIMED_OUT",
  "PAUSED",
  "REQUIRES_REAUTH",
] as const;

export type RunState = (typeof RUN_STATES)[number];

export const TERMINAL_STATES = [
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
  "TIMED_OUT",
] as const;

export type TerminalState = (typeof TERMINAL_STATES)[number];

export function isTerminal(state: RunState): state is TerminalState {
  return (TERMINAL_STATES as readonly string[]).includes(state);
}

export type GuardName =
  | "always"
  | "approvalGranted"
  | "verifierPassed"
  | "reauthCompleted";

export interface TransitionContext {
  readonly approvalGranted?: boolean;
  readonly verifierPassed?: boolean;
  readonly reauthCompleted?: boolean;
}

const GUARDS: Readonly<Record<GuardName, (context: TransitionContext) => boolean>> = {
  always: () => true,
  // Guards fail closed: an absent/undefined signal is a "no".
  approvalGranted: (context) => context.approvalGranted === true,
  verifierPassed: (context) => context.verifierPassed === true,
  reauthCompleted: (context) => context.reauthCompleted === true,
};

export interface TransitionEdge {
  readonly to: RunState;
  readonly guard: GuardName;
}

/** The complete edge list. Anything absent here is illegal. */
export const TRANSITIONS: Readonly<Record<RunState, readonly TransitionEdge[]>> = {
  CREATED: [
    { to: "VALIDATING", guard: "always" },
    { to: "CANCELLED", guard: "always" },
    { to: "FAILED", guard: "always" },
  ],
  VALIDATING: [
    { to: "CLASSIFYING", guard: "always" },
    { to: "REJECTED", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
  ],
  CLASSIFYING: [
    { to: "POLICY_CHECK", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
  ],
  POLICY_CHECK: [
    { to: "PLANNING", guard: "always" },
    { to: "REJECTED", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
  ],
  PLANNING: [
    { to: "EXECUTING", guard: "always" },
    { to: "AWAITING_APPROVAL", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
  ],
  AWAITING_APPROVAL: [
    { to: "EXECUTING", guard: "approvalGranted" },
    { to: "REJECTED", guard: "always" },
    { to: "PAUSED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
    { to: "TIMED_OUT", guard: "always" },
  ],
  EXECUTING: [
    { to: "VERIFYING", guard: "always" },
    { to: "AWAITING_APPROVAL", guard: "always" },
    { to: "PAUSED", guard: "always" },
    { to: "REQUIRES_REAUTH", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
    { to: "TIMED_OUT", guard: "always" },
  ],
  VERIFYING: [
    { to: "COMPLETED", guard: "verifierPassed" },
    { to: "FAILED", guard: "always" },
    { to: "TIMED_OUT", guard: "always" },
    { to: "CANCELLED", guard: "always" },
  ],
  PAUSED: [
    { to: "EXECUTING", guard: "always" },
    { to: "REQUIRES_REAUTH", guard: "always" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
    { to: "TIMED_OUT", guard: "always" },
  ],
  REQUIRES_REAUTH: [
    { to: "EXECUTING", guard: "reauthCompleted" },
    { to: "FAILED", guard: "always" },
    { to: "CANCELLED", guard: "always" },
    { to: "TIMED_OUT", guard: "always" },
  ],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
  REJECTED: [],
  TIMED_OUT: [],
};

export class IllegalRunTransitionError extends AurelithError {
  readonly from: RunState;
  readonly to: RunState;

  constructor(from: RunState, to: RunState, reason: string) {
    super("AGENT_EXECUTION_FAILED", undefined, {
      reason: "illegal_run_transition",
      diagnostics: { from, to, detail: reason },
    });
    this.name = "IllegalRunTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function findEdge(from: RunState, to: RunState): TransitionEdge | undefined {
  return TRANSITIONS[from].find((edge) => edge.to === to);
}

/**
 * True when the edge exists AND its guard holds. Absent context means the guard
 * is unsatisfied (guards fail closed).
 */
export function canTransition(
  from: RunState,
  to: RunState,
  context: TransitionContext = {},
): boolean {
  const edge = findEdge(from, to);
  if (edge === undefined) return false;
  return GUARDS[edge.guard](context);
}

/** Returns the new state, or throws a typed error explaining why not. */
export function assertTransition(
  from: RunState,
  to: RunState,
  context: TransitionContext = {},
): RunState {
  if (isTerminal(from)) {
    throw new IllegalRunTransitionError(from, to, "terminal_state_is_final");
  }
  const edge = findEdge(from, to);
  if (edge === undefined) {
    throw new IllegalRunTransitionError(from, to, "no_such_edge");
  }
  if (!GUARDS[edge.guard](context)) {
    throw new IllegalRunTransitionError(from, to, `guard_failed:${edge.guard}`);
  }
  return to;
}

/**
 * Persisted `status` values (contract v1 §3.10). The enum stays at exactly these
 * six values; `phase` carries the fine-grained state. This is normative: the
 * docs worker records this mapping, and `PHASE_TO_STATUS` is exhaustive so a new
 * phase cannot be added without deciding its persisted status.
 */
export const PERSISTED_STATUS = [
  "queued",
  "running",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;

export type PersistedStatus = (typeof PERSISTED_STATUS)[number];

/**
 * Every phase maps to exactly one persisted status. REJECTED and TIMED_OUT are
 * failures (the phase on the document is what distinguishes them), and
 * REQUIRES_REAUTH is a pause awaiting a human.
 */
export const PHASE_TO_STATUS: Readonly<Record<RunState, PersistedStatus>> = {
  CREATED: "queued",
  VALIDATING: "queued",
  CLASSIFYING: "queued",
  POLICY_CHECK: "queued",
  PLANNING: "queued",
  AWAITING_APPROVAL: "paused",
  EXECUTING: "running",
  VERIFYING: "running",
  PAUSED: "paused",
  REQUIRES_REAUTH: "paused",
  COMPLETED: "completed",
  FAILED: "failed",
  REJECTED: "failed",
  TIMED_OUT: "failed",
  CANCELLED: "cancelled",
};

/** Single normative lookup; never compute status ad hoc. */
export function persistedStatusFor(state: RunState): PersistedStatus {
  return PHASE_TO_STATUS[state];
}

/** Convenience for persistence layers that only need terminal-or-not. */
export function isPersistedTerminal(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}
