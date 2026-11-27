/** Server-side model governance for workflow and agent inference. */
import { randomUUID } from "node:crypto";

import { Collections, getDb } from "../lib/firebase";
import { AurelithError } from "../lib/errors";
import { findActiveEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { assertQuantityWithinEventLimit, findMetric } from "../lib/metrics";
import {
  adjustReservationInTx,
  currentPeriod,
  readPeriodTotal,
  readReservedTotal,
  recordUsageInTx,
  usageCounterRef,
} from "../lib/usage-ledger";
import { readString } from "../lib/values";
import { evaluateInferencePolicy, policyRef, readPolicyRecord } from "./policies";
import {
  DEFAULT_ESTIMATE_TOKENS,
  billableTokensFor,
  evaluateQuota,
  reservationOutcome,
  totalTokensFor,
} from "./inference";
import { FUNCTIONS_REGION } from "../config";
import type { GenerateParams, GenerateResult, ModelProvider } from "../workflows/ai";

export interface ServerInferenceScope {
  readonly orgId: string;
  readonly uid: string;
}

interface Reservation {
  readonly executionId: string;
  readonly period: string;
  readonly metric: string;
  readonly reservedTokens: number;
}

async function reserve(params: {
  scope: ServerInferenceScope;
  modelId: string;
  maxOutputTokens: number | undefined;
  nowMs: number;
}): Promise<Reservation> {
  const source = createFirestoreAuthzSource();
  const entitlement = findActiveEntitlement(
    await source.getEntitlementsForOrg(params.scope.orgId),
    { key: "intelligence.cloud" },
    params.nowMs,
  );
  if (entitlement === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_cloud_entitlement",
      diagnostics: { key: "intelligence.cloud" },
    });
  }

  const db = getDb();
  const policySnap = await policyRef(params.scope.orgId).get();
  const record = policySnap.exists ? readPolicyRecord(policySnap.data() ?? {}, params.scope.orgId) : null;
  const published = record?.publishedVersion === undefined || record.publishedVersion === null
    ? null
    : record.publishedPolicy;
  if (published !== null) {
    const verdict = evaluateInferencePolicy(published, {
      mode: "cloud",
      provider: "firebase-ai-logic",
      modelId: params.modelId,
      residency: FUNCTIONS_REGION.startsWith("europe") ? "eu" : "us",
    }, record?.publishedVersion ?? 0);
    if (!verdict.allowed) {
      throw new AurelithError("AUTH_DENIED", "Organization policy refuses this model execution.", {
        reason: verdict.reason,
        diagnostics: { policyVersion: verdict.policyVersion },
      });
    }
  }

  const executionId = `srv_${randomUUID()}`;
  const executionRef = db.collection(Collections.inferenceExecutions).doc(executionId);
  const period = currentPeriod(params.nowMs);
  const metric = "inference.tokens";
  const counterRef = usageCounterRef(params.scope);
  const requested = Math.max(
    DEFAULT_ESTIMATE_TOKENS.cloud,
    params.maxOutputTokens ?? 0,
  );
  const now = new Date(params.nowMs);

  const reservedTokens = await db.runTransaction(async (tx) => {
    const [counterSnap, existing] = await Promise.all([
      tx.get(counterRef),
      tx.get(executionRef),
    ]);
    if (existing.exists) throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "execution_id_taken" });
    if (!counterSnap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Usage scope not found.", { reason: "usage_scope_missing" });
    }
     const counters = counterSnap.get("usageCounters");
    const committed = readPeriodTotal(counters, period, metric);
    const reserved = readReservedTotal(counters, period, metric);
    const available = entitlement.quotaRemaining === undefined
      ? null
      : Math.max(0, entitlement.quotaRemaining - committed - reserved);
    const reservationRequest = available === null ? requested : Math.min(requested, available);
     const verdict = evaluateQuota({
       limit: entitlement.quotaRemaining,
      committed,
      reserved,
       requested: reservationRequest,
     });
    if (!verdict.allowed) {
      throw new AurelithError("INFERENCE_QUOTA_EXCEEDED", undefined, {
        reason: verdict.reason,
        diagnostics: { period, requested: reservationRequest, available: verdict.remaining ?? 0 },
      });
    }
    const held = entitlement.quotaRemaining === undefined ? 0 : reservationRequest;
    tx.create(executionRef, {
      executionId,
      uid: params.scope.uid,
      orgId: params.scope.orgId,
      mode: "cloud",
      provider: "vertex",
      modelId: params.modelId,
      status: "RUNNING",
      reservedTokens: held,
      reservationPeriod: period,
      reservationMetric: metric,
      startedAt: now,
      startedAtMs: params.nowMs,
      tokenUsage: null,
      billedTokens: null,
      createdAt: now,
      updatedAt: now,
    });
    if (held > 0) {
      adjustReservationInTx(tx, {
        scope: params.scope,
        period,
        metric,
        delta: held,
        now,
      });
    }
    return held;
  });

  return { executionId, period, metric, reservedTokens };
}

async function settle(params: {
  reservation: Reservation;
  scope: ServerInferenceScope;
  status: "succeeded" | "failed";
  usage: { readonly input: number; readonly output: number } | undefined;
  nowMs: number;
}): Promise<void> {
  const db = getDb();
  const executionRef = db.collection(Collections.inferenceExecutions).doc(params.reservation.executionId);
  const now = new Date(params.nowMs);
  await db.runTransaction(async (tx) => {
    const [snap, counterSnap] = await Promise.all([
      tx.get(executionRef),
      tx.get(usageCounterRef(params.scope)),
    ]);
    if (!snap.exists || readString(snap.get("status")) !== "RUNNING") return;
    const held = readReservedTotal(
      counterSnap.exists ? counterSnap.get("usageCounters") : undefined,
      params.reservation.period,
      params.reservation.metric,
    );
    const reportedTokens = totalTokensFor(params.usage);
    if (params.usage !== undefined) assertQuantityWithinEventLimit(reportedTokens);
    const outcome = reservationOutcome({
      status: params.status,
      reservedTokens: params.reservation.reservedTokens,
      heldInPeriod: held,
      actualTokens: params.status === "succeeded"
        ? billableTokensFor(reportedTokens, params.reservation.reservedTokens)
        : reportedTokens,
    });
    let usageEventId: string | null = null;
    if (outcome.committedTokens > 0) {
      const metric = findMetric(params.reservation.metric);
      if (metric === undefined) throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "unknown_metric" });
      const recorded = await recordUsageInTx(tx, {
        scope: params.scope,
        metric: metric.key,
        quantity: outcome.committedTokens,
        idempotencyKey: `server-inference:${params.reservation.executionId}`,
        period: params.reservation.period,
        occurredAt: now,
        metadata: {
          executionId: params.reservation.executionId,
          mode: "cloud",
          provider: "vertex",
        },
        ...(metric.capPerPeriod === undefined ? {} : { enforceCap: metric }),
      });
      usageEventId = recorded.eventId;
    }
    if (outcome.releaseTokens > 0) {
      adjustReservationInTx(tx, {
        scope: params.scope,
        period: params.reservation.period,
        metric: params.reservation.metric,
        delta: -outcome.releaseTokens,
        now,
      });
    }
    tx.update(executionRef, {
      status: params.status,
      completedAt: now,
      completedAtMs: params.nowMs,
      tokenUsage: params.usage ?? null,
      totalTokens: params.usage === undefined ? null : reportedTokens,
      billedTokens: outcome.committedTokens,
      reservedTokens: 0,
      releasedReservedTokens: outcome.releaseTokens,
      usageEventId,
      updatedAt: now,
    });
  });
}

/** Wraps a real provider; disabled providers keep their honest failure path. */
export function createGovernedModelProvider(
  provider: ModelProvider,
  scope: ServerInferenceScope,
): ModelProvider {
  return {
    id: provider.id,
    configured: provider.configured,
    generate: async (params: GenerateParams): Promise<GenerateResult> => {
      if (!provider.configured) return provider.generate(params);
      const modelId = params.modelId ?? process.env["AURELITH_MODEL_ID"]?.trim() ?? "gemini-3.8-flash";
      const reservation = await reserve({
        scope,
        modelId,
        maxOutputTokens: params.maxOutputTokens,
        nowMs: Date.now(),
      });
      try {
        const result = await provider.generate({ ...params, modelId });
        await settle({
          reservation,
          scope,
          status: "succeeded",
          usage: result.usage,
          nowMs: Date.now(),
        });
        return result;
      } catch (error) {
        await settle({
          reservation,
          scope,
          status: "failed",
          usage: undefined,
          nowMs: Date.now(),
        }).catch(() => undefined);
        throw error;
      }
    },
  };
}
