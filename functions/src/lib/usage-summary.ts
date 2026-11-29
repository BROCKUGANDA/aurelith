/**
 * Shared usage-summary read.
 *
 * Used by the `getUsageSummary` callable and by the `usage.summary` tool, so
 * there is exactly one definition of what a period summary contains.
 */

import { Collections, getDb } from "./firebase";
import { AurelithError } from "./errors";
import { canonicalize, sha256Hex } from "./audit";
import { readMillis } from "./values";
import { currentPeriod } from "./usage-ledger";

export interface UsageSummary {
  readonly scope: "org" | "user";
  readonly period: string;
  readonly metrics: Readonly<Record<string, number>>;
  readonly total: number;
  readonly aggregate: "counters";
  readonly usageUpdatedAtMs: number | null;
  readonly fingerprint: string;
}

export async function computeUsageSummary(params: {
  readonly orgId?: string;
  readonly uid: string;
  readonly period?: string;
  readonly nowMs: number;
}): Promise<UsageSummary> {
  const period = params.period ?? currentPeriod(params.nowMs);
  if (period > currentPeriod(params.nowMs)) {
    throw new AurelithError("DOCUMENT_INVALID", "Cannot read a future period.", {
      reason: "period_in_future",
    });
  }

  const db = getDb();
  const docRef =
    params.orgId === undefined
      ? db.collection(Collections.users).doc(params.uid)
      : db.collection(Collections.organizations).doc(params.orgId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Usage scope not found.", {
      reason: "usage_scope_missing",
    });
  }

  const counters: unknown = snap.get("usageCounters");
  let periodCounters: unknown;
  if (typeof counters === "object" && counters !== null && period in counters) {
    periodCounters = Object.fromEntries(Object.entries(counters))[period];
  }

  const metrics: Record<string, number> = {};
  let total = 0;
  if (typeof periodCounters === "object" && periodCounters !== null) {
    for (const [metric, value] of Object.entries(periodCounters)) {
      // __total duplicates the sum; reserved.* is held, not consumed.
      if (metric === "__total" || metric.startsWith("reserved.")) continue;
      if (typeof value === "number" && Number.isFinite(value)) {
        metrics[metric] = value;
        total += value;
      }
    }
  }

  return {
    scope: params.orgId !== undefined ? "org" : "user",
    period,
    metrics,
    total,
    aggregate: "counters",
    usageUpdatedAtMs: readMillis(snap.get("usageUpdatedAt")) ?? null,
    fingerprint: sha256Hex(
      canonicalize({ scope: params.orgId ?? params.uid, period, total }),
    ).slice(0, 16),
  };
}
