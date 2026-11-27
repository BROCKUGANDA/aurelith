"use client";

/**
 * Organization administration + integrations transport.
 *
 * Reads go through Firestore where the rules allow a member read (org document,
 * custom roles, teams, collection shares) and through paginated callables where
 * a raw read would leak data (member emails). Every mutation is a callable; the
 * server authorises and its typed error is surfaced verbatim.
 */

import { z } from "zod";
import { collection, doc, getDoc, getDocs } from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { callFunction } from "@/lib/firebase/functions";
import type { CustomRoleDefinition } from "@/lib/organization/model";

export const ADMIN_BACKEND_CONFIGURED = isFirebaseConfigured;

/** Local demo mode has no Firebase project, so no callable can answer. */
export class BackendUnavailableError extends AurelithError {
  constructor(operation: string) {
    super("INTERNAL_ERROR", {
      context: {
        reason: "firebase_not_configured",
        operation,
        explanation:
          "This workspace runs without a Firebase project. Administration actions need the deployed callables.",
      },
    });
  }
}

function requireBackend(operation: string): void {
  if (!ADMIN_BACKEND_CONFIGURED) throw new BackendUnavailableError(operation);
}

const timestampToMs = (value: unknown): number | null => {
  if (typeof value !== "object" || value === null) return null;
  const millis = Reflect.get(value, "toMillis");
  return typeof millis === "function" ? (millis.call(value) as number) : null;
};

// ---------------------------------------------------------------- org doc

export interface OrgRecord {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  readonly plan: string;
  readonly seatLimit: number;
  readonly memberCount: number;
  readonly status: string;
  readonly retentionDays: number;
  readonly pendingDeletion: boolean;
  readonly deletionScheduledAtMs: number | null;
  readonly ssoEnforced: boolean;
  readonly dataResidency: string | null;
}

export async function fetchOrg(orgId: string): Promise<OrgRecord> {
  requireBackend("organizations.get");
  const snap = await getDoc(doc(getFirestoreDb(), "organizations", orgId));
  if (!snap.exists()) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: { reason: "org_missing" },
    });
  }
  const data = snap.data();
  const sso = data["sso"];
  return {
    orgId,
    name: typeof data["name"] === "string" ? data["name"] : "Workspace",
    slug: typeof data["slug"] === "string" ? data["slug"] : orgId,
    plan: typeof data["plan"] === "string" ? data["plan"] : "free",
    seatLimit: typeof data["seatLimit"] === "number" ? data["seatLimit"] : 0,
    memberCount: typeof data["memberCount"] === "number" ? data["memberCount"] : 0,
    status: typeof data["status"] === "string" ? data["status"] : "active",
    retentionDays: typeof data["retentionDays"] === "number" ? data["retentionDays"] : 90,
    pendingDeletion: data["status"] === "pendingDeletion",
    deletionScheduledAtMs: timestampToMs(data["deletionScheduledAt"]),
    ssoEnforced: typeof sso === "object" && sso !== null && Reflect.get(sso, "enforced") === true,
    dataResidency: typeof data["dataResidency"] === "string" ? data["dataResidency"] : null,
  };
}

export async function updateRetentionDays(orgId: string, retentionDays: number): Promise<void> {
  requireBackend("organizations.retention");
  const { updateDoc } = await import("firebase/firestore");
  await updateDoc(doc(getFirestoreDb(), "organizations", orgId), {
    retentionDays,
    updatedAt: new Date(),
  });
}

// ---------------------------------------------------------------- members

export interface MemberRow {
  readonly memberId: string;
  readonly uid: string | null;
  readonly email: string | null;
  readonly roleIds: readonly string[];
  readonly status: string;
  readonly invitationExpiresAtMs: number | null;
}

const memberRowSchema = z
  .object({
    memberId: z.string(),
    uid: z.string().nullable(),
    email: z.string().nullable(),
    roleIds: z.array(z.string()),
    status: z.string(),
    invitationExpiresAtMs: z.number().nullable(),
  })
  .passthrough();

const memberPageSchema = z
  .object({
    orgId: z.string(),
    members: z.array(memberRowSchema),
    nextCursor: z.string().nullable(),
  })
  .passthrough();

export interface MemberPage {
  readonly members: readonly MemberRow[];
  readonly nextCursor: string | null;
}

export async function listMemberPage(params: {
  readonly orgId: string;
  readonly pageSize?: number;
  readonly cursor?: string | null;
  readonly status?: string;
}): Promise<MemberPage> {
  requireBackend("listMembers");
  const raw = await callFunction<Record<string, unknown>, unknown>("listMembers", {
    orgId: params.orgId,
    pageSize: params.pageSize ?? 25,
    ...(params.cursor === undefined || params.cursor === null ? {} : { cursor: params.cursor }),
    ...(params.status === undefined ? {} : { status: params.status }),
  });
  const parsed = memberPageSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "list_members_shape", operation: "listMembers" },
    });
  }
  return { members: parsed.data.members, nextCursor: parsed.data.nextCursor };
}

const inviteResultSchema = z
  .object({
    invitationId: z.string().optional(),
    expiresAtMs: z.number().optional(),
    orgId: z.string().optional(),
  })
  .passthrough();

export async function inviteMember(params: {
  readonly orgId: string;
  readonly email: string;
  readonly roleIds: readonly string[];
}): Promise<{ invitationId: string | null; expiresAtMs: number | null }> {
  requireBackend("inviteMember");
  const raw = await callFunction<Record<string, unknown>, unknown>("inviteMember", {
    orgId: params.orgId,
    email: params.email,
    roleIds: [...params.roleIds],
  });
  const parsed = inviteResultSchema.safeParse(raw);
  return {
    invitationId: parsed.success ? (parsed.data.invitationId ?? null) : null,
    expiresAtMs: parsed.success ? (parsed.data.expiresAtMs ?? null) : null,
  };
}

/**
 * Mirrors the server's typed last-owner refusal so the UI can explain it before
 * and after the call. The server remains the authority.
 */
export function describeMemberError(error: AurelithError, _fallback: string): string {
  const reason = typeof error.context?.["reason"] === "string" ? error.context["reason"] : null;
  if (reason === "last_owner") {
    return "Refused: the organization must keep one active owner. Transfer ownership first.";
  }
  if (reason === "new_owner_not_member" || reason === "target_not_active") {
    return "Refused: the new owner must be an active member of this organization.";
  }
  if (error.code === "AUTH_DENIED") {
    return "Your roles do not permit this action. The server refused it.";
  }
  return error.definition.explanation;
}

export async function setMemberRoles(params: {
  readonly orgId: string;
  readonly memberUid: string;
  readonly roleIds: readonly string[];
}): Promise<void> {
  requireBackend("setMemberRoles");
  await callFunction("setMemberRoles", {
    orgId: params.orgId,
    memberUid: params.memberUid,
    roleIds: [...params.roleIds],
  });
}

export async function removeMember(orgId: string, memberUid: string): Promise<void> {
  requireBackend("removeMember");
  await callFunction("removeMember", { orgId, memberUid });
}

export async function transferOwnership(orgId: string, newOwnerUid: string): Promise<void> {
  requireBackend("transferOwnership");
  await callFunction("transferOwnership", { orgId, newOwnerUid });
}

// ---------------------------------------------------------------- roles

export async function listCustomRoles(orgId: string): Promise<readonly CustomRoleDefinition[]> {
  requireBackend("roles.list");
  const snap = await getDocs(collection(getFirestoreDb(), "organizations", orgId, "roles"));
  return snap.docs.map((roleDoc) => {
    const data = roleDoc.data();
    // Authorization reads permissionKeys, never the obsolete permissions field.
    const permissions = Array.isArray(data["permissionKeys"])
      ? (data["permissionKeys"] as unknown[]).filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [];
    const roleId = typeof data["roleId"] === "string" ? data["roleId"] : roleDoc.id;
    return {
      roleId,
      key: typeof data["key"] === "string" ? data["key"] : roleId,
      name: typeof data["name"] === "string" ? data["name"] : roleDoc.id,
      permissions,
    };
  });
}

export async function createCustomRole(params: {
  readonly orgId: string;
  readonly key: string;
  readonly name: string;
  readonly permissionKeys: readonly string[];
}): Promise<void> {
  requireBackend("createCustomRole");
  await callFunction("createCustomRole", {
    orgId: params.orgId,
    key: params.key,
    name: params.name,
    permissionKeys: [...params.permissionKeys],
  });
}

export async function updateCustomRole(params: {
  readonly orgId: string;
  readonly roleId: string;
  readonly name: string;
  readonly permissionKeys: readonly string[];
}): Promise<void> {
  requireBackend("updateCustomRole");
  await callFunction("updateCustomRole", {
    orgId: params.orgId,
    roleId: params.roleId,
    name: params.name,
    permissionKeys: [...params.permissionKeys],
  });
}

export async function deleteCustomRole(orgId: string, roleId: string): Promise<void> {
  requireBackend("deleteCustomRole");
  await callFunction("deleteCustomRole", { orgId, roleId });
}

// ---------------------------------------------------------------- teams

export interface TeamRecord {
  readonly teamId: string;
  readonly name: string;
  readonly description: string | null;
  readonly memberUids: readonly string[];
}

export async function listTeams(orgId: string): Promise<readonly TeamRecord[]> {
  requireBackend("teams.list");
  const snap = await getDocs(collection(getFirestoreDb(), "organizations", orgId, "teams"));
  return snap.docs.map((teamDoc) => {
    const data = teamDoc.data();
    const memberUids = Array.isArray(data["memberUids"])
      ? (data["memberUids"] as unknown[]).filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [];
    return {
      teamId: teamDoc.id,
      name: typeof data["name"] === "string" ? data["name"] : teamDoc.id,
      description: typeof data["description"] === "string" ? data["description"] : null,
      memberUids,
    };
  });
}

export async function createTeam(params: {
  readonly orgId: string;
  readonly name: string;
  readonly description?: string;
  readonly memberUids?: readonly string[];
}): Promise<void> {
  requireBackend("createTeam");
  await callFunction("createTeam", {
    orgId: params.orgId,
    name: params.name,
    ...(params.description === undefined ? {} : { description: params.description }),
    ...(params.memberUids === undefined
      ? {}
      : { memberUids: [...params.memberUids] }),
  });
}

export async function updateTeam(params: {
  readonly orgId: string;
  readonly teamId: string;
  readonly name?: string;
  readonly description?: string;
}): Promise<void> {
  requireBackend("updateTeam");
  await callFunction("updateTeam", {
    orgId: params.orgId,
    teamId: params.teamId,
    ...(params.name === undefined ? {} : { name: params.name }),
    ...(params.description === undefined ? {} : { description: params.description }),
  });
}

export async function deleteTeam(orgId: string, teamId: string): Promise<void> {
  requireBackend("deleteTeam");
  await callFunction("deleteTeam", { orgId, teamId });
}

export async function addTeamMembers(
  orgId: string,
  teamId: string,
  memberUids: readonly string[],
): Promise<void> {
  requireBackend("addTeamMembers");
  await callFunction("addTeamMembers", { orgId, teamId, memberUids: [...memberUids] });
}

export async function removeTeamMembers(
  orgId: string,
  teamId: string,
  memberUids: readonly string[],
): Promise<void> {
  requireBackend("removeTeamMembers");
  await callFunction("removeTeamMembers", { orgId, teamId, memberUids: [...memberUids] });
}

// ---------------------------------------------------------------- audit

export interface ActivityRow {
  readonly eventId: string;
  readonly actorUid: string | null;
  readonly actorType: string;
  readonly action: string;
  readonly targetType: string;
  readonly occurredAtIso: string | null;
}

const activitySchema = z
  .object({
    activity: z.array(
      z
        .object({
          eventId: z.string(),
          actorUid: z.string().nullable(),
          actorType: z.string(),
          action: z.string(),
          targetType: z.string(),
          occurredAtIso: z.string().nullable(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export async function listOrgActivity(orgId: string, limit = 50): Promise<readonly ActivityRow[]> {
  requireBackend("listOrgActivity");
  const raw = await callFunction<Record<string, unknown>, unknown>("listOrgActivity", {
    orgId,
    limit,
  });
  const parsed = activitySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "activity_shape", operation: "listOrgActivity" },
    });
  }
  return parsed.data.activity;
}

// ---------------------------------------------------------------- usage

export interface UsageRecord {
  readonly scope: "org" | "user";
  readonly period: string;
  readonly metrics: Readonly<Record<string, number>>;
  readonly total: number;
  readonly usageUpdatedAtMs: number | null;
}

const usageSchema = z
  .object({
    scope: z.enum(["org", "user"]),
    period: z.string(),
    metrics: z.record(z.string(), z.number()),
    total: z.number(),
    usageUpdatedAtMs: z.number().nullable(),
  })
  .passthrough();

export function currentPeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export async function fetchUsageSummary(orgId: string, period: string): Promise<UsageRecord> {
  requireBackend("getUsageSummary");
  const raw = await callFunction<Record<string, unknown>, unknown>("getUsageSummary", {
    orgId,
    period,
  });
  const parsed = usageSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "usage_shape", operation: "getUsageSummary" },
    });
  }
  return {
    scope: parsed.data.scope,
    period: parsed.data.period,
    metrics: parsed.data.metrics,
    total: parsed.data.total,
    usageUpdatedAtMs: parsed.data.usageUpdatedAtMs,
  };
}

// ---------------------------------------------------------------- SSO/domains

export interface DomainClaimInstructions {
  readonly orgId: string;
  readonly domain: string;
  readonly method: "dns_txt" | "https_file";
  readonly dnsRecordName: string;
  readonly dnsRecordValue: string;
  readonly httpsUrl: string;
}

const domainClaimSchema = z.object({
  orgId: z.string(), domain: z.string(), method: z.enum(["dns_txt", "https_file"]),
  dnsRecordName: z.string(), dnsRecordValue: z.string(), httpsUrl: z.string(),
}).passthrough();

export async function claimDomain(orgId: string, domain: string): Promise<DomainClaimInstructions> {
  requireBackend("claimDomain");
  const raw = await callFunction<Record<string, unknown>, unknown>("claimDomain", { orgId, domain: domain.trim().toLowerCase() });
  const parsed = domainClaimSchema.safeParse(raw);
  if (!parsed.success) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "domain_claim_shape" } });
  return parsed.data;
}

export async function verifyDomainClaim(orgId: string, domain: string): Promise<{ verified: boolean }> {
  requireBackend("verifyDomainClaim");
  const raw = await callFunction<Record<string, unknown>, unknown>("verifyDomainClaim", { orgId, domain: domain.trim().toLowerCase() });
  const parsed = z.object({ verified: z.boolean() }).passthrough().safeParse(raw);
  if (!parsed.success) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "domain_verification_shape" } });
  return parsed.data;
}

export async function removeDomainClaim(orgId: string, domain: string): Promise<void> {
  requireBackend("removeDomainClaim");
  await callFunction("removeDomainClaim", { orgId, domain: domain.trim().toLowerCase() });
}

const ssoConfigurationSchema = z.union([
  z.object({ configured: z.literal(false) }),
  z.object({
    configured: z.literal(true),
    issuer: z.string(),
    clientId: z.string(),
    allowedDomains: z.array(z.string()),
    enforced: z.boolean(),
    hasSecretRef: z.boolean(),
    subjectBindingCount: z.number().int().nonnegative(),
  }),
]);

export async function getSsoConfiguration(orgId: string): Promise<z.infer<typeof ssoConfigurationSchema>> {
  requireBackend("getSsoConfiguration");
  const raw = await callFunction<Record<string, unknown>, unknown>("getSsoConfiguration", { orgId });
  const parsed = ssoConfigurationSchema.safeParse(raw);
  if (!parsed.success) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "sso_configuration_shape" } });
  return parsed.data;
}

export async function configureSso(input: {
  readonly orgId: string; readonly issuer: string; readonly clientId: string;
  readonly secretRef: string; readonly allowedDomains: readonly string[]; readonly enforced: boolean;
}): Promise<void> {
  requireBackend("configureSso");
  await callFunction("configureSso", { ...input, allowedDomains: [...input.allowedDomains] });
}

// ---------------------------------------------------------------- shares

export type ShareAccess = "view" | "edit";

export interface ShareEntry {
  readonly key: string;
  readonly kind: "user" | "team";
  readonly targetId: string;
  readonly access: ShareAccess;
  readonly grantedBy: string | null;
  readonly grantedAtMs: number | null;
}

export async function readCollectionShares(
  collectionId: string,
): Promise<{ readonly orgId: string | null; readonly shares: readonly ShareEntry[] }> {
  requireBackend("collections.shares");
  const snap = await getDoc(doc(getFirestoreDb(), "collections", collectionId));
  if (!snap.exists()) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: { reason: "collection_missing" },
    });
  }
  const data = snap.data();
  const rawShares = data["shares"];
  const shares: ShareEntry[] = [];
  if (typeof rawShares === "object" && rawShares !== null) {
    for (const [key, value] of Object.entries(rawShares as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) continue;
      const kind = key.startsWith("user_") ? "user" : key.startsWith("team_") ? "team" : null;
      if (kind === null) continue;
      const access = Reflect.get(value, "access");
      shares.push({
        key,
        kind,
        targetId: key.slice(kind === "user" ? "user_".length : "team_".length),
        access: access === "edit" ? "edit" : "view",
        grantedBy:
          typeof Reflect.get(value, "grantedBy") === "string"
            ? (Reflect.get(value, "grantedBy") as string)
            : null,
        grantedAtMs: timestampToMs(Reflect.get(value, "grantedAt")),
      });
    }
  }
  return {
    orgId: typeof data["orgId"] === "string" ? data["orgId"] : null,
    shares,
  };
}

export async function shareCollection(params: {
  readonly collectionId: string;
  readonly target: { readonly kind: "user" | "team"; readonly id: string };
  readonly access: ShareAccess;
}): Promise<void> {
  requireBackend("shareCollection");
  await callFunction("shareCollection", {
    collectionId: params.collectionId,
    target: { kind: params.target.kind, id: params.target.id },
    access: params.access,
  });
}

export async function revokeShare(params: {
  readonly collectionId: string;
  readonly target: { readonly kind: "user" | "team"; readonly id: string };
}): Promise<void> {
  requireBackend("revokeShare");
  await callFunction("revokeShare", {
    collectionId: params.collectionId,
    target: { kind: params.target.kind, id: params.target.id },
  });
}

// ---------------------------------------------------------------- integrations

export type IntegrationProvider = "slack" | "github" | "http" | "webhook_out";

export interface IntegrationRecord {
  readonly integrationId: string;
  readonly provider: IntegrationProvider;
  readonly status: string;
  readonly capabilities: readonly string[];
  readonly config: Readonly<Record<string, unknown>>;
  readonly providerRef: string | null;
  readonly identityRef: string | null;
  readonly hasSecret: boolean;
  readonly lastCheckAtMs: number | null;
  readonly lastErrorCode: string | null;
  readonly consecutiveFailures: number;
  readonly circuitOpenUntilMs: number | null;
}

const integrationSchema = z
  .object({
    integrationId: z.string(),
    provider: z.enum(["slack", "github", "http", "webhook_out"]),
    status: z.string(),
    capabilities: z.array(z.string()),
    config: z.record(z.string(), z.unknown()),
    providerRef: z.string().nullable(),
    identityRef: z.string().nullable(),
    hasSecret: z.boolean(),
    lastCheckAtMs: z.number().nullable(),
    lastErrorCode: z.string().nullable(),
    consecutiveFailures: z.number(),
    circuitOpenUntilMs: z.number().nullable(),
  })
  .passthrough();

export async function listIntegrations(orgId: string): Promise<readonly IntegrationRecord[]> {
  requireBackend("listIntegrations");
  const raw = await callFunction<Record<string, unknown>, unknown>("listIntegrations", { orgId });
  const parsed = z
    .object({ integrations: z.array(integrationSchema) })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "integration_shape", operation: "listIntegrations" },
    });
  }
  return parsed.data.integrations;
}

export interface BeginConnectResult {
  readonly state: string;
  readonly mode: "oauth" | "secret";
  readonly authorizeUrl: string | null;
  readonly expiresAtMs: number;
}

export async function beginIntegrationConnect(
  orgId: string,
  providerId: IntegrationProvider,
  redirectUri: string,
): Promise<BeginConnectResult> {
  requireBackend("beginIntegrationConnect");
  const raw = await callFunction<Record<string, unknown>, unknown>("beginIntegrationConnect", {
    orgId,
    providerId,
    redirectUri,
  });
  const parsed = z
    .object({
      state: z.string(),
      mode: z.enum(["oauth", "secret"]),
      authorizeUrl: z.string().nullable(),
      expiresAtMs: z.number(),
    })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "begin_connect_shape", operation: "beginIntegrationConnect" },
    });
  }
  return parsed.data;
}

export async function completeIntegration(params: {
  readonly orgId: string;
  readonly providerId: IntegrationProvider;
  readonly state: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly code?: string;
  readonly secret?: string;
}): Promise<{ readonly integrationId: string | null; readonly status: string | null }> {
  requireBackend("completeIntegrationCallback");
  const raw = await callFunction<Record<string, unknown>, unknown>(
    "completeIntegrationCallback",
    {
      orgId: params.orgId,
      providerId: params.providerId,
      state: params.state,
      config: params.config,
      ...(params.code === undefined ? {} : { code: params.code }),
      ...(params.secret === undefined ? {} : { secret: params.secret }),
    },
  );
  const parsed = z
    .object({
      integrationId: z.string().optional(),
      status: z.string().optional(),
    })
    .passthrough()
    .safeParse(raw);
  return {
    integrationId: parsed.success ? (parsed.data.integrationId ?? null) : null,
    status: parsed.success ? (parsed.data.status ?? null) : null,
  };
}

export interface HealthOutcome {
  readonly integrationId: string;
  readonly skipped: boolean;
  readonly ok: boolean;
  readonly errorCode: string | null;
  readonly circuitOpenUntilMs: number | null;
  readonly consecutiveFailures: number | null;
}

const healthOutcomeSchema = z
  .object({
    integrationId: z.string(),
    skipped: z.boolean(),
    ok: z.boolean(),
    errorCode: z.string().optional(),
    circuitOpenUntilMs: z.number().nullable(),
    consecutiveFailures: z.number().optional(),
  })
  .passthrough();

export async function testIntegration(
  orgId: string,
  integrationId: string,
): Promise<HealthOutcome> {
  requireBackend("testIntegration");
  const raw = await callFunction<Record<string, unknown>, unknown>("testIntegration", {
    orgId,
    integrationId,
  });
  const parsed = healthOutcomeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "health_shape", operation: "testIntegration" },
    });
  }
  return {
    integrationId: parsed.data.integrationId,
    skipped: parsed.data.skipped,
    ok: parsed.data.ok,
    errorCode: parsed.data.errorCode ?? null,
    circuitOpenUntilMs: parsed.data.circuitOpenUntilMs,
    consecutiveFailures: parsed.data.consecutiveFailures ?? null,
  };
}

export async function disconnectIntegration(params: {
  readonly orgId: string;
  readonly integrationId: string;
  readonly reason: string;
}): Promise<{ readonly revoked: boolean; readonly secretDeleted: boolean }> {
  requireBackend("disconnectIntegration");
  const raw = await callFunction<Record<string, unknown>, unknown>("disconnectIntegration", {
    orgId: params.orgId,
    integrationId: params.integrationId,
    reason: params.reason,
  });
  const parsed = z
    .object({ revoked: z.boolean().optional(), secretDeleted: z.boolean().optional() })
    .passthrough()
    .safeParse(raw);
  return {
    revoked: parsed.success ? (parsed.data.revoked ?? false) : false,
    secretDeleted: parsed.success ? (parsed.data.secretDeleted ?? false) : false,
  };
}

export interface IntegrationHealthRow {
  readonly integrationId: string;
  readonly provider: string;
  readonly status: string;
  readonly lastCheckAtMs: number | null;
  readonly lastErrorCode: string | null;
  readonly circuit: string;
}

export async function listIntegrationHealth(orgId: string): Promise<readonly IntegrationHealthRow[]> {
  requireBackend("listIntegrationHealth");
  const raw = await callFunction<Record<string, unknown>, unknown>("listIntegrationHealth", {
    orgId,
  });
  const parsed = z
    .object({
      health: z.array(
        z
          .object({
            integrationId: z.string(),
            provider: z.string(),
            status: z.string(),
            lastCheckAtMs: z.number().nullable(),
            lastErrorCode: z.string().nullable(),
            circuit: z.string(),
          })
          .passthrough(),
      ),
    })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "health_list_shape", operation: "listIntegrationHealth" },
    });
  }
  return parsed.data.health;
}
