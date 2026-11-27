/**
 * `usage.summary` — reads committed period counters for an organization.
 *
 * A pure read: no writes, no side effects, safe to retry (though it declares no
 * retry because it is a single document read).
 */

import { z } from "zod";
import { AurelithError } from "../../lib/errors";
import { documentIdSchema } from "../../lib/validation";
import { computeUsageSummary } from "../../lib/usage-summary";
import type { ToolDefinition, ToolExecutor } from "../tool-registry";

const inputSchema = z
  .object({
    orgId: documentIdSchema(),
    period: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "must be YYYY-MM")
      .optional(),
  })
  .strict();

const outputSchema = z
  .object({
    scope: z.enum(["org", "user"]),
    period: z.string(),
    metrics: z.record(z.string(), z.number()),
    total: z.number(),
  })
  .strict();

export const usageSummaryTool: ToolDefinition = {
  toolId: "usage.summary",
  name: "Usage summary",
  description:
    "Reads the organization's committed usage counters for a billing period. Excludes outstanding reservations.",
  inputSchema,
  outputSchema,
  // Any active member (any system or custom role) may read their org's usage.
  requiredPermissions: {
    roles: ["org.owner", "org.admin", "org.member", "org.billing", "project.editor", "project.viewer"],
  },
  executionEnvironment: "server",
  timeoutMs: 5_000,
  retryPolicy: { maxAttempts: 1, backoffMs: 0 },
  idempotencyPolicy: "none",
  requiresApproval: false,
  auditPolicy: { auditInput: true, auditOutput: false },
};

export const executeUsageSummary: ToolExecutor = {
  async execute(rawInput, context) {
    // Re-parse: the executor is a boundary too, and this costs microseconds.
    const input = inputSchema.parse(rawInput);
    if (input.orgId !== context.orgId) {
      throw new AurelithError("AGENT_PERMISSION_DENIED", undefined, {
        reason: "org_scope_mismatch",
      });
    }
    const summary = await computeUsageSummary({
      orgId: input.orgId,
      uid: context.caller.uid,
      ...(input.period === undefined ? {} : { period: input.period }),
      nowMs: context.nowMs,
    });
    return {
      scope: summary.scope,
      period: summary.period,
      metrics: summary.metrics,
      total: summary.total,
    };
  },
};

export const usageSummarySchemas = { inputSchema, outputSchema };
