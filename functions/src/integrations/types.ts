/** Integration framework contract (§8.4): providers, config schemas, secret guard. */
import { z } from "zod";
import { AurelithError } from "../lib/errors";

export const PROVIDERS = ["slack", "github", "http", "webhook_out"] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export const INTEGRATION_STATUSES = ["connected", "disconnected", "degraded", "error"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

export interface IntegrationRecord {
  readonly integrationId: string;
  readonly orgId: string;
  readonly provider: ProviderId;
  readonly status: IntegrationStatus;
  readonly secretRef: string | null;
  readonly capabilities: readonly string[];
  readonly events: readonly string[];
  readonly allowedHosts: readonly string[];
  readonly config: Readonly<Record<string, unknown>>;
  readonly providerRef: string | null;
  readonly identityRef: string | null;
  readonly lastCheckAtMs: number | null;
  readonly lastErrorCode: string | null;
  readonly consecutiveFailures: number;
  readonly circuitOpenUntilMs: number | null;
}

const TOKEN_KEY = /token|secret|password|api[_-]?key|authorization|credential/i;
const TOKEN_VALUE = /^(xox[abp]-|gh[pousr]_|sk-[A-Za-z0-9]|Bearer\s+\S)/;

/** Throws if a Firestore-bound payload looks like credential material. */
export function assertNoTokenMaterial(value: unknown, path = "$"): void {
  if (typeof value === "string") {
    if (TOKEN_VALUE.test(value.trim())) {
      throw new AurelithError("INTERNAL_ERROR", undefined, {
        reason: "token_material_in_write",
        diagnostics: { path },
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoTokenMaterial(entry, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "secretRef" && typeof entry === "string" && entry.startsWith("projects/")) continue;
      if (TOKEN_KEY.test(key) && typeof entry === "string" && entry.length >= 8) {
        throw new AurelithError("INTERNAL_ERROR", undefined, {
          reason: "token_material_in_write",
          diagnostics: { path: `${path}.${key}` },
        });
      }
      assertNoTokenMaterial(entry, `${path}.${key}`);
    }
  }
}

/**
 * X6: map by domain. Integration adapters never emit payment codes; a generic
 * 4xx is an auth/request failure for a connector. Payment adapters keep the
 * payment taxonomy so a declined card is not reported as an auth failure.
 */
export function mapProviderStatus(
  status: number,
  domain: "integration" | "payment" = "integration",
): {
  code: "INTEGRATION_AUTH_FAILED" | "INTEGRATION_UNAVAILABLE" | "PAYMENT_REJECTED";
  retryable: boolean;
} {
  if (domain === "integration") {
    if (status === 429 || status >= 500) return { code: "INTEGRATION_UNAVAILABLE", retryable: true };
    return { code: "INTEGRATION_AUTH_FAILED", retryable: false };
  }
  if (status === 401 || status === 403) return { code: "INTEGRATION_AUTH_FAILED", retryable: false };
  if (status === 429 || status >= 500) return { code: "INTEGRATION_UNAVAILABLE", retryable: true };
  return { code: "PAYMENT_REJECTED", retryable: false };
}

export const HOST_ALLOWLIST_MAX = 20;
export const HOST_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const hostAllowlistSchema = z
  .array(z.string().trim().min(3).max(253))
  .max(HOST_ALLOWLIST_MAX)
  .superRefine((hosts, ctx) => {
    hosts.forEach((host, index) => {
      if (host.includes("://") || host.includes("/") || host.includes(":") || host !== host.toLowerCase()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: "hostname only, lowercase, no scheme/port/path" });
        return;
      }
      if (host === "*" || host.includes("*") && !host.startsWith("*.")) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: "only a single leading *.* is allowed" });
        return;
      }
      if (!HOST_PATTERN.test(host)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: "invalid hostname" });
      }
    });
  });

export const PROVIDER_DEFAULT_HOSTS: Readonly<Record<ProviderId, readonly string[]>> = {
  slack: ["slack.com", "*.slack.com"],
  github: ["api.github.com"],
  http: [],
  webhook_out: [],
};

/** Adapter defaults merged with an admin-supplied list; validated, deduped. */
export function resolveAllowedHosts(provider: ProviderId, requested: readonly string[]): string[] {
  const merged = [...new Set([...PROVIDER_DEFAULT_HOSTS[provider], ...requested.map((host) => host.trim().toLowerCase())])];
  const parsed = hostAllowlistSchema.safeParse(merged);
  if (!parsed.success) {
    throw new AurelithError("DOCUMENT_INVALID", "Integration allowlist is invalid.", {
      reason: "invalid_allowlist",
    });
  }
  if (provider === "http" && parsed.data.length === 0) {
    throw new AurelithError("DOCUMENT_INVALID", "An HTTP integration needs at least one allowlisted host.", {
      reason: "allowlist_required",
    });
  }
  return parsed.data;
}

export const CONFIG_SCHEMAS: Readonly<Record<ProviderId, z.ZodTypeAny>> = {
  slack: z
    .object({ teamId: z.string().max(64).optional(), scopes: z.array(z.string()).max(20).optional(), allowedHosts: hostAllowlistSchema.optional() })
    .strict(),
  github: z
    .object({ login: z.string().max(100).optional(), scopes: z.array(z.string()).max(20).optional(), allowedHosts: hostAllowlistSchema.optional() })
    .strict(),
  http: z
    .object({
      baseUrl: z.string().url(),
      headerName: z.enum(["authorization", "x-api-key"]).default("authorization"),
      allowedHosts: hostAllowlistSchema.min(1),
    })
    .strict(),
  webhook_out: z
    .object({
      url: z.string().url(),
      events: z
        .array(
          z.enum([
            "document.indexed",
            "workflow.run.completed",
            "workflow.run.failed",
            "agent.run.failed",
            "payment.settled",
            "subscription.changed",
          ]),
        )
        .min(1)
        .optional(),
    })
    .strict(),
};

export interface AdapterContext {
  readonly integration: IntegrationRecord;
  readonly secret: string | null;
  readonly nowMs: number;
  readonly fetchImpl?: typeof fetch;
}

export interface ConnectResult {
  readonly token: string;
  readonly identityRef: string;
  readonly providerRef?: string;
}

export interface HealthResult {
  readonly ok: boolean;
  readonly errorCode?: string;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly oauth: boolean;
  readonly capabilities: readonly string[];
  authorizeUrl(params: { state: string; redirectUri: string; clientId: string; scopes?: readonly string[] }): string | null;
  exchangeCode(params: {
    code: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
    fetchImpl?: typeof fetch;
    nowMs: number;
  }): Promise<ConnectResult>;
  healthCheck(context: AdapterContext): Promise<HealthResult>;
  revoke(context: AdapterContext): Promise<void>;
}
