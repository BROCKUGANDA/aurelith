/** Versioned organization execution policy. Draft changes never affect inference. */
import { z } from "zod";
import { getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { ADMIN_ROLE_KEYS, requireAnyRole, type Caller } from "../lib/authz";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readAuditTail, writeAuditEvent } from "../lib/audit";
import { readNumber } from "../lib/values";

export const POLICY_SCHEMA_VERSION = 1 as const;
export const INFERENCE_PROVIDERS = ["local", "firebase-ai-logic"] as const;
export type InferenceProvider = (typeof INFERENCE_PROVIDERS)[number];
export const DATA_RESIDENCIES = ["any", "local", "us", "eu"] as const;
export type DataResidency = (typeof DATA_RESIDENCIES)[number];
export const RETENTION_MIN_DAYS = 7;
export const RETENTION_MAX_DAYS = 365;
export const DEFAULT_RETENTION_DAYS = 365;

const modelPattern = z.string().trim().min(1).max(128);
export const organizationPolicySchema = z.object({
  schemaVersion: z.literal(POLICY_SCHEMA_VERSION),
  enabled: z.boolean(),
  requireMfa: z.boolean().optional(),
  allowedModes: z.array(z.enum(["local", "cloud", "hybrid"])).min(1).max(3),
  allowedProviders: z.array(z.enum(INFERENCE_PROVIDERS)).min(1).max(2),
  allowedModels: z.array(modelPattern).max(200),
  dataResidency: z.enum(DATA_RESIDENCIES),
  retentionDays: z.number().int().min(RETENTION_MIN_DAYS).max(RETENTION_MAX_DAYS),
}).strict().superRefine((policy, ctx) => {
  if (policy.enabled && policy.allowedModels.length === 0) {
    ctx.addIssue({ code: "custom", message: "enabled policies need at least one allowed model", path: ["allowedModels"] });
  }
  if (new Set(policy.allowedModes).size !== policy.allowedModes.length || new Set(policy.allowedProviders).size !== policy.allowedProviders.length || new Set(policy.allowedModels).size !== policy.allowedModels.length) {
    ctx.addIssue({ code: "custom", message: "allowlists must not contain duplicates" });
  }
  if (policy.allowedModes.some((mode) => mode === "local") && !policy.allowedProviders.includes("local")) {
    ctx.addIssue({ code: "custom", message: "local mode requires the local provider", path: ["allowedProviders"] });
  }
  if (policy.allowedModes.some((mode) => mode !== "local") && !policy.allowedProviders.includes("firebase-ai-logic")) {
    ctx.addIssue({ code: "custom", message: "cloud and hybrid modes require firebase-ai-logic", path: ["allowedProviders"] });
  }
  if (policy.dataResidency === "local" && policy.allowedModes.some((mode) => mode !== "local")) {
    ctx.addIssue({ code: "custom", message: "local residency permits only local mode", path: ["allowedModes"] });
  }
});

export type OrganizationPolicy = z.infer<typeof organizationPolicySchema>;
export const DEFAULT_POLICY: OrganizationPolicy = {
  schemaVersion: POLICY_SCHEMA_VERSION,
  enabled: false,
  requireMfa: false,
  allowedModes: ["local"],
  allowedProviders: ["local"],
  allowedModels: [],
  dataResidency: "any",
  retentionDays: DEFAULT_RETENTION_DAYS,
};

export interface InferencePolicyRequest {
  readonly mode: "local" | "cloud" | "hybrid";
  readonly provider: string;
  readonly modelId: string;
  readonly residency?: string;
}
export type InferencePolicyVerdict =
  | { readonly allowed: true; readonly retentionDays: number; readonly policyVersion: number }
  | { readonly allowed: false; readonly reason: string; readonly policyVersion: number };

export function parsePolicy(value: unknown): OrganizationPolicy | null {
  const parsed = organizationPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Legacy and missing retention normalize to the same bounded platform policy. */
export function normalizeRetentionDays(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, Math.floor(value)))
    : DEFAULT_RETENTION_DAYS;
}

export function evaluateInferencePolicy(
  value: unknown,
  request: InferencePolicyRequest,
  policyVersion = 0,
): InferencePolicyVerdict {
  const deny = (reason: string): InferencePolicyVerdict => ({ allowed: false, reason, policyVersion });
  const policy = parsePolicy(value);
  if (policy === null) return deny("policy_invalid");
  if (!policy.enabled) return deny("policy_disabled");
  if (!policy.allowedModes.includes(request.mode)) return deny("mode_not_allowed");
  if (!(INFERENCE_PROVIDERS as readonly string[]).includes(request.provider)) return deny("invalid_provider");
  const expectedProvider = request.mode === "local" ? "local" : "firebase-ai-logic";
  if (request.provider !== expectedProvider) return deny("provider_mode_mismatch");
  if (!policy.allowedProviders.includes(request.provider)) return deny("provider_not_allowed");
  if (!policy.allowedModels.some((model) => model === request.modelId || model === `${request.provider}:*` || model === "*")) return deny("model_not_allowed");
  const residency = request.residency ?? (request.provider === "local" ? "local" : "us");
  if (policy.dataResidency !== "any" && policy.dataResidency !== residency) return deny("residency_not_allowed");
  return { allowed: true, retentionDays: normalizeRetentionDays(policy.retentionDays), policyVersion };
}

export interface PolicyRecord {
  readonly orgId: string;
  readonly schemaVersion: number;
  readonly version: number;
  readonly policy: OrganizationPolicy;
  readonly publishedVersion: number | null;
  readonly publishedPolicy: OrganizationPolicy | null;
  readonly updatedAtMs: number;
  readonly publishedAtMs: number | null;
}

export interface PolicyWriteResult {
  readonly orgId: string;
  readonly version: number;
  readonly policy: OrganizationPolicy;
  readonly publishedVersion: number | null;
}

const scopeSchema = z.object({ orgId: documentIdSchema() }).strict();
const writeSchema = scopeSchema.extend({
  expectedVersion: z.number().int().min(0),
  policy: organizationPolicySchema,
}).strict();
const publishSchema = scopeSchema.extend({ expectedVersion: z.number().int().min(0) }).strict();

export function policyRef(orgId: string) {
  return getDb().collection("organizations").doc(orgId).collection("policy").doc("current");
}

export function readPolicyRecord(value: Record<string, unknown>, orgId: string): PolicyRecord {
  return {
    orgId,
    schemaVersion: typeof value["schemaVersion"] === "number" ? value["schemaVersion"] : POLICY_SCHEMA_VERSION,
    version: readNumber(value["version"]) ?? 0,
    policy: parsePolicy(value["policy"]) ?? DEFAULT_POLICY,
    publishedVersion: readNumber(value["publishedVersion"]) ?? null,
    publishedPolicy: parsePolicy(value["publishedPolicy"]),
    updatedAtMs: readNumber(value["updatedAtMs"]) ?? 0,
    publishedAtMs: readNumber(value["publishedAtMs"]) ?? null,
  };
}

export function emptyPolicyRecord(orgId: string): PolicyRecord {
  return { orgId, schemaVersion: POLICY_SCHEMA_VERSION, version: 0, policy: DEFAULT_POLICY, publishedVersion: null, publishedPolicy: null, updatedAtMs: 0, publishedAtMs: null };
}

function requireAdmin(caller: Caller, orgId: string): void {
  requireAnyRole(caller, orgId, ADMIN_ROLE_KEYS);
}

function conflict(expected: number, actual: number): never {
  throw new AurelithError("SYNC_CONFLICT", "Policy changed. Reload before saving.", {
    reason: "policy_version_conflict",
    diagnostics: { expectedVersion: expected, currentVersion: actual },
  });
}

function auditPolicy(tx: Parameters<typeof writeAuditEvent>[0], tail: Parameters<typeof writeAuditEvent>[2], input: {
  orgId: string; caller: Caller; action: string; beforeVersion: number; afterVersion: number;
  correlationId: string; ip?: string;
}): void {
  writeAuditEvent(tx, {
    orgId: input.orgId,
    actor: { uid: input.caller.uid, type: "user", roleIds: input.caller.memberships.get(input.orgId)?.roleIds },
    action: input.action,
    targetPath: `organizations/${input.orgId}/policy/current`,
    targetId: "current",
    before: { version: input.beforeVersion },
    after: { version: input.afterVersion },
    correlationId: input.correlationId,
    ...(input.ip === undefined ? {} : { ip: input.ip }),
  }, tail);
}

export const getOrganizationPolicy = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, scopeSchema,
  async ({ caller, data }) => {
    requireAdmin(caller, data.orgId);
    const snap = await policyRef(data.orgId).get();
    return snap.exists ? readPolicyRecord(snap.data() ?? {}, data.orgId) : emptyPolicyRecord(data.orgId);
  });

export const writeOrganizationPolicy = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, writeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    requireAdmin(caller, data.orgId);
    const db = getDb();
    const ref = policyRef(data.orgId);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? readPolicyRecord(snap.data() ?? {}, data.orgId) : emptyPolicyRecord(data.orgId);
      if (data.expectedVersion !== current.version) conflict(data.expectedVersion, current.version);
      const version = current.version + 1;
      const now = new Date(nowMs);
      const tail = await readAuditTail(tx, data.orgId);
      tx.set(ref, {
        orgId: data.orgId, schemaVersion: POLICY_SCHEMA_VERSION, version, policy: data.policy,
        publishedVersion: current.publishedVersion, publishedPolicy: current.publishedPolicy ?? null,
        updatedAt: now, updatedAtMs: nowMs,
        ...(current.publishedAtMs === null ? {} : { publishedAtMs: current.publishedAtMs }),
      }, { merge: true });
      auditPolicy(tx, tail, { orgId: data.orgId, caller, action: "organization.policy.written", beforeVersion: current.version, afterVersion: version, correlationId, ...(ip === undefined ? {} : { ip }) });
      return { orgId: data.orgId, version, policy: data.policy, publishedVersion: current.publishedVersion };
    });
  });

export const publishOrganizationPolicy = defineCallable({ timeoutSeconds: 30, consumeAppCheckToken: true }, publishSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    requireAdmin(caller, data.orgId);
    const db = getDb();
    const ref = policyRef(data.orgId);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? readPolicyRecord(snap.data() ?? {}, data.orgId) : emptyPolicyRecord(data.orgId);
      if (data.expectedVersion !== current.version) conflict(data.expectedVersion, current.version);
      if (current.publishedVersion === current.version) {
        throw new AurelithError("SYNC_CONFLICT", "This policy version is already published.", { reason: "policy_already_published" });
      }
      const version = current.version + 1;
      const now = new Date(nowMs);
      const tail = await readAuditTail(tx, data.orgId);
      tx.set(ref, {
        orgId: data.orgId, schemaVersion: POLICY_SCHEMA_VERSION, version,
        publishedVersion: version, publishedPolicy: current.policy,
        publishedAt: now, publishedAtMs: nowMs, updatedAt: now, updatedAtMs: nowMs,
      }, { merge: true });
      auditPolicy(tx, tail, { orgId: data.orgId, caller, action: "organization.policy.published", beforeVersion: current.version, afterVersion: version, correlationId, ...(ip === undefined ? {} : { ip }) });
      return { orgId: data.orgId, version, policy: current.policy, publishedVersion: version };
    });
  });

/** Authoritative runtime read. Callers must not accept a policy supplied by a client. */
export async function readPublishedPolicy(orgId: string): Promise<{ policy: OrganizationPolicy | null; version: number }> {
  const snap = await policyRef(orgId).get();
  if (!snap.exists) return { policy: null, version: 0 };
  const record = readPolicyRecord(snap.data() ?? {}, orgId);
  return { policy: record.publishedVersion === null ? null : record.publishedPolicy, version: record.publishedVersion ?? 0 };
}
