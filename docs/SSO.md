# AURELITH — Enterprise SSO (OIDC)

**Status: implemented (server), unverified end to end; domain-claim takeover fix landed with green
tests (569 unit, 123 rules, 229 integration), callback happy path still untested.** Source of truth is
`functions/src/sso/oidc.ts`, `functions/src/sso/callables.ts` and `functions/src/domains/claims.ts`;
this document records what that code does, including the parts that are deliberately not there. SAML
is **out of scope for v1**.

Evidence on disk: `functions/test/unit/sso-oidc.test.ts` (12 tests),
`functions/test/unit/sso-subject-binding.test.ts` (7), `functions/test/unit/domain-claims.test.ts` (18),
`functions/test/integration/sso.integration.test.ts` (5) and
`functions/test/integration/domain-claims.integration.test.ts`. The callback happy path is **not**
covered — see §9.2.

---

## 1. Flow in one paragraph

An organization admin verifies ownership of an email domain (`claimDomain` → `verifyDomainClaim`) and
then stores an OIDC issuer, client id, Secret Manager `secretRef` and the verified domains in
`sso_configs`. A sign-in starts at `beginSsoLogin`, which resolves the org (slug or domain), fetches
and caches the issuer's discovery document, mints a PKCE S256 verifier, a nonce and a single-use state,
stores only hashes plus the verifier server-side, and returns the authorization URL. The IdP redirects
back with `code` + `state`; `completeSsoCallback` consumes the state in a Firestore transaction,
exchanges the code at the token endpoint using the secret from Secret Manager, verifies the ID token
against the issuer's JWKS, checks the email domain against both `allowedDomains` and the org's
structurally verified `domainClaims`, resolves the **IdP subject** to a uid, provisions the profile and
membership if absent, and returns a Firebase custom token. `checkPasswordAuthAllowed` is the advisory
pre-check the client calls before rendering password auth for an enforced domain.

---

## 2. Constants

Copied from `functions/src/sso/oidc.ts`:

| Constant | Value | Meaning |
|---|---|---|
| `SSO_STATE_TTL_MS` | `10 * 60 * 1000` | state + nonce lifetime (10 minutes) |
| `DISCOVERY_TTL_MS` | `24 * 60 * 60 * 1000` | in-memory discovery cache lifetime |
| `CLOCK_SKEW_SECONDS` | `120` | allowed skew on `exp` / `nbf` / `iat` |
| `ALLOWED_SIGNATURE_ALGS` | `["RS256", "ES256"]` | the **only** accepted `alg` values |
| `SSO_PROVIDER` | `"oidc"` | provider binding stored on every state |

From `functions/src/domains/claims.ts`:

| Constant | Value | Meaning |
|---|---|---|
| `MAX_DOMAIN_CLAIMS` | `10` | claims per organization |
| `CLAIM_TOKEN_BYTES` | `32` | verification token entropy |
| `TXT_RECORD_NAME_PREFIX` | `"_aurelith-verification"` | DNS TXT owner name prefix |
| `TXT_RECORD_VALUE_PREFIX` | `"aurelith-verify="` | TXT/value body prefix |
| `HTTPS_WELL_KNOWN_PATH` | `"/.well-known/aurelith-verification.txt"` | file fallback |
| `MAX_VERIFICATION_BODY_BYTES` | `4_096` | HTTPS file body cap |
| `CLAIM_METHODS` | `["dns_txt", "https_file"]` | verification methods |

`SSO_SECRET_REF_PATTERN` in `functions/src/sso/callables.ts` is
`/^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+\/versions\/[0-9]+$/` — a Secret Manager **version**
resource, number pinned.

---

## 3. Discovery

`fetchDiscovery(issuer)` behaves as follows (all in `oidc.ts`):

| Rule | Implementation |
|---|---|
| HTTPS only | `isHttpsUrl()` requires `protocol === "https:"` and a non-empty hostname; anything else is `DOCUMENT_INVALID / invalid_issuer` |
| Well-known path | `GET {issuer}/.well-known/openid-configuration` with `accept: application/json` |
| Issuer equality | the document's `issuer` must equal the configured issuer after stripping trailing slashes, else `DOCUMENT_INVALID / issuer_mismatch` |
| All endpoints HTTPS | `authorization_endpoint`, `token_endpoint`, `jwks_uri` are each checked with `isHttpsUrl`; a missing/non-HTTPS one is `DOCUMENT_INVALID / discovery_incomplete` |
| Cache | per-issuer `Map` entry with `expiresAtMs = nowMs + DISCOVERY_TTL_MS` (24 h); the cache is **in-process**, so each Functions instance caches independently |
| Failures | network throw → `INTEGRATION_UNAVAILABLE / discovery_unreachable`; non-2xx → `INTEGRATION_UNAVAILABLE / discovery_http_<status>`; non-JSON → `DOCUMENT_INVALID / discovery_invalid` |

There is a `forceRefresh` option on `fetchDiscovery`, but no callable passes it. Discovery is also
fetched (and therefore validated) during `configureSso`, so a bad issuer fails configuration rather
than the first login.

JWKS is **not** cached: the callback calls `fetchJwks(discovery.jwksUri)` for every verification and
refetches at most once when the token's `kid` is absent from the first response (key rotation). JWKS
fetch failures are `INTEGRATION_UNAVAILABLE / jwks_unreachable` or `/ jwks_http_<status>`; a malformed
document is `DOCUMENT_INVALID / jwks_invalid`.

---

## 4. PKCE and state

PKCE is **S256 only** (`createPkcePair()` always returns `method: "S256"`):

- `verifier` = `randomBytes(48).toString("base64url")`
- `challenge` = base64url of the SHA-256 digest of the verifier

The authorization request sets `response_type=code`, `client_id`, `redirect_uri`,
`scope=openid email profile`, `state`, `nonce`, `code_challenge`, `code_challenge_method=S256`.

State and nonce:

| Property | Value |
|---|---|
| State generation | `randomBytes(32).toString("base64url")` |
| Nonce generation | `createPkcePair().verifier` (48 random bytes, base64url) — a random value, not a PKCE challenge |
| Document id | `sst_` + first 32 hex chars of `sha256(state)` (`ssoStateDocumentId`) |
| Stored material | `stateHash`, `nonceHash` (full `sha256`), `codeVerifier` (plain, server-only), `orgId`, `redirectUri`, `uid\|null`, `provider: "oidc"`, `expiresAtMs`, `usedAtMs: null`, `createdAtMs` |
| Binding | `uid` is stored only when the initiator is signed in; `beginSsoLogin` runs as `anonymous` when it is not |
| TTL | `expiresAtMs = nowMs + SSO_STATE_TTL_MS` |
| Single use | `consumeSsoState` runs in a transaction, rejects `usedAtMs !== null` and sets `usedAtMs` in the same transaction |
| Rejections | `state_unknown`, `state_replayed`, `state_expired`, `state_mismatch` (uid differs when both sides are present, or `provider !== "oidc"`) — all `AUTH_DENIED` |

The raw state and nonce are never written to Firestore; the nonce is returned to the IdP in the
authorization URL and later compared by hash. The PKCE verifier **is** stored (it must be, to complete
the exchange) in the server-only `sso_states` collection.

Binding nuance, stated plainly: `consumeSsoState` compares the stored uid with the caller's uid only
when **both** are present. `completeSsoCallback` is unauthenticated, so in practice the state value
itself is the bearer secret for the callback leg; the IdP authorization code and the server-held
`code_verifier` are the other two factors.

---

## 5. ID-token verification checklist

`verifyIdTokenWithJwks` performs these checks in this order; each failure is `AUTH_DENIED` with the
listed `reason` unless noted.

| # | Check | Rule | Reason |
|---|---|---|---|
| 1 | Structure | exactly three non-empty dot-separated segments, base64url JSON header/payload | `DOCUMENT_INVALID / malformed_token` |
| 2 | `alg` allowlist | must be `RS256` or `ES256`; `none` and every HS-family value are rejected **before** any key is selected | `alg_not_allowed` |
| 3 | Key selection | `kty` must match the alg family (RSA/EC); `kid` and `alg` constrain candidates when present | — |
| 4 | Key rotation | a `kid` miss refetches the JWKS **once**; a second miss propagates | — |
| 5 | Signature | RSA-SHA256 for `RS256`; SHA-256 with `ieee-p1363` encoding for `ES256` | `signature_invalid` |
| 6 | `iss` | exact equality with the discovered issuer | `issuer_mismatch` |
| 7 | `aud` | string equal to `clientId`, or an array containing it | `audience_mismatch` |
| 8 | `azp` | when present, must equal `clientId` | `azp_mismatch` |
| 9 | `nonce` | `sha256(nonce) === nonceHash` from the consumed state (or raw equality in unit tests) | `nonce_mismatch` |
| 10 | `exp` | numeric and `exp + 120 >= now` | `token_expired` |
| 11 | `nbf` | if present, numeric and `nbf - 120 <= now` | `token_not_yet_valid` |
| 12 | `iat` | if present, numeric and `iat - 120 <= now` | `iat_in_future` |
| 13 | `sub` | present and non-empty | `subject_missing` |
| 14 | Email | `email_verified` must be exactly `true` and `email` a string; the email is trimmed and lowercased | `email_not_verified` |

A malformed JWK is `DOCUMENT_INVALID / jwks_key_invalid`. The returned `VerifiedIdToken` is
`{ subject, email, emailVerified: true, name? }`.

### 5.1 Domain enforcement

`assertEmailDomainAllowed` runs after the token is verified:

1. `emailDomain(email)` must produce a syntactically valid domain, else `AUTH_DENIED / email_domain_invalid`.
2. The domain must be in the config's `allowedDomains` (case-insensitive), else `AUTH_DENIED / domain_mismatch`.
3. `organizations/{orgId}.domainClaims[domain]` must pass `isVerifiedDomainClaim`, else
   `AUTH_DENIED / domain_not_claimed`. The structural gate requires `verified: true`, a 64-hex
   `tokenHash`, and a numeric `verifiedAtMs > 0` — a bare `{ verified: true }` does **not** pass.

`configureSso` applies the same gate to every requested domain and refuses with
`DOCUMENT_INVALID / domain_not_verified`. A verified claim can only be written by
`verifyDomainClaim` (rules make `domainClaims` server-written); see §6.5.

---

## 6. Callables

All callables go through `defineCallable` (`functions/src/lib/callable.ts`), which resolves the caller,
applies App Check enforcement, parses input with a strict Zod schema, and translates failures through
the error taxonomy. Three SSO callables are explicitly `allowUnauthenticated: true`.

| Callable | Auth posture | Timeout | App Check token consumed | Request (strict) | Response |
|---|---|---|---|---|---|
| `configureSso` | signed-in `org.owner` or `org.admin` for `data.orgId` (`ADMIN_ROLE_KEYS`) | 30 s | yes | `{ orgId, issuer, clientId, secretRef, allowedDomains, enforced, clearSubjectBindings? }` | `{ orgId, issuer, clientId, allowedDomains, enforced, hasSecretRef: true }` |
| `beginSsoLogin` | **unauthenticated** | 30 s | no | `{ orgSlug?, domain?, redirectUri }` — at least one of `orgSlug`/`domain` | `{ authorizationUrl, state, expiresAtMs, ttlMs }` |
| `completeSsoCallback` | **unauthenticated** | 60 s | no | `{ code, state }` | `{ customToken, uid, orgId, email, domain }` |
| `checkPasswordAuthAllowed` | **unauthenticated** | 20 s | no | `{ email }` | `{ allowed: true }` or `{ allowed: false, orgSlug, reason: "sso_enforced" }` |
| `claimDomain` | org owner/admin | 30 s | yes | `{ orgId, domain, method? }` | `{ orgId, domain, method, dnsRecordName, dnsRecordValue, httpsUrl, requestedAtMs, verified: false }` |
| `verifyDomainClaim` | org owner/admin | 60 s | yes | `{ orgId, domain, method? }` | `{ orgId, domain, verified, alreadyVerified?, method, verifiedAtMs?, reason? }` |
| `removeDomainClaim` | org owner/admin | 30 s | yes | `{ orgId, domain }` | removal result (audited) |

Field constraints from the SSO schemas: `issuer` is a URL ≤ 500 chars; `clientId` 1–300 chars;
`allowedDomains` 1–10 entries, each 3–253 chars matching the domain regex; `redirectUri` is a URL
≤ 500 chars; `code` ≤ 4 000 chars; `state` 16–400 chars; `email` is a valid address ≤ 320 chars;
`clearSubjectBindings` is a boolean. Every schema is `.strict()`.

### 6.1 Why three endpoints are unauthenticated

Sign-in happens before a session exists. Their authority comes from the flow, never from the caller:

- `beginSsoLogin` only *starts* a flow; it returns an authorization URL and a single-use state. It
  cannot mint a token, and it binds the caller's uid when one is present.
- `completeSsoCallback` is authorized by the single-use state (10-minute TTL, consumed in a
  transaction), the IdP authorization code, the server-held PKCE verifier, the client secret from
  Secret Manager, and a signature-verified ID token whose `nonce` hash must match.
- `checkPasswordAuthAllowed` must be callable before authentication to answer "should this domain use
  password sign-in at all". It reveals only `allowed` plus the org slug that enforces SSO.

### 6.2 `configureSso` specifics

- Requires `org.owner` or `org.admin` (`requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS)`).
- Refuses any domain whose claim fails `isVerifiedDomainClaim` with `DOCUMENT_INVALID / domain_not_verified`.
- Validates discovery for the issuer **now**.
- Writes `sso_configs/{orgId}` with `{ orgId, issuer, clientId, secretRef, allowedDomains, enforced, provider: "oidc", subjectBindings?, updatedBy, updatedAt, createdAt }` via `set(..., { merge: true })`.
- `clearSubjectBindings: true` writes `subjectBindings: {}` — the explicit unlink path.
- Calls `assertNoTokenMaterial(document, "sso_config")` before the write: a token-shaped value or a
  secret-named key aborts the write.
- Audits `sso.configured` with the issuer, client id, domains, `enforced` and whether bindings were
  cleared (never the secret).
- The response replaces `secretRef` with `hasSecretRef: true`; callers never receive the reference.

### 6.3 `completeSsoCallback` specifics

1. `consumeSsoState` (transactional, single use).
2. Load `sso_configs/{orgId}`, fetch discovery (cached).
3. `createSecretStore().get(config.secretRef)` — Secret Manager only. With no
   `AURELITH_SECRET_PROJECT`, the store is disabled and the call fails rather than falling back to
   Firestore.
4. POST `discovery.tokenEndpoint` as `application/x-www-form-urlencoded` with
   `grant_type=authorization_code`, `code`, `redirect_uri` (from the state record, not the request),
   `client_id`, `client_secret`, `code_verifier`.
5. `token_exchange_unreachable` (`INTEGRATION_UNAVAILABLE`) on transport failure;
   `AUTH_DENIED / token_exchange_http_<status>` on a non-2xx; `AUTH_DENIED / id_token_missing` when the
   body has no `id_token`.
6. Verify the ID token (§5), enforce the domain (§5.1), then resolve the subject and provision (§7).
7. Audit `sso.login` with `{ domain, emailVerified: true, jit, subjectBound: true }`.

Nonce handling uses the stored `nonceHash`; `redirect_uri` and `code_verifier` come from the consumed
state, so a caller cannot substitute either.

### 6.4 `checkPasswordAuthAllowed` specifics

It extracts the email domain and, for every `sso_configs` document whose `allowedDomains` contains
that domain (limit 10), keeps only `enforced: true` configs, resolves each org's slug (falling back to
the doc id), and returns the pure `passwordRefusalForDomain` verdict: the first enforced match yields
`{ allowed: false, orgSlug, reason: "sso_enforced" }`; no match yields `{ allowed: true }`. An email
with no parseable domain is allowed.

This is **advisory**: the client must call it before rendering password auth. Nothing in the Firebase
Auth password endpoint consults it. A client that skips the check can still attempt password sign-in
— that residual risk is recorded in §9.

### 6.5 Domain claim callables

| Callable | Behaviour and refusals |
|---|---|
| `claimDomain` | Normalizes the domain (lowercase, one trailing dot stripped, DNS name only → `domain_invalid`). Generates a 32-byte base64url token, stores `{ verified: false, method, tokenHash: sha256("aurelith-verify=" + token), requestedAtMs, requestedBy }` under `organizations/{orgId}.domainClaims[domain]` in a transaction. Caps at 10 claims (`domain_claim_limit`). **The token is returned once** as `dnsRecordValue`; only its hash is stored. Re-claiming rotates the token and clears prior verification. |
| `verifyDomainClaim` | Requires a pending claim (`claim_not_found`). Reads the proof: DNS TXT `_aurelith-verification.<domain>` whose value is `aurelith-verify=<token>`, or `https://<domain>/.well-known/aurelith-verification.txt` (≤ 4 096 bytes). On mismatch writes an audit `domain.claim.verification_failed` and leaves state untouched; on match sets `{ verified: true, method, verifiedAtMs, verifiedBy }` inside a transaction that re-checks `tokenHash` (`claim_changed` if re-issued). An already-verified claim returns `alreadyVerified: true`. Failure reasons: `dns_lookup_failed`, `dns_record_mismatch`, `https_fetch_failed`, `https_content_mismatch`. |
| `removeDomainClaim` | Refuses while `sso_configs/{orgId}.allowedDomains` still names the domain (`domain_in_use_by_sso`), then deletes the claim in a transaction. |

All three are org owner/admin, rate-limited (`callable.write`), audit `domain.claim.*`, and cannot be
called unauthenticated. Together with the rules change they make `domainClaims` server-written only.

---

## 7. Identity resolution and JIT provisioning

Identity is the **IdP subject**, not the email. Inside one Firestore transaction:

| Step | Behaviour |
|---|---|
| Subject key | `ssoSubjectKey(subject)` = `sub_` + first 32 hex of `sha256(subject)` |
| Bound subject | if `subjectBindings[subjectKey]` exists, that uid is used; if a different `users` document also holds the email, the login is refused `AUTH_DENIED / subject_mismatch` rather than re-bound |
| Known email, new subject | if the email maps to a uid already bound to a **different** subject, refuse `subject_mismatch`; otherwise bind this subject to that uid |
| Unknown email and subject | allocate a new uid, create the profile and bind the subject |
| Profile | created only when new/absent: `{ uid, email, emailVerified: true, displayName?, status: "active", provisionedBy: "sso", notificationPrefs: {}, createdAt, updatedAt }` |
| Membership | `organizations/{orgId}/memberships/{uid}` created if absent with `{ uid, orgId, roleIds: ["org.member"], status: "active", source: "sso", createdAt, updatedAt }` — an existing membership is never modified |
| Binding | `subjectBindings[subjectKey] = uid` is written in the same transaction on first login |
| Custom token | `getAuth().createCustomToken(uid, { sso: true, ssoOrgId, ssoDomain })` |

Consequences worth stating: provisioning keys on verified email for the first login only, but every
later login is pinned to the subject; a first SSO login always grants `org.member`, never more; and
unlinking a subject from an account is an explicit org-admin action (`clearSubjectBindings`).

---

## 8. Collections

All are server-only in `firestore.rules` (`sso_configs`/`sso_states` deny reads and writes;
`domainClaims` is a field on `organizations`, not a collection) and covered by the rules suite where a
block exists.

### 8.1 `sso_configs/{orgId}`

| Field | Type | Notes |
|---|---|---|
| `orgId` | string | == doc id |
| `issuer` | string | normalized (trailing slashes stripped) |
| `clientId` | string | |
| `secretRef` | string | Secret Manager **version** resource; the only credential material stored |
| `allowedDomains` | array<string> | lowercased, 1–10, each a verified claim |
| `enforced` | bool | whether password sign-in is refused for these domains |
| `subjectBindings` | map | `sub_<sha256(subject)[:32]>` → uid; server-written only |
| `provider` | string | `"oidc"` |
| `updatedBy` | string | uid |
| `updatedAt` / `createdAt` | Timestamp | |

No `clientSecret` field exists, and `assertNoTokenMaterial` refuses one if a future change tries.

### 8.2 `sso_states/{sst_<sha256(state) first 32>}`

| Field | Type | Notes |
|---|---|---|
| `stateHash` | string | full `sha256(state)` |
| `nonceHash` | string | full `sha256(nonce)` |
| `uid` | string? / null | initiator when signed in |
| `orgId` | string | |
| `redirectUri` | string | used verbatim for the token exchange |
| `codeVerifier` | string | PKCE verifier (server-only, single use) |
| `provider` | string | `"oidc"` |
| `expiresAtMs` | int | `createdAtMs + 600 000` |
| `usedAtMs` | int? / null | set once inside the consume transaction |
| `createdAtMs` | int | |

Created with `.create()` (a colliding id fails instead of overwriting). Rules deny both collections to
every client.

### 8.3 `organizations/{orgId}.domainClaims[domain]`

| Field | Type | Notes |
|---|---|---|
| `verified` | bool | true only after `verifyDomainClaim` |
| `method` | string | `dns_txt` \| `https_file` |
| `tokenHash` | string | 64-hex `sha256("aurelith-verify=<token>")` |
| `requestedAtMs` / `requestedBy` | int / string | claim request |
| `verifiedAtMs` / `verifiedBy` | int / string | set by verification |

Written only by the three callables in §6.5; the rules org-update allowlist deliberately excludes
`domainClaims`.

---

## 9. Honest gaps

1. **The callback happy path has no integration test.** The suites cover token verification (12 unit
   cases), subject binding (7), domain claims (18 unit + integration), state replay/TTL, password
   refusal, config hygiene and an unauthenticated `beginSsoLogin` against a fake discovery document.
   `completeSsoCallback` needs (a) `createCustomToken`, which requires an Auth-capable service account
   / emulator with signing material, and (b) a Secret Manager-backed `secretRef`, which the local
   environment does not provide. It is untested end to end and must not be described as working.
2. **SAML is not implemented.** Only OIDC, only authorization-code + PKCE. `sso.provider` is `oidc`.
3. **No SCIM.** There is no user/group provisioning or deprovisioning API; removing a user from the
   IdP does not revoke the Firebase account or the membership.
4. **No IdP-initiated login, no single logout, no group→role mapping.** All three would require
   contract additions rather than configuration.
5. **One IdP per org.** `sso_configs` is keyed by `orgId`, so a tenant cannot have two issuers or
   per-department providers.
6. **Domain-based discovery takes the first hit.** `beginSsoLogin({ domain })` and
   `checkPasswordAuthAllowed` query `sso_configs.where("allowedDomains", "array-contains", domain)`
   with `limit(1)` / `limit(10)` and no ordering. Two orgs claiming the same domain produce an
   unspecified winner; **no cross-org duplicate-claim refusal exists yet**.
7. **Password refusal is advisory.** The server does not intercept Firebase Auth's password endpoint;
   only a client that asks `checkPasswordAuthAllowed` honours the policy.
8. **JWKS is not cached and discovery is per-instance.** A cold start refetches discovery; a token
   rotation costs one extra JWKS fetch. No forced-refresh callable exists.
9. **No admin UI.** Configuration and domain claims are callables only; the settings screens do not
   expose SSO.
10. **Legacy hand-written claims are inert, not migrated.** Any `domainClaims` entry without
    `tokenHash`/`verifiedAtMs` provenance is ignored by `configureSso` and the callback; there is no
    migration job and no backfill.

### 9.1 Account-takeover risk — **CLOSED (fix landed 2026-11-26)**

An org admin could write `organizations/{orgId}.domainClaims["victim.com"] = { verified: true }`
directly through the Firestore SDK (the rules org-update allowlist included `domainClaims` and
validated no shape), point `configureSso` at an IdP they control, and then complete an SSO login in
which that IdP asserts `email: alice@victim.com, email_verified: true`. The JIT path bound the existing
`users` document by email and `createCustomToken` minted a session **for the victim's uid** — a full
account takeover from a self-service admin action.

The fix landed with green tests. Evidence:

| Change | Where | Tests |
|---|---|---|
| `domainClaims` removed from the client-writable allowlist on `organizations` — owner/admin add, edit and delete all denied; ordinary updates still allowed | `firestore.rules` `organizations/{orgId}` | rules `domain claims (server-written)` (4) |
| claim/verify/remove callables with DNS TXT or HTTPS-file proof | `functions/src/domains/claims.ts` | `domain-claims.test.ts` (18), `domain-claims.integration.test.ts` (13) |
| SSO requires claim provenance (`verified: true`, `method`, `verifiedAtMs > 0`, 64-hex `tokenHash`); a bare boolean is `DOCUMENT_INVALID / domain_not_verified` | `isVerifiedDomainClaim` | unit + integration above |
| identity pinned to the IdP `sub` on every login; conflicts are `AUTH_DENIED / subject_mismatch` in both directions; explicit audited unlink via `configureSso.clearSubjectBindings: true` | `resolveSsoSubjectBinding`, `sso_configs.subjectBindings` | `sso-subject-binding.test.ts` (7) |

Canonical suites at the confirmation: `unit.log` **569 passed**, `rules.log` **123 passed**,
`integration.log` **229 passed**, all `# exit: 0`; `check-secrets.mjs` clean.

Residual risks, stated verbatim:

- verification proves control of the current DNS/HTTPS answer (a compromised domain/hosting is a
  domain-owner problem);
- `https_file` follows redirects but content is hash-bound;
- `clearSubjectBindings` is a deliberate audited re-open;
- legacy claims lacking provenance no longer authorize SSO and must be re-verified.

### 9.2 The landed fix, in detail

1. **Rules** — `organizations/{orgId}` updates allow only
   `name, settings, branding, seatLimit, retentionDays, defaultPolicyId, sso, dataResidency, updatedAt`.
   `domainClaims` is Admin-SDK-only.
2. **`claimDomain({ orgId, domain, method? })`** — org owner/admin, App Check token consumed,
   `callable.write` rate tier, audited. Normalizes the domain, caps the org at 10 claims, stores
   `{ verified: false, method, tokenHash, requestedAtMs, requestedBy }` in a transaction, and returns
   `dnsRecordName: "_aurelith-verification.<domain>"`,
   `dnsRecordValue: "aurelith-verify=<token>"`, and
   `httpsUrl: "https://<domain>/.well-known/aurelith-verification.txt"`. Only
   `sha256("aurelith-verify=<token>")` is stored; the token is shown once.
3. **`verifyDomainClaim({ orgId, domain, method? })`** — reads the TXT record or the HTTPS well-known
   file (≤ 4 096 bytes, redirects followed, content hash-bound) and returns `verified: true` or
   `verified: false` with `dns_lookup_failed`, `dns_record_mismatch`, `https_fetch_failed` or
   `https_content_mismatch`. On success it writes `{ verified: true, method, verifiedAtMs, verifiedBy }`
   in a transaction that re-checks `tokenHash`; on failure state is untouched and the attempt audited.
4. **`removeDomainClaim({ orgId, domain })`** — refused as `domain_in_use_by_sso` while
   `sso_configs.allowedDomains` names the domain.
5. **SSO gate** — `configureSso` and `assertEmailDomainAllowed` accept a claim only when
   `isVerifiedDomainClaim` passes.
6. **Identity** — `resolveSsoSubjectBinding` refuses `subject_mismatch` when an email's uid is bound to
   a different IdP subject, and records `subjectBindings[sub_<sha256(subject)[:32]>] = uid` on first
   login.
7. **Still open (routing, not takeover)** — cross-org duplicate claims are permitted, so a
   domain-based `beginSsoLogin` can pick either config. Subject binding prevents an attacker's IdP from
   logging into an existing account, so this is an ambiguity to resolve, not the takeover primitive.
