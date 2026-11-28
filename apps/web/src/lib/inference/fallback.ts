import type { ErrorCode } from "@/lib/domain/errors";
import { AurelithError } from "@/lib/domain/errors";
import type { RouteTarget } from "./router";

/**
 * Fallback ladder with bounded retries.
 *
 * Retry policy is deliberately narrow: transport/provider failures retry,
 * credential and entitlement failures never do. A quota exhaustion is not a
 * transient error — retrying it burns nothing but also gains nothing.
 */
export const NON_RETRYABLE_PREFIXES = ["AUTH_", "ENTITLEMENT_", "SUBSCRIPTION_", "PAYMENT_"] as const;

const ADDITIONAL_NON_RETRYABLE: readonly ErrorCode[] = [
  "INFERENCE_QUOTA_EXCEEDED",
  "MFA_REQUIRED",
  "APP_CHECK_FAILED",
  "DOCUMENT_INVALID",
  "DOCUMENT_TOO_LARGE",
  "WORKFLOW_INVALID",
  "SYNC_CONFLICT",
  "PAYMENT_NETWORK_MISMATCH",
  "PAYMENT_VERIFICATION_FAILED",
  "PAYMENT_REJECTED",
  "LOCAL_MODEL_NOT_READY",
];

export function isRetryableCode(code: ErrorCode): boolean {
  if (ADDITIONAL_NON_RETRYABLE.includes(code)) return false;
  return !NON_RETRYABLE_PREFIXES.some((prefix) => code.startsWith(prefix));
}

export interface FallbackTriggeredEvent {
  readonly type: "FallbackTriggered";
  readonly from: RouteTarget | null;
  readonly to: RouteTarget;
  readonly code: ErrorCode | null;
  readonly attempt: number;
  readonly reason: string;
}

export interface LadderAttemptFailure {
  readonly target: RouteTarget;
  readonly error: AurelithError;
  readonly attempts: number;
}

export type LadderResult<T> =
  | { readonly ok: true; readonly value: T; readonly target: RouteTarget; readonly attempts: number }
  | { readonly ok: false; readonly failures: readonly LadderAttemptFailure[] };

export interface RunLadderOptions<T> {
  readonly ladder: readonly RouteTarget[];
  readonly signal?: AbortSignal;
  readonly attempt: (target: RouteTarget, attempt: number) => Promise<T>;
  readonly onFallback?: (event: FallbackTriggeredEvent) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxAttemptsPerTarget?: number;
  readonly baseDelayMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Read through a function so TypeScript keeps the post-await value un-narrowed. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted === true;
}

export async function runFallbackLadder<T>(options: RunLadderOptions<T>): Promise<LadderResult<T>> {
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = Math.max(1, options.maxAttemptsPerTarget ?? 2);
  const baseDelay = options.baseDelayMs ?? 400;
  const signal = options.signal;
  const failures: LadderAttemptFailure[] = [];
  let previousTarget: RouteTarget | null = null;
  let previousCode: ErrorCode | null = null;

  for (const target of options.ladder) {
    if (isAborted(signal)) {
      failures.push({ target, attempts: 0, error: new AurelithError("NETWORK_INTERRUPTED", {
        cause: signal?.reason, context: { aborted: true },
      }) });
      break;
    }
    if (previousTarget !== null) {
      options.onFallback?.({
        type: "FallbackTriggered",
        from: previousTarget,
        to: target,
        code: previousCode,
        attempt: 1,
        reason: "ladder_advance",
      });
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const value = await options.attempt(target, attempt);
        return { ok: true, value, target, attempts: attempt };
      } catch (raw) {
        const error =
          raw instanceof AurelithError
            ? raw
            : new AurelithError("INTERNAL_ERROR", { cause: raw, context: { target } });

        if (!isAborted(signal) && attempt < maxAttempts && isRetryableCode(error.code)) {
          options.onFallback?.({
            type: "FallbackTriggered",
            from: target,
            to: target,
            code: error.code,
            attempt,
            reason: "retry_same_target",
          });
          await sleep(baseDelay * 2 ** (attempt - 1));
          // The signal can be aborted while the backoff timer is pending. Never
          // start another provider call after cancellation — re-check here, not
          // only at the top of the ladder.
          if (isAborted(signal)) {
            failures.push({
              target,
              error: new AurelithError("NETWORK_INTERRUPTED", {
                cause: signal?.reason,
                context: { aborted: true, phase: "backoff" },
              }),
              attempts: attempt,
            });
            previousTarget = target;
            previousCode = "NETWORK_INTERRUPTED";
            break;
          }
          continue;
        }

        failures.push({ target, error, attempts: attempt });
        previousTarget = target;
        previousCode = error.code;
        break;
      }
    }
  }

  return { ok: false, failures };
}
