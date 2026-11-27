/**
 * Reservation reconciler.
 *
 * A reservation is a hold, not a charge: if a run never completes (tab closed,
 * worker killed, provider hung), the held tokens must not stay locked for the
 * rest of the billing period. This sweeper finds RUNNING executions past their
 * mode timeout, transitions them to TIMED_OUT through the same path the callable
 * uses (release hold, no charge), and audits each one.
 *
 * It is also the safety net for the overshoot guarantee: the only way a
 * reservation leaks is a crash between begin and complete.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { newCorrelationId, redactForLog } from "../lib/errors";
import { readNumber } from "../lib/values";
import {
  EXECUTION_TIMEOUT_MS,
  INFERENCE_MODES,
  MIN_EXECUTION_TIMEOUT_MS,
  timeOutExecution,
  type InferenceMode,
} from "./inference";
import { FUNCTIONS_REGION } from "../config";

/** Bounds one sweep so a backlog cannot blow the function deadline. */
export const RECONCILE_BATCH_LIMIT = 100;

export interface StaleCandidate {
  readonly executionId: string;
  readonly startedAtMs: number | undefined;
  readonly mode: string | undefined;
}

/** Pure: which candidates are actually past their mode's timeout. */
export function selectExpired(
  candidates: readonly StaleCandidate[],
  nowMs: number,
  timeouts: Readonly<Record<InferenceMode, number>> = EXECUTION_TIMEOUT_MS,
): readonly { readonly executionId: string; readonly elapsedMs: number; readonly mode: InferenceMode }[] {
  const expired: { executionId: string; elapsedMs: number; mode: InferenceMode }[] = [];
  for (const candidate of candidates) {
    const mode = candidate.mode;
    if (mode === undefined || !(INFERENCE_MODES as readonly string[]).includes(mode)) continue;
    if (candidate.startedAtMs === undefined) continue;
    const elapsedMs = nowMs - candidate.startedAtMs;
    if (elapsedMs >= timeouts[mode as InferenceMode]) {
      expired.push({ executionId: candidate.executionId, elapsedMs, mode: mode as InferenceMode });
    }
  }
  return expired;
}

export const reconcileStaleReservations = onSchedule(
  {
    schedule: "every 15 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "256MiB",
    retryCount: 0,
  },
  async (): Promise<void> => {
    const correlationId = newCorrelationId();
    const nowMs = Date.now();
    const db = getDb();

    const snap = await db
      .collection(Collections.inferenceExecutions)
      .where("status", "==", "RUNNING")
      // Query from the smallest timeout, then filter per mode precisely.
      .where("startedAtMs", "<=", nowMs - MIN_EXECUTION_TIMEOUT_MS)
      .orderBy("startedAtMs", "asc")
      .limit(RECONCILE_BATCH_LIMIT)
      .get();

    const candidates: StaleCandidate[] = snap.docs.map((doc) => ({
      executionId: doc.id,
      startedAtMs: readNumber(doc.get("startedAtMs")),
      mode: typeof doc.get("mode") === "string" ? (doc.get("mode") as string) : undefined,
    }));

    const expired = selectExpired(candidates, nowMs);
    let timedOut = 0;
    let failed = 0;

    for (const candidate of expired) {
      try {
        const result = await timeOutExecution(candidate.executionId, nowMs, correlationId);
        if (result.status === "TIMED_OUT") timedOut += 1;
      } catch (error) {
        // One bad document must not abort the sweep; the next tick retries it.
        failed += 1;
        console.error(
          JSON.stringify({
            severity: "ERROR",
            message: "reconcile_stale_reservation_failed",
            correlationId,
            executionId: candidate.executionId,
            error: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "reconcile_stale_reservations",
        correlationId,
        scanned: candidates.length,
        expired: expired.length,
        timedOut,
        failed,
      }),
    );
  },
);
