/**
 * OIDC (authorization-code + PKCE S256) for enterprise SSO.
 *
 * Security properties (each has a test):
 *   - discovery cached per issuer ≤24 h; network/parse failures surface as
 *     INTEGRATION_UNAVAILABLE / DOCUMENT_INVALID, never a silent empty config;
 *   - PKCE verifier generated here, S256 challenge only;
 *   - state + nonce are single-use, 10-minute TTL, bound to org + provider (+uid
 *     when the initiator is signed in); only hashes are stored;
 *   - ID tokens: `alg` allowlist RS256/ES256 only (never `none`, never HMAC),
 *     signature via JWKS with one refetch on `kid` miss, then issuer, audience,
 *     azp (when present), nonce, exp/nbf/iat with ≤120 s skew;
 *   - email must be verified; its domain must be in `allowedDomains` AND in the
 *     org's verified `domainClaims`;
 *   - client secrets never enter Firestore: `sso_configs` stores `secretRef`.
 */
import { createPublicKey, createHmac, randomBytes, verify as cryptoVerify } from "node:crypto";
import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { isVerifiedDomainClaim } from "../domains/claims";
import { AurelithError } from "../lib/errors";
import { readMillis, readString } from "../lib/values";

export const SSO_STATE_TTL_MS = 10 * 60 * 1000;
export const DISCOVERY_TTL_MS = 24 * 60 * 60 * 1000;
export const CLOCK_SKEW_SECONDS = 120;
export const ALLOWED_SIGNATURE_ALGS = ["RS256", "ES256"] as const;
export type SignatureAlg = (typeof ALLOWED_SIGNATURE_ALGS)[number];
export const SSO_PROVIDER = "oidc" as const;

export interface DiscoveryDocument {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly expiresAtMs: number;
}

export interface Jwk extends Record<string, unknown> {
  readonly kty: string;
  readonly kid?: string;
  readonly alg?: string;
  readonly use?: string;
}

export interface JwksDocument {
  readonly keys: readonly Jwk[];
}

export type FetchLike = typeof fetch;

/** Test seam: injected transport for discovery, JWKS and token exchange. */
let httpOverride: FetchLike | null = null;
export function setOidcHttpForTests(fetchImpl: FetchLike | null): void {
  httpOverride = fetchImpl;
  discoveryCache.clear();
}
function httpImpl(fetchImpl?: FetchLike): FetchLike {
  return httpOverride ?? fetchImpl ?? fetch;
}

/** Transport used by callables; honours the injected test transport. */
export function oidcFetch(): FetchLike {
  return httpOverride ?? fetch;
}

const discoveryCache = new Map<string, DiscoveryDocument>();

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function b64urlJson<T>(value: string): T {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
    return parsed as T;
  } catch {
    throw new AurelithError("DOCUMENT_INVALID", "Malformed token segment.", { reason: "malformed_token" });
  }
}

export interface DecodedJwt {
  readonly header: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
  readonly signingInput: Buffer;
  readonly signature: Buffer;
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AurelithError("DOCUMENT_INVALID", "Malformed ID token.", { reason: "malformed_token" });
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  if (headerPart === "" || payloadPart === "" || signaturePart === "") {
    throw new AurelithError("DOCUMENT_INVALID", "Malformed ID token.", { reason: "malformed_token" });
  }
  return {
    header: b64urlJson<Record<string, unknown>>(headerPart),
    payload: b64urlJson<Record<string, unknown>>(payloadPart),
    signingInput: Buffer.from(`${headerPart}.${payloadPart}`, "utf8"),
    signature: Buffer.from(signaturePart, "base64url"),
  };
}

export function createPkcePair(): { verifier: string; challenge: string; method: "S256" } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = sha256Hex(verifier);
  // S256 challenge is the base64url of the SHA-256 digest, not hex.
  const digest = Buffer.from(challenge, "hex").toString("base64url");
  return { verifier, challenge: digest, method: "S256" };
}

export async function fetchDiscovery(
  issuer: string,
  options: { fetchImpl?: FetchLike; nowMs: number; forceRefresh?: boolean } = { nowMs: Date.now() },
): Promise<DiscoveryDocument> {
  const normalized = issuer.replace(/\/+$/, "");
  if (!isHttpsUrl(normalized)) {
    throw new AurelithError("DOCUMENT_INVALID", "SSO issuer must be an https URL.", { reason: "invalid_issuer" });
  }
  const cached = discoveryCache.get(normalized);
  if (options.forceRefresh !== true && cached !== undefined && cached.expiresAtMs > options.nowMs) {
    return cached;
  }
  let response: Response;
  try {
    response = await httpImpl(options.fetchImpl)(`${normalized}/.well-known/openid-configuration`, {
      headers: { accept: "application/json" },
    });
  } catch (error) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "SSO discovery is unreachable.", { reason: "discovery_unreachable" }, error);
  }
  if (!response.ok) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "SSO discovery failed.", {
      reason: `discovery_http_${response.status}`,
    });
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (body === null) {
    throw new AurelithError("DOCUMENT_INVALID", "SSO discovery is not JSON.", { reason: "discovery_invalid" });
  }
  const issuerValue = readString(body["issuer"]);
  const authorizationEndpoint = readString(body["authorization_endpoint"]);
  const tokenEndpoint = readString(body["token_endpoint"]);
  const jwksUri = readString(body["jwks_uri"]);
  if (issuerValue !== normalized) {
    throw new AurelithError("DOCUMENT_INVALID", "Discovery issuer does not match the configured issuer.", {
      reason: "issuer_mismatch",
    });
  }
  if (
    authorizationEndpoint === undefined ||
    tokenEndpoint === undefined ||
    jwksUri === undefined ||
    !isHttpsUrl(authorizationEndpoint) ||
    !isHttpsUrl(tokenEndpoint) ||
    !isHttpsUrl(jwksUri)
  ) {
    throw new AurelithError("DOCUMENT_INVALID", "Discovery document is missing https endpoints.", {
      reason: "discovery_incomplete",
    });
  }
  const document: DiscoveryDocument = {
    issuer: issuerValue,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri,
    expiresAtMs: options.nowMs + DISCOVERY_TTL_MS,
  };
  discoveryCache.set(normalized, document);
  return document;
}

export class JwksKidMissError extends Error {
  constructor(readonly kid: string | undefined) {
    super(`no JWKS key for kid ${kid ?? "(missing)"}`);
    this.name = "JwksKidMissError";
  }
}

export async function fetchJwks(uri: string, fetchImpl?: FetchLike): Promise<JwksDocument> {
  if (!isHttpsUrl(uri)) {
    throw new AurelithError("DOCUMENT_INVALID", "JWKS URI must be https.", { reason: "invalid_jwks_uri" });
  }
  let response: Response;
  try {
    response = await httpImpl(fetchImpl)(uri, { headers: { accept: "application/json" } });
  } catch (error) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "JWKS is unreachable.", { reason: "jwks_unreachable" }, error);
  }
  if (!response.ok) {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "JWKS fetch failed.", { reason: `jwks_http_${response.status}` });
  }
  const body = (await response.json().catch(() => null)) as unknown;
  const keys =
    typeof body === "object" && body !== null && Array.isArray((body as Record<string, unknown>)["keys"])
      ? ((body as Record<string, unknown>)["keys"] as unknown[])
      : null;
  if (keys === null) {
    throw new AurelithError("DOCUMENT_INVALID", "JWKS document is invalid.", { reason: "jwks_invalid" });
  }
  return { keys: keys.filter((key): key is Jwk => typeof key === "object" && key !== null && typeof (key as Jwk).kty === "string") };
}

export function selectJwk(jwks: JwksDocument, header: Record<string, unknown>): Jwk {
  const alg = readString(header["alg"]);
  const kid = readString(header["kid"]);
  const candidates = jwks.keys.filter((key) => {
    if (alg === "RS256" && key.kty !== "RSA") return false;
    if (alg === "ES256" && key.kty !== "EC") return false;
    if (key.kid !== undefined && kid !== undefined && key.kid !== kid) return false;
    if (key.alg !== undefined && alg !== undefined && key.alg !== alg) return false;
    return true;
  });
  if (kid !== undefined) {
    const exact = candidates.find((key) => key.kid === kid);
    if (exact !== undefined) return exact;
    throw new JwksKidMissError(kid);
  }
  if (candidates.length === 1) return candidates[0] as Jwk;
  throw new JwksKidMissError(undefined);
}

export function verifyJwtSignature(decoded: DecodedJwt, jwk: Jwk): boolean {
  const alg = readString(decoded.header["alg"]);
  if (alg === undefined || !(ALLOWED_SIGNATURE_ALGS as readonly string[]).includes(alg)) {
    throw new AurelithError("AUTH_DENIED", "ID token uses a forbidden signature algorithm.", {
      reason: "alg_not_allowed",
    });
  }
  let key: ReturnType<typeof createPublicKey>;
  try {
    key = createPublicKey({ key: jwk as unknown as import("node:crypto").JsonWebKey, format: "jwk" });
  } catch {
    throw new AurelithError("DOCUMENT_INVALID", "JWKS key is malformed.", { reason: "jwks_key_invalid" });
  }
  if (alg === "RS256") {
    return cryptoVerify("RSA-SHA256", decoded.signingInput, key, decoded.signature);
  }
  return cryptoVerify("SHA256", decoded.signingInput, { key, dsaEncoding: "ieee-p1363" }, decoded.signature);
}

export interface IdTokenExpectation {
  readonly issuer: string;
  readonly clientId: string;
  /** Raw nonce (unit tests) or its hash when only the hash is stored. */
  readonly nonce?: string;
  readonly nonceHash?: string;
  readonly nowMs: number;
}

export interface VerifiedIdToken {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: true;
  readonly name?: string;
}

function audienceMatches(audience: unknown, clientId: string): boolean {
  if (typeof audience === "string") return audience === clientId;
  if (Array.isArray(audience)) return audience.includes(clientId);
  return false;
}

/** Claims checks after the signature is verified. */
export function verifyIdTokenClaims(
  payload: Record<string, unknown>,
  expected: IdTokenExpectation,
): VerifiedIdToken {
  const issuer = readString(payload["iss"]);
  if (issuer !== expected.issuer) {
    throw new AurelithError("AUTH_DENIED", "ID token issuer mismatch.", { reason: "issuer_mismatch" });
  }
  if (!audienceMatches(payload["aud"], expected.clientId)) {
    throw new AurelithError("AUTH_DENIED", "ID token audience mismatch.", { reason: "audience_mismatch" });
  }
  const azp = payload["azp"];
  if (azp !== undefined && azp !== expected.clientId) {
    throw new AurelithError("AUTH_DENIED", "ID token authorized party mismatch.", { reason: "azp_mismatch" });
  }
  const nonce = readString(payload["nonce"]);
  const nonceMatches =
    expected.nonceHash !== undefined
      ? nonce !== undefined && ssoNonceHash(nonce) === expected.nonceHash
      : nonce === expected.nonce;
  if (!nonceMatches) {
    throw new AurelithError("AUTH_DENIED", "ID token nonce mismatch.", { reason: "nonce_mismatch" });
  }
  const nowSeconds = Math.floor(expected.nowMs / 1000);
  const exp = payload["exp"];
  if (typeof exp !== "number" || exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    throw new AurelithError("AUTH_DENIED", "ID token expired.", { reason: "token_expired" });
  }
  const nbf = payload["nbf"];
  if (nbf !== undefined && (typeof nbf !== "number" || nbf - CLOCK_SKEW_SECONDS > nowSeconds)) {
    throw new AurelithError("AUTH_DENIED", "ID token not yet valid.", { reason: "token_not_yet_valid" });
  }
  const iat = payload["iat"];
  if (iat !== undefined && (typeof iat !== "number" || iat - CLOCK_SKEW_SECONDS > nowSeconds)) {
    throw new AurelithError("AUTH_DENIED", "ID token issued in the future.", { reason: "iat_in_future" });
  }
  const subject = readString(payload["sub"]);
  const email = readString(payload["email"]);
  if (subject === undefined || subject.trim() === "") {
    throw new AurelithError("AUTH_DENIED", "ID token has no subject.", { reason: "subject_missing" });
  }
  if (payload["email_verified"] !== true || email === undefined) {
    throw new AurelithError("AUTH_DENIED", "ID token email is not verified.", { reason: "email_not_verified" });
  }
  return {
    subject,
    email: email.trim().toLowerCase(),
    emailVerified: true,
    ...(readString(payload["name"]) === undefined ? {} : { name: readString(payload["name"]) as string }),
  };
}

/** Signature + claims; refetches JWKS once on a `kid` miss (key rotation). */
export async function verifyIdTokenWithJwks(params: {
  idToken: string;
  expectation: IdTokenExpectation;
  loadJwks: () => Promise<JwksDocument>;
}): Promise<VerifiedIdToken> {
  const decoded = decodeJwt(params.idToken);
  const alg = readString(decoded.header["alg"]);
  if (alg === undefined || !(ALLOWED_SIGNATURE_ALGS as readonly string[]).includes(alg)) {
    throw new AurelithError("AUTH_DENIED", "ID token uses a forbidden signature algorithm.", {
      reason: "alg_not_allowed",
    });
  }
  let jwks = await params.loadJwks();
  let jwk: Jwk;
  try {
    jwk = selectJwk(jwks, decoded.header);
  } catch (error) {
    if (!(error instanceof JwksKidMissError)) throw error;
    jwks = await params.loadJwks();
    jwk = selectJwk(jwks, decoded.header);
  }
  if (!verifyJwtSignature(decoded, jwk)) {
    throw new AurelithError("AUTH_DENIED", "ID token signature is invalid.", { reason: "signature_invalid" });
  }
  return verifyIdTokenClaims(decoded.payload, params.expectation);
}

// ---------------------------------------------------------------------------
// State / nonce store (server-only collection `sso_states`)
// ---------------------------------------------------------------------------

export function ssoStateDocumentId(state: string): string {
  return `sst_${sha256Hex(state).slice(0, 32)}`;
}

export function ssoNonceHash(nonce: string): string {
  return sha256Hex(nonce);
}

export interface ConsumedSsoState {
  readonly orgId: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly nonceHash: string;
  readonly uid: string | null;
}

function millisOf(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value !== null && "toMillis" in value) {
    const fn = (value as { toMillis?: unknown }).toMillis;
    if (typeof fn === "function") {
      const result: unknown = fn.call(value);
      if (typeof result === "number") return result;
    }
  }
  const direct = readMillis(value);
  return direct;
}

export async function createSsoState(params: {
  uid?: string;
  orgId: string;
  redirectUri: string;
  codeVerifier: string;
  nonce: string;
  nowMs: number;
}): Promise<{ state: string; expiresAtMs: number }> {
  const state = randomBytes(32).toString("base64url");
  const expiresAtMs = params.nowMs + SSO_STATE_TTL_MS;
  await getDb().collection(Collections.ssoStates).doc(ssoStateDocumentId(state)).create({
    stateHash: sha256Hex(state),
    nonceHash: ssoNonceHash(params.nonce),
    uid: params.uid ?? null,
    orgId: params.orgId,
    redirectUri: params.redirectUri,
    codeVerifier: params.codeVerifier,
    provider: SSO_PROVIDER,
    expiresAtMs,
    usedAtMs: null,
    createdAtMs: params.nowMs,
  });
  return { state, expiresAtMs };
}

export async function consumeSsoState(params: {
  state: string;
  nowMs: number;
  uid?: string;
}): Promise<ConsumedSsoState> {
  const db = getDb();
  const ref = db.collection(Collections.ssoStates).doc(ssoStateDocumentId(params.state));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new AurelithError("AUTH_DENIED", "Unknown SSO state.", { reason: "state_unknown" });
    }
    const usedAtMs = millisOf(snap.get("usedAtMs")) ?? null;
    if (usedAtMs !== null) {
      throw new AurelithError("AUTH_DENIED", "SSO state already used.", { reason: "state_replayed" });
    }
    const expiresAtMs = millisOf(snap.get("expiresAtMs")) ?? 0;
    if (params.nowMs > expiresAtMs) {
      throw new AurelithError("AUTH_DENIED", "SSO state expired.", { reason: "state_expired" });
    }
    const boundUid = readString(snap.get("uid"));
    if (boundUid !== undefined && params.uid !== undefined && boundUid !== params.uid) {
      throw new AurelithError("AUTH_DENIED", "SSO state bound to another user.", { reason: "state_mismatch" });
    }
    if (readString(snap.get("provider")) !== SSO_PROVIDER) {
      throw new AurelithError("AUTH_DENIED", "SSO provider mismatch.", { reason: "state_mismatch" });
    }
    tx.update(ref, { usedAtMs: params.nowMs });
    return {
      orgId: readString(snap.get("orgId")) ?? "",
      redirectUri: readString(snap.get("redirectUri")) ?? "",
      codeVerifier: readString(snap.get("codeVerifier")) ?? "",
      nonceHash: readString(snap.get("nonceHash")) ?? "",
      uid: boundUid ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Domain-claim enforcement
// ---------------------------------------------------------------------------

export function emailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return null;
  const domain = trimmed.slice(at + 1);
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)
    ? domain
    : null;
}

export interface SsoDomainConfig {
  readonly orgId: string;
  readonly allowedDomains: readonly string[];
  readonly enforced: boolean;
  readonly orgSlug: string;
}

export function assertEmailDomainAllowed(params: {
  email: string;
  allowedDomains: readonly string[];
  domainClaims: Readonly<Record<string, unknown>>;
}): string {
  const domain = emailDomain(params.email);
  if (domain === null) {
    throw new AurelithError("AUTH_DENIED", "Email domain is invalid.", { reason: "email_domain_invalid" });
  }
  if (!params.allowedDomains.map((entry) => entry.toLowerCase()).includes(domain)) {
    throw new AurelithError("AUTH_DENIED", "Email domain is not allowed for this organization.", {
      reason: "domain_mismatch",
    });
  }
  const claim = params.domainClaims[domain];
  if (!isVerifiedDomainClaim(claim)) {
    throw new AurelithError("AUTH_DENIED", "Email domain is not verified for this organization.", {
      reason: "domain_not_claimed",
    });
  }
  return domain;
}

/**
 * Map key for an IdP `sub`. Raw subjects are opaque identifiers that may contain
 * `/` or exceed Firestore map-key rules; only a truncated hash is persisted,
 * which is also enough to compare bindings for equality.
 */
export function ssoSubjectKey(subject: string): string {
  return `sub_${sha256Hex(subject).slice(0, 32)}`;
}

export interface SubjectBindingResolution {
  readonly uid: string;
  readonly isNewUser: boolean;
  /** True when the caller must persist `subjectBindings[subjectKey] = uid`. */
  readonly recordedBinding: boolean;
}

/**
 * Decides which account an IdP subject logs into.
 *
 * Email is an attribute, not an identity: once a `sub` is bound to a uid, later
 * logins must keep that uid. A user doc whose uid is bound to a *different*
 * subject is refused (`subject_mismatch`) instead of being re-bound by email.
 * Unlink is an explicit org-admin action (`configureSso.clearSubjectBindings`).
 */
export function resolveSsoSubjectBinding(params: {
  subjectKey: string;
  existingUidByEmail: string | undefined;
  bindings: Readonly<Record<string, string>>;
  newUid: () => string;
}): SubjectBindingResolution {
  const boundUid = params.bindings[params.subjectKey];
  if (boundUid !== undefined) {
    if (params.existingUidByEmail !== undefined && params.existingUidByEmail !== boundUid) {
      throw new AurelithError("AUTH_DENIED", "Identity provider subject is bound to another account.", {
        reason: "subject_mismatch",
      });
    }
    return { uid: boundUid, isNewUser: false, recordedBinding: false };
  }
  if (params.existingUidByEmail !== undefined) {
    const conflicting = Object.entries(params.bindings).find(
      ([key, uid]) => uid === params.existingUidByEmail && key !== params.subjectKey,
    );
    if (conflicting !== undefined) {
      throw new AurelithError("AUTH_DENIED", "Account is already linked to a different identity provider subject.", {
        reason: "subject_mismatch",
      });
    }
    return { uid: params.existingUidByEmail, isNewUser: false, recordedBinding: true };
  }
  return { uid: params.newUid(), isNewUser: true, recordedBinding: true };
}

/** Pure password-sign-in decision for a domain. */
export function passwordRefusalForDomain(
  domain: string | null,
  configs: readonly SsoDomainConfig[],
): { allowed: boolean; orgSlug?: string; reason?: string } {
  if (domain === null) return { allowed: true };
  const enforcing = configs.find(
    (config) => config.enforced && config.allowedDomains.map((entry) => entry.toLowerCase()).includes(domain),
  );
  if (enforcing === undefined) return { allowed: true };
  return { allowed: false, orgSlug: enforcing.orgSlug, reason: "sso_enforced" };
}

/** HMAC helper kept only so HS-family tokens can be *rejected* deterministically in tests. */
export function hmacSignForTest(secret: string, signingInput: Buffer): Buffer {
  return createHmac("sha256", secret).update(signingInput).digest();
}
