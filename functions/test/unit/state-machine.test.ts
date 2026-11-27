import { describe, expect, it } from "vitest";
import {
  IllegalRunTransitionError,
  PERSISTED_STATUS,
  PHASE_TO_STATUS,
  RUN_STATES,
  TERMINAL_STATES,
  TRANSITIONS,
  assertTransition,
  canTransition,
  isPersistedTerminal,
  isTerminal,
  persistedStatusFor,
  type RunState,
} from "../../src/orchestration/state-machine";

/** Guards that must be satisfied for each gated edge. */
const GUARD_CONTEXT = {
  approvalGranted: true,
  verifierPassed: true,
  reauthCompleted: true,
} as const;

describe("transition table", () => {
  it("declares an entry for every state and only known targets", () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...RUN_STATES].sort());
    for (const state of RUN_STATES) {
      for (const edge of TRANSITIONS[state]) {
        expect(RUN_STATES).toContain(edge.to);
      }
    }
  });

  it("has no outgoing edges from terminal states", () => {
    for (const terminal of TERMINAL_STATES) {
      expect(TRANSITIONS[terminal]).toEqual([]);
      expect(isTerminal(terminal)).toBe(true);
    }
  });

  it("marks exactly the documented terminal set", () => {
    expect([...TERMINAL_STATES].sort()).toEqual(
      ["CANCELLED", "COMPLETED", "FAILED", "REJECTED", "TIMED_OUT"].sort(),
    );
  });

  it("every legal edge is traversable with its guard satisfied", () => {
    for (const from of RUN_STATES) {
      for (const edge of TRANSITIONS[from]) {
        expect(canTransition(from, edge.to, GUARD_CONTEXT), `${from} -> ${edge.to}`).toBe(true);
        expect(assertTransition(from, edge.to, GUARD_CONTEXT)).toBe(edge.to);
      }
    }
  });

  it("the happy path walks to COMPLETED", () => {
    let state: RunState = "CREATED";
    for (const next of [
      "VALIDATING",
      "CLASSIFYING",
      "POLICY_CHECK",
      "PLANNING",
      "EXECUTING",
      "VERIFYING",
    ] as const) {
      state = assertTransition(state, next);
    }
    state = assertTransition(state, "COMPLETED", { verifierPassed: true });
    expect(state).toBe("COMPLETED");
  });

  it("the approval path pauses and resumes only with an approval", () => {
    const paused = assertTransition("PLANNING", "AWAITING_APPROVAL");
    expect(paused).toBe("AWAITING_APPROVAL");
    expect(canTransition("AWAITING_APPROVAL", "EXECUTING")).toBe(false);
    expect(assertTransition("AWAITING_APPROVAL", "EXECUTING", { approvalGranted: true })).toBe(
      "EXECUTING",
    );
  });

  it("re-auth must be explicit", () => {
    expect(canTransition("REQUIRES_REAUTH", "EXECUTING")).toBe(false);
    expect(assertTransition("REQUIRES_REAUTH", "EXECUTING", { reauthCompleted: true })).toBe(
      "EXECUTING",
    );
  });

  it("guards fail closed when the context is absent", () => {
    expect(canTransition("AWAITING_APPROVAL", "EXECUTING")).toBe(false);
    expect(canTransition("VERIFYING", "COMPLETED")).toBe(false);
    expect(canTransition("REQUIRES_REAUTH", "EXECUTING")).toBe(false);
    // An explicit false is still a no.
    expect(canTransition("AWAITING_APPROVAL", "EXECUTING", { approvalGranted: false })).toBe(false);
  });
});

describe("illegal transitions", () => {
  // Build the full off-diagonal matrix and assert that anything not in the table
  // is refused, with a typed error (never a generic throw).
  const illegalPairs: [RunState, RunState][] = [];
  for (const from of RUN_STATES) {
    for (const to of RUN_STATES) {
      const allowed = TRANSITIONS[from].some((edge) => edge.to === to);
      if (!allowed) illegalPairs.push([from, to]);
    }
  }

  it("covers a non-trivial matrix", () => {
    expect(illegalPairs.length).toBeGreaterThan(150);
  });

  it("refuses every edge not in the table", () => {
    for (const [from, to] of illegalPairs) {
      expect(canTransition(from, to, GUARD_CONTEXT), `${from} -> ${to}`).toBe(false);
      let thrown: unknown;
      try {
        assertTransition(from, to, GUARD_CONTEXT);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `${from} -> ${to} should throw`).toBeInstanceOf(IllegalRunTransitionError);
      expect((thrown as IllegalRunTransitionError).from).toBe(from);
      expect((thrown as IllegalRunTransitionError).to).toBe(to);
      expect((thrown as IllegalRunTransitionError).code).toBe("AGENT_EXECUTION_FAILED");
    }
  });

  it("terminal states cannot be left even to a legal-looking target", () => {
    for (const terminal of TERMINAL_STATES) {
      for (const target of RUN_STATES) {
        expect(canTransition(terminal, target, GUARD_CONTEXT)).toBe(false);
        expect(() => assertTransition(terminal, target, GUARD_CONTEXT)).toThrow(
          IllegalRunTransitionError,
        );
      }
    }
  });

  it("cannot skip phases", () => {
    expect(() => assertTransition("CREATED", "EXECUTING")).toThrow(IllegalRunTransitionError);
    expect(() => assertTransition("CREATED", "COMPLETED", { verifierPassed: true })).toThrow(
      IllegalRunTransitionError,
    );
    expect(() => assertTransition("EXECUTING", "COMPLETED", { verifierPassed: true })).toThrow(
      IllegalRunTransitionError,
    );
  });

  it("cannot verify without passing the verifier", () => {
    expect(() => assertTransition("VERIFYING", "COMPLETED")).toThrow(IllegalRunTransitionError);
    expect(() => assertTransition("VERIFYING", "COMPLETED", { verifierPassed: false })).toThrow(
      IllegalRunTransitionError,
    );
  });
});

describe("persisted status mapping", () => {
  it("maps every phase onto exactly one of the contract's six statuses", () => {
    expect(PHASE_TO_STATUS).toBeDefined();
    expect(Object.keys(PHASE_TO_STATUS).sort()).toEqual([...RUN_STATES].sort());
    for (const state of RUN_STATES) {
      const status = PHASE_TO_STATUS[state];
      expect(PERSISTED_STATUS).toContain(status);
      expect(persistedStatusFor(state)).toBe(status);
    }
    // Exhaustive: no phase may be missing.
    expect(Object.keys(PHASE_TO_STATUS)).toHaveLength(RUN_STATES.length);
    // The enum itself stays at six values (no REJECTED/TIMED_OUT additions).
    expect([...PERSISTED_STATUS]).toEqual([
      "queued",
      "running",
      "paused",
      "completed",
      "failed",
      "cancelled",
    ]);
  });

  it("keeps the ambiguous collapses explicit", () => {
    expect(PHASE_TO_STATUS.REJECTED).toBe("failed");
    expect(PHASE_TO_STATUS.TIMED_OUT).toBe("failed");
    expect(PHASE_TO_STATUS.REQUIRES_REAUTH).toBe("paused");
    expect(PHASE_TO_STATUS.FAILED).toBe("failed");
    // Distinct phases may share a status; that is why `phase` is persisted too.
    expect(PHASE_TO_STATUS.REJECTED).toBe(PHASE_TO_STATUS.TIMED_OUT);
    expect(persistedStatusFor("CREATED")).toBe("queued");
    expect(persistedStatusFor("POLICY_CHECK")).toBe("queued");
    expect(persistedStatusFor("EXECUTING")).toBe("running");
    expect(persistedStatusFor("AWAITING_APPROVAL")).toBe("paused");
    expect(persistedStatusFor("REQUIRES_REAUTH")).toBe("paused");
    expect(persistedStatusFor("REJECTED")).toBe("failed");
    expect(persistedStatusFor("TIMED_OUT")).toBe("failed");
    expect(persistedStatusFor("CANCELLED")).toBe("cancelled");
  });

  it("knows which persisted statuses are terminal", () => {
    expect(isPersistedTerminal("completed")).toBe(true);
    expect(isPersistedTerminal("failed")).toBe(true);
    expect(isPersistedTerminal("cancelled")).toBe(true);
    expect(isPersistedTerminal("paused")).toBe(false);
    expect(isPersistedTerminal("running")).toBe(false);
    expect(isPersistedTerminal("queued")).toBe(false);
  });
});
