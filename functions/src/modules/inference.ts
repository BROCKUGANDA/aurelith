import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Server-authoritative inference metering with quota reservation.
 *
 * The hybrid engine runs inference on-device *and* in the cloud. Only the
 * backend can be trusted about usage, and only the backend can refuse a run
 * before it burns quota. Every execution is bracketed:
 *
 *   beginInferenceExecution    -> entitlement + quota gate, RESERVES tokens
 *   completeInferenceExecution -> releases the reservation, commits actual
 *                                 usage (succeeded only), audits, one-shot
 *   timeOutExecution           -> releases the reservation, marks TIMED_OUT
 *
 * Reservation model (no extra collection): for each billing period the counter
 * document holds flat keys `usageCounters[period][metric]` (committed) and
 * `usageCounters[period]["reserved." + metric]` (held). `available` is therefore
 * `limit - committed - reserved`, computed from ONE document snapshot inside the
 * same transaction that increments `reserved`, which is what makes two
 * concurrent begins unable to overshoot the limit.
 *
 * Browser inference usage cannot be independently attested by the server. A
 * successful run therefore bills at least the server-authorized reservation;
 * provider-reported usage may increase that amount, never reduce it.

 */
import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { readAuditTail, writeAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import {
  CONTRIBUTOR_ROLE_KEYS,
  findActiveEntitlement,
  requireAnyRole,
  type Caller,
  type EntitlementRecord,
} from "../lib/authz";
import { assertQuantityWithinEventLimit, findMetric, type MetricDefinition } from "../lib/metrics";
import {
  adjustReservationInTx,
  currentPeriod,
  readPeriodTotal,
  readReservedTotal,
  recordUsageInTx,
  usageCounterRef,
} from "../lib/usage-ledger";
import { readNumber, readString } from "../lib/values";
import { evaluateInferencePolicy, policyRef, readPolicyRecord } from "./policies";
import { FUNCTIONS_REGION } from "../config";

export const INFERENCE_MODES = ["local", "cloud", "hybrid"] as const;
export type InferenceMode = (typeof INFERENCE_MODES)[number];

/**
 * `intelligence.*` is canonical. The retired `inference.*` alias is deliberately
 * gone; granting two names for one capability made the alias impossible to
 * delete. Single-valued on purpose.
 */
export const CLOUD_ENTITLEMENT_KEYS = ["intelligence.cloud"] as const;

/** Entitlement that gates *and* funds a mode. */
export const ENTITLEMENT_KEY_BY_MODE: Readonly<Record<InferenceMode, string>> = {
  local: "intelligence.local",
  cloud: "intelligence.cloud",
  hybrid: "intelligence.cloud",
};

/** Metrics written at completion, by execution mode. */
export const METRIC_BY_MODE: Readonly<Record<InferenceMode, string>> = {
  local: "local.inference.tokens",
  cloud: "inference.tokens",
  hybrid: "inference.tokens",
};

/**
 * Conservative pre-run reservation when the caller has no estimate. Chosen high
 * enough that a typical run does not over-reserve the meter, low enough that a
 * burst of unestimated begins cannot claim an entire monthly allowance.
 */
export const DEFAULT_ESTIMATE_TOKENS: Readonly<Record<InferenceMode, number>> = {
  local: 4_000,
  cloud: 8_000,
  hybrid: 12_000,
};

/** A run still RUNNING past this is considered abandoned and reconciled. */
export const EXECUTION_TIMEOUT_MS: Readonly<Record<InferenceMode, number>> = {
  local: 5 * 60 * 1000,
  cloud: 10 * 60 * 1000,
  hybrid: 15 * 60 * 1000,
};

/** Smallest timeout; the reconciler queries from here then filters per mode. */
export const MIN_EXECUTION_TIMEOUT_MS = Math.min(...Object.values(EXECUTION_TIMEOUT_MS));

export const TIMED_OUT_STATUS = "TIMED_OUT";

export function providerFor(mode: InferenceMode): "local" | "firebase-ai-logic" {
  return mode === "local" ? "local" : "firebase-ai-logic";
}

export function usageMetricForMode(mode: InferenceMode): string {
  return METRIC_BY_MODE[mode];
}

/** Sums reported usage; returns 0 when the caller reported nothing. */
export function totalTokensFor(
  usage: { readonly input: number; readonly output: number } | undefined,
): number {
  return usage === undefined ? 0 : usage.input + usage.output;
}

/** Server billing floor: client-reported usage can never reduce the hold. */
export function billableTokensFor(reportedTokens: number, reservedTokens: number): number {
  return Math.max(0, reportedTokens, reservedTokens);
}

export interface QuotaInput {
  /** Monthly allowance; `undefined` means unmetered (entitlement-only). */
  readonly limit: number | undefined;
  readonly committed: number;
  readonly reserved: number;
  readonly requested: number;
}

export type QuotaVerdict =
  | { readonly allowed: true; readonly remaining: number | null }
  | {
      readonly allowed: false;
      readonly code: "INFERENCE_QUOTA_EXCEEDED";
      readonly reason: string;
      readonly remaining: number;
    };

/**
 * `available = limit - committed - reserved`. Requests larger than what is
 * available are refused outright — no partial grants, no rounding down.
 */
export function evaluateQuota(input: QuotaInput): QuotaVerdict {
  if (input.limit === undefined) return { allowed: true, remaining: null };
  const available = Math.max(0, input.limit - input.committed - input.reserved);
  if (available <= 0) {
    return {
      allowed: false,
      code: "INFERENCE_QUOTA_EXCEEDED",
      reason: "period_quota_exhausted",
      remaining: 0,
    };
  }
  if (input.requested > available) {
    return {
      allowed: false,
      code: "INFERENCE_QUOTA_EXCEEDED",
      reason: "insufficient_token_budget",
      remaining: available,
    };
  }
  return { allowed: true, remaining: available };
}

export interface ReservationOutcome {
  /** Units to subtract from `reserved.<metric>` (never more than was held). */
  readonly releaseTokens: number;
  /** Units to add to `<metric>` (committed). */
  readonly committedTokens: number;
  /** True when actual usage exceeded what was reserved for it. */
  readonly overReserved: boolean;
}

/**
 * Completion arithmetic. Only a successful run commits usage; failed and
 * cancelled runs release the hold and bill nothing. A release can never exceed
 * what was actually held (defensive against double-release).
 */
export function reservationOutcome(params: {
  readonly status: "succeeded" | "failed" | "cancelled" | typeof TIMED_OUT_STATUS;
  readonly reservedTokens: number;
  readonly heldInPeriod: number;
  readonly actualTokens: number;
}): ReservationOutcome {
  const releaseTokens = Math.max(0, Math.min(params.reservedTokens, params.heldInPeriod));
  if (params.status !== "succeeded" || params.actualTokens <= 0) {
    return { releaseTokens, committedTokens: 0, overReserved: false };
  }
  return {
    releaseTokens,
    committedTokens: params.actualTokens,
    overReserved: params.actualTokens > releaseTokens,
  };
}

export interface ExecutionAccessRequest {
  readonly callerUid: string;
  readonly callerPlatformAdmin: boolean;
  /** Roles the caller holds in the execution's org. */
  readonly callerOrgRoleIds?: readonly string[];
  readonly execution: { readonly uid: string; readonly orgId: string | null };
}

export type ExecutionAccess =
  | { readonly allowed: true; readonly roleIds: readonly string[] }
  | { readonly allowed: false; readonly reason: string };

/**
 * Who may complete an execution: the user who started it, a platform admin, or
 * an owner/admin of the owning organization. Mere membership is not enough.
 */
export function canAccessExecution(request: ExecutionAccessRequest): ExecutionAccess {
  if (request.execution.uid === request.callerUid) {
    return { allowed: true, roleIds: ["self"] };
  }
  if (request.callerPlatformAdmin) {
    return { allowed: true, roleIds: ["platform_admin"] };
  }
  const adminRole = request.execution.orgId === null
    ? undefined
    : (request.callerOrgRoleIds ?? []).find((role) => role === "org.owner" || role === "org.admin");
  if (adminRole !== undefined) {
    return { allowed: true, roleIds: [adminRole] };
  }
  return { allowed: false, reason: "not_execution_owner" };
}

export type CompletionDecision =
  | { readonly kind: "transition" }
  | { readonly kind: "idempotent" }
  | { readonly kind: "conflict"; readonly existingStatus: string };

/** One-shot state machine: RUNNING -> terminal; repeats are idempotent. */
export function classifyCompletion(
  currentStatus: string,
  requestedStatus: string,
): CompletionDecision {
  if (currentStatus === "RUNNING") return { kind: "transition" };
  if (currentStatus === requestedStatus) return { kind: "idempotent" };
  return { kind: "conflict", existingStatus: currentStatus };
}

const beginSchema = z
  .object({
    /** Client-chosen id so a retried begin is idempotent. */
    executionId: documentIdSchema().optional(),
    mode: z.enum(INFERENCE_MODES),
    provider: z.enum(["local", "firebase-ai-logic"]).optional(),
    modelId: z.string().trim().min(1).max(128),
    orgId: documentIdSchema().optional(),
    projectId: documentIdSchema().optional(),
    conversationId: documentIdSchema().optional(),
    /** Positive pre-run estimate. The server still applies its own floor. */
    estimatedTokens: z.number().int().min(1).max(2_000_000).optional(),
  })
  .strict();

const tokenUsageSchema = z
  .object({
    input: z.number().int().min(0).max(10_000_000),
    output: z.number().int().min(0).max(10_000_000),
  })
  .strict();

const completeSchema = z
  .object({
    executionId: documentIdSchema(),
    status: z.enum(["succeeded", "failed", "cancelled"]),
    tokenUsage: tokenUsageSchema.optional(),
    latencyMs: z.number().int().min(0).max(24 * 60 * 60 * 1000),
    errorCode: z
      .string()
      .trim()
      .regex(/^[A-Z][A-Z0-9_]{2,63}$/, "must be an upper-snake error code")
      .optional(),
  })
  .strict();

export interface ExecutionScope {
  readonly orgId?: string;
  readonly uid: string;
}

interface ExecutionRecord {
  readonly executionId: string;
  readonly uid: string;
  readonly orgId: string | null;
  readonly mode: InferenceMode;
  readonly modelId: string;
  readonly status: string;
  readonly startedAtMs: number | null;
}

/** Narrow structural view of a DocumentSnapshot, so decisions stay testable. */
interface ReadableSnapshot {
  readonly exists: boolean;
  readonly id: string;
  get(field: string): unknown;
}

function isInferenceMode(value: string | undefined): value is InferenceMode {
  return value !== undefined && (INFERENCE_MODES as readonly string[]).includes(value);
}

function readExecution(snap: ReadableSnapshot): ExecutionRecord {
  const mode = readString(snap.get("mode"));
  const uid = readString(snap.get("uid"));
  const modelId = readString(snap.get("modelId"));
  const status = readString(snap.get("status"));
  if (!isInferenceMode(mode) || uid === undefined || modelId === undefined || status === undefined) {
    throw new AurelithError("INTERNAL_ERROR", undefined, {
      reason: "execution_malformed",
      diagnostics: { executionId: snap.id },
    });
  }
  return {
    executionId: snap.id,
    uid,
    orgId: readString(snap.get("orgId")) ?? null,
    mode,
    modelId,
    status,
    startedAtMs: readNumber(snap.get("startedAtMs")) ?? null,
  };
}

/** First active grant among the accepted keys. */
export function selectActiveEntitlement(
  records: readonly EntitlementRecord[],
  keys: readonly string[],
  nowMs: number,
): EntitlementRecord | undefined {
  for (const key of keys) {
    const found = findActiveEntitlement(records, { key }, nowMs);
    if (found !== undefined) return found;
  }
  return undefined;
}

function assertExecutionAccess(caller: Caller, execution: ExecutionRecord): readonly string[] {
  const verdict = canAccessExecution({
    callerUid: caller.uid,
    callerPlatformAdmin: caller.platformAdmin,
    callerOrgRoleIds:
      execution.orgId === null ? undefined : caller.memberships.get(execution.orgId)?.roleIds,
    execution: { uid: execution.uid, orgId: execution.orgId },
  });
  if (!verdict.allowed) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: verdict.reason });
  }
  return verdict.roleIds;
}

export const beginInferenceExecution = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  beginSchema,
  async ({ caller, data, authz, correlationId, ip, nowMs }) => {
    await consumeRateLimit({
      tier: "inference.begin",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    if (data.orgId !== undefined) {
      requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
    }
    const scope: ExecutionScope = {
      uid: caller.uid,
      ...(data.orgId === undefined ? {} : { orgId: data.orgId }),
    };
    const period = currentPeriod(nowMs);
    const entitlements =
      data.orgId === undefined
        ? await authz.getEntitlementsForUser(caller.uid)
        : await authz.getEntitlementsForOrg(data.orgId);

    if (data.mode !== "local") {
      const cloudEntitlement = selectActiveEntitlement(entitlements, CLOUD_ENTITLEMENT_KEYS, nowMs);
      if (cloudEntitlement === undefined) {
        throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
          reason: "missing_cloud_entitlement",
          diagnostics: { key: CLOUD_ENTITLEMENT_KEYS[0] },
        });
      }
    }

    const modeEntitlementKey = ENTITLEMENT_KEY_BY_MODE[data.mode];
    const budget = selectActiveEntitlement(entitlements, [modeEntitlementKey], nowMs);
    if (budget === undefined) {
      throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
        reason: "missing_mode_entitlement",
        diagnostics: { key: modeEntitlementKey },
      });
    }

    const db = getDb();
    const executionRef =
      data.executionId === undefined
        ? db.collection(Collections.inferenceExecutions).doc()
        : db.collection(Collections.inferenceExecutions).doc(data.executionId);
    const counterRef = usageCounterRef(scope);
    const now = new Date(nowMs);
    const provider = data.provider ?? providerFor(data.mode);
    if (provider !== providerFor(data.mode)) {
      throw new AurelithError("DOCUMENT_INVALID", "Provider does not match execution mode.", {
        reason: "provider_mode_mismatch",
      });
    }
     const residency = data.mode === "local" ? "local" : FUNCTIONS_REGION.startsWith("europe") ? "eu" : "us";
     const metric = METRIC_BY_MODE[data.mode];
    const requested = Math.max(data.estimatedTokens ?? 0, DEFAULT_ESTIMATE_TOKENS[data.mode]);

    const result = await db.runTransaction(async (tx) => {
      // Policy is the first tenant execution gate: no quota read/reservation or
      // execution creation can happen when the published policy refuses.
      let policyVersion: number | null = null;
      let retentionDays: number | null = null;
      if (data.orgId !== undefined) {
        const policySnap = await tx.get(policyRef(data.orgId));
        const record = policySnap.exists ? readPolicyRecord(policySnap.data() ?? {}, data.orgId) : null;
        const published = record?.publishedVersion === undefined || record.publishedVersion === null
          ? null
          : record.publishedPolicy;
        const verdict = evaluateInferencePolicy(published, {
          mode: data.mode, provider, modelId: data.modelId, residency,
        }, record?.publishedVersion ?? 0);
        if (!verdict.allowed) {
          throw new AurelithError("AUTH_DENIED", "Organization policy refuses this execution.", {
            reason: verdict.reason,
            diagnostics: { policyVersion: verdict.policyVersion },
          });
        }
        policyVersion = verdict.policyVersion;
        retentionDays = verdict.retentionDays;
      }
      // ---- reads ----
      const counterSnap = await tx.get(counterRef);
      const existing = await tx.get(executionRef);
      const auditTail = await readAuditTail(tx, data.orgId);

      if (!counterSnap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Usage scope not found.", {
          reason: "usage_scope_missing",
        });
      }

      if (existing.exists) {
        const previous = readExecution(existing);
        if (previous.uid !== caller.uid) {
          throw new AurelithError("AUTH_DENIED", undefined, { reason: "execution_id_taken" });
        }
        if (previous.status === "RUNNING") {
          // Idempotent retry: the reservation is already held; do not double it.
          return {
            executionId: previous.executionId,
            allowed: true as const,
            alreadyStarted: true as const,
            remaining: null,
            reservedTokens: readNumber(existing.get("reservedTokens")) ?? 0,
            mode: previous.mode,
            provider: providerFor(previous.mode),
            startedAtMs: previous.startedAtMs,
            metric: readString(existing.get("reservationMetric")) ?? usageMetricForMode(previous.mode),
          };
        }
        throw new AurelithError("SYNC_CONFLICT", "Execution already finished.", {
          reason: "execution_already_finished",
          diagnostics: { status: previous.status },
        });
      }

       const counters = counterSnap.get("usageCounters");
       const committed = readPeriodTotal(counters, period, metric);
       const reserved = readReservedTotal(counters, period, metric);
      const available = budget.quotaRemaining === undefined
        ? null
        : Math.max(0, budget.quotaRemaining - committed - reserved);
      const reservationRequest = available === null ? requested : Math.min(requested, available);
       const quotaVerdict = evaluateQuota({
         limit: budget.quotaRemaining,
         committed,
         reserved,
         // The floor is capped at the quota actually remaining so a low-budget
         // run can still start without overshooting the period. See the
         // "caps the server floor at remaining quota" integration test.
         requested: reservationRequest,
       });
      if (!quotaVerdict.allowed) {
        throw new AurelithError("INFERENCE_QUOTA_EXCEEDED", undefined, {
          reason: quotaVerdict.reason,
          diagnostics: {
            period,
            limit: budget.quotaRemaining ?? -1,
            committed,
            reserved,
            requested,
            available: quotaVerdict.remaining,
          },
        });
      }

      const reserveTokens = budget.quotaRemaining === undefined ? 0 : reservationRequest;
      // `remaining` is the caller's headroom *after* this hold, not the raw
      // availability: that is what a caller can act on for the next run.
      const remainingAfterReservation =
        quotaVerdict.remaining === null ? null : Math.max(0, quotaVerdict.remaining - reserveTokens);

      // ---- writes ----
      tx.create(executionRef, {
        executionId: executionRef.id,
        uid: caller.uid,
        orgId: data.orgId ?? null,
        mode: data.mode,
        provider,
        modelId: data.modelId,
        projectId: data.projectId ?? null,
        conversationId: data.conversationId ?? null,
        status: "RUNNING",
        estimatedTokens: data.estimatedTokens ?? null,
        reservationFloorTokens: DEFAULT_ESTIMATE_TOKENS[data.mode],
        reservedTokens: reserveTokens,
        reservationPeriod: period,
        reservationMetric: metric,
        entitlementKey: modeEntitlementKey,
        policyVersion,
        retentionDays,
        dataResidency: residency,
        period,
        startedAt: now,
        startedAtMs: nowMs,
        completedAt: null,
        tokenUsage: null,
        totalTokens: null,
        billedTokens: null,
        latencyMs: null,
        errorCode: null,
        correlationId,
        createdAt: now,
        updatedAt: now,
      });

      if (reserveTokens > 0) {
        adjustReservationInTx(tx, {
          scope,
          period,
          metric,
          delta: reserveTokens,
          now,
        });
      }

      writeAuditEvent(
        tx,
        {
          ...(data.orgId === undefined ? {} : { orgId: data.orgId }),
          actor: {
            uid: caller.uid,
            type: "user",
            roleIds: data.orgId === undefined ? undefined : caller.memberships.get(data.orgId)?.roleIds,
          },
          action: "inference.execution.begun",
          targetPath: `${Collections.inferenceExecutions}/${executionRef.id}`,
          targetId: executionRef.id,
          after: {
            mode: data.mode,
            provider,
            modelId: data.modelId,
            period,
            reservedTokens: reserveTokens,
            policyVersion,
            retentionDays,
            dataResidency: residency,
          },
          correlationId,
          ...(ip === undefined ? {} : { ip }),
        },
        auditTail,
      );

      return {
        executionId: executionRef.id,
        allowed: true as const,
        alreadyStarted: false as const,
        remaining: remainingAfterReservation,
        reservedTokens: reserveTokens,
        mode: data.mode,
        provider,
        startedAtMs: nowMs,
        metric,
      };
    });

    return { ...result, entitlementKey: modeEntitlementKey, period };
  },
);

export const completeInferenceExecution = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  completeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const executionRef = db.collection(Collections.inferenceExecutions).doc(data.executionId);
    const now = new Date(nowMs);

    const reported = data.tokenUsage;
    const reportedTokens = totalTokensFor(reported);
    if (reported !== undefined) assertQuantityWithinEventLimit(reportedTokens);

    return db.runTransaction(async (tx) => {
      // ---- reads ----
      const snap = await tx.get(executionRef);
      if (!snap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Execution not found.", {
          reason: "execution_missing",
        });
      }
      const execution = readExecution(snap);
      const actorRoleIds = assertExecutionAccess(caller, execution);

      const scope: ExecutionScope = {
        uid: execution.uid,
        ...(execution.orgId === null ? {} : { orgId: execution.orgId }),
      };
      const counterSnap = await tx.get(usageCounterRef(scope));
      const auditTail = await readAuditTail(tx, execution.orgId ?? undefined);

      const decision = classifyCompletion(execution.status, data.status);
      if (decision.kind !== "transition") {
        if (decision.kind === "idempotent") {
          return {
            executionId: execution.executionId,
            status: data.status,
            alreadyCompleted: true as const,
            tokensRecorded: 0,
            overReserved: readNumber(snap.get("overReserved")) === 1,
            usageEventId: readString(snap.get("usageEventId")),
          };
        }
        throw new AurelithError("SYNC_CONFLICT", "Execution is already in a terminal state.", {
          reason: "execution_already_finished",
          diagnostics: { existingStatus: decision.existingStatus },
        });
      }

      const metricKey = readString(snap.get("reservationMetric")) ?? usageMetricForMode(execution.mode);
      const metric: MetricDefinition | undefined = findMetric(metricKey);
      if (metric === undefined) {
        throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "unknown_metric" });
      }

       const period = readString(snap.get("reservationPeriod")) ?? currentPeriod(nowMs);
       const counters = counterSnap.exists ? counterSnap.get("usageCounters") : undefined;
       const held = readReservedTotal(counters, period, metric.key);
      const reservedTokens = readNumber(snap.get("reservedTokens")) ?? 0;
      const actualTokens = data.status === "succeeded"
        ? billableTokensFor(reportedTokens, reservedTokens)
        : reportedTokens;
 
       const outcome = reservationOutcome({
         status: data.status,
        reservedTokens,
         heldInPeriod: held,
         actualTokens,
       });

      let usageEventId: string | null = null;
      let tokensRecorded = 0;

      // ---- writes start here (recordUsageInTx performs its own reads first) ----
      if (outcome.committedTokens > 0) {
        const usage = await recordUsageInTx(tx, {
          scope,
          metric: metric.key,
          quantity: outcome.committedTokens,
          idempotencyKey: `inference-execution:${execution.executionId}`,
          period,
          occurredAt: now,
          metadata: {
            executionId: execution.executionId,
            mode: execution.mode,
            modelId: execution.modelId,
          },
          ...(metric.capPerPeriod === undefined ? {} : { enforceCap: metric }),
        });
        usageEventId = usage.eventId;
        tokensRecorded = outcome.committedTokens;
      }

      if (outcome.releaseTokens > 0) {
        adjustReservationInTx(tx, {
          scope,
          period,
          metric: metric.key,
          delta: -outcome.releaseTokens,
          now,
        });
      }

      tx.update(executionRef, {
        status: data.status,
        completedAt: now,
        completedAtMs: nowMs,
        latencyMs: data.latencyMs,
        tokenUsage: reported ?? null,
        totalTokens: reported === undefined ? null : reportedTokens,
        billedTokens: tokensRecorded,
        billingBasis: reportedTokens < reservedTokens ? "server_reservation_floor" : "reported_usage",
        overReserved: outcome.overReserved ? 1 : 0,
        reservedTokens: 0,
        releasedReservedTokens: outcome.releaseTokens,
        errorCode: data.errorCode ?? null,
        usageEventId,
        usageMetric: metric.key,
        updatedAt: now,
      });

      writeAuditEvent(
        tx,
        {
          ...(execution.orgId === null ? {} : { orgId: execution.orgId }),
          actor: { uid: caller.uid, type: "user", roleIds: actorRoleIds },
          action: "inference.execution.completed",
          targetPath: `${Collections.inferenceExecutions}/${execution.executionId}`,
          targetId: execution.executionId,
          before: { status: "RUNNING" },
          after: {
            status: data.status,
            billedTokens: tokensRecorded,
            releasedReserved: outcome.releaseTokens,
            overReserved: outcome.overReserved,
            metric: metric.key,
            latencyMs: data.latencyMs,
          },
          correlationId,
          ...(ip === undefined ? {} : { ip }),
        },
        auditTail,
      );

      return {
        executionId: execution.executionId,
        status: data.status,
        alreadyCompleted: false as const,
        tokensRecorded,
        overReserved: outcome.overReserved,
        usageEventId,
        metric: metric.key,
      };
    });
  },
);

/**
 * Marks an abandoned RUNNING execution TIMED_OUT and releases its hold.
 * Reused by the scheduled reconciler and callable from tests.
 * Idempotent: a second call on a terminal execution changes nothing.
 */
export async function timeOutExecution(
  executionId: string,
  nowMs: number,
  correlationId: string,
): Promise<{ status: string; releasedReserved: number }> {
  const db = getDb();
  const executionRef = db.collection(Collections.inferenceExecutions).doc(executionId);
  const now = new Date(nowMs);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(executionRef);
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Execution not found.", {
        reason: "execution_missing",
      });
    }
    const execution = readExecution(snap);
    const decision = classifyCompletion(execution.status, TIMED_OUT_STATUS);
    if (decision.kind !== "transition") {
      return { status: execution.status, releasedReserved: 0 };
    }

    const scope: ExecutionScope = {
      uid: execution.uid,
      ...(execution.orgId === null ? {} : { orgId: execution.orgId }),
    };
    const counterSnap = await tx.get(usageCounterRef(scope));
    const auditTail = await readAuditTail(tx, execution.orgId ?? undefined);

    const metricKey = readString(snap.get("reservationMetric")) ?? usageMetricForMode(execution.mode);
    const period = readString(snap.get("reservationPeriod")) ?? currentPeriod(nowMs);
    const held = readReservedTotal(
      counterSnap.exists ? counterSnap.get("usageCounters") : undefined,
      period,
      metricKey,
    );
    const outcome = reservationOutcome({
      status: TIMED_OUT_STATUS,
      reservedTokens: readNumber(snap.get("reservedTokens")) ?? 0,
      heldInPeriod: held,
      actualTokens: 0,
    });

    if (outcome.releaseTokens > 0) {
      adjustReservationInTx(tx, {
        scope,
        period,
        metric: metricKey,
        delta: -outcome.releaseTokens,
        now,
      });
    }

    tx.update(executionRef, {
      status: TIMED_OUT_STATUS,
      completedAt: now,
      completedAtMs: nowMs,
      errorCode: "AGENT_TIMEOUT",
      reservedTokens: 0,
      releasedReservedTokens: outcome.releaseTokens,
      billedTokens: 0,
      overReserved: 0,
      updatedAt: now,
    });

    writeAuditEvent(
      tx,
      {
        ...(execution.orgId === null ? {} : { orgId: execution.orgId }),
        actor: { uid: "system:reconciler", type: "system" },
        action: "inference.execution.timed_out",
        targetPath: `${Collections.inferenceExecutions}/${execution.executionId}`,
        targetId: execution.executionId,
        before: { status: "RUNNING" },
        after: { status: TIMED_OUT_STATUS, releasedReserved: outcome.releaseTokens },
        correlationId,
        metadata: { mode: execution.mode, metric: metricKey },
      },
      auditTail,
    );

    return { status: TIMED_OUT_STATUS, releasedReserved: outcome.releaseTokens };
  });
}
