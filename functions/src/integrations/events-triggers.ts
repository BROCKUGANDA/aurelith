/**
 * Firestore triggers that emit the documented external webhook events.
 * Each trigger is a thin transition check; the envelope/fan-out lives in events.ts.
 */
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { FUNCTIONS_REGION } from "../config";
import { readString } from "../lib/values";
import { enqueueWebhookEvent } from "./events";

/** Subscriptions carry their org; a doc id is never accepted as tenancy (B6). */
export function subscriptionChangeOrgId(after: Record<string, unknown> | undefined): string | undefined {
  return after === undefined ? undefined : readString(after["orgId"]);
}

const TRIGGER_OPTIONS = {
  region: FUNCTIONS_REGION,
  memory: "256MiB" as const,
  retry: false,
};

export const onWebhookDocumentIndexed = onDocumentUpdated(
  { ...TRIGGER_OPTIONS, document: "documents/{documentId}" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (after === undefined || readString(after["status"]) !== "indexed") return;
    if (before !== undefined && readString(before["status"]) === "indexed") return;
    const orgId = readString(after["orgId"]);
    if (orgId === undefined) return;
    await enqueueWebhookEvent({
      orgId,
      event: "document.indexed",
      sourceId: `document:${event.params.documentId}`,
      data: {
        documentId: event.params.documentId,
        title: readString(after["title"]) ?? readString(after["name"]) ?? null,
      },
      nowMs: Date.now(),
    });
  },
);

export const onWebhookWorkflowRunFinished = onDocumentUpdated(
  { ...TRIGGER_OPTIONS, document: "workflow_runs/{runId}" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (after === undefined) return;
    const status = readString(after["status"]);
    if (status === readString(before?.["status"])) return;
    if (status !== "completed" && status !== "failed" && status !== "timed_out" && status !== "rejected") return;
    const orgId = readString(after["orgId"]);
    if (orgId === undefined) return;
    await enqueueWebhookEvent({
      orgId,
      event: status === "completed" ? "workflow.run.completed" : "workflow.run.failed",
      sourceId: `workflow_run:${event.params.runId}:${status}`,
      data: {
        runId: event.params.runId,
        workflowId: readString(after["workflowId"]) ?? null,
        phase: readString(after["phase"]) ?? null,
        errorCode: readString(after["errorCode"]) ?? null,
      },
      nowMs: Date.now(),
    });
  },
);

export const onWebhookAgentRunFailed = onDocumentUpdated(
  { ...TRIGGER_OPTIONS, document: "agent_runs/{runId}" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (after === undefined || readString(after["status"]) !== "failed") return;
    if (before !== undefined && readString(before["status"]) === "failed") return;
    const orgId = readString(after["orgId"]);
    if (orgId === undefined) return;
    await enqueueWebhookEvent({
      orgId,
      event: "agent.run.failed",
      sourceId: `agent_run:${event.params.runId}`,
      data: {
        runId: event.params.runId,
        agentId: readString(after["agentId"]) ?? null,
        errorCode: readString(after["errorCode"]) ?? null,
      },
      nowMs: Date.now(),
    });
  },
);

export const onWebhookPaymentSettled = onDocumentCreated(
  { ...TRIGGER_OPTIONS, document: "payment_transactions/{transactionId}" },
  async (event) => {
    const data = event.data?.data();
    if (data === undefined || readString(data["status"]) !== "SETTLED") return;
    const orgId = readString(data["orgId"]);
    if (orgId === undefined) return;
    await enqueueWebhookEvent({
      orgId,
      event: "payment.settled",
      sourceId: `payment_transaction:${event.params.transactionId}`,
      data: {
        transactionId: event.params.transactionId,
        intentId: readString(data["intentId"]) ?? null,
        planId: readString(data["planId"]) ?? null,
        amountMinor: typeof data["amountMinor"] === "number" ? data["amountMinor"] : null,
        currency: readString(data["currency"]) ?? null,
        chain: readString(data["chain"]) ?? null,
      },
      nowMs: Date.now(),
    });
  },
);

export const onWebhookSubscriptionChanged = onDocumentUpdated(
  { ...TRIGGER_OPTIONS, document: "subscriptions/{subscriptionId}" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (after === undefined) return;
    const status = readString(after["status"]);
    if (status === undefined || status === readString(before?.["status"])) return;
    // Tenancy must be the subscription's own org; a doc id is never an org id.
    const orgId = subscriptionChangeOrgId(after);
    if (orgId === undefined) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "webhook_subscription_org_missing",
          subscriptionId: event.params.subscriptionId,
        }),
      );
      return;
    }
    await enqueueWebhookEvent({
      orgId,
      event: "subscription.changed",
      sourceId: `subscription:${event.params.subscriptionId}:${status}`,
      data: { subscriptionId: event.params.subscriptionId, status },
      nowMs: Date.now(),
    });
  },
);
