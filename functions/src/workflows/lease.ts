/**
 * Run-lease helpers (D4).
 *
 * The scheduler claims a workflow with a short lease. While a run is active the
 * runtime renews that lease after every node completion, so a run that outlives
 * one interval is not overlapped. Renewal is capped by the run's own wall clock
 * budget: the lease never outlives the point where the runtime must stop.
 */

export const RUN_LEASE_MS = 4 * 60 * 1000;
export const SCHEDULER_INTERVAL_MS = 5 * 60 * 1000;

export interface LeaseInput {
  readonly nowMs: number;
  readonly startedAtMs: number;
  readonly maxWallClockMs: number;
  readonly leaseMs?: number;
}

/** Target `lockedUntil` for a heartbeat; null when the run's budget is spent. */
export function computeLeaseTarget(input: LeaseInput): number | null {
  const leaseMs = input.leaseMs ?? RUN_LEASE_MS;
  const byLease = input.nowMs + leaseMs;
  const byBudget = input.startedAtMs + input.maxWallClockMs;
  const target = Math.min(byLease, byBudget);
  return target > input.nowMs ? target : null;
}

/** The scheduler starts an interval only when due *and* no live lease exists. */
export function shouldStartScheduledRun(input: {
  readonly nextRunAtMs: number;
  readonly lockedUntilMs: number;
  readonly nowMs: number;
}): boolean {
  return input.nextRunAtMs <= input.nowMs && input.lockedUntilMs <= input.nowMs;
}
