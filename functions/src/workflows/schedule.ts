/**
 * Scheduled workflow runs (every 5 minutes).
 *
 * Each published workflow with a `schedule` map has `nextRunAt`, `intervalMinutes`
 * and `lockedUntil`. A run is claimed inside a transaction that advances
 * `nextRunAt` deterministically and sets a short lock, so:
 *   - two overlapping scheduler ticks cannot both start the same interval;
 *   - the next run time is derived from the schedule, never from wall-clock drift.
 *
 * The lock is per workflow document, so Firestore transactions serialize claims.
 * A run that outlives one lease renews it after every node completion (see
 * `runtime.renewLease` / `lease.computeLeaseTarget`), capped by the run's own
 * `maxWallClockMs`. When a lease is live the tick skips the workflow; it never
 * queues a duplicate interval. A crashed run leaves a stale lease that expires
 * after `RUN_LEASE_MS`, and the next tick proceeds.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { newCorrelationId, redactForLog } from "../lib/errors";
import { readNumber, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { startRun } from "./callables";
import { RUN_LEASE_MS, SCHEDULER_INTERVAL_MS, shouldStartScheduledRun } from "./lease";
import { definitionFromVersionData } from "./schedule-support";

export const SCHEDULER_LOCK_MS = RUN_LEASE_MS;
export { SCHEDULER_INTERVAL_MS };

interface ScheduleState {
  readonly intervalMinutes: number;
  readonly nextRunAtMs: number;
  readonly lockedUntilMs: number;
}

function readSchedule(value: unknown): ScheduleState | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const intervalMinutes = readNumber(record["intervalMinutes"]);
  if (intervalMinutes === undefined) return null;
  const toMs = (entry: unknown): number | undefined => {
    if (entry instanceof Date) return entry.getTime();
    if (typeof entry === "object" && entry !== null && "toMillis" in entry) {
      const fn = entry.toMillis;
      if (typeof fn === "function") {
        const millis: unknown = fn.call(entry);
        return typeof millis === "number" ? millis : undefined;
      }
    }
    return readNumber(entry);
  };
  return {
    intervalMinutes,
    nextRunAtMs: toMs(record["nextRunAt"]) ?? 0,
    lockedUntilMs: toMs(record["lockedUntil"]) ?? 0,
  };
}

/** Pure: advance `nextRunAt` past `now` by whole intervals. */
export function advanceNextRun(
  currentNextRunAtMs: number,
  intervalMinutes: number,
  nowMs: number,
): number {
  const intervalMs = Math.max(1, intervalMinutes) * 60_000;
  let next = currentNextRunAtMs;
  // Guard against a corrupt/very old timestamp producing an unbounded loop.
  const maxIterations = 10_000;
  let iterations = 0;
  while (next <= nowMs && iterations < maxIterations) {
    next += intervalMs;
    iterations += 1;
  }
  if (next <= nowMs) next = nowMs + intervalMs;
  return next;
}

export const runScheduledWorkflows = onSchedule(
  {
    schedule: "every 5 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 0,
  },
  async () => {
    const db = getDb();
    const nowMs = Date.now();
    const correlationId = newCorrelationId();
    const snap = await db
      .collection(Collections.workflows)
      .where("status", "==", "published")
      .limit(100)
      .get();

    let started = 0;
    let skipped = 0;
    let failed = 0;

    for (const doc of snap.docs) {
      const schedule = readSchedule(doc.get("schedule"));
      if (schedule === null) {
        skipped += 1;
        continue;
      }
      if (!shouldStartScheduledRun({ nextRunAtMs: schedule.nextRunAtMs, lockedUntilMs: schedule.lockedUntilMs, nowMs })) {
        // Live lease → skip (not queue); not due yet → skip.
        skipped += 1;
        continue;
      }

      const claimed = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        if (!fresh.exists) return null;
        const current = readSchedule(fresh.get("schedule"));
        if (current === null) return null;
        if (!shouldStartScheduledRun({ nextRunAtMs: current.nextRunAtMs, lockedUntilMs: current.lockedUntilMs, nowMs })) return null;
        const versionId = readString(fresh.get("publishedVersionId"));
        const orgId = readString(fresh.get("orgId"));
        if (versionId === undefined || orgId === undefined) return null;
        const nextRunAtMs = advanceNextRun(current.nextRunAtMs, current.intervalMinutes, nowMs);
        tx.update(doc.ref, {
          schedule: {
            intervalMinutes: current.intervalMinutes,
            nextRunAt: new Date(nextRunAtMs),
            nextRunAtMs,
            lockedUntil: new Date(nowMs + RUN_LEASE_MS),
            lockedUntilMs: nowMs + RUN_LEASE_MS,
            lastRunAt: new Date(nowMs),
          },
        });
        return { orgId, versionId, workflowId: doc.id };
      });

      if (claimed === null) {
        skipped += 1;
        continue;
      }

      try {
        const versionSnap = await db
          .collection(Collections.workflowVersions)
          .doc(claimed.versionId)
          .get();
        if (!versionSnap.exists) continue;
        const definition = definitionFromVersionData(versionSnap.data() ?? {});
        await startRun({
          orgId: claimed.orgId,
          workflowId: claimed.workflowId,
          workflowVersionId: claimed.versionId,
          definition,
          inputs: { trigger: "schedule", scheduledAtMs: nowMs },
          trigger: { type: "schedule", id: claimed.workflowId },
          actorUid: "system:scheduler",
          actorRoleIds: [],
          correlationId,
          nowMs,
          lease: { workflowId: claimed.workflowId },
        });
        started += 1;
      } catch (error) {
        failed += 1;
        console.error(
          JSON.stringify({
            severity: "ERROR",
            message: "scheduled_workflow_failed",
            correlationId,
            workflowId: doc.id,
            detail: error instanceof Error ? redactForLog(error.message) : typeof error,
          }),
        );
      }
    }

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "run_scheduled_workflows",
        correlationId,
        scanned: snap.size,
        started,
        skipped,
        failed,
      }),
    );
  },
);
