import type { AurelithError } from "@/lib/domain/errors";
import {
  inferenceExecutionSchema,
  type ExecutionMode,
  type InferenceExecution,
} from "@/lib/domain/schemas";
import { newId } from "@/lib/utils/id";
import { nowIso } from "@/lib/utils/date";
import type { InferenceOutput } from "./types";

export interface ExecutionDraft {
  readonly organizationId: string;
  readonly conversationId: string | null;
  readonly agentId: string | null;
  readonly model: string;
  readonly requestedMode: ExecutionMode;
  readonly startedAt: string;
  readonly output: InferenceOutput | null;
  readonly error: AurelithError | null;
}

/**
 * Records what actually happened. A failed run stores the taxonomy code and no
 * output; a succeeded run stores measured latency and the provider's token counts.
 */
export function buildInferenceExecution(draft: ExecutionDraft): InferenceExecution {
  const completedAt = nowIso();

  return inferenceExecutionSchema.parse({
    id: newId(),
    organizationId: draft.organizationId,
    conversationId: draft.conversationId,
    agentId: draft.agentId,
    workflowRunId: null,
    model: draft.model,
    requestedMode: draft.requestedMode,
    resolvedSource: draft.output === null ? null : draft.output.resolvedSource,
    status:
      draft.output !== null ? "succeeded" : draft.error?.context.aborted === true ? "cancelled" : "failed",
    errorCode: draft.error === null ? null : draft.error.code,
    tokenUsage: draft.output === null ? null : draft.output.tokenUsage,
    latencyMs: draft.output === null ? null : draft.output.latencyMs,
    costMicros: null,
    startedAt: draft.startedAt,
    completedAt,
  });
}
