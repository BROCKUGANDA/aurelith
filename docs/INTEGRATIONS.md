# AURELITH — Integration connectors

**Snapshot 2026-11-26, turn 13.** Mirrors `functions/src/integrations/` as it exists on disk
(`types.ts`, `adapters.ts`, `secrets.ts`, `state.ts`, `circuit.ts`, `callables.ts`) plus the guard and
rules that constrain it. Field shapes are copied from the source, not from the briefing.

| Source | What it provides |
|---|---|
| `functions/src/integrations/types.ts` | `PROVIDERS`, `INTEGRATION_STATUSES`, `IntegrationRecord`, `assertNoTokenMaterial`, `mapProviderStatus`, `CONFIG_SCHEMAS`, the `ProviderAdapter` interface |
| `functions/src/integrations/adapters.ts` | the four adapters, `PROVIDER_TIMEOUT_MS`, `signWebhookPayload`, `deliverWebhook`, `WEBHOOK_RETRY_MINUTES` |
| `functions/src/integrations/secrets.ts` | `SecretStore`, `SecretManagerStore`, `DisabledSecretStore`, `createSecretStore` |
| `functions/src/integrations/state.ts` | OAuth state: `STATE_TTL_MS`, `stateDocumentId`, `createOAuthState`, `consumeOAuthState` |
| `functions/src/integrations/circuit.ts` | `BREAKER_THRESHOLD`, `BREAKER_OPEN_MS`, `breakerDecision`, `recordFailure`, `recordSuccess` |
| `functions/src/integrations/callables.ts` | seven callables plus `checkIntegrationHealth` (hourly), `runHealthCheck` shared by the manual test and the job |
| `firestore.rules` | `integrations` (admin-read, no client `secretRef`), `integration_states` and `integration_deliveries` (server-only) |
| `functions/src/workflows/executors.ts` | `integration.http` reads `integrations/{id}.allowedHosts` — the only consumer of that field |

Everything below is `implemented` unless a row says otherwise. The one thing that is **not** wired is
event-driven delivery: nothing in the codebase invokes `deliverWebhook` (§7.1).

---

## 1. Provider adapters

All four implement the same interface: `authorizeUrl`, `exchangeCode`, `healthCheck`, `revoke`, plus
`id`, `oauth` and `capabilities`. `ADAPTERS` is a frozen map keyed by `ProviderId`; `getAdapter()` is
total over the four ids, so an unknown provider cannot reach a fetch call.

| Provider | `oauth` | Capabilities | Auth on the wire | Health check | Revoke |
|---|---|---|---|---|---|
| `slack` | `true` | `chat.postMessage` | `Authorization: Bearer <bot token>` | `POST https://slack.com/api/auth.test` — `{ok:true}` passes | `POST https://slack.com/api/auth.revoke`, best effort (`catch` swallows the refusal) |
| `github` | `true` | `repo.read` | `Authorization: Bearer <token>`, `accept: application/vnd.github+json`, `user-agent: aurelith` | `GET https://api.github.com/user` | none — empty implementation; the caller destroys the Secret Manager version instead |
| `http` | `false` | `request` | `Authorization: Bearer <secret>` or `x-api-key: <secret>`, chosen by `config.headerName` (default `authorization`) | `GET config.baseUrl` after `assertSafeHttpUrl({allowlist:[host]})` | none — deleting the secret is the revocation |
| `webhook_out` | `false` | `post` | HMAC signing secret, `x-aurelith-signature` (§7) | URL is validated through `assertSafeHttpUrl` and a secret must exist; **no request is made** | none — deleting the signing secret disables future deliveries |

### 1.1 OAuth exchange details

| Provider | Authorize URL | Default scopes | Token endpoint | Identity binding |
|---|---|---|---|---|
| `slack` | `https://slack.com/oauth/v2/authorize` | `chat:write`, `team:read` (comma-joined) | `POST https://slack.com/api/oauth.v2.access`, form-encoded | `identityRef = slack:<team.id>`, `providerRef = team.id`; `body.ok !== true` is `INTEGRATION_AUTH_FAILED / slack_oauth_rejected` |
| `github` | `https://github.com/login/oauth/authorize` | `read:user` (space-joined) | `POST https://github.com/login/oauth/access_token`, JSON + `accept: application/json` | a second call to `GET /user` with the fresh token; `identityRef = github:<login>`; missing `login` is `INTEGRATION_AUTH_FAILED / github_identity_missing` |

Client ids/secrets come from the environment, never from Firestore:
`AURELITH_SLACK_CLIENT_ID` / `AURELITH_SLACK_CLIENT_SECRET` and
`AURELITH_GITHUB_CLIENT_ID` / `AURELITH_GITHUB_CLIENT_SECRET`. A missing id aborts
`beginIntegrationConnect` with `ConfigurationError` naming the variable, so a half-configured deployment
fails before the browser leaves the app.

### 1.2 Timeout and error mapping

`PROVIDER_TIMEOUT_MS = 10_000`. Every adapter call goes through `providerFetch`, which arms an
`AbortController` timer and clears it in `finally` — a hung provider cannot pin a function instance past
ten seconds. Non-2xx responses are converted by `mapProviderStatus`; transport failures become
`INTEGRATION_UNAVAILABLE / provider_transport_error`.

| Provider status | `domain="integration"` (default) | `domain="payment"` |
|---|---|---|
| 401, 403 | `INTEGRATION_AUTH_FAILED`, not retryable | `INTEGRATION_AUTH_FAILED`, not retryable |
| 429, ≥ 500 | `INTEGRATION_UNAVAILABLE`, **retryable** | `INTEGRATION_UNAVAILABLE`, **retryable** |
| any other non-2xx (400, 404, 409, …) | `INTEGRATION_AUTH_FAILED`, not retryable | `PAYMENT_REJECTED`, not retryable |

**X6 — the mapping is per domain.** `mapProviderStatus(status, domain)` is called by the adapters with the
default `domain: "integration"`, so a connector can never emit a billing code: a 404 on a webhook URL or a
400 from a REST endpoint is an auth/request failure. The fiat adapters keep `domain: "payment"` so a
declined card is still `PAYMENT_REJECTED` and not reported as an auth failure.

Tests: `X6 provider status mapping by domain > integration domain never returns payment codes` and
`> payment domain keeps payment codes`.

### 1.3 Config schemas (zod, `strict`)

| Provider | Accepted `config` |
|---|---|
| `slack` | `{ teamId?: string ≤64, scopes?: string[] ≤20, allowedHosts?: host[] ≤20 }` |
| `github` | `{ login?: string ≤100, scopes?: string[] ≤20, allowedHosts?: host[] ≤20 }` |
| `http` | `{ baseUrl: url, headerName: "authorization" \| "x-api-key" = "authorization", allowedHosts: host[] **1..20** }` |
| `webhook_out` | `{ url: url, events?: <event>[] **1..6** }` |

A non-strict body is impossible: every schema is `.strict()`, so an extra key is
`DOCUMENT_INVALID / invalid_config` at connect time.

### 1.4 Host allowlist (X1)

`resolveAllowedHosts(provider, requested)` runs at connect and its output is persisted as a **top-level**
`integrations.allowedHosts` array — the field the `integration.http` workflow node reads. This closed the
old gap where the field was read but never written.

| Provider | Adapter defaults merged in |
|---|---|
| `slack` | `slack.com`, `*.slack.com` |
| `github` | `api.github.com` |
| `http` | none — the caller must supply at least one |
| `webhook_out` | none (the delivery worker uses the URL's own host, §7.1) |

Validation (`hostAllowlistSchema`, applied to the merged list):

| Rule | Constant / check |
|---|---|
| at most **20** entries | `HOST_ALLOWLIST_MAX = 20` |
| each 3–253 chars | `z.string().trim().min(3).max(253)` |
| hostname only — no scheme, no port, no path | rejects `://`, `/`, `:` |
| lowercase only | `host === host.toLowerCase()` |
| at most one **leading** `*.` wildcard | `*`, or `*` anywhere but the prefix, is rejected |
| must match `HOST_PATTERN` (at least one dot, alphanumeric labels) | `^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$` |

Failure modes, all at connect time so a bad connector is never persisted:

| Condition | Error |
|---|---|
| the merged list fails validation | `DOCUMENT_INVALID / invalid_allowlist` |
| provider `http` and the merged list is empty | `DOCUMENT_INVALID / allowlist_required` |
| provider `http` and `allowedHosts` is missing from `config` | schema rejection (`invalid_config`) — the field is `min(1)` |

Duplicates are removed by `new Set`, so re-submitting the adapter defaults is a no-op.

At **execution** time the `integration.http` node still refuses an empty list with
`INTEGRATION_UNAVAILABLE / integration_allowlist_empty`, and every host outside the list is refused by
`assertSafeHttpUrl` (public-address rules plus redirect re-validation). The empty-list refusal is now a
defence for hand-edited or legacy documents, not the normal path.

Tests: `X1 integration allowlists > refuses an empty HTTP allowlist at connect time`,
`> merges adapter defaults without duplicates`, `> lets a connected http integration execute against an
allowlisted host`.

## 2. Secret storage

`createSecretStore()` is the only factory. It resolves a project id from
`AURELITH_SECRET_PROJECT`, then `AURELITH_PROJECT_ID`, then `GCLOUD_PROJECT`.

| Env state | Store `id` | `available` | `put` | `get` | `delete` |
|---|---|---|---|---|---|
| a project id is set | `secret_manager` | `true` | creates `aurelith-integration-<sanitised name>` (tolerating gRPC `6`/`already-exists`), adds a version, returns the **full version name** as `secretRef` | `accessSecretVersion` | `destroySecretVersion`, errors swallowed |
| no project id, or a blank one | `disabled` | `false` | throws `ConfigurationError("AURELITH_SECRET_PROJECT", "required to store integration credentials")` | same, `…to read…` | same, `…to delete…` |

**Guarantees that follow from the matrix**

1. **Firestore is not a fallback.** A deployment without Secret Manager cannot connect any provider;
   it fails loudly instead of storing a token in a document. `completeIntegrationCallback` calls
   `store.put` *before* it builds the document, so there is no path where a token exists and the write
   succeeds.
2. **`secretRef` is the version resource name** (`projects/<p>/secrets/<id>/versions/<n>`), not the
   secret value and not the secret id. Rotating a secret adds a version and rewrites `secretRef`.
3. **Callers never see the reference.** `sanitise()` replaces `secretRef` with `hasSecret: boolean`;
   `listIntegrations` therefore cannot leak even the resource path.
4. **Disconnect deletes the version** (`destroySecretVersion`) and sets `secretRef: null` in the same
   callable. `secretDeleted` is returned so the UI can distinguish "revoked at provider and deleted" from
   "provider refused, local secret still destroyed".

### 2.1 `assertNoTokenMaterial` — the last line of defence

`assertNoTokenMaterial(value, path)` walks arrays and objects and throws
`AurelithError("INTERNAL_ERROR", { reason: "token_material_in_write", diagnostics: { path } })` when:

- a **value** matches `^(xox[abp]-|gh[pousr]_|sk-[A-Za-z0-9]|Bearer\s+\S)` — Slack, GitHub, OpenAI-style
  and bearer tokens; or
- a **key** matches `token|secret|password|api[_-]?key|authorization|credential` **and** the value is a
  string of at least 8 characters.

The one exemption is deliberate: key `secretRef` with a value starting `projects/` is allowed, because
that is a resource name, not a credential. The guard is applied to the whole document immediately before
`integrations/{id}.set(...)` in `completeIntegrationCallback`, so a future field that copies a token into
the document is refused at runtime rather than reviewed out of existence.

Test: `functions/test/unit/integrations.test.ts` → `credential material guard > refuses tokens in
Firestore-bound payloads` (the suite has 7 tests; the guard has 2).

---

## 3. OAuth state

| Property | Value | Source |
|---|---|---|
| Raw state | 24 random bytes, 48 hex chars | `randomBytes(24).toString("hex")` |
| Document id | `st_` + first 32 hex of `sha256(state)` | `stateDocumentId` |
| Stored fields | `stateId`, `uid`, `orgId`, `providerId`, `redirectUri`, `stateHash`, `expiresAtMs`, `usedAtMs`, `createdAtMs` | `createOAuthState` |
| TTL | `STATE_TTL_MS = 10 * 60 * 1000` | `state.ts` |
| Write | `.create()` — a colliding id fails instead of overwriting | `createOAuthState` |
| Consume | one Firestore transaction: read, validate, set `usedAtMs` | `consumeOAuthState` |

`consumeOAuthState` rejects with `AUTH_DENIED` and a distinct reason for each failure:

| Condition | `reason` |
|---|---|
| document does not exist | `state_unknown` |
| `usedAtMs !== null` | `state_replayed` |
| `nowMs > expiresAtMs` | `state_expired` |
| `uid`, `orgId` or `providerId` differs from the caller's | `state_mismatch` |

Three consequences worth stating explicitly:

- **Single use.** The transaction marks `usedAtMs` before returning, so a replayed callback cannot
  exchange a second code — even if the same user, org and provider are presented.
- **Bound to the initiator.** The state is checked against `caller.uid`, the `orgId` in the request and
  the `providerId`; a state minted by one admin cannot be completed by another.
- **The redirect URI is the one recorded at begin time**, not the callback's claim:
  `exchangeCode({ redirectUri: state.redirectUri, … })`. A callback cannot redirect the code exchange.
- Rules make the collection invisible and immutable to every client (`allow read, write: if false`), and
  the service role is the only writer.

---

## 4. Callback sequence

```mermaid
sequenceDiagram
    autonumber
    participant A as Org admin (browser)
    participant F as Cloud Functions
    participant D as Firestore
    participant P as Provider (slack / github)
    participant S as Secret Manager

    A->>F: beginIntegrationConnect({orgId, providerId, redirectUri})
    F->>F: requireAnyRole(org, ADMIN_ROLE_KEYS)
    F->>D: create integration_states/st_<sha256[:32]> (TTL 10 min)
    F-->>A: {state, mode: "oauth", authorizeUrl, ttlMs}
    A->>P: GET authorizeUrl (client_id, scope, redirect_uri, state)
    P-->>A: redirect with ?code=&state=
    A->>F: completeIntegrationCallback({orgId, providerId, state, code, config})
    F->>D: transition: consume state (replay / expiry / mismatch → AUTH_DENIED)
    F->>P: POST token endpoint (client credentials from env)
    P-->>F: access_token (+ identity for github)
    F->>S: put(aurelith-integration-<org>-<provider>, token) → secretRef
    F->>F: CONFIG_SCHEMAS[provider].safeParse(config)
    F->>F: assertNoTokenMaterial(document)
    F->>D: integrations/int_<org[:10]>_<provider>_<identity> set(merge)
    F->>D: audit integration.connected
    F-->>A: {integrationId, status:"connected", capabilities, hasSecret:true}
```

The integration id is deterministic — `int_<orgId first 10 chars>_<providerId>_<identityRef stripped of
non-alphanumerics, first 40>` — so reconnecting the same identity in the same org **overwrites** the
document (`set(..., {merge:true})`) rather than creating a duplicate connector.

---

## 5. Circuit breaker

| Constant | Value |
|---|---|
| `BREAKER_THRESHOLD` | `3` |
| `BREAKER_OPEN_MS` | `60_000` |
| Persisted fields | `consecutiveFailures: int`, `circuitOpenUntilMs: int \| null` |
| Notify threshold | `FAILURES_BEFORE_NOTIFY = 3` |

| State | `breakerDecision` | Effect in `runHealthCheck` |
|---|---|---|
| closed (`openUntilMs === null`) | `closed` | adapter is called; success resets, failure counts |
| open (`nowMs < openUntilMs`) | `open` | **no adapter call**; returns `skipped: true` with the existing window |
| window elapsed, `halfOpen` | `half-open` | one probe runs; success → `recordSuccess()` (closed, zero), failure → a new 60 s window |

`recordFailure` keeps `openUntilMs: null` until the third consecutive failure; only then does it write
`nowMs + 60_000`. `breakerFromDoc` reconstructs the state from the two persisted fields, so the breaker
survives a cold start and is shared between the manual `testIntegration` call and the hourly job.

Test: `functions/test/unit/integrations.test.ts` → `integration circuit breaker > opens after 3 failures
for 60 s and probes half-open`.

---

## 6. Health

`runHealthCheck(record, nowMs)` is the single implementation behind `testIntegration` and
`checkIntegrationHealth`. It returns `HealthCheckOutcome`:

| Field | Meaning |
|---|---|
| `integrationId` | |
| `skipped` | `true` only when the breaker is open |
| `ok` | adapter verdict |
| `errorCode?` | `INTEGRATION_AUTH_FAILED` / `INTEGRATION_UNAVAILABLE` / `PAYMENT_REJECTED` |
| `circuitOpenUntilMs` | post-check window, or `null` |
| `consecutiveFailures` | post-check count |

Every non-skipped run writes `lastCheckAt`, `lastStatus` (`connected` or `degraded`), `lastErrorCode`,
`consecutiveFailures`, `circuitOpenUntilMs`, `updatedAt`. A run with `secretRef` set on a deployment
whose secret store is `disabled` reports `INTEGRATION_UNAVAILABLE` **without** calling the adapter — the
missing store is reported, not hidden behind a null secret.

### 6.1 Hourly job (X5)

| Setting | Value |
|---|---|
| Trigger | `checkIntegrationHealth`, `schedule: "every 60 minutes"` |
| Region / timeout / memory | `FUNCTIONS_REGION`, `540 s`, `512MiB` |
| Retries | `retryCount: 0` |
| Scope per tick | `integrations where status == "connected"`, `orderBy("__name__")`, `limit(200)` (`HEALTH_MAX_PER_TICK`) |
| Concurrency | `Promise.all` over chunks of **20** (`HEALTH_CHUNK_SIZE`) |
| Cursor | `integration_states/health_cursor` |
| Output | one JSON line `check_integration_health` with `checkedThisTick / skipped / failed / cap / nextCursor` |

**Cursor semantics.** The job reads `health_cursor.lastIntegrationId` and `startAfter`s it. After the tick it
writes `lastIntegrationId = <last id read>` when the page was full (200), or `null` when the page was
short — so the next tick restarts from the beginning instead of scanning an exhausted tail forever. If a
`startAfter` query returns **empty** with a cursor set (the tail was deleted), the job immediately wraps to
the start within the same tick.

**Notification and audit (X4).** Degradation fires only on the **transition** into failure:
`enteredFailure = !ok && failures >= 3 && previousFailures < 3 && circuitOpenUntilMs !== null`. On that
transition the job writes

- audit `integration.health.degraded` with actor `system:integration-health`, `after` =
  `{ provider, errorCode, consecutiveFailures }`;
- one `notifyOrgAdmins` with kind **`integration_degraded`** (category `product`), `data` =
  `{ integrationId, provider, errorCode, attempts, atMs }`, idempotency key
  `integration_degraded:<integrationId>:<circuitOpenUntilMs>`.

Every subsequent failure inside the same breaker window is recorded on the document but does not re-audit or
re-notify — the idempotency key would suppress the notification anyway, and the audit would become noise.
The manual `testIntegration` path calls the same `runHealthCheck`, so a manual probe that trips the breaker
also writes both.

---

## 7. Outbound webhooks

The producer side — catalog, envelope, triggers, fan-out — is documented in `docs/EVENTS.md`. What belongs
here is how a delivery is signed and what the worker does.

| Property | Value |
|---|---|
| Signature header | `x-aurelith-signature: t=<unix seconds>,v1=<hex>` |
| Algorithm | HMAC-SHA256 over `` `${t}.${body}` ``, the fiat `computeStripeSignature` helper |
| Retry schedule | `WEBHOOK_RETRY_MINUTES = [0, 1, 5, 25]`, `MAX_WEBHOOK_ATTEMPTS = 4` |
| Transport | `postSignedWebhook` — `assertSafeHttpUrl` on the URL's own host, `AbortController` at `PROVIDER_TIMEOUT_MS` (10 s) |

### 7.1 Delivery worker and `integration_deliveries`

`processWebhookDeliveries` — `schedule: "every 1 minutes"`, 300 s timeout, 256 MiB, `retryCount: 0`,
`DELIVERY_BATCH_LIMIT = 50` per tick.

1. Query `integration_deliveries where status in ["pending","retrying"] && dueAtMs <= now`, limit 50.
2. **Claim** in a transaction: `canClaimDelivery` requires a non-terminal status, `dueAtMs <= now` and
   `leaseUntilMs <= now`; the claim sets `attempt = attempt + 1` and `leaseUntilMs = now + 60 s`
   (`DELIVERY_LEASE_MS`). Two overlapping ticks cannot claim the same attempt.
3. Re-check the integration is still `webhook_out` + `connected`; otherwise `dropped` with
   `integration_not_connected` and audit `integration.delivery.dropped`.
4. Resolve the URL and the secret through `createSecretStore()`; a missing URL, a disabled store or a failed
   secret read is an attempt failure that follows the same ladder as an HTTP error.
5. Success → `status: sent`, `sentAt`, `lastStatusCode`, lease cleared.
   Failure → `dueAtMs = now + delay`, `status: retrying`; on the 4th failure → `dropped`, audit
   `integration.delivery.dropped`, and one `integration_webhook_dropped` notification (category `agents`)
   with idempotency key `webhook_dropped:<deliveryId>`.

The persisted document shape is in `docs/DATABASE.md` §3.12.2. `deliverWebhook` still exists in
`adapters.ts` as an inline, synchronous multi-attempt helper used by the unit tests; production uses the
worker, not that helper.

**Residual risk.** If the process dies after the HTTP request and before the `sent` write, the lease expires
and the next tick re-sends the same attempt — at-most-once per attempt window, not exactly-once. Receivers
must dedupe on `envelope.id`.

---

## 8. Callable surface

All seven are exported from `functions/src/index.ts`. Every one requires a verified ID token. The four
mutating callables and `testIntegration` consume a one-time App Check token; the two list callables do not
(`consumeAppCheckToken: true` is set per callable in `lib/callable.ts` style).

| Callable | Input | Authz | Timeout | App Check token |
|---|---|---|---|---|
| `listIntegrations` | `{ orgId }` | `ADMIN_ROLE_KEYS` | 20 s | no |
| `beginIntegrationConnect` | `{ orgId, providerId, redirectUri }` | `ADMIN_ROLE_KEYS` + **entitlement** | 20 s | yes |
| `completeIntegrationCallback` | `{ orgId, providerId, state, code?, secret?, config }` | `ADMIN_ROLE_KEYS` + **entitlement** | 60 s | yes |
| `disconnectIntegration` | `{ orgId, integrationId, reason: 3..500 }` | `ADMIN_ROLE_KEYS` + **entitlement** | 60 s | yes |
| `testIntegration` | `{ orgId, integrationId }` | `ADMIN_ROLE_KEYS` + **entitlement** | 30 s | yes |
| `listIntegrationHealth` | `{ orgId }` | `ADMIN_ROLE_KEYS` | 20 s | no |
| `checkIntegrationHealth` | scheduled, no input | — | 540 s | — |

`ADMIN_ROLE_KEYS = ["org.owner", "org.admin"]`.

**X3 — connector management also needs an entitlement.** Connect, callback, disconnect and test call
`requireIntegrationsManage(orgId, nowMs)`, which resolves the org's entitlement records and requires an
active **`integrations.manage`** entitlement; missing it throws
`AurelithError("ENTITLEMENT_DENIED", { reason: "missing_integrations_manage", diagnostics: { key } })`.

DIFFERS → **that key does not exist in the plan catalog.** `CANONICAL_ENTITLEMENT_KEYS`
(`functions/src/billing/plans.ts`) contains `integrations.connect` and no `integrations.manage`; `pro` and
`enterprise` grant `integrations.connect`. `grantEntitlement` only checks the key against a shape regex, so a
platform admin *can* grant `integrations.manage` by hand — but no plan ever will, and nothing reads
`integrations.connect`. Net effect: on a plan-provisioned org, every connector call fails
`ENTITLEMENT_DENIED / missing_integrations_manage` while the org holds an entitlement nobody checks. Either
the constant should be `integrations.connect` or the key should be added to the catalog; until then connector
management is manual-only.

Non-OAuth providers (`http`, `webhook_out`) still create an OAuth state and return `mode: "secret"` with
`authorizeUrl: null`, so the callback path — and its replay/expiry checks — is the only way to register a
credential. There is no second "just paste a token" endpoint that skips state validation.

---

## 9. Tenancy, rules and isolation

| Path | Client read | Client write |
|---|---|---|
| `integrations/{integrationId}` | platform admin, or org owner/admin | create only with `status == "disconnected"` **and no `secretRef`**; update only if `secretRef` is unchanged; delete by admin |
| `integration_states/{stateId}` | denied | denied |
| `integration_deliveries/{deliveryId}` | platform admin only | denied |

`loadIntegrationDoc` answers a cross-tenant id with the same `DOCUMENT_INVALID /
integration_missing` as a missing document, so an id probe cannot distinguish "exists in another tenant"
from "does not exist".

---

## 10. Operator runbook

**Reconnect a provider.** `disconnectIntegration` (reason required), then `beginIntegrationConnect`
again. The id is deterministic, so the document is reused and `disconnectedAt`/`disconnectReason` are
overwritten by the next connect. Never delete the document by hand: the audit trail references it.

**Rotate a secret.** Re-run the connect flow for the same identity (or call
`completeIntegrationCallback` with a fresh `secret`/`code`). `store.put` creates a **new version** and
the merge writes the new `secretRef`; the old version is not destroyed by the rotation itself. Destroy it
explicitly in Secret Manager once `testIntegration` returns `ok: true`.

**Disable a connector without revoking at the provider.** There is no "disabled" callable. The supported
paths are `disconnectIntegration` (attempts provider revoke, deletes the secret, status `disconnected`)
or setting `status` to something other than `connected` — only the latter stops the hourly job, which
scans `status == "connected"`.

**Investigate an open breaker.** `listIntegrationHealth` returns `circuit` (`closed` / `open` /
`half-open`) and `circuitOpenUntilMs`. If `open`, the adapter is not being called and the stored
`lastErrorCode` is the last real failure. Fix the provider side, then either wait for the window or call
`testIntegration`, which probes as soon as `nowMs >= circuitOpenUntilMs`. A successful probe resets
`consecutiveFailures` to 0 and `circuitOpenUntilMs` to `null`.

**Every connector call fails `ENTITLEMENT_DENIED / missing_integrations_manage`.** Expected on a
plan-provisioned org until the key mismatch in §8 is fixed. The workaround is a manual platform-admin
`grantEntitlement({ orgId, key: "integrations.manage" })`; the fix is code.

**A workflow HTTP node fails with `INTEGRATION_UNAVAILABLE / integration_allowlist_empty`.** Since X1 this
means the persisted document has no `allowedHosts` — a legacy or hand-edited document, not a
product-created one. Reconnect the integration, or add hosts through the connect `config.allowedHosts`
list (validated in §1.4). A host *outside* a non-empty list fails with the same top-level code but comes
from `assertSafeHttpUrl`, not from the empty check.

**Webhook deliveries are piling up `retrying`.** See `docs/EVENTS.md` §7: check `lastErrorCode`
(`integration_not_connected`, `secret_store_unavailable`, `integration_url_missing`) and the every-minute
worker's batch limit of 50.

---

## 11. Honest gaps

| Gap | Reality |
|---|---|
| **`integrations.manage` is not a plan key** | the gate requires a key no plan grants, while `integrations.connect` is granted and unread (§8) — connector management is manual-only today |
| **Degradation alerts are per window, not per incident** | the transition check means a connector that flaps within one 60 s breaker window produces one audit + one notification; a permanent outage produces exactly one |
| **No emulator-level integration test** | `functions/test/integration/` still has no `integrations` file. Unit coverage is `integrations.test.ts` (7) + `x1-x6-events.test.ts` (10); rules coverage is the 3-test `integrations` block |
| **Health sweep is capped per tick** | 200 connectors per hour with 20-way concurrency. More than 200 connected integrations are only partially checked each hour, and the cursor wraps silently |
| **No rotation without reconnect** | a new version requires the connect flow; nothing schedules rotation or warns before expiry |
| **`revoke` is best effort** | Slack refusal is logged and the local secret is destroyed anyway; GitHub has no server-side revoke implementation at all |
| **Delivery is at-most-once per attempt window** | a crash after send and before the `sent` write re-sends (§7.1); receivers must dedupe on `envelope.id` |
| **`events[]` defaults to all six** | a `webhook_out` connected without a list subscribes to everything, and "subscribe to nothing" is not expressible |

---

## 12. Evidence

Three canonical artifacts, all with a recorded `# exit: 0` trailer:

| Suite | Artifact | Observed |
|---|---|---|
| unit | `functions/test-results/unit.log` | **440 tests / 30 files passed** — includes `integrations.test.ts` (7) and `x1-x6-events.test.ts` (10) |
| rules | `functions/test-results/rules.log` | **104 tests / 2 files passed** — includes the 3-test `integrations (admin-read, server-only credentials)` block |
| integration | `functions/test-results/integration.log` | **129 tests / 11 files passed** — **no integrations file exists** |

Rules tests that assert this module: `lets org admins read configuration but not members`,
`never lets clients create a secretRef-bearing integration`, `hides OAuth state and delivery logs from every
client`.

**DIFFERS → the briefing said 103 rules tests; `rules.log` says 104.** The count in the log is the evidence.
