/**
 * Webhook delivery worker (every minute).
 *
 * Claims are leases: a transaction sets `leaseUntilMs = now + 60 s` and bumps
 * `attempt`, so two overlapping invocations cannot double-send. One attempt is
 * made per claim; failures follow 0/1/5/25-minute retries and give up after 4
 * with an audit + admin notification.
 */
import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { appendAuditEvent } from "../lib/audit";
import { FUNCTIONS_REGION } from "../config";
import { readMillis, readNumber, readString } from "../lib/values";
import { notifyOrgAdmins } from "../notifications/create";
import { postSignedWebhook } from "./adapters";
import { nextAttemptDelayMinutes, type WebhookEnvelope } from "./events";
import { createSecretStore } from "./secrets";
import { requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { breakerDecision, breakerFromDoc, recordFailure } from "./circuit";
import { AurelithError } from "../lib/errors";

export const DELIVERY_LEASE_MS = 60_000;
export const DELIVERY_BATCH_LIMIT = 50;

interface DeliveryRecord {
  readonly deliveryId: string;
  readonly integrationId: string;
  readonly orgId: string;
  readonly event: string;
  readonly status: string;
  readonly attempt: number;
  readonly dueAtMs: number;
  readonly leaseUntilMs: number;
  readonly envelope: WebhookEnvelope;
}

export function readDelivery(deliveryId: string, data: Record<string, unknown>): DeliveryRecord {
  const envelope = data["envelope"];
  return {
    deliveryId,
    integrationId: readString(data["integrationId"]) ?? "",
    orgId: readString(data["orgId"]) ?? "",
    event: readString(data["event"]) ?? "",
    status: readString(data["status"]) ?? "pending",
    attempt: readNumber(data["attempt"]) ?? 0,
    dueAtMs: readMillis(data["dueAtMs"]) ?? 0,
    leaseUntilMs: readMillis(data["leaseUntilMs"]) ?? 0,
    envelope: (typeof envelope === "object" && envelope !== null ? envelope : {}) as WebhookEnvelope,
  };
}

/** Pure claim predicate: due, non-terminal, no live lease. */
export function canClaimDelivery(record: DeliveryRecord, nowMs: number): boolean {
  if (record.status !== "pending" && record.status !== "retrying") return false;
  if (record.dueAtMs > nowMs) return false;
  return record.leaseUntilMs <= nowMs;
}

export interface DeliveryRunSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly dropped: number;
  readonly failed: number;
}

export async function runWebhookDeliveries(params: {
  nowMs: number;
  fetchImpl?: typeof fetch;
  limit?: number;
}): Promise<DeliveryRunSummary> {
  const db = getDb();
  const snap = await db
    .collection(Collections.integrationDeliveries)
    .where("status", "in", ["pending", "retrying"])
    .where("dueAtMs", "<=", params.nowMs)
    .limit(params.limit ?? DELIVERY_BATCH_LIMIT)
    .get();

  let claimed = 0;
  let sent = 0;
  let retried = 0;
  let dropped = 0;
  const failed = 0;
  const entitlementCache = new Map<string, boolean>();

  for (const doc of snap.docs) {
    const claim = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists) return null;
      const record = readDelivery(doc.id, fresh.data() ?? {});
      if (!canClaimDelivery(record, params.nowMs)) return null;
      const attempt = record.attempt + 1;
      tx.update(doc.ref, {
        attempt,
        leaseUntilMs: params.nowMs + DELIVERY_LEASE_MS,
        lastAttemptAtMs: params.nowMs,
        updatedAt: new Date(params.nowMs),
      });
      return { ...record, attempt };
    });
    if (claim === null) continue;
    claimed += 1;

    const integrationSnap = await db.collection(Collections.integrations).doc(claim.integrationId).get();
    const integration = integrationSnap.data();
    const connected =
      integrationSnap.exists &&
      readString(integration?.["status"]) === "connected" &&
      readString(integration?.["provider"]) === "webhook_out";
    if (!connected) {
      await doc.ref.update({
        status: "dropped",
        leaseUntilMs: null,
        lastErrorCode: "integration_not_connected",
        updatedAt: new Date(params.nowMs),
      });
      dropped += 1;
      await appendAuditEvent({
        orgId: claim.orgId,
        actor: { uid: "system:webhook-deliveries", type: "system" },
        action: "integration.delivery.dropped",
        targetPath: `${Collections.integrationDeliveries}/${doc.id}`,
        targetId: doc.id,
        after: { integrationId: claim.integrationId, event: claim.event, reason: "integration_not_connected" },
        correlationId: `delivery:${doc.id}`,
      });
      continue;
    }
    let entitled = entitlementCache.get(claim.orgId);
    if (entitled === undefined) {
      try {
        await requireOrgEntitlement(createFirestoreAuthzSource(), claim.orgId, "integrations.connect", params.nowMs);
        entitled = true;
      } catch (error) {
        if (!(error instanceof AurelithError) || error.code !== "ENTITLEMENT_DENIED") throw error;
        entitled = false;
      }
      entitlementCache.set(claim.orgId, entitled);
    }
    if (!entitled) {
      await doc.ref.update({
        status: "dropped",
        leaseUntilMs: null,
        lastErrorCode: "ENTITLEMENT_DENIED",
        updatedAt: new Date(params.nowMs),
      });
      dropped += 1;
      continue;
    }

    const integrationRef = db.collection(Collections.integrations).doc(claim.integrationId);
    const breaker = breakerFromDoc(integration ?? {});
    const decision = breakerDecision(breaker, params.nowMs);
    if (decision === "open") {
      await doc.ref.update({
        status: "retrying",
        leaseUntilMs: null,
        dueAtMs: breaker.openUntilMs ?? params.nowMs,
        lastErrorCode: "integration_circuit_open",
        updatedAt: new Date(params.nowMs),
      });
      retried += 1;
      continue;
    }

    const config = integration?.["config"];
    const url =
      typeof config === "object" && config !== null ? readString((config as Record<string, unknown>)["url"]) : undefined;
    const allowedHosts = Array.isArray(integration?.["allowedHosts"])
      ? (integration["allowedHosts"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
      : [];
    const secretRef = readString(integration?.["secretRef"]);
    const store = createSecretStore();
    let secret: string | null = null;
    let errorCode: string | undefined;
    if (url === undefined) errorCode = "integration_url_missing";
    else if (!store.available || secretRef === undefined) errorCode = "secret_store_unavailable";
    else secret = await store.get(secretRef).catch(() => null);

    const body = JSON.stringify(claim.envelope);
    const attemptResult =
      errorCode === undefined && secret !== null && url !== undefined
        ? await postSignedWebhook({
            url,
            allowlist: allowedHosts,
            secret,
            body,
            nowMs: params.nowMs,
            ...(params.fetchImpl === undefined ? {} : { fetchImpl: params.fetchImpl }),
          })
        : { ok: false, status: null, errorCode: errorCode ?? "secret_store_unavailable" };

    if (attemptResult.ok) {
      await doc.ref.update({
        status: "sent",
        leaseUntilMs: null,
        lastStatusCode: attemptResult.status,
        lastErrorCode: null,
        sentAt: new Date(params.nowMs),
        updatedAt: new Date(params.nowMs),
      });
      await integrationRef.update({
        consecutiveFailures: 0,
        circuitOpenUntilMs: null,
        lastCheckAtMs: params.nowMs,
        updatedAt: new Date(params.nowMs),
      });
      sent += 1;
      continue;
    }

    const failure = recordFailure(breaker, params.nowMs);
    await integrationRef.update({
      consecutiveFailures: failure.failures,
      circuitOpenUntilMs: failure.openUntilMs,
      lastCheckAtMs: params.nowMs,
      lastErrorCode: attemptResult.errorCode ?? "delivery_failed",
      updatedAt: new Date(params.nowMs),
    });

    const nextDelay = nextAttemptDelayMinutes(claim.attempt);
    if (nextDelay === null) {
      await doc.ref.update({
        status: "dropped",
        leaseUntilMs: null,
        lastErrorCode: attemptResult.errorCode ?? "delivery_failed",
        lastStatusCode: attemptResult.status,
        updatedAt: new Date(params.nowMs),
      });
      dropped += 1;
      await appendAuditEvent({
        orgId: claim.orgId,
        actor: { uid: "system:webhook-deliveries", type: "system" },
        action: "integration.delivery.dropped",
        targetPath: `${Collections.integrationDeliveries}/${doc.id}`,
        targetId: doc.id,
        after: {
          integrationId: claim.integrationId,
          event: claim.event,
          attempts: claim.attempt,
          lastErrorCode: attemptResult.errorCode ?? null,
        },
        correlationId: `delivery:${doc.id}`,
      });
      await notifyOrgAdmins({
        orgId: claim.orgId,
        kind: "integration_webhook_dropped",
        data: {
          integrationId: claim.integrationId,
          event: claim.event,
          attempts: claim.attempt,
          atMs: params.nowMs,
        },
        idempotencyKey: `webhook_dropped:${doc.id}`,
        nowMs: params.nowMs,
        correlationId: `delivery:${doc.id}`,
      }).catch(() => undefined);
      continue;
    }

    await doc.ref.update({
      status: "retrying",
      leaseUntilMs: null,
      dueAtMs: params.nowMs + nextDelay * 60_000,
      lastErrorCode: attemptResult.errorCode ?? "delivery_failed",
      lastStatusCode: attemptResult.status,
      updatedAt: new Date(params.nowMs),
    });
    retried += 1;
  }

  return { claimed, sent, retried, dropped, failed };
}

export const processWebhookDeliveries = onSchedule(
  {
    schedule: "every 1 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 300,
    memory: "256MiB",
    retryCount: 0,
  },
  async () => {
    const summary = await runWebhookDeliveries({ nowMs: Date.now() });
    console.log(JSON.stringify({ severity: "INFO", message: "process_webhook_deliveries", ...summary }));
  },
);
