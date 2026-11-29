/**
 * Shared error taxonomy for the AURELITH trusted server side.
 *
 * Every failure that can cross a trust boundary is expressed as one of the
 * codes below. Each code carries:
 *   - a stable wire `code` (never localized, never reworded),
 *   - a human `message` default,
 *   - a `recovery` hint the client can act on,
 *   - `retryable`, telling clients whether a blind retry is safe.
 *
 * Rules:
 *   - Never surface an upstream error string to a client verbatim.
 *   - Never map a failure to a *successful* code.
 *   - `internal` details stay server-side (logged); only the wire shape ships.
 */

import { randomUUID } from "node:crypto";

export const ERROR_CODES = [
  "AUTH_REQUIRED",
  "AUTH_EXPIRED",
  "AUTH_DENIED",
  "MFA_REQUIRED",
  "APP_CHECK_FAILED",
  "MODEL_UNAVAILABLE",
  "LOCAL_MODEL_NOT_READY",
  "CLOUD_MODEL_UNAVAILABLE",
  "INFERENCE_TIMEOUT",
  "INFERENCE_RATE_LIMITED",
  "RATE_LIMITED",
  "INFERENCE_QUOTA_EXCEEDED",
  "INFERENCE_INVALID_OUTPUT",
  "NETWORK_UNAVAILABLE",
  "SYNC_FAILED",
  "SYNC_CONFLICT",
  "DOCUMENT_INVALID",
  "DOCUMENT_TOO_LARGE",
  "DOCUMENT_PROCESSING_FAILED",
  "AGENT_PERMISSION_DENIED",
  "AGENT_EXECUTION_FAILED",
  "AGENT_TIMEOUT",
  "WORKFLOW_INVALID",
  "INTEGRATION_AUTH_FAILED",
  "INTEGRATION_UNAVAILABLE",
  "PAYMENT_PENDING",
  "PAYMENT_FAILED",
  "PAYMENT_REJECTED",
  "PAYMENT_VERIFICATION_FAILED",
  "PAYMENT_NETWORK_MISMATCH",
  "ENTITLEMENT_DENIED",
  "SUBSCRIPTION_EXPIRED",
  "SUBSCRIPTION_SUSPENDED",
  "STORAGE_UNAVAILABLE",
  "DATABASE_UNAVAILABLE",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Stable, client-facing recovery affordances. */
export type RecoveryAction =
  | "sign_in"
  | "refresh_token"
  | "enable_mfa"
  | "reload_app_check"
  | "retry"
  | "retry_later"
  | "use_cloud_model"
  | "wait_for_local_model"
  | "reduce_request"
  | "upgrade_plan"
  | "contact_support"
  | "verify_payment"
  | "fix_document"
  | "none";

export interface WireError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly recovery: RecoveryAction;
  readonly retryable: boolean;
  readonly correlationId: string;
}

interface ErrorSpec {
  readonly httpStatus: number;
  readonly grpcStatus: GrpcStatusName;
  readonly recovery: RecoveryAction;
  readonly retryable: boolean;
  readonly message: string;
}

/** gRPC status names accepted by firebase-functions' HttpsError. */
export type GrpcStatusName =
  | "cancelled"
  | "unknown"
  | "invalid-argument"
  | "deadline-exceeded"
  | "not-found"
  | "already-exists"
  | "permission-denied"
  | "resource-exhausted"
  | "failed-precondition"
  | "aborted"
  | "out-of-range"
  | "unimplemented"
  | "internal"
  | "unavailable"
  | "data-loss"
  | "unauthenticated";

/**
 * Single source of truth: code -> transport + recovery semantics.
 * `httpStatus` is used by HTTPS (onRequest) endpoints; callables only see the
 * gRPC status, which is why both are declared here.
 */
export const ERROR_SPECS: Readonly<Record<ErrorCode, ErrorSpec>> = {
  AUTH_REQUIRED: {
    httpStatus: 401,
    grpcStatus: "unauthenticated",
    recovery: "sign_in",
    retryable: false,
    message: "Authentication is required for this operation.",
  },
  AUTH_EXPIRED: {
    httpStatus: 401,
    grpcStatus: "unauthenticated",
    recovery: "refresh_token",
    retryable: false,
    message: "Your session has expired. Sign in again to continue.",
  },
  AUTH_DENIED: {
    httpStatus: 403,
    grpcStatus: "permission-denied",
    recovery: "contact_support",
    retryable: false,
    message: "You do not have access to this resource.",
  },
  MFA_REQUIRED: {
    httpStatus: 403,
    grpcStatus: "failed-precondition",
    recovery: "enable_mfa",
    retryable: false,
    message: "Multi-factor authentication is required for this operation.",
  },
  APP_CHECK_FAILED: {
    httpStatus: 403,
    grpcStatus: "permission-denied",
    recovery: "reload_app_check",
    retryable: true,
    message: "App integrity verification failed.",
  },
  MODEL_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "retry_later",
    retryable: true,
    message: "The requested model is not available right now.",
  },
  LOCAL_MODEL_NOT_READY: {
    httpStatus: 409,
    grpcStatus: "failed-precondition",
    recovery: "wait_for_local_model",
    retryable: true,
    message: "The local model is still loading.",
  },
  CLOUD_MODEL_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "use_cloud_model",
    retryable: true,
    message: "The cloud model provider is unavailable.",
  },
  INFERENCE_TIMEOUT: {
    httpStatus: 504,
    grpcStatus: "deadline-exceeded",
    recovery: "retry",
    retryable: true,
    message: "Inference did not complete in time.",
  },
  RATE_LIMITED: {
    httpStatus: 429,
    grpcStatus: "resource-exhausted",
    recovery: "retry_later",
    retryable: true,
    message: "Rate limit reached.",
  },
  INFERENCE_RATE_LIMITED: {
    httpStatus: 429,
    grpcStatus: "resource-exhausted",
    recovery: "retry_later",
    retryable: true,
    message: "Inference rate limit reached.",
  },
  INFERENCE_QUOTA_EXCEEDED: {
    httpStatus: 429,
    grpcStatus: "resource-exhausted",
    recovery: "upgrade_plan",
    retryable: false,
    message: "Inference quota exhausted for the current period.",
  },
  INFERENCE_INVALID_OUTPUT: {
    httpStatus: 502,
    grpcStatus: "data-loss",
    recovery: "retry",
    retryable: true,
    message: "The model returned output that failed validation.",
  },
  NETWORK_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "retry_later",
    retryable: true,
    message: "A required network service is unreachable.",
  },
  SYNC_FAILED: {
    httpStatus: 500,
    grpcStatus: "internal",
    recovery: "retry",
    retryable: true,
    message: "Synchronization failed.",
  },
  SYNC_CONFLICT: {
    httpStatus: 409,
    grpcStatus: "aborted",
    recovery: "retry",
    retryable: false,
    message: "The record changed while it was being synchronized.",
  },
  DOCUMENT_INVALID: {
    httpStatus: 400,
    grpcStatus: "invalid-argument",
    recovery: "fix_document",
    retryable: false,
    message: "The document payload is invalid.",
  },
  DOCUMENT_TOO_LARGE: {
    httpStatus: 413,
    grpcStatus: "invalid-argument",
    recovery: "reduce_request",
    retryable: false,
    message: "The document exceeds the allowed size.",
  },
  DOCUMENT_PROCESSING_FAILED: {
    httpStatus: 500,
    grpcStatus: "internal",
    recovery: "retry",
    retryable: true,
    message: "Document processing failed.",
  },
  AGENT_PERMISSION_DENIED: {
    httpStatus: 403,
    grpcStatus: "permission-denied",
    recovery: "contact_support",
    retryable: false,
    message: "The agent is not permitted to perform this action.",
  },
  AGENT_EXECUTION_FAILED: {
    httpStatus: 500,
    grpcStatus: "internal",
    recovery: "retry",
    retryable: true,
    message: "Agent execution failed.",
  },
  AGENT_TIMEOUT: {
    httpStatus: 504,
    grpcStatus: "deadline-exceeded",
    recovery: "retry",
    retryable: true,
    message: "The agent exceeded its execution deadline.",
  },
  WORKFLOW_INVALID: {
    httpStatus: 400,
    grpcStatus: "invalid-argument",
    recovery: "fix_document",
    retryable: false,
    message: "The workflow definition is invalid.",
  },
  INTEGRATION_AUTH_FAILED: {
    httpStatus: 401,
    grpcStatus: "unauthenticated",
    recovery: "contact_support",
    retryable: false,
    message: "The integration credentials were rejected.",
  },
  INTEGRATION_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "retry_later",
    retryable: true,
    message: "The integration is unavailable.",
  },
  PAYMENT_PENDING: {
    httpStatus: 202,
    grpcStatus: "failed-precondition",
    recovery: "verify_payment",
    retryable: true,
    message: "The payment has not been confirmed yet.",
  },
  PAYMENT_FAILED: {
    httpStatus: 402,
    grpcStatus: "failed-precondition",
    recovery: "retry",
    retryable: true,
    message: "The payment failed.",
  },
  PAYMENT_REJECTED: {
    httpStatus: 402,
    grpcStatus: "failed-precondition",
    recovery: "contact_support",
    retryable: false,
    message: "The payment was rejected.",
  },
  PAYMENT_VERIFICATION_FAILED: {
    httpStatus: 422,
    grpcStatus: "failed-precondition",
    recovery: "verify_payment",
    retryable: false,
    message: "The payment could not be verified against the chain.",
  },
  PAYMENT_NETWORK_MISMATCH: {
    httpStatus: 409,
    grpcStatus: "failed-precondition",
    recovery: "verify_payment",
    retryable: false,
    message: "The payment was made on a different network than requested.",
  },
  ENTITLEMENT_DENIED: {
    httpStatus: 403,
    grpcStatus: "permission-denied",
    recovery: "upgrade_plan",
    retryable: false,
    message: "This feature requires an entitlement you do not hold.",
  },
  SUBSCRIPTION_EXPIRED: {
    httpStatus: 402,
    grpcStatus: "failed-precondition",
    recovery: "upgrade_plan",
    retryable: false,
    message: "Your subscription has expired.",
  },
  SUBSCRIPTION_SUSPENDED: {
    httpStatus: 403,
    grpcStatus: "failed-precondition",
    recovery: "contact_support",
    retryable: false,
    message: "Your subscription is suspended.",
  },
  STORAGE_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "retry_later",
    retryable: true,
    message: "Storage is temporarily unavailable.",
  },
  DATABASE_UNAVAILABLE: {
    httpStatus: 503,
    grpcStatus: "unavailable",
    recovery: "retry_later",
    retryable: true,
    message: "The database is temporarily unavailable.",
  },
  INTERNAL_ERROR: {
    httpStatus: 500,
    grpcStatus: "internal",
    recovery: "contact_support",
    retryable: false,
    message: "An unexpected server error occurred.",
  },
};

/** Details surfaced to the caller. Never includes upstream/provider text. */
export interface AurelithErrorDetails {
  /** Machine-readable sub-reason, e.g. "chain_mismatch". */
  readonly reason?: string;
  /** Non-sensitive context (addresses, amounts) safe to echo. */
  readonly diagnostics?: Readonly<Record<string, string | number | boolean>>;
  /** Correlates server logs with the client report. */
  readonly correlationId?: string;
}

/**
 * The single error type thrown by domain code. Transport adapters convert it,
 * so nothing downstream needs to know about HttpsError.
 */
export class AurelithError extends Error {
  readonly code: ErrorCode;
  readonly recovery: RecoveryAction;
  readonly retryable: boolean;
  readonly httpStatus: number;
  readonly grpcStatus: GrpcStatusName;
  readonly details: AurelithErrorDetails;
  override readonly cause?: unknown;

  constructor(
    code: ErrorCode,
    message?: string,
    details: AurelithErrorDetails = {},
    cause?: unknown,
  ) {
    const spec = ERROR_SPECS[code];
    super(message ?? spec.message);
    this.name = "AurelithError";
    this.code = code;
    this.recovery = spec.recovery;
    this.retryable = spec.retryable;
    this.httpStatus = spec.httpStatus;
    this.grpcStatus = spec.grpcStatus;
    this.details = details;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }

  toWire(correlationId: string): WireError {
    return {
      code: this.code,
      message: this.message,
      recovery: this.recovery,
      retryable: this.retryable,
      correlationId,
    };
  }
}

/**
 * Missing/invalid deployment configuration. Always a *server* fault: the
 * request never proceeded, and the caller gets INTERNAL_ERROR, not a fake
 * success or a silently-degraded path.
 */
export class ConfigurationError extends Error {
  readonly variable: string;
  readonly reason: string;

  constructor(variable: string, reason: string) {
    super(`Configuration error for "${variable}": ${reason}`);
    this.name = "ConfigurationError";
    this.variable = variable;
    this.reason = reason;
  }
}

export function isAurelithError(value: unknown): value is AurelithError {
  return value instanceof AurelithError;
}

/** True for Firestore/network failures that are worth a retry. */
export function isTransientInfrastructureError(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("code" in value)) {
    return false;
  }
  const code: unknown = value.code;
  return (
    code === "unavailable" ||
    code === "deadline-exceeded" ||
    code === "aborted" ||
    code === 4 || // DEADLINE_EXCEEDED
    code === 14 // UNAVAILABLE
  );
}

/**
 * Normalizes anything thrown into the taxonomy. Unknown throws become
 * INTERNAL_ERROR and keep their original object as `cause` for server logs.
 */
export function toAurelithError(value: unknown): AurelithError {
  if (isAurelithError(value)) return value;
  if (isTransientInfrastructureError(value)) {
    return new AurelithError(
      "DATABASE_UNAVAILABLE",
      undefined,
      { reason: "transient_backend_failure" },
      value,
    );
  }
  return new AurelithError("INTERNAL_ERROR", undefined, {}, value);
}

/**
 * Strips credential-looking material from text destined for logs.
 * Server logs are access-controlled, but upstream errors routinely embed
 * connection strings and Authorization headers; redacting is cheap insurance.
 */
export function redactForLog(text: string, maxLength = 300): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
    .replace(/((?:api[_-]?key|secret|token|password)\s*[=:]\s*)[^\s,;&]+/gi, "$1[redacted]")
    .slice(0, maxLength);
}

/** Request/trace correlation id. Only lowercase-hex UUIDs are minted here. */
export function newCorrelationId(): string {
  return randomUUID();
}
