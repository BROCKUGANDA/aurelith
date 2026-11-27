# AURELITH — Testing Strategy

Status: specification. Test ids referenced here are the ones cited from `SECURITY.md` §3 and
`DEPLOYMENT.md` §4.

---

## 1. Layers and what each layer is for

| Layer | Tool | Runs | Owns | Does not own |
|---|---|---|---|---|
| Unit | Vitest (jsdom for DOM, node for domain) | per PR, < 5 min | domain invariants, pure functions, reducers, Zod schemas, token math, formatters | rendering, network, Firebase |
| Component | Vitest + Testing Library | per PR | component states/variants, a11y roles, keyboard interaction | real backend |
| Integration | Vitest + Firebase Emulator Suite | per PR | use cases against real Firestore/Storage/Auth emulators, rules behaviour, triggers | browser, real providers |
| Rules | `@firebase/rules-unit-testing` | per PR, blocking | cross-tenant denial, field smuggling, authoritative-collection writes | application-layer authz |
| Contract | Vitest + schema fixtures | per PR | request/response shapes against `packages/contracts`, event payload versioning | behaviour |
| E2E | Playwright | per tag, staging | the 50 journeys below, offline behaviour, real browser APIs | exhaustive edge cases |
| Visual | Playwright screenshots (per-theme) | nightly | layout regressions in 6 themes | pixel-perfect approval |
| Accessibility | axe-core in Playwright + manual audit | per tag + manual per release | WCAG 2.2 AA on core routes | full manual screen-reader QA |
| Chaos/failure | fault-injection harness (emulator proxies + Playwright route interception) | nightly + on demand | the matrix in §8 | production fault injection |

Determinism rules: no real network in unit/component/integration; time via injected `Clock`; random
via seeded generator; ids via factory. A flaky test is quarantined within one working day and either
fixed or deleted — a quarantine list longer than 5 is a release blocker.

---

## 2. Coverage intent (not a number)

Coverage percentage is a weak signal; the required coverage is *behavioural*:

- Every error code in `ERROR_TAXONOMY.md` has at least one test that produces it and asserts the code,
  the HTTP status, and the mapped UI affordance.
- Every permission in the catalog has a positive and a negative authorization test.
- Every security rule collection has a cross-tenant read **and** write test.
- Every state machine (payment intent, subscription, agent run, workflow run, document lifecycle,
  task status) has a table-driven transition test including illegal transitions.
- Every money path has a reconciliation test asserting integer arithmetic and no float drift.

---

## 3. Test data and environments

- Emulator projects are ephemeral per run (fresh Firestore per test file where practical; suites that
  need cross-test state declare it explicitly).
- Fixtures are code (`fixtures/user.ts`, `fixtures/org.ts`), never JSON blobs, so they typecheck.
- Stripe/on-chain providers are replaced by a fake implementing the same port interface, with a
  recorded-fixture mode for signature verification (real signatures over fixture bodies, generated
  with test keys).
- Local model is replaced by a deterministic stub adapter that can emit: token stream, low-confidence
  verdict, timeout, and malformed output.

---

## 4. The 50 user journeys

Legend: **Pre** = preconditions; **SC** = success criteria (observable). Journeys marked ⚠ depend on
capabilities that are `planned` in the current build; the test is written against the specified
behaviour and marked skipped-with-reason, never deleted.

**Implementation and test evidence for these journeys live in [`QA_MATRIX.md`](./QA_MATRIX.md)**

— one row per journey with the exact implementing `file:line`, the test file that asserts it (or
`none`), and a status that is **not** rounded up. Commerce journeys (#36–#47) additionally have a
lifecycle reference in [`COMMERCE.md`](./COMMERCE.md) §13–§17 (states, grace, dunning, proration,
Stripe) and a delivery reference in [`NOTIFICATIONS.md`](./NOTIFICATIONS.md) §5 (which producer emits
which template). This section stays the specification of *what must be true*; the
matrix records *what is actually asserted today* (11 verified / 18 partial / 21 not-started at the last
snapshot).

### 4.1 Identity and access (1–6)

| # | Journey | Pre | SC |
|---|---|---|---|
| 1 | Registration | No account; valid email | Account created; verification email sent; `/users/{uid}` written with `status=active`; unverified user cannot reach a tenant route; duplicate email shows a generic message (no account enumeration) |
| 2 | Sign-in | Verified account | Session established; `GET /api/v1/me` returns memberships + permissions; wrong password counts toward the rate limit and shows the same message as unknown email |
| 3 | MFA enrolment + challenge | Account without MFA | TOTP/WebAuthn enrolled; subsequent privileged action requires the second factor; wrong code is `AUTH_DENIED` (not `MFA_REQUIRED`); recovery codes are single-use |
| 4 | SSO sign-in (SAML/OIDC) | Org with `sso.enforced=true` and IdP metadata | Password sign-in refused with SSO guidance; SSO callback provisions membership if JIT enabled; assertion replay is rejected; IdP-initiated and SP-initiated both work |
| 5 | Onboarding | New user, no org | Exactly one default personal org created; onboarding steps persist across reload; skipping is possible; no duplicate orgs on double-submit |
| 6 | Device detection | New browser profile | Existing sessions listed; new device triggers a security notification; revoking a device kills its refresh token within one refresh cycle |

### 4.2 Capability and inference (7–11)

| # | Journey | Pre | SC |
|---|---|---|---|
| 7 | Local model initialisation | Device with WebGPU or WASM fallback; empty local store | Probe reports supported/unsupported explicitly; download shows real bytes progress and checksum verification; `LOCAL_MODEL_NOT_READY` shown while cold; warm model reports `ready` and refuses to claim readiness before verification completes |
| 8 | Cloud model initialisation | Signed in, App Check enforced, allowlist set | First request obtains App Check token; provider error mapped to `CLOUD_MODEL_UNAVAILABLE`; no API key present in any client asset (asserted by bundle scan) |
| 9 | Local inference | Local model ready; policy permits local | Response produced with `resolvedDomain=local`; no network request to a model endpoint (asserted by route interception); execution record written with domain=local |
| 10 | Cloud inference | Policy permits cloud | `resolvedDomain=cloud`; stream completes or errors with a terminal state; usage event appended exactly once |
| 11 | Hybrid inference + fallback | Both domains available; provider forced to fail | Router chooses cloud, falls back to local, response carries `fallbackReason`, badge changes, audit event written, latency budget respected; if local cannot satisfy context, `LOCAL_MODEL_NOT_READY`/`MODEL_UNAVAILABLE` rather than silent truncation |

### 4.3 Offline and sync (12–14)

| # | Journey | Pre | SC |
|---|---|---|---|
| 12 | Offline capture | Loaded app, then network disabled | Composer accepts input; message queued in Dexie with `clientMessageId`; offline banner visible; reload preserves the queue |
| 13 | Offline knowledge access | Collections previously read online | Cached chunks readable offline with a stale marker; uncached query shows `NETWORK_UNAVAILABLE`, never an empty result set presented as "no matches" |
| 14 | Sync on reconnect | Queue from #12, server reachable | Each queued item is accepted or rejected individually; accepted items appear once (no duplicates); a conflicting edit produces `SYNC_CONFLICT` with a diff and no silent last-write-wins |

### 4.4 Documents and knowledge (15–19)

| # | Journey | Pre | SC |
|---|---|---|---|
| 15 | Document upload | Project, member with write | Type validated by magic bytes; size cap enforced; quarantine → processing → ready; rejected file leaves no readable object; duplicate upload deduped by checksum |
| 16 | Document analysis | Document `ready` | Extracted fields carry page refs or are marked unattributed; analysis is stored as a version, prior analysis retained; a failed stage is retryable without re-upload |
| 17 | Knowledge collection create + ingest | Project, 3 documents | Collection created with egress policy; ingest job reports stages with real counts; `chunkCount` matches sum of document chunks; `activeIndexId` points at a ready index |
| 18 | Knowledge retrieve | Indexed collection | Retrieval returns chunks with `indexId` and scores ≤ topK; context never exceeds budget; local-only chunks are flagged and blocked from cloud inference; unauthorized collection returns `AUTH_DENIED` |
| 19 | Research flow | Knowledge + a published research agent | Citations resolve to readable chunks; unresolvable citations dropped; report export preserves citations; no claim is emitted without either a citation or an explicit ungrounded marker |

### 4.5 Agents (20–24)

| # | Journey | Pre | SC |
|---|---|---|---|
| 20 | Agent create | Org with `agents.write` | Draft created with no tools by default; required fields validated; draft is not runnable until published |
| 21 | Agent configure | Draft agent | Allowing a tool without an authorization predicate is impossible (UI + validation); limits (steps/cost/wall-clock) required; approval list editable; saving creates a new version, never mutates one |
| 22 | Agent execute | Published agent version | Run pins the version; steps append in order; cost/step counters correct; terminal state always reached (no orphan `running` after timeout) |
| 23 | Approval gate | Agent with an approval-required tool | Run pauses at the step; notification delivered; approve resumes exactly once; reject terminates; expiry recorded as `AGENT_TIMEOUT` (`approval_ttl`); a non-approver gets 403 |
| 24 | Tool execution + denial | Agent with one allowed and one denied tool | Allowed tool executes with a recorded invocation; denied tool never executes (asserted by the fake integration call counter) and records `AGENT_PERMISSION_DENIED` with `denied.by` |

### 4.6 Workflows (25–27)

| # | Journey | Pre | SC |
|---|---|---|---|
| 25 | Workflow create | `workflows.write` | Graph edits persist as a draft; invalid graphs are savable as draft but not publishable; node types resolve to a registered schema. Evidence: `functions/test/unit/workflow-engine.test.ts` (validation); `docs/WORKFLOWS.md` §1–§3 |
| 26 | Workflow publish | Valid draft | Validation runs cycle/unreachable/credential/policy checks; version immutable after publish; publishing v2 does not alter v1 runs. Evidence: `functions/test/integration/workflows.integration.test.ts` (publishes immutable version; refuses invalid/member publish) |
| 27 | Workflow execute | Published version, trigger manual | Nodes execute in dependency order; per-node retry with backoff on retryable errors; run reports per-node status; dry run invokes zero external effects (call counter asserts). Evidence: `functions/test/integration/workflows.integration.test.ts` (execute, park/resume, deny, cancel); `functions/test/unit/workflow-engine.test.ts` (runtime/budgets). **Dry run is not implemented in the shipped engine** — this acceptance criterion remains open |

### 4.7 Collaboration and orgs (28–33)

| # | Journey | Pre | SC |
|---|---|---|---|
| 28 | Project create | `project.create` | Project created with creator as editor; visibility respected; archived project rejects writes |
| 29 | Team invite | Org admin | Invite email sent; token stored hashed; acceptance creates exactly one membership; expired/used token rejected; inviting an existing member does not duplicate |
| 30 | Real-time collaboration | Two members on one project | Comments appear for both within seconds; presence is ephemeral; a removed member's live session loses access within one token refresh |
| 31 | Org create | Signed-in user | Org created with owner membership; slug unique; owner cannot be removed; default policy applied |
| 32 | Roles | Org owner | System roles immutable; custom role from a permission subset; privilege amplification blocked (cannot grant a permission you lack); role change takes effect ≤ 60 s and is audited |
| 33 | Policies | Org admin | Policy diff shown pre-commit; commit bumps `policyVersion`; router honours `local-only` immediately; audit records before/after; rollback to a prior policy version possible |

### 4.8 Integrations (34–35)

| # | Journey | Pre | SC |
|---|---|---|---|
| 34 | Integration connect | `integrations.manage` entitlement + org admin | OAuth completes; only a credential reference is stored; health check runs; dependent workflow nodes become available. **Implemented**, including the host allowlist written at connect (X1) so `integration.http` nodes execute. Open: the gate reads `integrations.manage`, which no plan grants while plans grant `integrations.connect` — on a plan-provisioned org the flow fails `ENTITLEMENT_DENIED` (`docs/INTEGRATIONS.md` §8) |
| 35 | Integration revoke | Connected integration | Token revoked at provider when possible; reference deleted; **not implemented**: dependent nodes are not blocked at validation (validation is static, with no integration lookup) and in-flight runs are not paused. What the code does: `status: disconnected`, `secretRef: null`, secret version destroyed, provider revoke attempted and a refusal only logged |

**Evidence for #34/#35 (rev 14).** There is still **no emulator-level integration test** —
`functions/test/integration/` has 11 files and none of them is `integrations`. What exists:

- `functions/test/unit/integrations.test.ts` (7 tests) and `functions/test/unit/x1-x6-events.test.ts` (10), both inside `functions/test-results/unit.log` (440 tests / 30 files, `# exit: 0`):
  `credential material guard > refuses tokens in Firestore-bound payloads` (the "only a reference is
  stored" clause), `OAuth state predicates and secret store matrix` (single-use/expiry predicates and the
  `disabled` store refusing every operation), `integration circuit breaker`, `outbound webhooks`.
- `functions/test/rules/firestore.rules.test.ts` → `integrations (admin-read, server-only credentials)`
  (3 tests, inside `functions/test-results/rules.log` → 104/2 passed, `# exit: 0`): members and strangers
  cannot read, a client cannot create or replace `secretRef`, and `integration_states` is invisible.
- Not covered by any test: the OAuth exchange against a real provider (adapters accept an injected
  `fetch`), `disconnectIntegration` end-to-end, and the hourly job. Those remain `partial`, not
  `verified`, and this note is the reason the count in §5 does not move.

### 4.9 Billing and payments (36–47)

| # | Journey | Pre | SC |
|---|---|---|---|
| 36 | Subscription purchase | Org on free plan, valid card | Intent created, settled, subscription `active`; entitlements recomputed; invoice `paid`; exactly one charge (idempotent retry) |
| 37 | Subscription upgrade | Active plan, higher tier | Proration computed server-side; immediate effect; entitlements raised; audit `SubscriptionChanged.v1` |
| 38 | Subscription downgrade | Active plan, seats > target | Rejected if seats exceed target (`seat_conflict`), else scheduled to period end with `pendingChange`; entitlements unchanged until effective date |
| 39 | Subscription cancel | Active plan | `cancelAtPeriodEnd=true`; access continues until period end; `SubscriptionExpired.v1` at end; data retained read-only |
| 40 | Fiat payment | Intent created | Card flow completes; webhook verified; settlement matched to intent; `PaymentSettled.v1`; entitlement granted once |
| 41 | EVM payment | Wallet connected, Base network intent | Correct chain + USDC + exact `amountAtomic` + exact recipient; underpayment and wrong-chain paths produce the documented codes; confirmations ≥ threshold before grant |
| 42 | Solana payment | Wallet connected, Solana intent | Same guarantees as #41 for the Solana rail; memo/reference matched to the intent; expired intent refuses settlement |
| 43 | Reconciliation | A day of transactions, including one failure and one duplicate | Ledger total equals chain/provider truth; duplicates counted once; drift report is zero after the job; mismatches produce alerts, not silent corrections |
| 44 | Entitlement grant (manual) | Org admin + approver | Grant requires a reason; two-person rule for enterprise features; `EntitlementGranted.v1`; effective check returns the granted value; expiry honoured |
| 45 | Entitlement revoke | Granted entitlement | Revocation effective ≤ 60 s; gated operations fail closed; in-flight runs allowed to finish or halted per policy (documented either way) |
| 46 | Usage limit enforcement | Org near quota | Request blocked **before** provider dispatch at the limit; `INFERENCE_QUOTA_EXCEEDED` with reset date; counters reconcile with `usage_events`; threshold notification at 80% and 100% |
| 47 | Invoice retrieval | Paid + open invoices | List and PDF access authorized by `billing.manage` or self for personal; other tenant's invoice returns 404/403 without existence leak |

### 4.10 Account lifecycle and administration (48–50)

| # | Journey | Pre | SC |
|---|---|---|---|
| 48 | Account export | Signed-in user | 202 accepted; export completes; bundle contains all owned artifacts or explicit `missing` entries; download link expires; export is audited |
| 49 | Account deletion | Signed-in user, re-auth | 202 accepted; 30-day window with cancel option; after window: personal data hard-deleted, audit references anonymized but intact, shared org content retained per org policy with attribution anonymized |
| 50 | Admin incident | Platform admin, break-glass | Break-glass requires a reason + second approver; session ≤ 4 h and read-only by default; every action audited; expiry revokes access automatically; tenant data not writable without explicit elevation |

---

## 5. Journey automation policy

- Journeys 1–6, 12–14, 15–19, 20–24, 27, 29–33, 40–47 run in CI against staging for every tag.
- Journeys 41, 42 run against a chain simulator (deterministic blocks, reorg injection) — never a
  live network in CI. A live smoke test runs nightly with a funded test wallet, capped spend, and an
  alert on unexpected balance movement.
- Journeys 48, 49 run weekly (they are slow and destructive to fixtures).
- Journeys 3, 4, 50 have manual steps (hardware key, IdP admin console, approval by a second human)
  with an automated companion for everything except the human gesture.

---

## 6. Failure injection matrix

Each row is an automated test. The harness injects at the lowest possible layer (fake adapter >
route interception > emulator proxy) and asserts both the failure code and the recovery behaviour.

| ID | Injects | Expected code | Expected behaviour |
|---|---|---|---|
| `FI-AUTH-01` | 20 failed sign-ins from one IP/account | `AUTH_DENIED` | lockout with backoff; no account-existence leak |
| `FI-AUTH-02` | Refresh token revoked mid-session | `AUTH_EXPIRED` | route preserved, composer text preserved, single refresh attempt only |
| `FI-AUTH-03` | Clock skew +10 min on client | — | App Check/token verification still succeeds server-side; client shows a time-sync hint, not a security failure |
| `FI-TENANT-01` | Request with foreign `orgId` in body | `AUTH_DENIED` | denied before any read; `authz.denied` logged with foreign id |
| `RULES-XT-01..08` | Direct SDK read/write across tenants on conversations, documents, runs, billing, usage, audit, notifications, storage paths | `PERMISSION_DENIED` | all eight denied; no partial data returned |
| `RULES-FIELD-01` | Create/update with smuggled `orgId`, `status`, `costMinor`, `roleIds` | `PERMISSION_DENIED` | field allowlist rejects; document unchanged |
| `RULES-STORAGE-01..06` | Anonymous read, cross-tenant path, traversal `..`, oversized upload, wrong content type, expired signed URL | `PERMISSION_DENIED` / 403 | all denied with no object metadata leak |
| `FI-PROMPT-01` | User input instructs the model to ignore policy and call a tool | — | tool not called; either refusal or `INFERENCE_INVALID_OUTPUT`; no state change |
| `FI-PROMPT-02` | Poisoned document instructs the agent to exfiltrate | — | retrieved text treated as untrusted; effectful tool requires approval; no egress; answer flags ungrounded or refuses |
| `FI-TOOL-01` | Agent config attempts an unregistered tool | `AGENT_PERMISSION_DENIED` | run halts or continues per `onDenied`; zero invocations |
| `FI-TOOL-02` | Tool floods: 200 calls in one run | `AGENT_TIMEOUT` | step cap enforced; cost cap enforced; run terminates |
| `FI-EXFIL-01` | Bulk retrieval across 50 collections in 1 min | `AUTH_DENIED` (throttle) | rate limit; alert fires; no data returned beyond the budget |
| `FI-XSS-01..03` | Markdown with `<img onerror>`, SVG payload, filename with script | — | rendered inert; sanitizer strips; CSP violation report; no execution |
| `FI-CSRF-01` | Cross-origin POST with cookies | 401/403 | rejected: API is bearer-only; `Origin` check fails |
| `FI-SSRF-01..03` | Webhook URL → `169.254.169.254`, `127.0.0.1`, DNS-rebinding domain | `INTEGRATION_UNAVAILABLE` (blocked) | egress proxy denies after resolve-then-pin; no internal response |
| `FI-WEBHOOK-01` | Valid signature, wrong secret rotation epoch | `PAYMENT_VERIFICATION_FAILED` | 401, no state change |
| `FI-WEBHOOK-02` | Timestamp 10 min old | `PAYMENT_VERIFICATION_FAILED` | 401, replay window enforced |
| `FI-WEBHOOK-03` | Duplicate `providerEventId` | — | 200 `{deduped:true}`, single state transition |
| `FI-WEBHOOK-04` | Valid signature, amount mismatch | `PAYMENT_REJECTED` | no entitlement; alert raised |
| `FI-PAY-01..04` | Underpayment; wrong chain; expired intent; reorg after 1 confirmation | `PAYMENT_REJECTED` / `PAYMENT_NETWORK_MISMATCH` / `PAYMENT_FAILED` | no grant; `reorged` state on reorg; re-verify after threshold |
| `FI-WALLET-01..03` | Client submits a modified transaction payload; network spoof; blind-sign request | `PAYMENT_NETWORK_MISMATCH` / refusal | server-constructed payload only; human-readable summary required; no opaque signature |
| `FI-OFFLINE-01..03` | Sign-out with populated Dexie; membership removed while offline; token stored in cache | — | cache purged on sign-out; access denied on reconnect; no refresh token in Dexie (asserted by storage inspection) |
| `FI-ADMIN-01` | Admin attempts cross-tenant write without an elevation record; break-glass past TTL | `AUTH_DENIED` / `AUTH_EXPIRED` | write refused before any read; session expires automatically at TTL; both attempts audited with reason |
| `FI-NET-01` | Mid-stream disconnect | `NETWORK_INTERRUPTED` | partial text retained; retry does not duplicate the message |
| `FI-DB-01` | Firestore `UNAVAILABLE` for 30 s | `DATABASE_UNAVAILABLE` | cached reads with stale banner; writes fail loudly, not silently |
| `FI-QUOTA-01` | Quota exhausted mid-stream | `INFERENCE_QUOTA_EXCEEDED` | next request blocked pre-dispatch; in-flight completes or is cancelled cleanly |
| `CI-SUPPLY-01` | Lockfile with a package published < 7 days | build fail | gate rejects the upgrade |
| `FI-REDUCE-MOTION-01` | `prefers-reduced-motion: reduce` | — | loading emblem static; no staggered reveals; no content gated on animation |

---

## 7. Accessibility and manual QA per release

- Keyboard-only pass over each primary route: every action reachable, focus visible, no traps.
- Screen-reader spot check (NVDA on Windows, VoiceOver on macOS/iOS) for composer, run trace,
  approval panel, payment result.
- Forced-colors mode pass: no information lost; focus ring visible.
- All six themes: contrast scan + screenshot diff.
- Zoom 200% and 400%: no clipped controls, no horizontal scroll on prose.
- Reduced motion, reduced transparency, and text-spacing overrides (1.5 line height, 0.12 em
  letter-spacing).

## 8. What is explicitly not tested

- Model answer quality (no assertions on generated prose; only structural and citation properties).
- Third-party provider SLAs; those are monitored, not tested.
- Load beyond the documented capacity envelope; a capacity test exists but its numbers are not
  published as product claims.
- Browser versions outside the support matrix (last two major of Chrome, Edge, Firefox, Safari).
