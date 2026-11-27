export interface FusionHit {
  readonly id: string;
  readonly score: number;
}

/** Reciprocal-rank fusion gives lexical and dense ranks equal, scale-independent weight. */
export function reciprocalRankFuse(
  rankings: readonly (readonly FusionHit[])[],
  k = 60,
): FusionHit[] {
  const scores = new Map<string, number>();
  const constant = Math.max(1, k);
  for (const ranking of rankings) {
    ranking.forEach((hit, index) => {
      if (hit.score <= 0 || !Number.isFinite(hit.score)) return;
      scores.set(hit.id, (scores.get(hit.id) ?? 0) + 1 / (constant + index + 1));
    });
  }
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}
