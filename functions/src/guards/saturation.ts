/** Shared backlog-saturation predicate for bounded sweeps (B8). */
export function isSaturated(returned: number, cap: number): boolean {
  return cap > 0 && returned >= cap;
}
