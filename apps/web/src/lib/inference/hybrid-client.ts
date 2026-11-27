import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import type { ExecutionMode } from "@/lib/domain/schemas";
import type { Result } from "@/lib/domain/schemas/common";
import type { CollectionEgressPolicy } from "@/lib/data/schemas";
import {
  capabilityRegistry,
  type CapabilityProfile,
  type CapabilityRegistry,
} from "./capabilities";
import {
  completionErrorCode,
  executionRecorder,
  type ExecutionRecorder,
  type InferenceMode,
} from "./execution-recording";
import { FirebaseCloudAdapter } from "./firebase-adapter";
import { runFallbackLadder, type FallbackTriggeredEvent } from "./fallback";
import { LocalInferenceAdapter } from "./local-adapter";
import {
  buildFallbackLadder,
  estimateTokens,
  routeInference,
  type RouteDecision,
  type RouteTarget,
  type RoutingPolicy,
} from "./router";
import type {
  Availability,
  InferenceAdapter,
  InferenceOutput,
  InferenceRequest,
  TokenHandler,
} from "./types";

export interface AvailabilitySnapshot {
  readonly local: Availability;
  readonly cloud: Availability;
  readonly capability: CapabilityProfile;
}

export interface ClientEntitlements {
  readonly local: boolean;
  readonly cloud: boolean;
}

export interface HybridClientOptions {
  readonly local?: InferenceAdapter;
  readonly cloud?: InferenceAdapter;
  readonly recorder?: ExecutionRecorder;
  readonly capabilities?: CapabilityRegistry;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxAttemptsPerTarget?: number;
}

export interface InferenceRequestV2 extends InferenceRequest {
  /** Router policy. Omit to derive it from `mode`. */
  readonly policy?: RoutingPolicy;
  readonly entitlement?: ClientEntitlements;
  /**
   * Egress policy of the content the prompt is grounded in. `local-only` is a
   * hard constraint, not a preference: routing is pinned to the on-device model
   * and cloud is never attempted, even when `policy`/`mode` ask for it. When the
   * local model cannot run, the run refuses instead of falling back to cloud.
   */
  readonly egress?: CollectionEgressPolicy;
  /** Begin server-side metering. Requires an authenticated session and org id. */
  readonly recording?: { readonly orgId: string; readonly projectId?: string };
  readonly onFallback?: (event: FallbackTriggeredEvent) => void;
}

export interface InferenceOutcome {
  readonly output: InferenceOutput;
  readonly decision: RouteDecision;
  readonly ladder: readonly RouteTarget[];
  readonly attempts: number;
  readonly fallbacks: readonly FallbackTriggeredEvent[];
  readonly executionId: string | null;
  readonly meteringWarning: AurelithError | null;
}

const DEFAULT_ENTITLEMENT: ClientEntitlements = { local: true, cloud: true };

function policyForMode(mode: ExecutionMode): RoutingPolicy {
  if (mode === "local") return "local-only";
  if (mode === "cloud") return "cloud-only";
  return "auto";
}

/**
 * Refusal for a routing dead end. Pinned-egress refusals say so in the reason,
 * because "cloud was never an option" is not the same recovery as "cloud failed".
 */
function refusalError(decision: RouteDecision, egressPinned: boolean): AurelithError {
  const rejection = decision.rejections[0];
  const detail = decision.rejections.map((entry) => `${entry.target}: ${entry.reason}`).join(" | ");
  return new AurelithError(rejection?.code ?? "MODEL_UNAVAILABLE", {
    context: {
      policy: decision.policy,
      route: decision.reason,
      reason: egressPinned ? "collection_egress_local_only" : decision.reason,
      detail,
      ...(egressPinned ? { egress: "local-only" } : {}),
    },
  });
}

function inferenceModeFor(decision: RouteDecision, ladder: readonly RouteTarget[]): InferenceMode {
  if (decision.target === "local") return ladder.includes("cloud") ? "hybrid" : "local";
  return ladder.includes("local") ? "hybrid" : "cloud";
}

/**
 * The single inference entry point for UI code.
 *
 * Flow: route (pure) → ladder → begin metering → attempt with bounded retry →
 * fallback on retryable failure → complete metering. Every failure is a taxonomy
 * error carrying a recovery action.
 */
export class HybridInferenceClient {
  readonly local: InferenceAdapter;
  readonly cloud: InferenceAdapter;

  private readonly recorder: ExecutionRecorder;
  private readonly capabilities: CapabilityRegistry;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  private readonly maxAttemptsPerTarget: number | undefined;
  private localFailures = 0;
  private cloudFailures = 0;

  constructor(options: HybridClientOptions = {}) {
    this.local = options.local ?? new LocalInferenceAdapter(options.capabilities);
    this.cloud = options.cloud ?? new FirebaseCloudAdapter();
    this.recorder = options.recorder ?? executionRecorder;
    this.capabilities = options.capabilities ?? capabilityRegistry;
    this.sleep = options.sleep;
    this.maxAttemptsPerTarget = options.maxAttemptsPerTarget;
  }

  async availability(): Promise<AvailabilitySnapshot> {
    const [local, cloud, capability] = await Promise.all([
      this.local.checkAvailability(),
      this.cloud.checkAvailability(),
      this.capabilities.load(),
    ]);
    return { local, cloud, capability };
  }

  /** Exposed for the routing badge: a decision without executing anything. */
  async previewRoute(
    mode: ExecutionMode,
    prompt: string,
    entitlement: ClientEntitlements = DEFAULT_ENTITLEMENT,
  ): Promise<{ decision: RouteDecision; ladder: readonly RouteTarget[] }> {
    const capability = await this.capabilities.load();
    const inputs = {
      policy: policyForMode(mode),
      capability,
      entitlement,
      promptTokens: estimateTokens(prompt),
      failureHistory: {
        localConsecutive: this.localFailures,
        cloudConsecutive: this.cloudFailures,
      },
    };
    const decision = routeInference(inputs);
    return { decision, ladder: buildFallbackLadder(inputs, decision) };
  }

  async generate(request: InferenceRequestV2): Promise<Result<InferenceOutcome>> {
    return this.execute(request, null);
  }

  async generateStream(
    request: InferenceRequestV2,
    onToken: TokenHandler,
  ): Promise<Result<InferenceOutcome>> {
    return this.execute(request, onToken);
  }

  private async execute(
    request: InferenceRequestV2,
    onToken: TokenHandler | null,
  ): Promise<Result<InferenceOutcome>> {
    let executionId: string | null = null;
    let completed = false;
    const fallbacks: FallbackTriggeredEvent[] = [];
    const startedAt = performance.now();

    const emitFallback = (event: FallbackTriggeredEvent) => {
      fallbacks.push(event);
      request.onFallback?.(event);
    };

    try {
      const capability = await this.capabilities.load();
      const entitlement = request.entitlement ?? DEFAULT_ENTITLEMENT;
      // A local-only chunk is a hard constraint: it overrides mode and policy so
      // the cloud target can never enter the decision or the fallback ladder.
      const egressPinned = request.egress === "local-only";
      const inputs = {
        policy: egressPinned ? "local-only" : (request.policy ?? policyForMode(request.mode)),
        capability,
        entitlement,
        promptTokens: request.estimatedTokens ?? estimateTokens(request.prompt),
        failureHistory: {
          localConsecutive: this.localFailures,
          cloudConsecutive: this.cloudFailures,
        },
      };

      const decision = routeInference(inputs);
      const ladder = buildFallbackLadder(inputs, decision);

      if (!decision.routable || ladder.length === 0) {
        return { ok: false, error: refusalError(decision, egressPinned) };
      }

      if (request.recording !== undefined) {
        // Server-authoritative gate: a refusal stops the run before any token.
        const begun = await this.recorder.start({
          mode: inferenceModeFor(decision, ladder),
          modelId: request.model,
          orgId: request.recording.orgId,
          ...(request.recording.projectId === undefined
            ? {}
            : { projectId: request.recording.projectId }),
          ...(request.conversationId === undefined
            ? {}
            : { conversationId: request.conversationId }),
          estimatedTokens: inputs.promptTokens,
        });
        executionId = begun.executionId;
      }

      const result = await runFallbackLadder<InferenceOutput>({
        ladder,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        ...(this.sleep === undefined ? {} : { sleep: this.sleep }),
        ...(this.maxAttemptsPerTarget === undefined
          ? {}
          : { maxAttemptsPerTarget: this.maxAttemptsPerTarget }),
        onFallback: emitFallback,
        attempt: async (target) => {
          const adapter = target === "local" ? this.local : this.cloud;
          const output =
            onToken === null || !adapter.supportsStreaming || adapter.generateStream === undefined
              ? await adapter.generate(request).then((value) => {
                  if (onToken !== null) onToken(value.text);
                  return value;
                })
              : await adapter.generateStream(request, onToken);

          if (target === "local") this.localFailures = 0;
          else this.cloudFailures = 0;

          return output;
        },
      });

      completed = true;

      if (!result.ok) {
        const last = result.failures[result.failures.length - 1];
        for (const failure of result.failures) {
          if (failure.target === "local") this.localFailures += failure.attempts;
          else this.cloudFailures += failure.attempts;
        }
        if (executionId !== null) {
          await this.complete(
            executionId,
            "failed",
            last?.error ?? null,
            Math.round(performance.now() - startedAt),
          );
        }

        return {
          ok: false,
          error:
            last?.error ??
            new AurelithError("MODEL_UNAVAILABLE", {
              context: { reason: "ladder_exhausted_without_failure" },
            }),
        };
      }

      const meteringWarning =
        executionId === null
          ? null
          : (
              await this.complete(
                executionId,
                "succeeded",
                null,
                Math.round(performance.now() - startedAt),
                result.value.tokenUsage,
              )
            ).error;

      return {
        ok: true,
        value: {
          output: result.value,
          decision,
          ladder,
          attempts: result.attempts,
          fallbacks,
          executionId,
          meteringWarning,
        },
      };
    } catch (error) {
      const normalized = toAurelithError(error, {
        context: { model: request.model, policy: request.policy ?? request.mode },
      });
      if (executionId !== null && !completed) {
        const status = normalized.context.aborted === true ? "cancelled" : "failed";
        await this.complete(
          executionId,
          status,
          normalized,
          Math.round(performance.now() - startedAt),
        );
      }

      return { ok: false, error: normalized };
    }
  }

  private async complete(
    executionId: string,
    status: "succeeded" | "failed" | "cancelled",
    error: AurelithError | null,
    latencyMs: number,
    tokenUsage?: InferenceOutput["tokenUsage"],
  ): Promise<{ error: AurelithError | null }> {
    const usage =
      tokenUsage === null || tokenUsage === undefined
        ? undefined
        : { input: tokenUsage.promptTokens, output: tokenUsage.completionTokens };
    const errorCode = completionErrorCode(error);

    const outcome = await this.recorder.finish(executionId, {
      status,
      latencyMs,
      ...(usage === undefined ? {} : { tokenUsage: usage }),
      ...(errorCode === undefined ? {} : { errorCode }),
    });

    return { error: outcome.error };
  }
}

export const hybridInferenceClient = new HybridInferenceClient();
