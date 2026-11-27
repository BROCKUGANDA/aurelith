/**
 * Proration arithmetic in integer minor units.
 *
 * Formula (documented, and the only one the code implements):
 *
 *   remainingRatio = remainingMs / periodMs      (time LEFT in the period)
 *   prorationMinor = round(deltaMinor * remainingMs / periodMs)
 *
 * where `deltaMinor = toPriceMinor - fromPriceMinor`. Computation uses BigInt so
 * no intermediate rounding happens and no float ever touches money; the result
 * is clamped to the safe-integer range and rounded half-up.
 *
 * Sign: positive = the customer owes money (upgrade), negative = credit owed
 * (downgrade). This module does not move money; it records a figure.
 */

import { AurelithError } from "../lib/errors";

export interface ProrationInput {
  readonly fromPriceMinor: number;
  readonly toPriceMinor: number;
  readonly periodStartMs: number;
  readonly periodEndMs: number;
  readonly nowMs: number;
}

export interface ProrationResult {
  /** Signed minor units; positive = charge, negative = credit. */
  readonly prorationMinor: number;
  readonly deltaMinor: number;
  readonly remainingMs: number;
  readonly periodMs: number;
  /** 0..1 ratio in basis points (integer) for display/audit. */
  readonly remainingBasisPoints: number;
}

export function computeProration(input: ProrationInput): ProrationResult {
  const { periodStartMs, periodEndMs, nowMs } = input;
  const periodMs = periodEndMs - periodStartMs;
  if (!Number.isSafeInteger(input.fromPriceMinor) || !Number.isSafeInteger(input.toPriceMinor)) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "price_not_integer_minor" });
  }
  if (periodMs <= 0) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "invalid_billing_period" });
  }

  // Time remaining in the current period, clamped to the period bounds.
  const clampedNow = Math.max(periodStartMs, Math.min(periodEndMs, nowMs));
  const remainingMs = Math.max(0, periodEndMs - clampedNow);
  const deltaMinor = input.toPriceMinor - input.fromPriceMinor;

  // round(delta * remaining / period) with half-up rounding, in integers.
  const numerator = BigInt(deltaMinor) * BigInt(remainingMs);
  const denominator = BigInt(periodMs);
  const negative = numerator < 0n;
  const absNumerator = negative ? -numerator : numerator;
  const rounded = (absNumerator * 2n + denominator) / (2n * denominator);
  const signed = negative ? -rounded : rounded;

  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "proration_overflow" });
  }

  const basisPoints = Number((BigInt(remainingMs) * 10_000n) / denominator);
  return {
    prorationMinor: Number(signed),
    deltaMinor,
    remainingMs,
    periodMs,
    remainingBasisPoints: basisPoints,
  };
}
