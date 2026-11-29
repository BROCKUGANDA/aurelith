/**
 * Usage ledger writer.
 *
 * One implementation of "record usage exactly once and aggregate it", shared by
 * the client-facing `recordUsageEvent` callable and server-authoritative paths
 * (inference completion). Callers own the surrounding transaction so the event,
 * the counters, and their own state change commit together.
 *
 * Transaction ordering contract: this function performs its reads *before* its
 * writes, so it must be called before the caller writes anything else in `tx`.
 */

import { FieldPath, FieldValue, type Transaction } from "firebase-admin/firestore";
import { Collections, getDb } from "./firebase";
import { sha256Hex } from "./audit";
import { AurelithError } from "./errors";
import {
  capExceededError,
  checkPeriodCap,
  type MetricDefinition,
} from "./metrics";
import { readNumber } from "./values";

export interface UsageScope {
  /** Organization scope when present, otherwise the user's own scope. */
  readonly orgId?: string;
  readonly uid: string;
}

export interface UsageWrite {
  readonly scope: UsageScope;
  readonly metric: string;
  readonly quantity: number;
  readonly idempotencyKey: string;
  readonly period: string;
  readonly occurredAt: Date;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
  /** Applies the metric's per-period cap before writing. */
  readonly enforceCap?: MetricDefinition;
}

export interface UsageWriteResult {
  readonly eventId: string;
  readonly recorded: boolean;
  readonly duplicate: boolean;
  /** Total recorded for this metric in this period *after* the write. */
  readonly periodTotal: number;
}

/** UTC billing period, `YYYY-MM`. Never derived from client data. */
export function currentPeriod(nowMs: number): string {
  const date = new Date(nowMs);
  const month = `${date.getUTCMonth() + 1}`.padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

/** Deterministic event id: retries cannot double-count. */
export function usageEventId(scope: string, idempotencyKey: string): string {
  return `use_${sha256Hex(`${scope}\n${idempotencyKey}`).slice(0, 30)}`;
}

export function usageScopeKey(scope: UsageScope): string {
  return scope.orgId ?? scope.uid;
}

/**
 * Reservation keys live in the SAME flat period map as usage, namespaced with a
 * `reserved.` prefix. Storing them next to committed usage means the quota gate
 * is a single-document read (one consistent snapshot), not a second collection.
 */
export function reservedKey(metric: string): string {
  return `reserved.${metric}`;
}

export function readReservedTotal(
  counters: unknown,
  period: string,
  metric: string,
): number {
  return readPeriodTotal(counters, period, reservedKey(metric));
}

export function usageCounterRef(scope: UsageScope) {
  const db = getDb();
  return scope.orgId === undefined
    ? db.collection(Collections.users).doc(scope.uid)
    : db.collection(Collections.organizations).doc(scope.orgId);
}

/**
 * Reads `usageCounters[period][metric]` from an untrusted document value.
 * Returns 0 for absent/malformed counters — never NaN, never a guess upward.
 */
export function readPeriodTotal(
  counters: unknown,
  period: string,
  metric: string,
): number {
  if (typeof counters !== "object" || counters === null) return 0;
  const periodValue = Object.fromEntries(Object.entries(counters))[period];
  if (typeof periodValue !== "object" || periodValue === null) return 0;
  const metricValue = Object.fromEntries(Object.entries(periodValue))[metric];
  return readNumber(metricValue) ?? 0;
}

/**
 * Adjusts a reservation by `delta` (positive to reserve, negative to release).
 * Uses FieldPath segments so `reserved.inference.tokens` stays one flat key.
 * The caller must already have read the counter document in this transaction.
 */
export function adjustReservationInTx(
  tx: Transaction,
  params: {
    readonly scope: UsageScope;
    readonly period: string;
    readonly metric: string;
    readonly delta: number;
    readonly now: Date;
  },
): void {
  if (params.delta === 0) return;
  const counterRef = usageCounterRef(params.scope);
  tx.update(
    counterRef,
    new FieldPath("usageCounters", params.period, reservedKey(params.metric)),
    FieldValue.increment(params.delta),
  );
  tx.update(counterRef, "usageUpdatedAt", params.now);
}

export async function recordUsageInTx(
  tx: Transaction,
  write: UsageWrite,
): Promise<UsageWriteResult> {
  if (!Number.isSafeInteger(write.quantity) || write.quantity < 0) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "invalid_quantity" });
  }

  const db = getDb();
  const scopeKey = usageScopeKey(write.scope);
  const eventId = usageEventId(scopeKey, write.idempotencyKey);
  const eventRef = db.collection(Collections.usageEvents).doc(eventId);
  const counterRef = usageCounterRef(write.scope);

  // ---- reads (must all happen before any write) ----
  const existing = await tx.get(eventRef);
  const counterSnap = await tx.get(counterRef);

  if (!counterSnap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Usage scope not found.", {
      reason: "usage_scope_missing",
    });
  }

  const recorded = readPeriodTotal(counterSnap.get("usageCounters"), write.period, write.metric);

  if (existing.exists) {
    return { eventId, recorded: false, duplicate: true, periodTotal: recorded };
  }

  if (write.enforceCap !== undefined) {
    const verdict = checkPeriodCap(write.enforceCap, recorded, write.quantity);
    if (!verdict.withinCap) throw capExceededError(write.enforceCap, verdict);
  }

  // ---- writes ----
  tx.create(eventRef, {
    eventId,
    orgId: write.scope.orgId ?? null,
    uid: write.scope.uid,
    scope: write.scope.orgId === undefined ? ("user" as const) : ("org" as const),
    metric: write.metric,
    quantity: write.quantity,
    period: write.period,
    periodStart: new Date(`${write.period}-01T00:00:00.000Z`),
    occurredAt: write.occurredAt,
    idempotencyKeyHash: sha256Hex(`${scopeKey}\n${write.idempotencyKey}`),
    metadata: write.metadata ?? null,
    createdAt: write.occurredAt,
  });

  // Metric keys contain dots ("inference.tokens"), and a dot-path string would
  // be parsed as nested maps. FieldPath segments are taken literally, so the
  // counter stays a flat `usageCounters[period][metric]` map — the same shape
  // `readPeriodTotal` and `getUsageSummary` read.
  tx.update(
    counterRef,
    new FieldPath("usageCounters", write.period, write.metric),
    FieldValue.increment(write.quantity),
  );
  tx.update(
    counterRef,
    new FieldPath("usageCounters", write.period, "__total"),
    FieldValue.increment(write.quantity),
  );
  tx.update(counterRef, "usageUpdatedAt", write.occurredAt);

  return {
    eventId,
    recorded: true,
    duplicate: false,
    periodTotal: recorded + write.quantity,
  };
}
