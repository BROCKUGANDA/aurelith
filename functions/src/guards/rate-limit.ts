/**
 * Token-bucket rate limiting, per identity AND per org (org buckets are 10×).
 *
 * Buckets live in `rate_limits/{key}` as `{windowStartMs, tokens, updatedAtMs,
 * capacity, refillPerMs}` and are updated inside a Firestore transaction. There is
 * no fail-open path: contention is retried once, then the call fails with
 * `INTERNAL_ERROR` (a limiter that disappears under load is not a limiter).
 *
 * | tier | per user | per org (10×) |
 * |---|---|---|
 * | `callable.read` | 60/min | 600/min |
 * | `callable.write` | 20/min | 200/min |
 * | `inference.begin` | 30/min, 300/hour | 300/min, 3000/hour |
 * | `search` | 30/min | 300/min |
 * | `workflow.start` | 10/min | 100/min |
 * | `workflow.webhook` | 30/min per workflow | 300/min |
 * | `payment.intent` | 5/min | 50/min |
 * | `integration.connect` | 5/hour | 50/hour |
 * | `upload.sign` | 20/min | 200/min |
 *
 * `RATE_LIMITED` is a deliberate taxonomy addition (see CONTRACT_NOTES): the docs
 * worker must add it to the published error catalogue.
 */
import { Collections, getDb } from "../lib/firebase";
import { AurelithError } from "../lib/errors";

export const ORG_MULTIPLIER = 10;

export const RATE_TIERS = {
  "callable.read": { perMinute: 60 },
  "callable.write": { perMinute: 20 },
  "inference.begin": { perMinute: 30, perHour: 300 },
  search: { perMinute: 30 },
  "workflow.start": { perMinute: 10 },
  "workflow.webhook": { perMinute: 30 },
  "payment.intent": { perMinute: 5 },
  "integration.connect": { perHour: 5 },
  "upload.sign": { perMinute: 20 },
} as const;

export type RateTier = keyof typeof RATE_TIERS;

export interface BucketSpec {
  readonly capacity: number;
  readonly refillPerMs: number;
}

export function bucketSpecFor(tier: RateTier, org: boolean): BucketSpec {
  const config = RATE_TIERS[tier];
  const multiplier = org ? ORG_MULTIPLIER : 1;
  if ("perHour" in config && config.perHour !== undefined) {
    const capacity = config.perHour * multiplier;
    return { capacity, refillPerMs: capacity / 3_600_000 };
  }
  const capacity = config.perMinute * multiplier;
  return { capacity, refillPerMs: capacity / 60_000 };
}

export interface BucketRecord {
  readonly windowStartMs: number;
  readonly tokens: number;
  readonly capacity: number;
  readonly refillPerMs: number;
}

/** Pure refill: elapsed time adds `refillPerMs` per ms, capped at capacity. */
export function refillBucket(bucket: BucketRecord, nowMs: number): number {
  if (nowMs <= bucket.windowStartMs) return Math.min(bucket.tokens, bucket.capacity);
  const refilled = bucket.tokens + (nowMs - bucket.windowStartMs) * bucket.refillPerMs;
  return Math.max(0, Math.min(bucket.capacity, refilled));
}

export function userBucketKey(uid: string, tier: RateTier): string {
  return `u_${tier}_${uid}`;
}
export function orgBucketKey(orgId: string, tier: RateTier): string {
  return `o_${tier}_${orgId}`;
}

function isContention(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  return code === 10 || code === "aborted" || code === 4 || code === "deadline-exceeded";
}

interface ConsumeParams {
  readonly tier: RateTier;
  readonly uid: string;
  readonly orgId?: string;
  readonly nowMs: number;
  readonly signal?: "allow" | "deny";
}

async function runTransactionOnce(params: ConsumeParams): Promise<void> {
  const db = getDb();
  const refs = [
    db.collection(Collections.rateLimits).doc(userBucketKey(params.uid, params.tier)),
    ...(params.orgId === undefined
      ? []
      : [db.collection(Collections.rateLimits).doc(orgBucketKey(params.orgId, params.tier))]),
  ];
  await db.runTransaction(async (tx) => {
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    const decisions = snaps.map((snap, index) => {
      const spec = bucketSpecFor(params.tier, index > 0);
      const data = snap.data() ?? {};
      const stored: BucketRecord = {
        windowStartMs: typeof data["windowStartMs"] === "number" ? data["windowStartMs"] : params.nowMs,
        tokens: typeof data["tokens"] === "number" ? data["tokens"] : spec.capacity,
        capacity: spec.capacity,
        refillPerMs: spec.refillPerMs,
      };
      const available = refillBucket(stored, params.nowMs);
      return { ref: refs[index]!, available, spec };
    });
    // All-or-nothing: if either bucket is short, nothing is consumed.
    const blocked = decisions.find((decision) => decision.available < 1);
    if (blocked !== undefined) {
      throw new AurelithError("RATE_LIMITED", undefined, { reason: "token_bucket_empty" });
    }
    for (const decision of decisions) {
      tx.set(
        decision.ref,
        {
          windowStartMs: params.nowMs,
          tokens: decision.available - 1,
          capacity: decision.spec.capacity,
          refillPerMs: decision.spec.refillPerMs,
          updatedAtMs: params.nowMs,
          ...(params.signal === undefined ? {} : { lastSignal: params.signal }),
        },
        { merge: true },
      );
    }
  });
}

export async function consumeRateLimit(params: ConsumeParams): Promise<void> {
  try {
    await runTransactionOnce(params);
    return;
  } catch (error) {
    if (error instanceof AurelithError) throw error;
    if (!isContention(error)) throw error;
  }
  // One retry on contention, then fail closed.
  try {
    await runTransactionOnce(params);
  } catch (error) {
    if (error instanceof AurelithError) throw error;
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "rate_limiter_contention" });
  }
}
