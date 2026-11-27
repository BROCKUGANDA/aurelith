"use client";

/**
 * Platform-administration and unified-search transport.
 *
 * Deliberately separate from `organization-repo.ts`: the console calls
 * `platformAdminOnly` callables and never reads org-scoped collections with a
 * member's rules. The server is the gate; this layer only transports.
 */

import { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { activeTenancyMetrics } from "@/lib/analytics/repository";

export const PLATFORM_BACKEND_CONFIGURED = isFirebaseConfigured;

const nullableNumber = z.number().nullable();

// ------------------------------------------------------------------ metrics

export interface PlatformMetrics {
  readonly period: string;
  readonly granularity: string;
  readonly truncated: boolean;
  readonly requests: Readonly<Record<string, number | null>>;
  readonly tokensBilled: number | null;
  readonly reliability: {
    readonly succeeded: number | null;
    readonly failed: number | null;
    readonly errorRate: number | null;
    readonly errorCodes: Readonly<Record<string, number>> | null;
  };
  readonly latency: {
    readonly p50: number | null;
    readonly p95: number | null;
    readonly samples: number | null;
  };
  readonly revenueSettled: number | null;
  readonly revenueByChainCurrency: Readonly<Record<string, number>> | null;
  readonly activeOrgs: number | null;
  readonly activeUsers: number | null;
}

const metricsSchema = z
  .object({
    period: z.string(),
    granularity: z.string(),
    truncated: z.boolean(),
    requests: z.record(z.string(), nullableNumber),
    tokens: z.object({ billed: nullableNumber }).passthrough(),
    reliability: z
      .object({
        succeeded: nullableNumber,
        failed: nullableNumber,
        errorRate: nullableNumber,
        errorCodes: z.record(z.string(), z.number()).nullable(),
      })
      .passthrough(),
    latencyMs: z
      .object({ p50: nullableNumber, p95: nullableNumber, samples: nullableNumber })
      .passthrough(),
    revenue: z
      .object({
        settledTransactions: nullableNumber,
        byChainCurrency: z.record(z.string(), z.number()).optional(),
        totalMinor: nullableNumber.optional(),
      })
      .passthrough(),
    tenancy: z
      .object({ activeOrgs: nullableNumber, activeUsers: nullableNumber })
      .passthrough()
      .optional(),
  })
  .passthrough();

export async function getPlatformMetrics(period: string): Promise<PlatformMetrics> {
  const raw = await callFunction<Record<string, unknown>, unknown>("getPlatformMetrics", {
    period,
    granularity: "day",
  });
  const parsed = metricsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "metrics_shape", operation: "getPlatformMetrics" },
    });
  }
  const data = parsed.data;
  return {
    period: data.period,
    granularity: data.granularity,
    truncated: data.truncated,
    requests: data.requests,
    tokensBilled: data.tokens.billed,
    reliability: {
      succeeded: data.reliability.succeeded,
      failed: data.reliability.failed,
      errorRate: data.reliability.errorRate,
      errorCodes: data.reliability.errorCodes,
    },
    latency: {
      p50: data.latencyMs.p50,
      p95: data.latencyMs.p95,
      samples: data.latencyMs.samples,
    },
    revenueSettled: data.revenue.settledTransactions,
    revenueByChainCurrency: data.revenue.byChainCurrency ?? null,
    ...activeTenancyMetrics(data),
  };
}

export type AdminGate = "allowed" | "denied" | "signed-out";

/** Pure gate so the 403 decision is testable without a DOM. */
export function adminGate(
  claims: { readonly platformAdmin?: boolean } | null,
  signedIn: boolean,
): AdminGate {
  if (!signedIn) return "signed-out";
  return claims?.platformAdmin === true ? "allowed" : "denied";
}

/** Null means "no data"; render it as such, never as zero. */
export function metricText(value: number | null | undefined, format?: (value: number) => string): string {
  if (value === null || value === undefined) return "no data";
  return format === undefined ? String(value) : format(value);
}

export function currentMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}-${`${now.getUTCMonth() + 1}`.padStart(2, "0")}`;
}

// ------------------------------------------------------------------ tenants

export interface TenantRow {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly plan: string;
  readonly seatLimit: number | null;
  readonly memberCount: number | null;
  readonly periodUsageTotal: number | null;
  readonly createdAtMs: number | null;
}

const tenantRowSchema = z
  .object({
    orgId: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.string(),
    plan: z.string(),
    seatLimit: nullableNumber,
    memberCount: nullableNumber,
    periodUsageTotal: nullableNumber,
    createdAtMs: nullableNumber,
  })
  .passthrough();

export async function listTenants(params: {
  readonly query?: string;
  readonly status?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}): Promise<{ readonly tenants: readonly TenantRow[]; readonly nextCursor: string | null; readonly scanned: number }> {
  const raw = await callFunction<Record<string, unknown>, unknown>("listTenants", {
    limit: params.limit ?? 25,
    ...(params.query === undefined || params.query.trim() === "" ? {} : { query: params.query.trim() }),
    ...(params.status === undefined || params.status === "" ? {} : { status: params.status }),
    ...(params.cursor === undefined || params.cursor === null ? {} : { cursor: params.cursor }),
  });
  const parsed = z
    .object({
      tenants: z.array(tenantRowSchema),
      nextCursor: z.string().nullable(),
      scanned: z.number(),
    })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "tenants_shape", operation: "listTenants" },
    });
  }
  return parsed.data;
}

export interface TenantDetail {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly org: Readonly<Record<string, unknown>>;
}

export async function getTenantDetail(orgId: string): Promise<TenantDetail> {
  const raw = await callFunction<Record<string, unknown>, unknown>("getTenantDetail", { orgId });
  const parsed = z
    .object({ org: z.record(z.string(), z.unknown()) })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "tenant_detail_shape", operation: "getTenantDetail" },
    });
  }
  return { raw: raw as Readonly<Record<string, unknown>>, org: parsed.data.org };
}

export async function suspendTenant(orgId: string, reason: string): Promise<void> {
  await callFunction("suspendTenant", { orgId, reason });
}

export async function reinstateTenant(orgId: string, reason: string): Promise<void> {
  await callFunction("reinstateTenant", { orgId, reason });
}

/** Avatars of entitlement effects, quoted in the confirmation before submit. */
export const SUSPEND_EFFECT =
  "Suspension blocks sign-in for the tenant's members (resolveCaller refuses a suspended organization), keeps stored data, revokes paid entitlements so paid features stop, and retains the free-tier grants. It is reversible with Reinstate; it is not a deletion.";
export const REINSTATE_EFFECT =
  "Reinstatement clears the block for members and re-applies the plan's entitlements. It does not restore an expired subscription; billing state is unchanged.";

// -------------------------------------------------------------------- users

export interface UserRow {
  readonly uid: string;
  readonly email: string | null;
  readonly status: string;
  readonly mfaEnrolled: boolean;
  readonly createdAtMs: number | null;
}

const userRowSchema = z
  .object({
    uid: z.string(),
    email: z.string().nullable(),
    status: z.string(),
    mfaEnrolled: z.boolean(),
    createdAtMs: nullableNumber,
  })
  .passthrough();

export async function listUsers(params: {
  readonly query?: string;
  readonly status?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}): Promise<{ readonly users: readonly UserRow[]; readonly nextCursor: string | null }> {
  const raw = await callFunction<Record<string, unknown>, unknown>("listUsers", {
    limit: params.limit ?? 25,
    ...(params.query === undefined || params.query.trim() === "" ? {} : { query: params.query.trim() }),
    ...(params.status === undefined || params.status === "" ? {} : { status: params.status }),
    ...(params.cursor === undefined || params.cursor === null ? {} : { cursor: params.cursor }),
  });
  const parsed = z
    .object({ users: z.array(userRowSchema), nextCursor: z.string().nullable() })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "users_shape", operation: "listUsers" },
    });
  }
  return parsed.data;
}

export async function setUserStatus(params: {
  readonly uid: string;
  readonly status: "active" | "suspended" | "pendingDeletion";
  readonly reason: string;
}): Promise<void> {
  await callFunction("setUserStatus", {
    uid: params.uid,
    status: params.status,
    reason: params.reason,
  });
}

export const USER_STATUS_EFFECT: Readonly<Record<string, string>> = {
  suspended:
    "Sign-in is blocked immediately (the profile status is refused by resolveCaller) and refresh tokens are revoked when the Auth API is reachable. Existing ID tokens die on their next refresh.",
  pendingDeletion:
    "Sign-in is blocked with the deletion path; the scheduled deletion job is not run by this callable. Revalidate legal holds before choosing this state.",
  active:
    "Restores sign-in. Tokens revoked while suspended stay revoked; the user signs in again.",
};

// ------------------------------------------------------------------- search

export const SEARCH_KINDS = [
  "conversations",
  "documents",
  "tasks",
  "agents",
  "workflows",
  "collections",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchHit {
  readonly kind: SearchKind;
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly updatedAtMs: number;
  readonly path: string;
}

const hitSchema = z
  .object({
    kind: z.enum(SEARCH_KINDS),
    id: z.string(),
    title: z.string(),
    snippet: z.string(),
    score: z.number(),
    updatedAtMs: z.number(),
    path: z.string(),
  })
  .passthrough();

export interface SearchResponse {
  readonly hits: readonly SearchHit[];
  readonly scanned: number;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly kinds: readonly string[];
}

export async function searchOrg(params: {
  readonly orgId: string;
  readonly query: string;
  readonly kinds?: readonly SearchKind[];
  readonly projectId?: string;
  readonly collectionId?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}): Promise<SearchResponse> {
  const raw = await callFunction<Record<string, unknown>, unknown>("searchOrg", {
    orgId: params.orgId,
    query: params.query,
    limit: params.limit ?? 25,
    ...(params.kinds === undefined || params.kinds.length === 0 ? {} : { filters: { kinds: [...params.kinds] } }),
    ...(params.cursor === undefined || params.cursor === null ? {} : { cursor: params.cursor }),
  });
  const parsed = z
    .object({
      hits: z.array(hitSchema),
      scanned: z.number(),
      truncated: z.boolean(),
      nextCursor: z.string().optional(),
      kinds: z.array(z.string()),
    })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "search_shape", operation: "searchOrg" },
    });
  }
  return {
    hits: parsed.data.hits,
    scanned: parsed.data.scanned,
    truncated: parsed.data.truncated,
    nextCursor: parsed.data.nextCursor ?? null,
    kinds: parsed.data.kinds,
  };
}

export function searchErrorCopy(error: AurelithError): string {
  const reason = typeof error.context["reason"] === "string" ? error.context["reason"] : null;
  if (error.code === "DOCUMENT_TOO_LARGE" || reason === "too_many_candidates") {
    return "Too many candidates to rank safely. Add a filter (kind, project or collection) to narrow the set.";
  }
  if (error.code === "AUTH_DENIED") {
    return "You no longer have access to this organization, so nothing can be searched.";
  }
  return error.definition.explanation;
}

/** Pure index movement for ArrowUp/ArrowDown and wraparound. */
export function nextSearchIndex(current: number, length: number, delta: 1 | -1): number {
  if (length === 0) return -1;
  const start = current < 0 ? (delta === 1 ? -1 : 0) : current;
  return (start + delta + length) % length;
}

export function kindRoute(hit: SearchHit): string {
  // The server's path is authoritative for kind → route; collections use the
  // knowledge collection route in this app rather than the server's alias.
  if (hit.kind === "collections") return `/app/knowledge/${encodeURIComponent(hit.id)}`;
  return hit.path;
}

// ---------------------------------------------------------------- incidents

export const INCIDENT_SEVERITIES = ["minor", "major", "critical"] as const;
export const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export interface IncidentRow {
  readonly incidentId: string;
  readonly title: string;
  readonly severity: string;
  readonly status: string;
  readonly affectedServices: readonly string[];
  readonly postmortemUrl: string | null;
  readonly updatedAtMs: number | null;
  readonly timelineLength: number;
}

const incidentRowSchema = z
  .object({
    incidentId: z.string(),
    title: z.string(),
    severity: z.string(),
    status: z.string(),
    affectedServices: z.array(z.string()),
    postmortemUrl: z.string().nullable(),
    updatedAtMs: nullableNumber,
    timelineLength: z.number(),
  })
  .passthrough();

export async function listIncidents(status?: string): Promise<readonly IncidentRow[]> {
  const raw = await callFunction<Record<string, unknown>, unknown>("listIncidents", {
    limit: 50,
    ...(status === undefined || status === "" ? {} : { status }),
  });
  const parsed = z.object({ incidents: z.array(incidentRowSchema) }).passthrough().safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "incidents_shape", operation: "listIncidents" },
    });
  }
  return parsed.data.incidents;
}

export async function createIncident(input: {
  readonly title: string;
  readonly severity: IncidentSeverity;
  readonly status: IncidentStatus;
  readonly affectedServices: readonly string[];
  readonly message: string;
}): Promise<void> {
  await callFunction("createIncident", {
    title: input.title,
    severity: input.severity,
    status: input.status,
    affectedServices: [...input.affectedServices],
    message: input.message,
  });
}

export async function updateIncident(input: {
  readonly incidentId: string;
  readonly status?: IncidentStatus;
  readonly message?: string;
  readonly postmortemUrl?: string;
}): Promise<void> {
  await callFunction("updateIncident", {
    incidentId: input.incidentId,
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.message === undefined ? {} : { message: input.message }),
    ...(input.postmortemUrl === undefined ? {} : { postmortemUrl: input.postmortemUrl }),
  });
}

/** Mirror of the server's `summariseIncidents` for the preview; the HTTP endpoint is authoritative. */
export function summariseForPreview(
  rows: readonly { severity: string; status: string; affectedServices: readonly string[] }[],
): { status: "operational" | "minor" | "major" | "critical"; affectedServices: string[]; activeIncidents: number } {
  const active = rows.filter((row) => row.status !== "resolved");
  const services = new Set<string>();
  const rank = { minor: 1, major: 2, critical: 3 } as const;
  let worst: "operational" | "minor" | "major" | "critical" = "operational";
  for (const row of active) {
    for (const service of row.affectedServices) services.add(service);
    if (row.severity === "minor" || row.severity === "major" || row.severity === "critical") {
      if (worst === "operational" || rank[row.severity] > rank[worst]) worst = row.severity;
    }
  }
  return { status: worst, affectedServices: [...services].sort(), activeIncidents: active.length };
}

// -------------------------------------------------------------- client config

export interface ClientConfig {
  readonly flags: Readonly<Record<string, boolean | string | number>>;
  readonly modelProvider: string;
}

export async function getClientConfig(): Promise<ClientConfig> {
  const raw = await callFunction<Record<string, unknown>, unknown>("getClientConfig", {});
  const parsed = z
    .object({
      flags: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])),
      modelProvider: z.string(),
    })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "client_config_shape", operation: "getClientConfig" },
    });
  }
  return parsed.data;
}

export const FLAG_KEY_PATTERN = /^[a-z][a-z0-9_.]{2,63}$/;

export async function setFeatureFlag(input: {
  readonly key: string;
  readonly value: boolean | string | number;
  readonly isPublic: boolean;
  readonly scope: "platform" | "org";
  readonly orgId?: string;
}): Promise<void> {
  await callFunction("setFeatureFlag", {
    key: input.key,
    value: input.value,
    isPublic: input.isPublic,
    scope: input.scope,
    ...(input.scope === "org" && input.orgId !== undefined ? { orgId: input.orgId } : {}),
  });
}

export const MODEL_PROVIDERS = ["vertex", "openai", "anthropic", "local"] as const;
export type ModelProviderId = (typeof MODEL_PROVIDERS)[number];
export const SECRET_REF_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/;

export async function configureModelProviders(input: {
  readonly providers: readonly {
    readonly provider: ModelProviderId;
    readonly modelId?: string;
    readonly secretRef?: string;
    readonly enabled: boolean;
  }[];
}): Promise<void> {
  await callFunction("configureModelProviders", {
    scope: "platform",
    providers: input.providers.map((entry) => ({
      provider: entry.provider,
      ...(entry.modelId === undefined || entry.modelId === "" ? {} : { modelId: entry.modelId }),
      ...(entry.secretRef === undefined || entry.secretRef === "" ? {} : { secretRef: entry.secretRef }),
      enabled: entry.enabled,
    })),
  });
}
