/**
 * Outbound webhook event catalog + envelope.
 *
 * Minimal, id-and-title-only payloads. The envelope is versioned so receivers can
 * evolve; `id` is deterministic per source event so a redelivered trigger cannot
 * create a second logical event (delivery docs are idempotent by id).
 */
import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { readString } from "../lib/values";
import { requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { breakerDecision, breakerFromDoc } from "./circuit";
import { AurelithError } from "../lib/errors";

export const WEBHOOK_EVENTS = [
  "document.indexed",
  "workflow.run.completed",
  "workflow.run.failed",
  "agent.run.failed",
  "payment.settled",
  "subscription.changed",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const WEBHOOK_EVENT_VERSION = "1" as const;

export interface WebhookEnvelope {
  readonly event: WebhookEvent;
  readonly version: typeof WEBHOOK_EVENT_VERSION;
  readonly id: string;
  readonly occurredAt: string;
  readonly orgId: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export function buildWebhookEnvelope(params: {
  event: WebhookEvent;
  orgId: string;
  sourceId: string;
  data: Readonly<Record<string, unknown>>;
  nowMs: number;
}): WebhookEnvelope {
  return {
    event: params.event,
    version: WEBHOOK_EVENT_VERSION,
    // No timestamp: a redelivered trigger must map to the same logical event.
    id: `evt_${sha256Hex(`${params.event}\n${params.orgId}\n${params.sourceId}\nv${WEBHOOK_EVENT_VERSION}`).slice(0, 24)}`,
    occurredAt: new Date(params.nowMs).toISOString(),
    orgId: params.orgId,
    data: params.data,
  };
}

export interface WebhookIntegrationRef {
  readonly integrationId: string;
  readonly orgId: string;
  readonly provider: string;
  readonly status: string;
  readonly events: readonly string[];
}

/** Pure fan-out: only connected webhook_out integrations subscribed to the event. */
export function selectWebhookIntegrations(
  integrations: readonly WebhookIntegrationRef[],
  event: WebhookEvent,
): WebhookIntegrationRef[] {
  return integrations.filter(
    (integration) =>
      integration.provider === "webhook_out" &&
      integration.status === "connected" &&
      integration.events.includes(event),
  );
}

export function deliveryDocumentId(envelopeId: string, integrationId: string): string {
  return `dlv_${sha256Hex(`${envelopeId}\n${integrationId}`).slice(0, 28)}`;
}

/** Retry ladder: 0 (first attempt) → 1 → 5 → 25 minutes. */
export const WEBHOOK_RETRY_MINUTES = [0, 1, 5, 25] as const;
export const MAX_WEBHOOK_ATTEMPTS = 4;

/** Delay to the next attempt after `attempt` completed attempts; null = give up. */
export function nextAttemptDelayMinutes(attempt: number): number | null {
  if (attempt >= MAX_WEBHOOK_ATTEMPTS) return null;
  return WEBHOOK_RETRY_MINUTES[attempt] ?? null;
}

export async function enqueueWebhookEvent(params: {
  readonly orgId: string;
  readonly event: WebhookEvent;
  readonly sourceId: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly nowMs: number;
}): Promise<{ readonly envelope: WebhookEnvelope; readonly enqueued: number }> {
  const db = getDb();
  const envelope = buildWebhookEnvelope(params);
  try {
    await requireOrgEntitlement(createFirestoreAuthzSource(), params.orgId, "integrations.connect", params.nowMs);
  } catch (error) {
    if (error instanceof AurelithError && error.code === "ENTITLEMENT_DENIED") {
      return { envelope, enqueued: 0 };
    }
    throw error;
  }
  const snap = await db
    .collection(Collections.integrations)
    .where("orgId", "==", params.orgId)
    .where("provider", "==", "webhook_out")
    .where("status", "==", "connected")
    .where("events", "array-contains", params.event)
    .limit(50)
    .get();

  let enqueued = 0;
  for (const doc of snap.docs) {
    if (breakerDecision(breakerFromDoc(doc.data()), params.nowMs) === "open") continue;
    const ref = db.collection(Collections.integrationDeliveries).doc(deliveryDocumentId(envelope.id, doc.id));
    try {
      await ref.create({
        deliveryId: ref.id,
        integrationId: doc.id,
        orgId: params.orgId,
        event: params.event,
        envelope,
        status: "pending",
        attempt: 0,
        dueAtMs: params.nowMs,
        leaseUntilMs: null,
        lastErrorCode: null,
        lastStatusCode: null,
        createdAt: new Date(params.nowMs),
        updatedAt: new Date(params.nowMs),
      });
      enqueued += 1;
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code !== 6 && code !== "already-exists") throw error;
    }
  }
  return { envelope, enqueued };
}

/** Reads an integration's `events[]` without trusting its shape. */
export function readIntegrationEvents(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && (WEBHOOK_EVENTS as readonly string[]).includes(entry));
}

export function readOrgId(data: Record<string, unknown> | undefined): string | undefined {
  return data === undefined ? undefined : readString(data["orgId"]);
}
