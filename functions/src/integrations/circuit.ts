/** Circuit breaker: 3 failures → open 60 s → half-open probe. */
export const BREAKER_THRESHOLD = 3;
export const BREAKER_OPEN_MS = 60_000;

export interface BreakerState {
  readonly failures: number;
  readonly openUntilMs: number | null;
  readonly halfOpen: boolean;
}
export type BreakerDecision = "closed" | "half-open" | "open";

export function breakerDecision(state: BreakerState, nowMs: number): BreakerDecision {
  if (state.openUntilMs === null) return "closed";
  if (nowMs < state.openUntilMs) return "open";
  return state.halfOpen ? "half-open" : "closed";
}
export function recordFailure(state: BreakerState, nowMs: number): BreakerState {
  const failures = state.failures + 1;
  if (failures < BREAKER_THRESHOLD) return { failures, openUntilMs: null, halfOpen: false };
  return { failures, openUntilMs: nowMs + BREAKER_OPEN_MS, halfOpen: true };
}
export function recordSuccess(): BreakerState {
  return { failures: 0, openUntilMs: null, halfOpen: false };
}
export function breakerFromDoc(data: Readonly<Record<string, unknown>>): BreakerState {
  const failures = typeof data["consecutiveFailures"] === "number" ? data["consecutiveFailures"] : 0;
  const openUntil = typeof data["circuitOpenUntilMs"] === "number" ? data["circuitOpenUntilMs"] : null;
  return { failures, openUntilMs: openUntil, halfOpen: openUntil !== null };
}
