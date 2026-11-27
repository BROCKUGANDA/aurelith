/**
 * AURELITH error taxonomy.
 *
 * Every failure surfaced to a user or an agent resolves to exactly one code in
 * this catalogue. Codes are stable API surface: they are persisted in audit
 * events and compared by telemetry, so they must never be renamed.
 */

export const SPEC_ERROR_CODES = [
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
  "NETWORK_INTERRUPTED",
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
  "INTEGRATION_RATE_LIMITED",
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

/**
 * Codes that exist only in the browser. `NETWORK_INTERRUPTED` describes a
 * transport drop mid-request and `INTEGRATION_RATE_LIMITED` is raised only by
 * the client integration poller. Neither crosses the callable boundary, so the
 * server catalog does not list them; the drift test asserts this set exactly.
 */
export const CLIENT_ONLY_ERROR_CODES = [
  "NETWORK_INTERRUPTED",
  "INTEGRATION_RATE_LIMITED",
] as const;

export type ErrorCategory =
  | "auth"
  | "app-check"
  | "inference"
  | "network"
  | "sync"
  | "document"
  | "agent"
  | "workflow"
  | "integration"
  | "payment"
  | "entitlement"
  | "infrastructure"
  | "internal";

export type ErrorSeverity = "info" | "warning" | "error" | "critical";

export interface ErrorDefinition {
  readonly code: string;
  readonly title: string;
  /** Plain-language explanation for a non-technical operator. */
  readonly explanation: string;
  /** The concrete next step the UI should offer. */
  readonly recovery: string;
  readonly retryable: boolean;
  readonly severity: ErrorSeverity;
  readonly category: ErrorCategory;
}

type ErrorDefinitionBody = Omit<ErrorDefinition, "code">;

const DEFINITIONS = {
  AUTH_REQUIRED: {
    title: "Sign-in required",
    explanation: "This action needs an authenticated session, and no session is active.",
    recovery: "Sign in to continue.",
    retryable: false,
    severity: "warning",
    category: "auth",
  },
  AUTH_EXPIRED: {
    title: "Session expired",
    explanation: "Your session is no longer valid. Credentials have lapsed or were revoked.",
    recovery: "Sign in again. Unsaved drafts stayed on this device.",
    retryable: false,
    severity: "warning",
    category: "auth",
  },
  AUTH_DENIED: {
    title: "Access denied",
    explanation: "The account is authenticated but not permitted to perform this action.",
    recovery: "Ask a workspace owner to grant the required role.",
    retryable: false,
    severity: "error",
    category: "auth",
  },
  MFA_REQUIRED: {
    title: "Two-factor authentication required",
    explanation: "Workspace policy requires a second factor before this action proceeds.",
    recovery: "Complete the second-factor challenge, then retry.",
    retryable: false,
    severity: "warning",
    category: "auth",
  },
  APP_CHECK_FAILED: {
    title: "Device attestation failed",
    explanation:
      "Firebase App Check could not verify this client, so the request was refused before reaching the model.",
    recovery: "Reload the app. If it persists, the App Check site key or debug token is misconfigured.",
    retryable: true,
    severity: "error",
    category: "app-check",
  },
  MODEL_UNAVAILABLE: {
    title: "Model unavailable",
    explanation: "The requested model could not be reached or is not provisioned for this project.",
    recovery: "Switch execution mode or model, or verify the Firebase AI Logic configuration.",
    retryable: true,
    severity: "error",
    category: "inference",
  },
  LOCAL_MODEL_NOT_READY: {
    title: "Local model not ready",
    explanation:
      "No local inference runtime is connected on this device, so nothing was generated locally.",
    recovery: "Start the local runtime, or switch execution mode to hybrid or cloud.",
    retryable: true,
    severity: "warning",
    category: "inference",
  },
  CLOUD_MODEL_UNAVAILABLE: {
    title: "Cloud model unavailable",
    explanation: "The cloud inference backend is unreachable or rejecting requests.",
    recovery: "Retry shortly, or continue with a local-capable model.",
    retryable: true,
    severity: "error",
    category: "inference",
  },
  INFERENCE_TIMEOUT: {
    title: "Inference timed out",
    explanation: "The model did not respond within the request budget.",
    recovery: "Retry, or reduce the prompt size.",
    retryable: true,
    severity: "warning",
    category: "inference",
  },
  INFERENCE_RATE_LIMITED: {
    title: "Rate limited",
    explanation: "Too many inference requests were issued in a short window.",
    recovery: "Wait for the retry window, then send again.",
    retryable: true,
    severity: "warning",
    category: "inference",
  },
  RATE_LIMITED: {
    title: "Rate limited",
    explanation: "The service rate limit was exceeded for this request (HTTP 429).",
    recovery: "Wait for the retry window, then retry the request.",
    retryable: true,
    severity: "warning",
    category: "network",
  },
  INFERENCE_QUOTA_EXCEEDED: {
    title: "Inference quota exhausted",
    explanation: "The plan's inference allowance for this period has been consumed.",
    recovery: "Upgrade the plan or wait for the next billing period.",
    retryable: false,
    severity: "error",
    category: "inference",
  },
  INFERENCE_INVALID_OUTPUT: {
    title: "Unusable model output",
    explanation:
      "The model returned a response that did not match the expected structure, so it was discarded.",
    recovery: "Retry the request. If it repeats, adjust the prompt or output schema.",
    retryable: true,
    severity: "error",
    category: "inference",
  },
  NETWORK_UNAVAILABLE: {
    title: "No network connection",
    explanation: "This device is offline and the requested operation requires the network.",
    recovery: "Reconnect. Local-first data is still available on this device.",
    retryable: true,
    severity: "warning",
    category: "network",
  },
  NETWORK_INTERRUPTED: {
    title: "Connection interrupted",
    explanation: "The connection dropped while the request was in flight.",
    recovery: "Retry the request.",
    retryable: true,
    severity: "warning",
    category: "network",
  },
  SYNC_FAILED: {
    title: "Sync failed",
    explanation: "Local changes could not be reconciled with the remote store.",
    recovery: "Retry the sync. Your local copy is intact.",
    retryable: true,
    severity: "error",
    category: "sync",
  },
  SYNC_CONFLICT: {
    title: "Sync conflict",
    explanation: "The same record changed locally and remotely, and the versions diverged.",
    recovery: "Review both versions and choose which one to keep.",
    retryable: false,
    severity: "warning",
    category: "sync",
  },
  DOCUMENT_INVALID: {
    title: "Document rejected",
    explanation: "The file type or contents are not supported by the ingestion pipeline.",
    recovery: "Convert the file to a supported format and upload it again.",
    retryable: false,
    severity: "warning",
    category: "document",
  },
  DOCUMENT_TOO_LARGE: {
    title: "Document too large",
    explanation: "The document exceeds the size limit for this workspace plan.",
    recovery: "Split the document, or upgrade for a larger limit.",
    retryable: false,
    severity: "warning",
    category: "document",
  },
  DOCUMENT_PROCESSING_FAILED: {
    title: "Document processing failed",
    explanation: "Parsing, chunking or embedding failed part-way through ingestion.",
    recovery: "Retry processing. If it repeats, check the document for corruption.",
    retryable: true,
    severity: "error",
    category: "document",
  },
  AGENT_PERMISSION_DENIED: {
    title: "Agent permission denied",
    explanation: "The agent requested a capability the workspace has not granted it.",
    recovery: "Grant the capability in agent settings, or narrow the agent's scope.",
    retryable: false,
    severity: "error",
    category: "agent",
  },
  AGENT_EXECUTION_FAILED: {
    title: "Agent execution failed",
    explanation: "The agent run stopped because a step raised an unrecoverable error.",
    recovery: "Inspect the run log, fix the failing step, then re-run.",
    retryable: true,
    severity: "error",
    category: "agent",
  },
  AGENT_TIMEOUT: {
    title: "Agent run timed out",
    explanation: "The agent exceeded its execution budget before finishing.",
    recovery: "Raise the budget or reduce the task scope, then re-run.",
    retryable: true,
    severity: "warning",
    category: "agent",
  },
  WORKFLOW_INVALID: {
    title: "Workflow invalid",
    explanation: "The workflow graph failed validation: a step, edge or trigger is not executable.",
    recovery: "Fix the highlighted step and publish again.",
    retryable: false,
    severity: "error",
    category: "workflow",
  },
  INTEGRATION_AUTH_FAILED: {
    title: "Integration credential rejected",
    explanation: "The connected service refused the stored credential.",
    recovery: "Reconnect the integration to refresh its credential.",
    retryable: false,
    severity: "error",
    category: "integration",
  },
  INTEGRATION_RATE_LIMITED: {
    title: "Integration rate limited",
    explanation: "The connected service throttled requests from this workspace.",
    recovery: "Retry after the cooldown reported by the provider.",
    retryable: true,
    severity: "warning",
    category: "integration",
  },
  INTEGRATION_UNAVAILABLE: {
    title: "Integration unavailable",
    explanation: "The connected service is not reachable or is degraded.",
    recovery: "Retry later; the workflow will resume from the last completed step.",
    retryable: true,
    severity: "error",
    category: "integration",
  },
  PAYMENT_PENDING: {
    title: "Payment pending",
    explanation:
      "The payment was submitted and is awaiting confirmation. Entitlements activate only after confirmation.",
    recovery: "Wait for confirmation. This view updates when the network settles the transaction.",
    retryable: false,
    severity: "info",
    category: "payment",
  },
  PAYMENT_FAILED: {
    title: "Payment failed",
    explanation: "The payment provider declined or could not process the charge.",
    recovery: "Retry with another method. No entitlement was granted.",
    retryable: true,
    severity: "error",
    category: "payment",
  },
  PAYMENT_REJECTED: {
    title: "Payment rejected",
    explanation: "The transaction was rejected on-chain or by the payment provider's risk rules.",
    recovery: "Check the transaction details and submit a new payment.",
    retryable: false,
    severity: "error",
    category: "payment",
  },
  PAYMENT_VERIFICATION_FAILED: {
    title: "Payment could not be verified",
    explanation:
      "The transaction exists but its amount, recipient or memo did not match the invoice.",
    recovery: "Contact support with the transaction hash. No entitlement was granted.",
    retryable: false,
    severity: "critical",
    category: "payment",
  },
  PAYMENT_NETWORK_MISMATCH: {
    title: "Wrong payment network",
    explanation: "The transaction was sent on a network this invoice does not accept.",
    recovery: "Resend on the required network. Funds sent elsewhere are not recoverable here.",
    retryable: false,
    severity: "critical",
    category: "payment",
  },
  ENTITLEMENT_DENIED: {
    title: "Not included in your plan",
    explanation: "The plan attached to this workspace does not include the requested capability.",
    recovery: "Upgrade the plan, or use a capability the current plan includes.",
    retryable: false,
    severity: "warning",
    category: "entitlement",
  },
  SUBSCRIPTION_EXPIRED: {
    title: "Subscription expired",
    explanation: "The subscription lapsed and premium capabilities are now read-only.",
    recovery: "Renew the subscription to restore full access.",
    retryable: false,
    severity: "error",
    category: "entitlement",
  },
  SUBSCRIPTION_SUSPENDED: {
    title: "Subscription suspended",
    explanation: "Billing or compliance review suspended the subscription.",
    recovery: "Resolve the suspension notice, then restore the workspace.",
    retryable: false,
    severity: "critical",
    category: "entitlement",
  },
  STORAGE_UNAVAILABLE: {
    title: "Storage unavailable",
    explanation: "Object storage rejected the request or is unreachable.",
    recovery: "Retry. Uploads resume from the last completed chunk.",
    retryable: true,
    severity: "error",
    category: "infrastructure",
  },
  DATABASE_UNAVAILABLE: {
    title: "Database unavailable",
    explanation: "The local or remote database is not reachable for this operation.",
    recovery: "Retry. If the local database is blocked, allow site storage in the browser.",
    retryable: true,
    severity: "error",
    category: "infrastructure",
  },
  INTERNAL_ERROR: {
    title: "Unexpected internal error",
    explanation: "An invariant or dependency failed in a way the client cannot classify.",
    recovery: "Retry once. If it repeats, share the correlation id with support.",
    retryable: true,
    severity: "critical",
    category: "internal",
  },
} as const satisfies Record<(typeof SPEC_ERROR_CODES)[number], ErrorDefinitionBody>;

export type ErrorCode = keyof typeof DEFINITIONS;

export const ERROR_CATALOG: Readonly<Record<ErrorCode, ErrorDefinition>> = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([code, body]) => [code, { code, ...body }]),
) as Record<ErrorCode, ErrorDefinition>;

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, value);
}

export interface AurelithErrorContext {
  readonly [key: string]: string | number | boolean | null;
}

export interface AurelithErrorInit {
  readonly cause?: unknown;
  readonly context?: AurelithErrorContext;
  readonly retryAfterMs?: number;
  readonly correlationId?: string;
}

/**
 * The only error type crossing module boundaries. It carries the catalogue code
 * plus enough context to render an actionable state (never a raw stack trace).
 */
export class AurelithError extends Error {
  readonly code: ErrorCode;
  readonly definition: ErrorDefinition;
  readonly context: AurelithErrorContext;
  readonly retryAfterMs: number | null;
  readonly correlationId: string | null;

  constructor(code: ErrorCode, init: AurelithErrorInit = {}) {
    const definition = ERROR_CATALOG[code];
    super(definition.title, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "AurelithError";
    this.code = code;
    this.definition = definition;
    this.context = init.context ?? {};
    this.retryAfterMs = init.retryAfterMs ?? null;
    this.correlationId = init.correlationId ?? null;
  }

  get retryable(): boolean {
    return this.definition.retryable;
  }

  get severity(): ErrorSeverity {
    return this.definition.severity;
  }

  get recovery(): string {
    return this.definition.recovery;
  }

  toJSON(): {
    code: ErrorCode;
    title: string;
    explanation: string;
    recovery: string;
    retryable: boolean;
    context: AurelithErrorContext;
    correlationId: string | null;
  } {
    return {
      code: this.code,
      title: this.definition.title,
      explanation: this.definition.explanation,
      recovery: this.definition.recovery,
      retryable: this.definition.retryable,
      context: this.context,
      correlationId: this.correlationId,
    };
  }
}

export function isAurelithError(value: unknown): value is AurelithError {
  return value instanceof AurelithError;
}

/** Firebase AI Logic error codes → taxonomy. */
const AI_ERROR_MAP: Readonly<Record<string, ErrorCode>> = {
  "no-api-key": "CLOUD_MODEL_UNAVAILABLE",
  "no-app-id": "CLOUD_MODEL_UNAVAILABLE",
  "no-project-id": "CLOUD_MODEL_UNAVAILABLE",
  "no-model": "MODEL_UNAVAILABLE",
  "api-not-enabled": "CLOUD_MODEL_UNAVAILABLE",
  "fetch-error": "NETWORK_UNAVAILABLE",
  "network-error": "NETWORK_UNAVAILABLE",
  "request-error": "MODEL_UNAVAILABLE",
  "response-error": "INFERENCE_INVALID_OUTPUT",
  "invalid-response": "INFERENCE_INVALID_OUTPUT",
  "invalid-content": "INFERENCE_INVALID_OUTPUT",
  "invalid-schema": "INFERENCE_INVALID_OUTPUT",
  "parse-failed": "INFERENCE_INVALID_OUTPUT",
  unsupported: "MODEL_UNAVAILABLE",
  "session-closed": "INTERNAL_ERROR",
  error: "INTERNAL_ERROR",
};

/** Firebase Auth error codes → taxonomy. */
const AUTH_ERROR_MAP: Readonly<Record<string, ErrorCode>> = {
  "auth/invalid-email": "AUTH_DENIED",
  "auth/wrong-password": "AUTH_DENIED",
  "auth/invalid-credential": "AUTH_DENIED",
  "auth/user-not-found": "AUTH_DENIED",
  "auth/user-disabled": "AUTH_DENIED",
  "auth/too-many-requests": "INFERENCE_RATE_LIMITED",
  "auth/network-request-failed": "NETWORK_UNAVAILABLE",
  "auth/requires-recent-login": "AUTH_EXPIRED",
  "auth/multi-factor-auth-required": "MFA_REQUIRED",
  "auth/popup-closed-by-user": "AUTH_DENIED",
  "auth/cancelled-popup-request": "AUTH_DENIED",
  "auth/unauthorized-domain": "AUTH_DENIED",
  "auth/operation-not-allowed": "AUTH_DENIED",
  "auth/app-not-authorized": "APP_CHECK_FAILED",
};

interface FirebaseLikeError {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly name?: unknown;
}

function normalizeCode(raw: string): string {
  const slash = raw.indexOf("/");
  return slash === -1 ? raw.toLowerCase() : raw.slice(slash + 1).toLowerCase();
}

function mapFirebaseError(rawCode: string): ErrorCode {
  const code = normalizeCode(rawCode);

  if (rawCode.toLowerCase().startsWith("appcheck")) return "APP_CHECK_FAILED";

  const ai = AI_ERROR_MAP[code];
  if (ai !== undefined) {
    if (code === "request-error" && ["429", "quota", "rate"].some((k) => rawCode.includes(k))) {
      return "INFERENCE_RATE_LIMITED";
    }
    return ai;
  }

  const auth = AUTH_ERROR_MAP[rawCode.toLowerCase()];
  if (auth !== undefined) return auth;

  if (code.includes("quota-exceeded") || code.includes("resource-exhausted")) {
    return "INFERENCE_QUOTA_EXCEEDED";
  }
  if (code.includes("deadline-exceeded") || code.includes("timeout")) {
    return "INFERENCE_TIMEOUT";
  }
  if (code.includes("aborted")) {
    return "INFERENCE_TIMEOUT";
  }
  if (code.includes("unavailable") || code.includes("offline")) {
    return "NETWORK_UNAVAILABLE";
  }
  if (code.includes("unauthenticated")) {
    return "AUTH_REQUIRED";
  }
  if (code.includes("permission-denied")) {
    return "AUTH_DENIED";
  }

  return "INTERNAL_ERROR";
}

/**
 * Converts any thrown value into an AurelithError. Abort signals are mapped to
 * INFERENCE_TIMEOUT with `aborted: true` so callers can distinguish a user
 * cancellation from a real timeout.
 */
export function toAurelithError(error: unknown, init: AurelithErrorInit = {}): AurelithError {
  if (isAurelithError(error)) return error;

  if (error instanceof DOMException && error.name === "AbortError") {
    return new AurelithError("INFERENCE_TIMEOUT", {
      ...init,
      cause: error,
      context: { ...init.context, aborted: true },
    });
  }

  if (error instanceof Error) {
    const candidate = error as Error & FirebaseLikeError;
    const rawCode = typeof candidate.code === "string" && candidate.code.length > 0 ? candidate.code : null;
    if (rawCode !== null) {
      const code = mapFirebaseError(rawCode);
      return new AurelithError(code, {
        ...init,
        cause: error,
        context: { ...init.context, providerCode: rawCode },
      });
    }

    const message = error.message.toLowerCase();
    if (message.includes("network") || message.includes("failed to fetch")) {
      return new AurelithError("NETWORK_UNAVAILABLE", { ...init, cause: error });
    }
    if (message.includes("timeout") || message.includes("timed out")) {
      return new AurelithError("INFERENCE_TIMEOUT", { ...init, cause: error });
    }

    return new AurelithError("INTERNAL_ERROR", {
      ...init,
      cause: error,
      context: { ...init.context, message: error.message.slice(0, 500) },
    });
  }

  return new AurelithError("INTERNAL_ERROR", {
    ...init,
    cause: error,
    context: { ...init.context, thrown: typeof error },
  });
}
