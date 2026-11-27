/**
 * Domain claims: the only way an organization's `domainClaims` map is written.
 *
 * `organizations/{orgId}.domainClaims` is **server-written only** (see
 * `firestore.rules`): a client may not add, edit or delete a claim. That closes
 * the account-takeover path where an org admin simply asserts
 * `{verified:true}` for `victim.com` and then points enterprise SSO at their own
 * IdP — `configureSso` now also requires the structural provenance fields only
 * a verification run writes (`verifiedAtMs`, `method`, `tokenHash`).
 *
 * Lifecycle:
 *   claimDomain   → `{verified:false, method, tokenHash, requestedAtMs, requestedBy}`
 *   verifyDomainClaim → DNS TXT (`_aurelith-verification.<domain>`) or
 *                        `https://<domain>/.well-known/aurelith-verification.txt`
 *   removeDomainClaim → refused while an SSO config references the domain.
 *
 * Tokens are 32 random bytes (base64url, 43 chars). Only `sha256` of the exact
 * record content (`aurelith-verify=<token>`) is stored; the token is returned
 * exactly once, in the claim response. Verification hashes what it reads and
 * compares, so the secret never needs to be persisted.
 */
import { randomBytes } from "node:crypto";
import { resolveTxt as dnsResolveTxt } from "node:dns/promises";
import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent, sha256Hex } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { ADMIN_ROLE_KEYS, requireAnyRole } from "../lib/authz";
import { documentIdSchema } from "../lib/validation";
import { consumeRateLimit } from "../guards/rate-limit";
import { readMillis, readString } from "../lib/values";

export const MAX_DOMAIN_CLAIMS = 10;
export const CLAIM_TOKEN_BYTES = 32;
export const TXT_RECORD_NAME_PREFIX = "_aurelith-verification";
export const TXT_RECORD_VALUE_PREFIX = "aurelith-verify=";
export const HTTPS_WELL_KNOWN_PATH = "/.well-known/aurelith-verification.txt";
export const MAX_VERIFICATION_BODY_BYTES = 4_096;

export const CLAIM_METHODS = ["dns_txt", "https_file"] as const;
export type ClaimMethod = (typeof CLAIM_METHODS)[number];

export function isClaimMethod(value: unknown): value is ClaimMethod {
  return typeof value === "string" && (CLAIM_METHODS as readonly string[]).includes(value);
}

/** Same character set as `emailDomain` in `sso/oidc.ts`. */
export const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Lowercases, strips one trailing root dot, and rejects anything but a DNS name. */
export function normaliseDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, "");
  if (trimmed.length < 3 || trimmed.length > 253 || !DOMAIN_PATTERN.test(trimmed)) {
    throw new AurelithError("DOCUMENT_INVALID", "Domain is not a valid DNS name.", {
      reason: "domain_invalid",
      diagnostics: { domain: trimmed.slice(0, 253) },
    });
  }
  return trimmed;
}

export function verificationTxtName(domain: string): string {
  return `${TXT_RECORD_NAME_PREFIX}.${domain}`;
}

export function verificationTxtValue(token: string): string {
  return `${TXT_RECORD_VALUE_PREFIX}${token}`;
}

export function verificationHttpsUrl(domain: string): string {
  return `https://${domain}${HTTPS_WELL_KNOWN_PATH}`;
}

export interface DomainClaimRecord {
  readonly verified: boolean;
  readonly method: ClaimMethod;
  readonly tokenHash: string;
  readonly requestedAtMs?: number;
  readonly requestedBy?: string;
  readonly verifiedAtMs?: number;
  readonly verifiedBy?: string;
}

export function readDomainClaim(value: unknown): DomainClaimRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const method = record["method"];
  const tokenHash = readString(record["tokenHash"]);
  if (!isClaimMethod(method) || tokenHash === undefined) return null;
  const requestedAtMs = readMillis(record["requestedAtMs"]);
  const requestedBy = readString(record["requestedBy"]);
  const verifiedAtMs = readMillis(record["verifiedAtMs"]);
  const verifiedBy = readString(record["verifiedBy"]);
  return {
    verified: record["verified"] === true,
    method,
    tokenHash,
    ...(requestedAtMs === undefined ? {} : { requestedAtMs }),
    ...(requestedBy === undefined ? {} : { requestedBy }),
    ...(verifiedAtMs === undefined ? {} : { verifiedAtMs }),
    ...(verifiedBy === undefined ? {} : { verifiedBy }),
  };
}

/**
 * Structural gate used by `configureSso` and `assertEmailDomainAllowed`: the
 * claim must carry the provenance a server-side verification writes, so a bare
 * `{verified:true}` (legacy or hand-written) never authorizes SSO.
 */
export function isVerifiedDomainClaim(value: unknown): boolean {
  const claim = readDomainClaim(value);
  if (claim === null || claim.verified !== true) return false;
  return (
    /^[0-9a-f]{64}$/.test(claim.tokenHash) &&
    typeof claim.verifiedAtMs === "number" &&
    claim.verifiedAtMs > 0
  );
}

export function readDomainClaims(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

// ---------------------------------------------------------------------------
// Verification I/O (injectable; tests never touch the network)
// ---------------------------------------------------------------------------

export type TxtResolver = (name: string) => Promise<string[][]>;
export type FetchLike = typeof fetch;

export interface DomainVerifier {
  readonly resolveTxt: TxtResolver;
  readonly fetchImpl: FetchLike;
}

let verifierOverride: Partial<DomainVerifier> | null = null;

/** Test seam for outbound DNS / HTTP used by `verifyDomainClaim`. */
export function setDomainVerifierForTests(next: Partial<DomainVerifier> | null): void {
  verifierOverride = next;
}

function verifier(): DomainVerifier {
  return {
    resolveTxt: verifierOverride?.resolveTxt ?? ((name: string) => dnsResolveTxt(name)),
    fetchImpl: verifierOverride?.fetchImpl ?? fetch,
  };
}

export type VerificationFailureReason =
  | "dns_lookup_failed"
  | "dns_record_mismatch"
  | "https_fetch_failed"
  | "https_content_mismatch";

export type VerificationOutcome =
  | { readonly verified: true }
  | { readonly verified: false; readonly reason: VerificationFailureReason };

/** Looks for a TXT record whose full value hashes to the stored token hash. */
export async function evaluateDnsTxt(params: {
  domain: string;
  tokenHash: string;
  resolveTxt: TxtResolver;
}): Promise<VerificationOutcome> {
  let records: string[][];
  try {
    records = await params.resolveTxt(verificationTxtName(params.domain));
  } catch {
    return { verified: false, reason: "dns_lookup_failed" };
  }
  // `resolveTxt` splits long values into chunks; a TXT record is their join.
  const joined = records.map((chunks) => chunks.join(""));
  if (joined.some((record) => sha256Hex(record.trim()) === params.tokenHash)) {
    return { verified: true };
  }
  return { verified: false, reason: "dns_record_mismatch" };
}

/** Fetches the well-known file over https and compares its hash. */
export async function evaluateHttpsFile(params: {
  domain: string;
  tokenHash: string;
  fetchImpl: FetchLike;
}): Promise<VerificationOutcome> {
  let response: Response;
  try {
    response = await params.fetchImpl(verificationHttpsUrl(params.domain), {
      method: "GET",
      headers: { accept: "text/plain" },
      redirect: "follow",
    });
  } catch {
    return { verified: false, reason: "https_fetch_failed" };
  }
  if (!response.ok) {
    return { verified: false, reason: "https_fetch_failed" };
  }
  const body = await response.text().catch(() => "");
  if (body.length === 0 || body.length > MAX_VERIFICATION_BODY_BYTES) {
    return { verified: false, reason: "https_content_mismatch" };
  }
  if (sha256Hex(body.trim()) !== params.tokenHash) {
    return { verified: false, reason: "https_content_mismatch" };
  }
  return { verified: true };
}

export async function runVerification(params: {
  domain: string;
  tokenHash: string;
  method: ClaimMethod;
}): Promise<VerificationOutcome> {
  const io = verifier();
  return params.method === "dns_txt"
    ? evaluateDnsTxt({ domain: params.domain, tokenHash: params.tokenHash, resolveTxt: io.resolveTxt })
    : evaluateHttpsFile({ domain: params.domain, tokenHash: params.tokenHash, fetchImpl: io.fetchImpl });
}

// ---------------------------------------------------------------------------
// Callables
// ---------------------------------------------------------------------------

const claimSchema = z
  .object({
    orgId: documentIdSchema(),
    domain: z.string().trim().min(3).max(253),
    method: z.enum(CLAIM_METHODS).optional(),
  })
  .strict();

const verifySchema = z
  .object({
    orgId: documentIdSchema(),
    domain: z.string().trim().min(3).max(253),
    method: z.enum(CLAIM_METHODS).optional(),
  })
  .strict();

const removeSchema = z.object({ orgId: documentIdSchema(), domain: z.string().trim().min(3).max(253) }).strict();

function orgRef(orgId: string) {
  return getDb().collection(Collections.organizations).doc(orgId);
}

export const claimDomain = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  claimSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const domain = normaliseDomain(data.domain);
    const method: ClaimMethod = data.method ?? "dns_txt";
    await consumeRateLimit({ tier: "callable.write", uid: caller.uid, orgId: data.orgId, nowMs });

    const token = randomBytes(CLAIM_TOKEN_BYTES).toString("base64url");
    const record: DomainClaimRecord = {
      verified: false,
      method,
      tokenHash: sha256Hex(verificationTxtValue(token)),
      requestedAtMs: nowMs,
      requestedBy: caller.uid,
    };

    const ref = orgRef(data.orgId);
    await getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_not_found" });
      }
      const claims = readDomainClaims(snap.get("domainClaims"));
      if (claims[domain] === undefined && Object.keys(claims).length >= MAX_DOMAIN_CLAIMS) {
        throw new AurelithError("DOCUMENT_INVALID", "Domain claim limit reached for this organization.", {
          reason: "domain_claim_limit",
          diagnostics: { limit: MAX_DOMAIN_CLAIMS },
        });
      }
      // `update` replaces the whole `domainClaims` value; `set`+merge would deep-merge
      // and resurrect `verifiedAtMs`/`verifiedBy` from a previous verification.
      tx.update(ref, { domainClaims: { ...claims, [domain]: record }, updatedAt: new Date(nowMs) });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "domain.claim.requested",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      after: { domain, method, requestedAtMs: nowMs },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      orgId: data.orgId,
      domain,
      method,
      dnsRecordName: verificationTxtName(domain),
      dnsRecordValue: verificationTxtValue(token),
      httpsUrl: verificationHttpsUrl(domain),
      requestedAtMs: nowMs,
      verified: false,
    };
  },
);

export const verifyDomainClaim = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  verifySchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const domain = normaliseDomain(data.domain);
    await consumeRateLimit({ tier: "callable.write", uid: caller.uid, orgId: data.orgId, nowMs });

    const ref = orgRef(data.orgId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_not_found" });
    }
    const claim = readDomainClaim(readDomainClaims(snap.get("domainClaims"))[domain]);
    if (claim === null) {
      throw new AurelithError("DOCUMENT_INVALID", "No pending claim for that domain.", { reason: "claim_not_found" });
    }
    if (isVerifiedDomainClaim(claim)) {
      return {
        orgId: data.orgId,
        domain,
        verified: true,
        alreadyVerified: true,
        method: claim.method,
        verifiedAtMs: claim.verifiedAtMs,
      };
    }

    const method: ClaimMethod = data.method ?? claim.method;
    const outcome = await runVerification({ domain, tokenHash: claim.tokenHash, method });

    if (!outcome.verified) {
      await appendAuditEvent({
        orgId: data.orgId,
        actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
        action: "domain.claim.verification_failed",
        targetPath: `${Collections.organizations}/${data.orgId}`,
        targetId: data.orgId,
        metadata: { domain, method, reason: outcome.reason },
        correlationId,
        ...(ip === undefined ? {} : { ip }),
      });
      // State is deliberately untouched: a failed attempt never changes the claim.
      return { orgId: data.orgId, domain, verified: false, method, reason: outcome.reason };
    }

    const verifiedAtMs = nowMs;
    await getDb().runTransaction(async (tx) => {
      const fresh = await tx.get(ref);
      const claims = readDomainClaims(fresh.get("domainClaims"));
      const current = readDomainClaim(claims[domain]);
      if (current === null) {
        throw new AurelithError("DOCUMENT_INVALID", "Claim was removed during verification.", {
          reason: "claim_changed",
        });
      }
      if (current.tokenHash !== claim.tokenHash) {
        throw new AurelithError("DOCUMENT_INVALID", "Claim was re-issued during verification.", {
          reason: "claim_changed",
        });
      }
      tx.update(ref, {
        domainClaims: {
          ...claims,
          [domain]: { ...current, verified: true, method, verifiedAtMs, verifiedBy: caller.uid },
        },
        updatedAt: new Date(nowMs),
      });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "domain.claim.verified",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      after: { domain, method, verifiedAtMs },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, domain, verified: true, method, verifiedAtMs };
  },
);

export const removeDomainClaim = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  removeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const domain = normaliseDomain(data.domain);
    await consumeRateLimit({ tier: "callable.write", uid: caller.uid, orgId: data.orgId, nowMs });

    const sso = await getDb().collection(Collections.ssoConfigs).doc(data.orgId).get();
    const allowedDomains = sso.exists && Array.isArray(sso.get("allowedDomains")) ? (sso.get("allowedDomains") as unknown[]) : [];
    if (allowedDomains.some((entry) => typeof entry === "string" && entry.toLowerCase() === domain)) {
      throw new AurelithError("DOCUMENT_INVALID", "Domain is referenced by the SSO configuration.", {
        reason: "domain_in_use_by_sso",
      });
    }

    const ref = orgRef(data.orgId);
    await getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_not_found" });
      }
      const claims = readDomainClaims(snap.get("domainClaims"));
      if (claims[domain] === undefined) {
        throw new AurelithError("DOCUMENT_INVALID", "No claim for that domain.", { reason: "claim_not_found" });
      }
      const next = { ...claims };
      delete next[domain];
      tx.update(ref, { domainClaims: next, updatedAt: new Date(nowMs) });
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "domain.claim.removed",
      targetPath: `${Collections.organizations}/${data.orgId}`,
      targetId: data.orgId,
      before: { domain },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { orgId: data.orgId, domain, removed: true };
  },
);
