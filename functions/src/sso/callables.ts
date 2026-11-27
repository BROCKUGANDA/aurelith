/**
 * SSO callables.
 *
 * `beginSsoLogin` / `completeSsoCallback` / `checkPasswordAuthAllowed` are the
 * only unauthenticated entry points in this package (explicit
 * `allowUnauthenticated`); their authority comes from the single-use state and
 * the verified ID token, never from the caller context. `configureSso` is
 * org-admin only, stores `secretRef` (never a secret), and audits.
 */
import { z } from "zod";
import { getAuth } from "firebase-admin/auth";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, requireAnyRole, requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { assertNoTokenMaterial } from "../integrations/types";
import { createSecretStore } from "../integrations/secrets";
import { readString } from "../lib/values";
import { isVerifiedDomainClaim, readDomainClaims } from "../domains/claims";
import {
  SSO_STATE_TTL_MS,
  assertEmailDomainAllowed,
  createPkcePair,
  createSsoState,
  consumeSsoState,
  emailDomain,
  fetchDiscovery,
  oidcFetch,
  fetchJwks,
  passwordRefusalForDomain,
  resolveSsoSubjectBinding,
  setOidcHttpForTests,
  ssoSubjectKey,
  verifyIdTokenWithJwks,
  type SsoDomainConfig,
} from "./oidc";

export { setOidcHttpForTests };

export const SSO_SECRET_REF_PATTERN = /^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+\/versions\/[0-9]+$/;
/** Paid capability: enterprise SSO is gated on this org entitlement. */
export const SSO_ENTITLEMENT = "enterprise.sso";
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const configureSchema = z
  .object({
    orgId: documentIdSchema(),
    issuer: z.string().url().max(500),
    clientId: z.string().trim().min(1).max(300),
    secretRef: z.string().regex(SSO_SECRET_REF_PATTERN, "must be a Secret Manager version resource"),
    allowedDomains: z.array(z.string().trim().min(3).max(253).regex(DOMAIN_PATTERN)).min(1).max(10),
    enforced: z.boolean(),
    /** Explicit unlink: drops every stored IdP-subject → uid binding for the org. */
    clearSubjectBindings: z.boolean().optional(),
  })
  .strict();

const beginSchema = z
  .object({
    orgSlug: z.string().trim().min(2).max(100).optional(),
    domain: z.string().trim().min(3).max(253).optional(),
    redirectUri: z.string().url().max(500),
  })
  .strict()
  .refine((value) => value.orgSlug !== undefined || value.domain !== undefined, {
    message: "orgSlug or domain is required",
  });

const completeSchema = z
  .object({ code: z.string().trim().min(1).max(4_000), state: z.string().trim().min(16).max(400) })
  .strict();

const passwordSchema = z.object({ email: z.string().trim().email().max(320) }).strict();

interface SsoConfig {
  readonly orgId: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly secretRef: string;
  readonly allowedDomains: readonly string[];
  readonly enforced: boolean;
  readonly subjectBindings: Readonly<Record<string, string>>;
}

/** IdP `sub` hash → uid. Values that are not non-empty strings are ignored. */
function readSubjectBindings(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const output: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" && entry !== "") output[key] = entry;
  }
  return output;
}

function readConfig(orgId: string, data: Record<string, unknown>): SsoConfig {
  const issuer = readString(data["issuer"]);
  const clientId = readString(data["clientId"]);
  const secretRef = readString(data["secretRef"]);
  if (issuer === undefined || clientId === undefined || secretRef === undefined) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "sso_config_malformed" });
  }
  return {
    orgId,
    issuer,
    clientId,
    secretRef,
    allowedDomains: Array.isArray(data["allowedDomains"])
      ? (data["allowedDomains"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
      : [],
    enforced: data["enforced"] === true,
    subjectBindings: readSubjectBindings(data["subjectBindings"]),
  };
}

async function loadConfig(orgId: string): Promise<SsoConfig> {
  const snap = await getDb().collection(Collections.ssoConfigs).doc(orgId).get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "SSO is not configured for this organization.", {
      reason: "sso_not_configured",
    });
  }
  return readConfig(orgId, snap.data() ?? {});
}

async function verifiedDomainClaims(orgId: string): Promise<Record<string, unknown>> {
  const snap = await getDb().collection(Collections.organizations).doc(orgId).get();
  return readDomainClaims(snap.get("domainClaims"));
}

export const configureSso = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  configureSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireOrgEntitlement(createFirestoreAuthzSource(), data.orgId, SSO_ENTITLEMENT, nowMs);
    const claims = await verifiedDomainClaims(data.orgId);
    for (const domain of data.allowedDomains) {
      if (!isVerifiedDomainClaim(claims[domain])) {
        throw new AurelithError("DOCUMENT_INVALID", `Domain ${domain} is not verified for this organization.`, {
          reason: "domain_not_verified",
        });
      }
    }
    // Discovery is validated now so a bad issuer fails configuration, not login.
    const discovery = await fetchDiscovery(data.issuer, { nowMs });
    const document = {
      orgId: data.orgId,
      issuer: discovery.issuer,
      clientId: data.clientId,
      secretRef: data.secretRef,
      allowedDomains: data.allowedDomains.map((domain) => domain.toLowerCase()),
      enforced: data.enforced,
      provider: "oidc",
      ...(data.clearSubjectBindings === true ? { subjectBindings: {} } : {}),
      updatedBy: caller.uid,
      updatedAt: new Date(nowMs),
      createdAt: new Date(nowMs),
    };
    assertNoTokenMaterial(document, "sso_config");
    await getDb().collection(Collections.ssoConfigs).doc(data.orgId).set(document, { merge: true });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "sso.configured",
      targetPath: `${Collections.ssoConfigs}/${data.orgId}`,
      targetId: data.orgId,
      after: {
        issuer: document.issuer,
        clientId: document.clientId,
        allowedDomains: document.allowedDomains,
        enforced: document.enforced,
        subjectBindingsCleared: data.clearSubjectBindings === true,
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return {
      orgId: data.orgId,
      issuer: document.issuer,
      clientId: document.clientId,
      allowedDomains: document.allowedDomains,
      enforced: document.enforced,
      hasSecretRef: true,
    };
  },
);

export const getSsoConfiguration = defineCallable(
  { timeoutSeconds: 20, consumeAppCheckToken: true },
  z.object({ orgId: documentIdSchema() }).strict(),
  async ({ caller, data, nowMs }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireOrgEntitlement(createFirestoreAuthzSource(), data.orgId, SSO_ENTITLEMENT, nowMs);
    const snap = await getDb().collection(Collections.ssoConfigs).doc(data.orgId).get();
    if (!snap.exists) return { configured: false as const };
    const config = readConfig(data.orgId, snap.data() ?? {});
    return {
      configured: true as const,
      issuer: config.issuer,
      clientId: config.clientId,
      allowedDomains: config.allowedDomains,
      enforced: config.enforced,
      hasSecretRef: true as const,
      subjectBindingCount: Object.keys(config.subjectBindings).length,
    };
  },
);

async function orgIdForBegin(data: { orgSlug?: string; domain?: string }): Promise<string> {
  const db = getDb();
  if (data.orgSlug !== undefined) {
    const snap = await db.collection(Collections.organizations).where("slug", "==", data.orgSlug).limit(1).get();
    const orgId = snap.empty ? undefined : snap.docs[0]?.id;
    if (orgId === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "Organization not found.", { reason: "org_not_found" });
    }
    return orgId;
  }
  const domain = (data.domain ?? "").toLowerCase();
  const snap = await db
    .collection(Collections.ssoConfigs)
    .where("allowedDomains", "array-contains", domain)
    .limit(1)
    .get();
  const orgId = snap.empty ? undefined : snap.docs[0]?.id;
  if (orgId === undefined) {
    throw new AurelithError("DOCUMENT_INVALID", "No SSO configuration serves that domain.", {
      reason: "sso_not_configured",
    });
  }
  return orgId;
}

export const beginSsoLogin = defineCallable(
  { timeoutSeconds: 30, allowUnauthenticated: true },
  beginSchema,
  async ({ caller, data, nowMs }) => {
    const orgId = await orgIdForBegin(data);
    await requireOrgEntitlement(createFirestoreAuthzSource(), orgId, SSO_ENTITLEMENT, nowMs);
    const config = await loadConfig(orgId);
    const discovery = await fetchDiscovery(config.issuer, { nowMs });
    const pkce = createPkcePair();
    const nonce = createPkcePair().verifier;
    const boundUid = caller.uid === "anonymous" ? undefined : caller.uid;
    const state = await createSsoState({
      ...(boundUid === undefined ? {} : { uid: boundUid }),
      orgId,
      redirectUri: data.redirectUri,
      codeVerifier: pkce.verifier,
      nonce,
      nowMs,
    });
    const url = new URL(discovery.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", data.redirectUri);
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state.state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", pkce.challenge);
    url.searchParams.set("code_challenge_method", pkce.method);
    return {
      authorizationUrl: url.toString(),
      state: state.state,
      expiresAtMs: state.expiresAtMs,
      ttlMs: SSO_STATE_TTL_MS,
    };
  },
);

export const completeSsoCallback = defineCallable(
  { timeoutSeconds: 60, allowUnauthenticated: true },
  completeSchema,
  async ({ caller, data, nowMs }) => {
    const consumed = await consumeSsoState({
      state: data.state,
      nowMs,
      ...(caller.uid === "anonymous" ? {} : { uid: caller.uid }),
    });
    await requireOrgEntitlement(createFirestoreAuthzSource(), consumed.orgId, SSO_ENTITLEMENT, nowMs);
    const config = await loadConfig(consumed.orgId);
    const discovery = await fetchDiscovery(config.issuer, { nowMs });

    const store = createSecretStore();
    const clientSecret = await store.get(config.secretRef);
    let tokenResponse: Response;
    try {
      tokenResponse = await oidcFetch()(discovery.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: data.code,
          redirect_uri: consumed.redirectUri,
          client_id: config.clientId,
          client_secret: clientSecret,
          code_verifier: consumed.codeVerifier,
        }).toString(),
      });
    } catch (error) {
      throw new AurelithError("INTEGRATION_UNAVAILABLE", "SSO token exchange is unreachable.", {
        reason: "token_exchange_unreachable",
      }, error);
    }
    if (!tokenResponse.ok) {
      throw new AurelithError("AUTH_DENIED", "SSO token exchange was rejected.", {
        reason: `token_exchange_http_${tokenResponse.status}`,
      });
    }
    const tokens = (await tokenResponse.json().catch(() => null)) as Record<string, unknown> | null;
    const idToken = tokens === null ? undefined : readString(tokens["id_token"]);
    if (idToken === undefined) {
      throw new AurelithError("AUTH_DENIED", "SSO token response has no id_token.", { reason: "id_token_missing" });
    }

    const verified = await verifyIdTokenWithJwks({
      idToken,
      expectation: {
        issuer: discovery.issuer,
        clientId: config.clientId,
        nonceHash: consumed.nonceHash,
        nowMs,
      },
      loadJwks: () => fetchJwks(discovery.jwksUri),
    });

    const claims = await verifiedDomainClaims(consumed.orgId);
    const domain = assertEmailDomainAllowed({
      email: verified.email,
      allowedDomains: config.allowedDomains,
      domainClaims: claims,
    });

    // Identity is the IdP subject, not the email: `resolveSsoSubjectBinding`
    // refuses an account already bound to a different subject and records the
    // binding on first login. Everything (profile, membership, binding) commits
    // in one transaction so a crash cannot leave a half-provisioned account.
    const db = getDb();
    const now = new Date(nowMs);
    const ssoConfigRef = db.collection(Collections.ssoConfigs).doc(consumed.orgId);
    const subjectKey = ssoSubjectKey(verified.subject);
    const login = await db.runTransaction(async (tx) => {
      const configSnap = await tx.get(ssoConfigRef);
      const bindings = readSubjectBindings(configSnap.get("subjectBindings"));
      const byEmail = await tx.get(db.collection(Collections.users).where("email", "==", verified.email).limit(1));
      const resolution = resolveSsoSubjectBinding({
        subjectKey,
        existingUidByEmail: byEmail.empty ? undefined : byEmail.docs[0]?.id,
        bindings,
        newUid: () => db.collection(Collections.users).doc().id,
      });
      const userRef = db.collection(Collections.users).doc(resolution.uid);
      const profileSnap = resolution.isNewUser ? null : await tx.get(userRef);
      const membershipRef = db.collection(Collections.memberships(consumed.orgId)).doc(resolution.uid);
      const membershipSnap = await tx.get(membershipRef);

      if (resolution.isNewUser || profileSnap === null || !profileSnap.exists) {
        tx.create(userRef, {
          uid: resolution.uid,
          email: verified.email,
          emailVerified: true,
          ...(verified.name === undefined ? {} : { displayName: verified.name }),
          status: "active",
          provisionedBy: "sso",
          notificationPrefs: {},
          createdAt: now,
          updatedAt: now,
        });
      }
      if (!membershipSnap.exists) {
        tx.create(membershipRef, {
          uid: resolution.uid,
          orgId: consumed.orgId,
          roleIds: ["org.member"],
          status: "active",
          source: "sso",
          createdAt: now,
          updatedAt: now,
        });
      }
      if (resolution.recordedBinding) {
        tx.set(ssoConfigRef, { subjectBindings: { ...bindings, [subjectKey]: resolution.uid } }, { merge: true });
      }
      return { uid: resolution.uid, jit: resolution.isNewUser };
    });
    const uid = login.uid;

    const customToken = await getAuth().createCustomToken(uid, {
      sso: true,
      ssoOrgId: consumed.orgId,
      ssoDomain: domain,
    });
    await appendAuditEvent({
      orgId: consumed.orgId,
      actor: { uid, type: "user" },
      action: "sso.login",
      targetPath: `${Collections.users}/${uid}`,
      targetId: uid,
      after: { domain, emailVerified: true, jit: login.jit, subjectBound: true },
      correlationId: `sso:${uid}`,
    });
    return { customToken, uid, orgId: consumed.orgId, email: verified.email, domain };
  },
);

export const checkPasswordAuthAllowed = defineCallable(
  { timeoutSeconds: 20, allowUnauthenticated: true },
  passwordSchema,
  async ({ data }) => {
    const domain = emailDomain(data.email);
    if (domain === null) return { allowed: true };
    const db = getDb();
    const snap = await db
      .collection(Collections.ssoConfigs)
      .where("allowedDomains", "array-contains", domain)
      .limit(10)
      .get();
    const configs: SsoDomainConfig[] = [];
    for (const doc of snap.docs) {
      const config = readConfig(doc.id, doc.data());
      if (!config.enforced) continue;
      const org = await db.collection(Collections.organizations).doc(doc.id).get();
      const slug = readString(org.get("slug")) ?? doc.id;
      configs.push({
        orgId: doc.id,
        allowedDomains: config.allowedDomains,
        enforced: config.enforced,
        orgSlug: slug,
      });
    }
    return passwordRefusalForDomain(domain, configs);
  },
);
