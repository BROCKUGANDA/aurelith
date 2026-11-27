/**
 * Phase ↔ persisted-status mapping (single source of truth).
 *
 * `PHASE_STATUS` is total over `RuntimePhase`; `STATUS_PHASE` is its inverse for
 * every persisted status that corresponds to a phase. Compile-time assertions
 * below fail the build if a new phase is added without a mapping.
 */
import type { RuntimePhase } from "./runtime";
import type { WorkflowRunStatus } from "./types";

/** Terminal/中途 statuses produced by the runtime; `queued`/`running` are lifecycle-only. */
export const PHASE_STATUS = {
  COMPLETED: "completed",
  FAILED: "failed",
  TIMED_OUT: "timed_out",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
  AWAITING_APPROVAL: "paused",
} as const satisfies Record<RuntimePhase, WorkflowRunStatus>;

export type PhaseStatusMap = typeof PHASE_STATUS;

export const STATUS_PHASE = {
  completed: "COMPLETED",
  failed: "FAILED",
  timed_out: "TIMED_OUT",
  rejected: "REJECTED",
  cancelled: "CANCELLED",
  paused: "AWAITING_APPROVAL",
} as const satisfies Record<PhaseStatusMap[keyof PhaseStatusMap], RuntimePhase>;

export function statusForPhase(phase: RuntimePhase): PhaseStatusMap[RuntimePhase] {
  return PHASE_STATUS[phase];
}

export function phaseForStatus(status: string): RuntimePhase | null {
  return Object.prototype.hasOwnProperty.call(STATUS_PHASE, status)
    ? STATUS_PHASE[status as keyof typeof STATUS_PHASE]
    : null;
}

// --- compile-time exhaustiveness ---
type Assert<T extends true> = T;
export type EveryPhaseMapped = Assert<Exclude<RuntimePhase, keyof PhaseStatusMap> extends never ? true : false>;
export type EveryStatusInvertible = Assert<
  Exclude<PhaseStatusMap[keyof PhaseStatusMap], keyof typeof STATUS_PHASE> extends never ? true : false
>;
