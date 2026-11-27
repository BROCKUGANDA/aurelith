export interface SampleSummary {
  readonly sampleSize: number;
  readonly mean: number | null;
  readonly median: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly meanConfidenceInterval: readonly [number, number] | null;
}

export interface SummaryOptions {
  readonly confidence?: number;
  readonly bootstrapResamples?: number;
}

function assertFinite(values: readonly number[]): void {
  if (values.some((value) => !Number.isFinite(value)))
    throw new Error("Evaluation samples must be finite numbers");
}

export function percentile(values: readonly number[], fraction: number): number | null {
  assertFinite(values);
  if (fraction < 0 || fraction > 1) throw new Error("Percentile fraction must be between 0 and 1");
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? null;
}

/** Deterministic bootstrap: stable across Node/browser and therefore reproducible in CI. */
function bootstrapMeanInterval(
  values: readonly number[],
  confidence: number,
  resamples: number,
): readonly [number, number] {
  if (values.length < 2) return [0, 0];
  let state = 0x4d595df4;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  const means = new Array<number>(resamples);
  for (let index = 0; index < resamples; index += 1) {
    let total = 0;
    for (let draw = 0; draw < values.length; draw += 1) {
      total += values[Math.floor(random() * values.length)] ?? 0;
    }
    means[index] = total / values.length;
  }
  const tail = (1 - confidence) / 2;
  return [percentile(means, tail) ?? 0, percentile(means, 1 - tail) ?? 0];
}

/**
 * Query-level descriptive statistics. The mean interval is a deterministic
 * percentile bootstrap and is only defined for n >= 2. It assumes independent,
 * representative query sampling; the dashboard states that limitation.
 */
export function summarizeSample(
  values: readonly number[],
  options: SummaryOptions = {},
): SampleSummary {
  assertFinite(values);
  const confidence = options.confidence ?? 0.95;
  const resamples = options.bootstrapResamples ?? 2_000;
  if (confidence <= 0 || confidence >= 1) throw new Error("Confidence must be between 0 and 1");
  if (!Number.isInteger(resamples) || resamples < 1)
    throw new Error("Bootstrap resamples must be a positive integer");
  const sorted = [...values].sort((a, b) => a - b);
  const sampleSize = values.length;
  if (sampleSize === 0) {
    return {
      sampleSize,
      mean: null,
      median: null,
      p95: null,
      p99: null,
      meanConfidenceInterval: null,
    };
  }
  const mean = values.reduce((total, value) => total + value, 0) / sampleSize;
  const midpoint = Math.floor(sampleSize / 2);
  const median =
    sampleSize % 2 === 0
      ? ((sorted[midpoint - 1] ?? 0) + (sorted[midpoint] ?? 0)) / 2
      : (sorted[midpoint] ?? 0);
  return {
    sampleSize,
    mean,
    median,
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    meanConfidenceInterval:
      sampleSize >= 2 ? bootstrapMeanInterval(values, confidence, resamples) : null,
  };
}
