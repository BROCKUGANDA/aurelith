import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import type { ErrorCode } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";

/**
 * Client half of the server-authoritative metering contract.
 *
 * Field names mirror functions/src/modules/inference.ts exactly:
 *   begin   { executionId?, mode, modelId, orgId?, projectId?, conversationId?, estimatedTokens? }
 *   complete{ executionId, status, tokenUsage?: {input,output}, latencyMs, errorCode? }
 *
 * The backend reserves quota at begin and commits usage only on success, so the
 * client must never skip `complete` — that is why `finish` is called on every
 * terminal path, including cancellation.
 */

export type InferenceMode = "local" | "cloud" | "hybrid";
export type CompletionStatus = "succeeded" | "failed" | "cancelled";

export interface BeginExecutionRequest {
  readonly executionId?: string;
  readonly mode: InferenceMode;
  readonly modelId: string;
  readonly orgId?: string;
  readonly projectId?: string;
  readonly conversationId?: string;
  readonly estimatedTokens?: number;
}

export interface BeginExecutionResponse {
  readonly executionId: string;
  readonly allowed: boolean;
  readonly alreadyStarted?: boolean;
  readonly remaining?: number | null;
  readonly reservedTokens?: number;
}

export interface CompleteExecutionRequest {
  readonly executionId: string;
  readonly status: CompletionStatus;
  readonly tokenUsage?: { readonly input: number; readonly output: number };
  readonly latencyMs: number;
  readonly errorCode?: string;
}

export interface CompleteExecutionResponse {
  readonly executionId: string;
  readonly status: string;
  readonly tokensRecorded: number;
  readonly alreadyCompleted?: boolean;
}

export interface ExecutionTransport {
  begin(request: BeginExecutionRequest): Promise<BeginExecutionResponse>;
  complete(request: CompleteExecutionRequest): Promise<CompleteExecutionResponse>;
}

export const callableExecutionTransport: ExecutionTransport = {
  begin: (request) =>
    callFunction<BeginExecutionRequest, BeginExecutionResponse>(
      "beginInferenceExecution",
      request,
    ),
  complete: (request) =>
    callFunction<CompleteExecutionRequest, CompleteExecutionResponse>(
      "completeInferenceExecution",
      request,
    ),
};

export interface BeginOutcome {
  readonly executionId: string;
  readonly remaining: number | null;
}

export interface FinishOutcome {
  readonly tokensRecorded: number;
  readonly alreadyCompleted: boolean;
  /** Non-null when completion itself failed; already typed. */
  readonly error: AurelithError | null;
}

export class ExecutionRecorder {
  private readonly transport: ExecutionTransport;

  constructor(transport: ExecutionTransport = callableExecutionTransport) {
    this.transport = transport;
  }

  /** Throws a taxonomy error when the backend refuses the run. */
  async start(request: BeginExecutionRequest): Promise<BeginOutcome> {
    const response = await this.transport.begin(request);
    return {
      executionId: response.executionId,
      remaining: response.remaining ?? null,
    };
  }

  /**
   * Completion failures are returned, not thrown: the model output already
   * exists, and the caller decides whether to surface a metering warning.
   */
  async finish(
    executionId: string,
    input: Omit<CompleteExecutionRequest, "executionId">,
  ): Promise<FinishOutcome> {
    try {
      const response = await this.transport.complete({ executionId, ...input });
      return {
        tokensRecorded: response.tokensRecorded,
        alreadyCompleted: response.alreadyCompleted ?? false,
        error: null,
      };
    } catch (error) {
      return {
        tokensRecorded: 0,
        alreadyCompleted: false,
        error: toAurelithError(error, { context: { operation: "execution.complete" } }),
      };
    }
  }
}

/** Maps a taxonomy code to the wire field the completion callable expects. */
export function completionErrorCode(error: AurelithError | null): string | undefined {
  if (error === null) return undefined;
  const code: ErrorCode = error.code;
  return /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : undefined;
}

export const executionRecorder = new ExecutionRecorder();
