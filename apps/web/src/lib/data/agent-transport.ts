"use client";

import { z } from "zod";
import { callFunction } from "@/lib/firebase/functions";
import { AurelithError } from "@/lib/domain/errors";
import { runPhaseSchema, runStatusSchema } from "./schemas";

/**
 * Callable transport for agent runs. Requests mirror modules/agent-runs.ts
 * exactly; responses are parsed, never trusted by shape.
 */

export const planStepInputSchema = z.object({
  toolId: z.string().trim().min(1).max(64),
  input: z.unknown(),
});

export interface StartAgentRunInput {
  readonly orgId: string;
  readonly agentId: string;
  readonly projectId?: string;
  readonly input: { readonly objective: string; readonly params?: Record<string, unknown> };
  readonly plan: readonly { readonly toolId: string; readonly input: unknown }[];
  readonly limits?: {
    readonly maxSteps?: number;
    readonly maxWallClockMs?: number;
    readonly maxToolCalls?: number;
  };
}

export const startRunResponseSchema = z.object({
  runId: z.string().min(1),
  status: runStatusSchema,
  phase: runPhaseSchema,
  stepCount: z.number().int().nonnegative(),
  toolCallCount: z.number().int().nonnegative(),
  pendingApproval: z
    .object({ approvalId: z.string().min(1), stepIndex: z.number().int().nonnegative() })
    .optional(),
});
export type StartAgentRunResponse = z.infer<typeof startRunResponseSchema>;

export const approvalAckSchema = z.object({
  runId: z.string().optional(),
  approvalId: z.string().optional(),
  stepIndex: z.number().int().nonnegative().optional(),
  status: runStatusSchema.optional(),
  phase: runPhaseSchema.optional(),
  alreadyTerminal: z.boolean().optional(),
});
export type ApprovalAck = z.infer<typeof approvalAckSchema>;

export interface ApproveAgentRunInput {
  readonly runId: string;
  readonly approvalId: string;
  readonly decision: "approve" | "deny";
  readonly note?: string;
}

export interface CancelAgentRunInput {
  readonly runId: string;
  readonly reason?: string;
}

export interface AgentTransport {
  start(input: StartAgentRunInput): Promise<StartAgentRunResponse>;
  approve(input: ApproveAgentRunInput): Promise<ApprovalAck>;
  cancel(input: CancelAgentRunInput): Promise<ApprovalAck>;
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, operation: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: {
        reason: "callable_shape_mismatch",
        operation,
        fields: parsed.error.issues.map((issue) => issue.path.join(".")).slice(0, 6).join(","),
      },
    });
  }
  return parsed.data;
}

export const callableAgentTransport: AgentTransport = {
  async start(input) {
    const raw = await callFunction<StartAgentRunInput, unknown>("startAgentRun", input);
    return parseOrThrow(startRunResponseSchema, raw, "startAgentRun");
  },
  async approve(input) {
    const raw = await callFunction<ApproveAgentRunInput, unknown>("approveAgentRunStep", input);
    return parseOrThrow(approvalAckSchema, raw, "approveAgentRunStep");
  },
  async cancel(input) {
    const raw = await callFunction<CancelAgentRunInput, unknown>("cancelAgentRun", input);
    return parseOrThrow(approvalAckSchema, raw, "cancelAgentRun");
  },
};
