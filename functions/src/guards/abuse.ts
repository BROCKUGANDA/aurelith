/**
 * Abuse detection (hourly). Flags, never bans: enforcement stays with
 * `setUserStatus` performed by a platform admin. Flag documents are written to
 * `abuse_flags/{key}` and platform admins are notified.
 */
import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { FUNCTIONS_REGION } from "../config";
import { readString } from "../lib/values";
import { notifyPlatformAdmins } from "../notifications/create";

export const RATE_LIMIT_REJECTIONS_PER_HOUR = 20;
export const AUTH_FAILURES_PER_HOUR = 10;
export const FAILED_PAYMENTS_PER_DAY = 5;

export interface AbuseCounts {
  readonly rateLimitRejections: number;
  readonly authFailures: number;
  readonly failedPayments: number;
}

export interface AbuseDecision {
  readonly flagged: boolean;
  readonly reasons: readonly string[];
}

/** Pure threshold decision; no enforcement action is ever derived here. */
export function abuseDecision(counts: AbuseCounts): AbuseDecision {
  const reasons: string[] = [];
  if (counts.rateLimitRejections > RATE_LIMIT_REJECTIONS_PER_HOUR) reasons.push("rate_limit_rejections");
  if (counts.authFailures >= AUTH_FAILURES_PER_HOUR) reasons.push("auth_failures");
  if (counts.failedPayments >= FAILED_PAYMENTS_PER_DAY) reasons.push("failed_payments");
  return { flagged: reasons.length > 0, reasons };
}

const RATE_LIMIT_ACTIONS = ["RATE_LIMITED", "rate_limit"];
const AUTH_FAILURE_ACTIONS = ["AUTH_DENIED", "AUTH_REQUIRED", "AUTH_EXPIRED"];

export async function detectAbuse(params: { nowMs: number }): Promise<{
  inspected: number;
  flagged: number;
}> {
  const db = getDb();
  const hourAgo = new Date(params.nowMs - 3_600_000);
  const dayAgo = new Date(params.nowMs - 86_400_000);

  const perActor = new Map<string, { rate: number; auth: number; payments: number }>();
  const bump = (uid: string, field: "rate" | "auth" | "payments"): void => {
    const current = perActor.get(uid) ?? { rate: 0, auth: 0, payments: 0 };
    current[field] += 1;
    perActor.set(uid, current);
  };

  const audit = await db
    .collection(Collections.auditEvents)
    .where("createdAt", ">=", dayAgo)
    .limit(5_000)
    .get();
  for (const doc of audit.docs) {
    const action = readString(doc.get("action")) ?? "";
    const actor = doc.get("actor");
    const uid =
      typeof actor === "object" && actor !== null
        ? readString((actor as Record<string, unknown>)["uid"])
        : undefined;
    if (uid === undefined) continue;
    const createdAt = doc.get("createdAt");
    const isRecentHour =
      typeof createdAt === "object" &&
      createdAt !== null &&
      "toMillis" in createdAt &&
      (createdAt as { toMillis(): number }).toMillis() >= hourAgo.getTime();
    if (isRecentHour && RATE_LIMIT_ACTIONS.some((candidate) => action.includes(candidate))) bump(uid, "rate");
    if (isRecentHour && AUTH_FAILURE_ACTIONS.some((candidate) => action.includes(candidate))) bump(uid, "auth");
  }

  const failed = await db
    .collection(Collections.paymentIntents)
    .where("status", "==", "FAILED")
    .where("updatedAt", ">=", dayAgo)
    .limit(1_000)
    .get();
  for (const doc of failed.docs) {
    const uid = readString(doc.get("createdBy"));
    if (uid !== undefined) bump(uid, "payments");
  }

  let flagged = 0;
  for (const [uid, counts] of perActor) {
    const decision = abuseDecision({
      rateLimitRejections: counts.rate,
      authFailures: counts.auth,
      failedPayments: counts.payments,
    });
    if (!decision.flagged) continue;
    flagged += 1;
    const key = `u_${uid}`;
    await db.collection(Collections.abuseFlags).doc(key).set(
      {
        key,
        uid,
        reasons: decision.reasons,
        counts,
        firstSeenAt: new Date(params.nowMs),
        updatedAt: new Date(params.nowMs),
        enforcement: "none",
      },
      { merge: true },
    );
    await notifyPlatformAdmins({
      kind: "operations_alert",
      data: {
        job: "abuse-detection",
        message: `flagged ${key}: ${decision.reasons.join(",")}`,
        atMs: params.nowMs,
      },
      idempotencyKey: `abuse:${key}:${new Date(params.nowMs).toISOString().slice(0, 10)}`,
      nowMs: params.nowMs,
      correlationId: `abuse:${key}`,
    }).catch(() => undefined);
  }
  return { inspected: perActor.size, flagged };
}

export const detectAbuseHourly = onSchedule(
  {
    schedule: "every 60 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "256MiB",
    retryCount: 0,
  },
  async () => {
    const summary = await detectAbuse({ nowMs: Date.now() });
    console.log(JSON.stringify({ severity: "INFO", message: "detect_abuse", ...summary }));
  },
);
