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
import { runFallbackLadder, type FallbackTriggeredEvent } from "./fallback";
import { LocalInferenceAdapter } from "./local-adapter";
import { SdkHybridAdapter, sdkHybridAdapter } from "./sdk-hybrid-adapter";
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
  SdkInferenceMode,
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
  /** Discard tokens emitted by a failed attempt before the next attempt starts. */
  readonly onAttemptReset?: () => void;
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
  // Meter the target that actually runs, not every target the ladder *could*
  // use. `hybrid` maps to the cloud quota on the server; charging a local-only
  // run that way would refuse it when cloud budget is exhausted.
  if (decision.target === "local") return "local";
  return ladder.includes("local") ? "hybrid" : "cloud";
}

/**
 * Map a router-approved target/ladder pair to an official Firebase AI Logic
 * hybrid mode. The SDK may only choose between targets already in the ladder;
 * a fallback attempt is pinned to its own target so it cannot re-run a target
 * that has already failed.
 */
export function sdkModeForAttempt(
  target: RouteTarget,
  ladder: readonly RouteTarget[],
): SdkInferenceMode {
  const isPrimary = ladder[0] === target;
  const hasAlternate = ladder.includes(target === "local" ? "cloud" : "local");
  if (target === "local") {
    return isPrimary && hasAlternate ? "prefer_on_device" : "only_on_device";
  }
  return isPrimary && hasAlternate ? "prefer_in_cloud" : "only_in_cloud";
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

  /** Present only when the SDK-native path is the default cloud adapter. */
  private readonly sdkHybrid: SdkHybridAdapter | null;
  private readonly recorder: ExecutionRecorder;
  private readonly capabilities: CapabilityRegistry;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  private readonly maxAttemptsPerTarget: number | undefined;
  private localFailures = 0;
  private cloudFailures = 0;

  constructor(options: HybridClientOptions = {}) {
    this.local = options.local ?? new LocalInferenceAdapter(options.capabilities);
    this.sdkHybrid = options.cloud === undefined ? sdkHybridAdapter : null;
    this.cloud = options.cloud ?? this.sdkHybrid ?? new SdkHybridAdapter();
    this.recorder = options.recorder ?? executionRecorder;
    this.capabilities = options.capabilities ?? capabilityRegistry;
    this.sleep = options.sleep;
    this.maxAttemptsPerTarget = options.maxAttemptsPerTarget;
  }

  /**
   * Prepares the on-device Gemini Nano model. MUST be invoked from a user
   * gesture (e.g. the send button) before the first prompt. Fire-and-forget is
   * safe: a failure leaves cloud inference available and can be retried.
   */
  initializeDeviceModel(onDownloadProgress?: (progress: number) => void): Promise<void> {
    if (this.sdkHybrid === null) return Promise.resolve();
    return this.sdkHybrid.initializeDeviceModel(onDownloadProgress);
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

      // A failed attempt may already have emitted tokens to the UI. Reset the
      // caller's stream before every retry/ladder advance so text from two
      // attempts can never be mixed into one message.
      const emitFallback = (event: FallbackTriggeredEvent) => {
        fallbacks.push(event);
        request.onAttemptReset?.();
        request.onFallback?.(event);
      };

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
          const adapterRequest: InferenceRequest =
            target === "cloud"
              ? { ...request, sdkMode: sdkModeForAttempt(target, ladder) }
              : request;
          const output =
            onToken === null || !adapter.supportsStreaming || adapter.generateStream === undefined
              ? await adapter.generate(adapterRequest).then((value) => {
                  if (onToken !== null) onToken(value.text);
                  return value;
                })
              : await adapter.generateStream(adapterRequest, onToken);

          if (target === "local") this.localFailures = 0;
          else this.cloudFailures = 0;

          return output;
        },
      });

      completed = true;

      // Circuit counters must see failures even when another target rescued the
      // run; otherwise a consistently broken target is retried forever.
      const failures = "failures" in result ? result.failures : [];
      for (const failure of failures) {
        if (failure.target === "local") this.localFailures += failure.attempts;
        else this.cloudFailures += failure.attempts;
      }

      if (!result.ok) {
        const last = failures[failures.length - 1];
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
