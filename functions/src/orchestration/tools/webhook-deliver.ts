/** Approval-gated, idempotent outbound webhook enqueue using the existing delivery worker. */
import { z } from "zod";
import { AurelithError } from "../../lib/errors";
import { documentIdSchema } from "../../lib/validation";
import { enqueueWebhookEvent, type WebhookEvent } from "../../integrations/events";
import type { ToolDefinition, ToolExecutor } from "../tool-registry";

const inputSchema = z.object({
  orgId: documentIdSchema(),
  event: z.enum([
    "document.indexed",
    "workflow.run.completed",
    "workflow.run.failed",
    "agent.run.failed",
    "payment.settled",
    "subscription.changed",
  ]),
  sourceId: z.string().trim().min(1).max(128),
  data: z.record(z.string(), z.unknown()).refine(
    (value) => JSON.stringify(value).length <= 16_000,
    "webhook data must be at most 16000 JSON characters",
  ),
}).strict();

const outputSchema = z.object({
  event: z.string(),
  envelopeId: z.string(),
  enqueued: z.number().int().nonnegative(),
  status: z.literal("queued"),
}).strict();

export const webhookDeliverTool: ToolDefinition = {
  toolId: "integration.webhook.deliver",
  name: "Deliver approved webhook",
  description: "Queues a signed webhook for connected integrations subscribed to the event. Delivery retries are handled by the existing worker.",
  inputSchema,
  outputSchema,
  requiredPermissions: {
    entitlements: ["integrations.connect"],
    roles: ["org.owner", "org.admin"],
  },
  executionEnvironment: "server",
  timeoutMs: 10_000,
  retryPolicy: { maxAttempts: 2, backoffMs: 250 },
  idempotencyPolicy: "required",
  requiresApproval: true,
  auditPolicy: { auditInput: false, auditOutput: false },
};

export const executeWebhookDeliver: ToolExecutor = {
  async execute(rawInput, context) {
    context.signal.throwIfAborted();
    const input = inputSchema.parse(rawInput);
    if (input.orgId !== context.orgId) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, { reason: "org_scope_mismatch" });
    }
    const result = await enqueueWebhookEvent({
      orgId: input.orgId,
      event: input.event as WebhookEvent,
      sourceId: input.sourceId,
      data: input.data,
      nowMs: context.nowMs,
    });
    context.signal.throwIfAborted();
    return {
      event: input.event,
      envelopeId: result.envelope.id,
      enqueued: result.enqueued,
      status: "queued" as const,
    };
  },
};
