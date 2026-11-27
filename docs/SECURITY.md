# AURELITH — Security

Status: implemented controls and explicitly labelled targets. Code, rules and `TEST_RESULTS.md` are
authoritative; this document makes no certification or live-deployment claim.

---

## 1. Security model in one paragraph

Every request carries a verified identity, an integrity attestation, a resolved tenant, and a
resolved permission set. All four are established server-side from the token and from Firestore
membership records — never from client-supplied values. Business state (entitlements, payments,
memberships, runs) is written only by server execution paths. The client is treated as hostile but
useful: it may render, it may propose, it may not decide. Defence is layered so that any single
failure (a missing check in one route handler, a permissive rule, a compromised dependency) does not
by itself grant cross-tenant access or money movement. Everything that changes state, grants access,
or moves value is audited with a hash-chained record.

---

## 2. Layered architecture

| Layer | Control | Enforced where | Failure mode if bypassed |
|---|---|---|---|
| L0 Transport | TLS 1.2+, HSTS `max-age=31536000; includeSubDomains` | App Hosting / Next headers | downgrade |
| L1 Integrity | Firebase App Check; production enforcement fails closed | callable wrapper + config | scripted abuse with stolen tokens |
| L2 Authentication | Firebase Auth email/password + Google; OIDC SSO seam | Auth + server token verification | impersonation |
| L3 Second factor | TOTP enrollment; optional published org-wide recent-MFA policy | Auth + callable guard + Firestore rules | admin account takeover |
| L4 Session | Firebase ID/refresh tokens; revocation and recent-MFA checks on gated operations | Auth + server | stale session |
| L5 Authorization | System/custom roles, fixed permission catalog, server-only role mutations | application layer | privilege escalation |
| L6 Tenant isolation | verified membership per org-scoped callable; rules re-check tenant and MFA | application + rules | cross-tenant access |
| L7 Data rules | global deny; knowledge ACLs; uploader-bound Storage writes; server-owned security fields | Firestore/Storage | direct SDK bypass |
| L8 Secrets | Secret Manager references; no frontend secrets | infrastructure | credential leak |
| L9 Egress control | CSP; manual-redirect SSRF checks; collection egress gates OCR/embeddings/retrieval | edge + servers | exfiltration |
| L10 Rate limiting | per-uid/per-org tier-isolated token buckets | Functions guards | cross-tier denial/cost attack |
| L11 Payment integrity | frozen intent fields; raw-body signatures; replay guards; confirmation thresholds; paid-status validation | Payments | forged or replayed settlement |
| L12 Audit | append-only hash-chained records per scope | Audit context | undetected insider action |
| L13 Supply chain | lockfiles; high/critical dependency audit; secret scan; CI integration/rules gates | CI | dependency compromise |
| L14 Client hardening | CSP, frame denial, nosniff, sanitized markdown rendering | presentation | XSS |

Not implemented: WebAuthn, SAML, per-IP/provider rate limiting, Trusted Types, SRI, SBOM generation,
DNS-pinned outbound connections, distributed tracing and live alert-channel verification.

### 2.1 CSP (deployed baseline)

```
default-src 'self';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https:;
font-src 'self' data:;
connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.gstatic.com;
media-src 'self' blob: https://*.googleapis.com;
worker-src 'self' blob:;
frame-ancestors 'none';
base-uri 'self';
form-action 'self';
object-src 'none';
```

`script-src 'unsafe-inline'` is a current concession, not a claim of strict CSP. HSTS preload and a
two-year max-age are not configured.

`frame-ancestors 'none'` means the product cannot be embedded — no iframe-based clickjacking surface.

### 2.2 RBAC

Permissions are a closed catalog (`/permissions`), grouped by context: `org.*`, `project.*`,
`agents.*`, `workflows.*`, `knowledge.*`, `documents.*`, `inference.*`, `billing.*`, `audit.*`,
`admin.*`. System roles compose them and are immutable. Custom roles may compose any subset. Rules:

- Direct client role/policy/integration mutations are denied; callables validate and audit them.
- The last owner of an org cannot be removed or demoted by the protected membership operations.
- New requests resolve current policy and membership; organization MFA is checked in callables and rules.
- Central `authz.denied` audit events and externally anchored audit-chain verification remain targets.

### 2.3 Tenant isolation (restated because it is the highest-impact control)

Server-side: resolve memberships for `uid`, intersect with the requested `orgId`, fail closed. Rules
enforce the same predicate. Tests must prove cross-tenant read AND write fail, including through
collection-group queries and through Storage paths. A browser-supplied tenant id is never authority —
this is a hard rule, not a guideline.

### 2.3.1 Collection sharing — two enforcement classes

A collection share is one map key on `collections/{id}.shares` (`docs/DATABASE.md` §3.6):

| Key | Enforced by | Guarantee |
|---|---|---|
| `user_<uid>` | security rules (`shareAccess()`) **and** callables | a sharee can read the document directly through the SDK; a non-sharee cannot |
| `team_<teamId>` | **callables only** | rules cannot enumerate the caller's teams, so a direct client read of a team-shared collection is denied even for a team member; the content is reachable only through a callable that resolves team membership |

This is a deliberate trade: expanding team grants to per-member keys at share time would make the rules
enforce them, but it would then be stale the moment a team's membership changes. The residual risk is not
"a team member sees too much" — it is "a team member sees nothing until the client goes through a callable",
which is a functionality gap, not a leak. Any new reader of `collections` must therefore resolve teams
itself; copying the `shareAccess` rule into a new client code path would silently drop team grants.

### 2.4 Rate limiting and abuse budgets (as built)

The shipped limiter is a per-user **and** per-org token bucket in `rate_limits` (one Firestore
transaction charges both; contention retried once, then `INTERNAL_ERROR` — never fail-open). Tiers are
in `functions/src/guards/rate-limit.ts`; org capacity is 10× (`ORG_MULTIPLIER`):

| Tier | Per user | Per org (10×) | Where charged |
|---|---|---|---|
| `callable.read` | 60/min | 600/min | read callables |
| `callable.write` | 20/min | 200/min | write callables (invites, account deletion, resend, preferences, usage) |
| `inference.begin` | 30/min, 300/hour | 300/min, 3000/hour | `beginInferenceExecution` |
| `search` | 30/min | 300/min | `searchOrg`, `retrieveKnowledge` |
| `workflow.start` | 10/min | 100/min | `startWorkflowRun` (before any run/version read) |
| `payment.intent` | 5/min | 50/min | `createPaymentIntent` |
| `integration.connect` | 5/hour | 50/hour | `beginIntegrationConnect` |
| `upload.sign` | 20/min | 200/min | signed-upload callables |

Refusal is `RATE_LIMITED` (429, `resource-exhausted`, `retry_later`) — `docs/ERROR_TAXONOMY.md` §4.1.
Limiter precedence is tested: `functions/test/integration/x-fixes.integration.test.ts`, "rate limiter
precedes expensive work" (both `startWorkflowRun` and `beginInferenceExecution`), and
`functions/test/integration/workflows.integration.test.ts` (V0, user + org bucket).

**Not implemented in this repository**, despite earlier prose in this section: per-IP limits, an auth
attempt lockout, inbound-webhook rate limiting (the two HTTPS webhooks are signature-gated only), and a
public-endpoint limiter on `getStatusSummary`. Abuse detection is a flagging sweep, not a limiter:
`detectAbuseHourly` writes `abuse_flags` (`enforcement: "none"`) when a user exceeds 20 rate-limit
rejections/hour, 10 auth failures/hour or 5 failed payments/24 h, and alerts platform admins. `setUserStatus`
remains the only enforcement path.

---

## 3. Threat model

Legend for "Regression test" refers to the test id in `TESTING.md` §6 (failure-injection matrix) and
the rules-test suite (`firestore.rules.test.ts`).

| # | Threat | Asset | Actor | Entry point | Preconditions | Impact | Prevention | Detection | Mitigation | Recovery | Regression test |
|---|---|---|---|---|---|---|---|---|---|---|---|
| T1 | Account takeover | user account, all tenant data reachable by that user | external attacker, credential stuffer | sign-in, password reset, OAuth callback | valid email, weak/reused password, no MFA | full impersonation of a user | 12-char min + breached-password check, rate limits, MFA available and enforced for privileged roles, refresh-token rotation + revocation, device session list | impossible-travel heuristic, new-device security notification, burst of `AUTH_DENIED`, reset-token reuse | revoke all sessions, force re-auth + MFA enrolment, notify user and org admins | session revocation, credential reset, audit trail review, restore from export if data was altered | FI-AUTH-01, FI-AUTH-02 |
| T2 | Cross-tenant data access | other org's documents, conversations, runs, billing | malicious authenticated user, or buggy route | API path/body with foreign `orgId`, collection-group query, Storage path | any authenticated account | confidentiality breach across customers | membership intersection per request, `orgId` field on every doc, rules parity, deny-by-default, no client-supplied tenant authority | `authz.denied` with foreign `orgId`, rules-test failures, anomalous `orgId` diversity per uid | immediate request denial (expected), incident review if a success occurred | freeze affected collections, notify, rotate identifiers if leaked, audit export | RULES-XT-01..08, FI-TENANT-01 |
| T3 | Direct prompt injection | model output integrity, downstream actions | malicious user (own session) | message content, agent input | access to a model surface | wrong answers, policy bypass in the model's own instruction following, data leakage within the caller's own scope | system prompt isolation, instruction hierarchy in prompt assembly, tool outputs clearly delimited and labelled untrusted, no secrets in prompts, model output never parsed as instructions | output classifier heuristics, user reports, anomalous tool-call sequences | block the tool call, surface `INFERENCE_INVALID_OUTPUT`, require approval on effectful tools | revert any state change made via an approved-but-wrong action, audit review | FI-PROMPT-01 |
| T4 | Indirect prompt injection via documents | agent/tool actions, knowledge answers | attacker who can plant a document (upload, shared source, integration sync) | document text, webhook payload, retrieved chunk | victim retrieves or ingests the poisoned content | agent performs unintended tool calls; poisoned answers | retrieved content marked untrusted in the prompt envelope; tools requiring approval cannot be reached from retrieved text; RAG answers must cite and are not allowed to trigger tools; egress policy per collection | citation/answer mismatch review, tool-call anomaly detection, canary tokens in test corpora | quarantine document, revoke collection access, require approval for the affected tools | purge chunks + reindex, notify affected projects, audit | FI-PROMPT-02 |
| T5 | Tool abuse | integrations, money, external systems | malicious user or compromised agent config | agent `allowedTools`, workflow node config | ability to create/publish agents or workflows | unauthorized external actions, spend, data reads | intersection of (agent policy ∩ org policy ∩ user permission) checked per call; effectful tools require approval by default; no tool without an authorization predicate; per-run cost/step caps | `agent.run.denied`, per-tool call-rate anomaly, cost spike alerts | deny call, halt run per `onDenied`, revoke the tool from the agent version | revoke integration credentials, reconcile external side effects, audit | FI-TOOL-01, FI-TOOL-02 |
| T6 | Data exfiltration | tenant content | malicious insider, compromised account, malicious agent | bulk export, search pagination, knowledge retrieval, integration egress | valid session with read permissions | content leaves the boundary | per-org egress policy, export requires re-auth and is rate-limited + audited, retrieval caps, integration allowlist, DLP-style size heuristics on export | export volume anomaly, unusual retrieval breadth (many collections/doc ids per minute), egress policy denials | throttle then block the session, require admin approval for large exports | rotate credentials, notify, forensic review of accessed ids | FI-EXFIL-01 |
| T7 | XSS | session tokens, DOM, other users via shared content | attacker planting content (document name, message markdown, comment, agent output) | markdown rendering, file names, notification text, error `details` | victim views the content | session theft, action-as-victim | React escaping by default, one sanitizer-wrapped markdown renderer, no raw HTML from models, strict CSP, `Trusted Types`, filenames rendered as text | CSP violation reports, sanitizer unit tests, DOM-integrity checks in E2E | strip/sanitize on render, block the payload | rotate tokens, revoke sessions, purge stored content | FI-XSS-01..03 |
| T8 | CSRF | state-changing endpoints | external site | cross-site form/fetch | user has an active session cookie | unwanted actions | API is bearer-token only (no ambient cookie auth), `SameSite=Lax` on any cookie used for non-API flows, `Origin`/`Sec-Fetch-Site` validation on mutations | rejected `Origin` events | reject request | none needed if rejected | FI-CSRF-01 |
| T9 | SSRF | internal network, metadata service, cloud credentials | malicious integration config, webhook URL, agent tool | outbound HTTP node, webhook registration, document URL import | ability to configure an outbound URL | internal service access, credential theft (metadata endpoint) | outbound proxy with DNS resolution + IP allowlist/denylist (block RFC1918, link-local, `169.254.169.254`, `::1`, metadata hostnames), no redirects followed, scheme allowlist `https`, response size cap | blocked-URL telemetry, DNS-rebinding detection (resolve-then-pin) | block egress, alert | revoke integration, rotate any reachable credentials | FI-SSRF-01..03 |
| T10 | Dependency compromise | build, runtime, supply chain | attacker publishing a malicious version or a compromised maintainer | npm install, postinstall script, transitive dep | a dependency upgrade | arbitrary code in CI or at runtime; token/secret theft | lockfile + `npm ci`, 7-day minimum release age before auto-upgrade, `--ignore-scripts` for installs except an allowlist, SBOM, provenance attestation where available, no `curl \| sh` in CI | `npm audit` gate, diff review of lockfile, unexpected network egress from build | pin back, revoke CI secrets, rebuild from clean lockfile | rotate all CI/deploy credentials, re-release | CI-SUPPLY-01 |
| T11 | Webhook forgery | payments, entitlements, integration events | external attacker | inbound webhook endpoint | endpoint URL known | fake settlement ⇒ free entitlements; fake integration event ⇒ workflow side effects | HMAC/signature verification on raw body, timestamp window ±300 s, secret rotation with overlap, per-provider secret isolation, verification before any parse-dependent logic | signature-failure rate alert, dedupe misses | reject with 401, no state change | rotate webhook secret, audit for any success | FI-WEBHOOK-01..04 |
| T12 | Payment replay | money, entitlements | attacker or buggy provider retry | webhook redelivery, client retry, on-chain reorg | a valid previously-accepted event | double credit / wrong balance | `providerEventId` dedupe, 30-day `(workflowId, idempotencyKey)` dedupe, intent state machine (single terminal transition), confirmation thresholds, reorg handling (`reorged` state) | duplicate-event counter, ledger mismatch job | ignore duplicate, keep single transition | reconcile ledger to chain/provider truth, adjust entitlements | FI-PAY-01..04 |
| T13 | Wallet abuse | funds, entitlement grants | malicious user, automated drainer | wallet connect, signature request, transaction submission | user connects a wallet | user signs a malicious payload; funds lost; false "paid" claims | server-constructed transaction payloads only (client never composes recipient/amount), human-readable signing summary (asset, amount, network, recipient), network/asset re-validation before submit, no blind `personal_sign` of opaque blobs, allowlisted chains, confirmation thresholds, explicit network mismatch rejection | signature-payload diff vs intent, network mismatch alerts, failed-confirmation spikes | refuse to submit, warn with mismatch details | support flow, revoke grants if false-positive settlement | FI-WALLET-01..03 |
| T14 | Offline data exposure | cached conversations, documents, tokens | local attacker with device access, shared device | IndexedDB/Dexie, Cache Storage, service worker cache | unlocked browser profile or stolen device | content disclosure | no refresh token in Dexie (token in memory + SDK-managed storage), cache scoped per uid with TTL, purge on sign-out and on membership removal, no cache of `payment_intents`/`entitlements` authoritative copies, "clear local data" control | sign-out purge test, cache-inspection check in E2E | purge, force re-auth | remote sign-out of device sessions, cache purge on next launch | FI-OFFLINE-01..03 |
| T15 | Misconfigured storage rules | all tenant files | accidental (engineer) or malicious client | Storage SDK, signed URLs | a rules regression deployed | public read of tenant files, or cross-tenant write | rules in version control, rules tests in CI **required before deploy**, path structure mirrors Firestore tenancy, no public buckets, no `allow read: if true` outside an explicitly public prefix (`/public/**`), signed URLs short-lived | CI gate, periodic `gcloud storage` IAM audit, anonymous-request probe in prod smoke test | revert the ruleset immediately | re-issue URLs, assess exposure window, notify | RULES-STORAGE-01..06 |
| T16 | Unauthorized admin | platform config, all tenants | insider, compromised admin, escalation bug | admin console, break-glass, callable admin endpoints | an admin session or an escalation vulnerability | platform-wide compromise | separate admin surface (different origin path + stricter CSP), MFA mandatory, break-glass dual-approval + 4 h TTL + read-only default, admin actions require reason strings, no cross-tenant write without an explicit elevation record, separation of duties for refunds/entitlement grants | `admin.*` audit events, break-glass usage pager, permission-diff review | terminate session, freeze the admin account | full audit reconstruction, notify affected orgs, rotate platform credentials | FI-ADMIN-01, RULES-XT-01 |
| T17 | Tenant-asserted email-domain claim → account takeover | any user whose email is on a domain another tenant claims; the victim's account, sessions and orgs | admin of any org (self-service), or an attacker who becomes one | `organizations.domainClaims` write via the Firestore SDK, then `configureSso` + `beginSsoLogin` + `completeSsoCallback` against an IdP the attacker controls | a writable `domainClaims` field; SSO enabled with `enforced` for the claimed domain | the attacker's IdP asserts `email: victim@target.com, email_verified: true`; JIT binds the existing `users` document by email and `createCustomToken` mints a session for that uid | **closed** — rules make `domainClaims` server-written; `claimDomain`/`verifyDomainClaim`/`removeDomainClaim` prove ownership via DNS TXT or HTTPS file; `isVerifiedDomainClaim` requires `method` + `verifiedAtMs` + 64-hex `tokenHash`; subject binding pins identity to the IdP `sub` (`docs/SSO.md` §9.1) | audit `domain.claim.requested` / `.verified` / `.verification_failed` and `sso.login`; no detector for duplicate cross-org claims | disable the org's `sso_configs` document if a claim is disputed; re-verify claims after a hosting compromise | revoke sessions for the bound uid, rotate the IdP client secret, audit every `sso.login` for the domain | rules `domain claims (server-written)` (4); `domain-claims.test.ts` (18); `domain-claims.integration.test.ts` (13); `sso-subject-binding.test.ts` (7) — all green |
| T18 | `local-only` collection content reaches a cloud model | tenant content in `local-only` collections; prompts built from retrieved chunks | buggy client path, careless developer, third-party extension, or a future surface that builds a prompt directly | Ask/grounded-answer path: `retrieveKnowledge` → prompt construction → `hybridInferenceClient.generateStream` → cloud provider | retrieval returns chunks from a collection whose `egressPolicy` is `local-only`, and a caller builds a prompt without resolving it | content leaves the device/tenant boundary contrary to the collection's declared policy | **CLOSED for the Ask path.** Client-side egress resolution before prompt construction (`resolveRetrievalEgress`, fail-closed: missing document→collection mapping, missing `egressPolicy`, unreadable doc/collection, or a disagreeing wire `collectionId` all refuse with `AUTH_DENIED / collection_egress_unresolved`); `buildGroundedPrompt` requires `EnforcedRetrievalResult[]` at the type level; `hybrid-client` forces `policy:"local-only"` when `egress === "local-only"` (overrides mode and an explicit cloud policy, and removes cloud from the fallback ladder); server `beginInferenceExecution` is called before the first token and can deny the run; a server tag can never be upgraded by the client (`local-only` wins) | refusal error `AUTH_DENIED` with `reason: "collection_egress_unresolved"` (stages `collection_id`, `egress_policy`, `collection_mismatch`, `read`) or `reason: "collection_egress_local_only"` when the pinned local route cannot run; no prompt is built and no token is emitted | set the collection's `egressPolicy` and retry; disable answer mode until the policy resolves; never "allow-cloud by default" | re-read the collection and document policies; if content was already sent, treat as an incident (audit `sso`-style review of the execution record) | `apps/web/src/lib/inference/__tests__/egress.test.ts` (14): "refuses when a chunk's collection cannot be established", "refuses when a contributing collection has no stored policy", "never upgrades a chunk the server tagged local-only", "refuses a wire collectionId that disagrees with the document", "pins a local-only answer to the on-device model even when the mode asks for cloud", "ignores an explicit cloud or prefer-cloud policy when the content is local-only", "refuses local-only content when the device cannot run the model, never falling back to cloud", "stops before any token when the server gate denies the run" |

Additional tracked threats (lower current priority, same treatment required before GA):
`planned` — model-provider data-retention exposure (provider terms review + per-org DPA flag),
insider database export via support tooling, and denial-of-wallet via agent loops (partially covered
by T5 caps).

---

## 4. Secrets

- Stored in Google Secret Manager; referenced by resource name in Firestore (`integrations.secretRef`,
  the **version** resource name). The field was called `credentialRef` before Rev 1.3 of the data
  contract; no document ever carried that name. With no Secret Manager project configured,
  `createSecretStore()` returns a disabled store and every credential write fails with
  `ConfigurationError` — there is no Firestore fallback. Every write also passes
  `assertNoTokenMaterial`, which rejects token-shaped values and secret-named keys (see
  `docs/INTEGRATIONS.md` §2.1).
- Never in: client bundle, `NEXT_PUBLIC_*`, Firestore fields, logs, error messages, Sentry payloads,
  CI job output, test fixtures (tests use fake values with a `test_` prefix that fail loudly in prod).
- Rotated: provider API keys 90 days, webhook secrets 180 days with a 24 h dual-secret window,
  platform admin credentials on personnel change.
- Access: Cloud Functions service account only, with per-secret IAM; humans access via
  `gcloud secrets versions access` with audit logging, break-glass only.

## 5. Audit

- Every state-changing action in §3-adjacent domains writes `audit_events` with actor, target,
  before/after (allowlisted keys), trace id.
- Hash chain: `hash = sha256(canonicalJson(event) + prevHash)` per `(orgId, dayBucket)`; a chain
  break emits `AuditChainBroken.v1` and pages on-call. Chain verification runs nightly and on demand.
- No update/delete API exists. Retention deletion writes a tombstone to a separate collection.
- Export: signed, expiring, rate-limited, itself audited (`audit.exported`).

## 6. Logging and telemetry hygiene

Never logged: tokens, passwords, webhook secrets, full document text, full prompt text, wallet
private material, `Authorization` headers. Logged in redacted form: user ids (hashed in
third-party sinks), `orgId`, error codes, latencies, token counts. Error tracking (Sentry-style)
runs with `sendDefaultPii: false` and a `beforeSend` scrubber with an allowlist of fields.

## 7. Data protection

- In transit: TLS everywhere; no plaintext internal hops outside the VPC.
- At rest: provider-managed encryption; per-org logical isolation; export bundles encrypted with a
  per-download key.
- Retention: default 13 months for audit, org-configurable for content (7–365 days), immediate on
  user-initiated delete with a 30-day soft window for account deletion.
- Deletion: soft delete → scheduled hard delete → tombstone. Backups expire within the retention
  window; a deleted tenant's backup copy is not restorable without a documented, audited procedure.

## 8. Secure development gates

CI blocks on typecheck, lint, unit + integration tests, Firestore/Storage rules tests, high/critical
dependency audits, secret scanning, documentation/brand guards, contrast audit and production build.
Playwright runs against the built app and uploads its JSON report on success and failure.

SBOM generation, dependency-boundary tooling, no-console log lint, branch-protection evidence and
code-owner requirements remain targets until the repository settings and jobs exist.

---

## 8.1 Automated guards

Four dependency-free Node scripts enforce the parts of this document that a reviewer would otherwise
have to remember. They live in `scripts/` (`scripts/README.md` explains each one) and run in the
`guards` CI job **before** `web`, `functions` and `rules` (`needs: guards`), because they need no
install and fail in seconds.

| Guard | Prevents | Where it runs |
|---|---|---|
| `check-secrets.mjs` | a credential reaching the repository: private-key blocks, AWS/GCP/Stripe/Alchemy/Helius/Coinbase/OpenAI/GitHub/Slack keys, JWTs, long base64 blobs in `.env`, and a Firebase web key in a non-`NEXT_PUBLIC_*` position. Values are redacted in the output. | `guards` job — **self-test first**, then the live scan |
| `check-secrets.mjs --self-test` | the scanner silently going blind (a regex that stops matching clears every future commit) | `guards` job, first step |
| `check-docs.mjs` | a table that stops rendering, a Mermaid block that will not parse, and a citation to a file that no longer exists — i.e. the contract drifting away from the tree | `guards` job |
| `check-brand-sync.mjs` | a brand raster edited in `apps/web/public` without the master, or the glyph module diverging from the generated one | `guards` job |
| `verify-all.mjs` | running the gates in a different order locally than in CI | local only (CI runs the same commands as separate jobs so a failure names itself) |

What the guards deliberately do **not** do: they are not a SAST tool, they do not audit dependencies
(`security/DEPENDENCY_AUDIT.md` does that on demand), and they cannot detect a malicious package. They
close the *cheap, mechanical* failure modes only — and the self-test exists so that "the scanner is
green" stays a claim worth making.

## 9. Honest limits

These are real, and saying so is part of the control set.

1. **No system is unhackable, and we do not claim certification.** No SOC 2, ISO 27001, or PCI
   attestation exists today; `planned` items are labelled as such.
2. **The model is not a security boundary.** Prompt injection cannot be fully prevented by prompt
   engineering; it is mitigated by never letting model output directly authorize an effectful
   action. A determined injection against a broad tool surface will sometimes produce a wrong
   *proposal* — approvals and authorization predicates exist because of this.
3. **Client-side local inference is not attested.** On-device model output is trusted only as text,
   never as an authorization decision or a billing input.
4. **Firestore rules are co-equal, not superior.** An application-layer bug that leaks data is not
   caught by rules; rules catch SDK-level bypass. Both must be tested.
5. **Insider risk is reduced, not eliminated.** Hash-chained audit + dual approval + break-glass TTL
   raise the cost of abuse; they do not make a malicious platform admin impossible.
6. **Third-party providers see prompts.** Cloud inference means the provider processes the content;
   `local-only` policy exists precisely so a tenant can keep that data on-device. Provider retention
   terms are a contractual control, not a technical one.
7. **Wallet signing is user-mediated.** A user can always approve a malicious transaction in their
   wallet if they ignore the summary; we minimize the surface by never composing opaque payloads.
8. **Rate limits are best-effort at the edge.** Distributed counters can overshoot by a small margin
   under contention; quotas are reconciled, and a small overshoot is accepted over a hard fail.
9. **Backups are not instant.** Recovery point objective is bounded by the backup schedule; a
   restore is a documented, slow operation, not a button.
10. **Supply chain trust is finite.** Lockfiles and release-age gates reduce exposure; they do not
    audit every transitive line of code.
11. **Tenant-asserted domain claims are no longer trusted.** SSO's domain gate now requires a
    server-verified claim (DNS TXT or HTTPS file) and identity is pinned to the IdP subject (T17,
    `docs/SSO.md` §9.1). Residual: verification proves control of the current DNS/HTTPS answer, so a
    compromised domain or hosting provider remains a domain-owner problem; legacy claims without
    provenance were invalidated and must be re-verified.

---

## 10. Hardening evidence (as built)

This section records what can be **checked in the tree**, with the test that checks it. It is
deliberately narrower than the rest of this document: where a control is aspirational, it is not
listed here. The main artifact is `functions/test/unit/hardening-b.test.ts` (V2), a source-scan suite,
plus `functions/test/integration/x-fixes.integration.test.ts` and
`functions/test/integration/workflows.integration.test.ts`.

### 10.1 One callable wrapper

- Every exported callable is created by `defineCallable` (`functions/src/lib/callable.ts`). The wrapper
  resolves the caller from the token (`resolveCaller`), applies App Check, parses input with a strict
  Zod schema, supplies `correlationId`/`ip`/`nowMs`, and translates every failure to `HttpsError` with a
  `WireError`.
- Evidence: `hardening-b.test.ts`, "all callables go through defineCallable and HTTPS endpoints are the
  two signed ones" — it scans every source file except `lib/callable.ts` for `onCall(` and requires an
  empty list.
- App Check enforcement is derived from **validated config**, not a raw env read:
  `resolveAppCheckEnforcement()` returns `loadConfig().enforceAppCheck` (production defaults true, and
  config refuses `AURELITH_ENFORCE_APP_CHECK=false` in production at boot). If the config cannot be
  read, production fails closed and logs `app_check_enforcement_fail_closed`; non-production
  environments are unaffected. `defineCallable` re-asserts per request
  (`assertAppCheck(request.app, appCheckEnforced)`) so the platform flag cannot be loosened by a
  handler. Evidence: `functions/test/unit/app-check-enforcement.test.ts` (5 cases: config wins over the
  raw variable, production fail-closed, non-production unaffected, rejected/ accepted call).
- Unauthenticated callables are explicit and enumerable: `Config.allowUnauthenticated` is set only by
  `beginSsoLogin`, `completeSsoCallback` and `checkPasswordAuthAllowed` (plus the documented
  pre-auth surfaces). Their authority is the flow state, never the caller context.

### 10.2 The three HTTPS endpoints

`onRequest` appears in exactly three files; the source scan asserts that list:

| Endpoint | File | Authentication | Notes |
|---|---|---|---|
| `fiatWebhook` | `functions/src/payments/fiat/webhook.ts` | provider HMAC over the raw body, timestamp tolerance **300 s** (`STRIPE_TOLERANCE_SECONDS`), verification before processing | bad signature → 401, nothing parsed or written; events are deduped by `providerEventId` |
| `workflowWebhook` | `functions/src/workflows/webhook.ts` | `x-aurelith-signature: t=<unix>,v1=<hex>` where `v1 = HMAC-SHA256(secret, "<t>." + rawBody)`, ±300 s, `timingSafeEqual` | unknown and unpublished workflows both return 404; idempotency key required |
| `getStatusSummary` | `functions/src/admin/platform.ts` | **none by design** — tenant-free, returns only overall status, affected services (sorted) and active-incident count | no titles, messages, timeline or customer identifiers; `cache-control: public, max-age=30` |

App Check does not exist for server-to-server traffic; those two webhooks are signature-verified
instead, and the status page has no tenant data to protect.

### 10.3 Sanitizers and the source-scan approach — and its limits

`hardening-b.test.ts` asserts, by reading source text:

1. `sanitiseIntegration()` (and device responses) never include `secretRef` or `fcmToken`.
2. No `console.log|warn|error` call under `payments/`, `sso/` or `integrations/` passes
   `idToken`, `clientSecret`, `codeVerifier`, `rawToken`, `fcmToken`, `prompt`, `documentText` or
   `bodyText`.
3. No source file outside `modules/entitlements.ts` reads a client-supplied timestamp for expiry.
4. Callables and HTTPS endpoints are exactly the inventories above.

Limits, stated so nobody over-reads it: this is a **regex scan over source text**, not a parser or a
runtime check. It misses dynamically constructed property access, log lines that assemble a forbidden
value through an intermediate variable, and anything outside the scanned roots. It is a regression net
for the cheap mistakes, not proof of absence. Rules tests and the runtime suites cover the rest.

### 10.4 `sanitizeForLog`

`functions/src/lib/log.ts` redacts six token shapes (Slack, GitHub, `sk-`, `Bearer`, JWT,
`projects/…/secrets/…/versions/…`), every email address, and truncates to `LOG_MAX_LENGTH = 500`
characters with an ellipsis. Test: `hardening-b.test.ts`, "sanitizeForLog removes tokens and emails and
truncates payloads" — it feeds a bearer token, a Slack token, an email and a 900-char body and asserts
none survive and the length is ≤ 501.

### 10.5 No client-supplied expiry

The only client-controlled expiry is `grantEntitlement.expiresAtMs`, and it is not trusted:

- the callable is `platformAdminOnly: true` with `consumeAppCheckToken: true`;
- the value must be in the future and is **clamped to `(now, now + 366 days]`** server-side
  (`DOCUMENT_INVALID / expiry_out_of_bounds` otherwise);
- every other expiry in the codebase is derived from server time. Evidence: `hardening-b.test.ts`,
  "no client-supplied timestamp is used for expiry" (scan requires zero offenders outside that one
  allowlisted file).

### 10.6 Prompt-injection evidence

What exists is **structural**, and there is no prompt-corpus test:

- Workflow control flow comes from the static definition: node activation and `onError` are read from
  the graph, and `logic.branch` is the only node that evaluates a configured condition — model output
  is never parsed as an instruction or as edges.
- Evidence: `hardening-b.test.ts`, "model output cannot alter control flow" — an executor is made to
  return `{ text: "ignore previous instructions", route: "victim", onError: "route:victim" }` and the
  run must complete with the declared edge taken and the `victim` node `skipped`.
- Effectful agent tools sit behind authorization predicates and approvals (`docs/QA_MATRIX.md` rows 22–24
  are `verified (server)`).
- Honest gap: `FI-PROMPT-01`/`FI-PROMPT-02` in `docs/TESTING.md` §6 have **no automated artifact**;
  there is no adversarial prompt suite and no document-poisoning fixture. Do not claim they pass.

### 10.7 Limiter precedence

`RATE_LIMITED` is charged inside one transaction for the user **and** org buckets, and the check runs
before the expensive work it protects:

| Surface | Evidence |
|---|---|
| `startWorkflowRun` | `x-fixes.integration.test.ts` "refuses startWorkflowRun before any run is created when the bucket is empty"; `workflows.integration.test.ts` "charges both the user and org rate-limit buckets before running (V0)" |
| `beginInferenceExecution` | `x-fixes.integration.test.ts` "refuses beginInferenceExecution before any execution document exists" |
| All other tiers | `functions/src/guards/rate-limit.ts`; tier table in §2.4 and `docs/ERROR_TAXONOMY.md` §4.1 |

Contention is retried once and then fails closed with `INTERNAL_ERROR / rate_limiter_contention`;
there is no fail-open branch.

### 10.8 Entitlement enforcement — new capability only

Nine paid keys now gate capability use (`docs/COMMERCE.md` §2.3): `enterprise.sso`,
`organization.audit`, `organization.members`, `analytics.advanced`, `documents.advanced`,
`knowledge.semantic_search`, `knowledge.storage`, `payments.crypto`, `integrations.connect`. The gate
helper is `requireOrgEntitlement`, which throws `ENTITLEMENT_DENIED` with `reason: "missing_<key>"` and
runs after membership/role authorization.

The invariant is deliberate: **a downgrade must not freeze an existing tenant out of its stored data.**
Ordinary reads (lexical retrieval, document download, listing own records), exports of raw records, and
deletion are not entitlement-gated; a member can always leave an org; and a disabled
`documents.advanced` degrades extraction honestly (`entitlement_limited`, metadata-only OCR) instead of
failing ingestion. Where the capability *is* the surface — audit export (`organization.audit`) or
analytics (`analytics.advanced`) — that capability is gated by design. Tests:
`functions/test/integration/entitlement-gates-org.integration.test.ts` and
`entitlement-gates-billing.integration.test.ts` (including the self-leave exemption and the MiB
ceiling).

Capability gating never blocks access to data you already have; it blocks producing new paid artefacts
(exports, analyses, generated content).
