# CONTRACT_NOTES — commerce, notifications, knowledge

Living notes for the docs worker. Everything here is implemented in `functions/`
and (unless marked *proposal*) is what the code writes today.

## 1. Collections / fields added beyond contract v1

### `subscriptions/{orgId}` (§3.16)
Written by billing. Contract fields implemented: `orgId`, `planKey`, `status`,
`quantity`, `currentPeriodStart/End` (Timestamps), `cancelAtPeriodEnd`,
`provider`, `providerRef`, `pendingChange {planKey, effectiveAt, effectiveAtMs,
requestedAt, requestedBy}`.

Additions (millisecond mirrors + lifecycle bookkeeping):
`subscriptionId` (= orgId), `currentPeriodStartMs`, `currentPeriodEndMs`,
`dunning {failureCount, step, offsetDays, startedAt, nextAttemptAtMs}`,
`proration {fromPlanKey, toPlanKey, fromPriceMinor, toPriceMinor,
prorationMinor, remainingBasisPoints, periodStartMs, periodEndMs,
computedAtMs, currency}`, `suspendedAt`, `canceledAt`, `revokeAtMs`,
`lastInvoiceEventId`, `lastFailureEventId`, `lastCancelEventId`,
`updatedAt`, `createdAt`.

*Proposal:* document `currentPeriodEndMs` (and the other `*Ms` mirrors) as
normative — the scheduler reads them to avoid re-parsing Timestamps.

### `invoices/{invoiceId}` (§3.16)
Implemented: `orgId`, `number`, `status`, `periodStart/End`, `lines`
(`{description, quantity, unitAmountMinor, amountMinor}`), `subtotalMinor`,
`taxMinor` (always `0` — no tax engine), `totalMinor`, `currency`, `paidAt`.
Additions: `invoiceId`, `periodStartMs`, `periodEndMs`, `providerEventId`,
`updatedAt`, `createdAt`.
Invoice ids are `inv_<providerEventId>` (deterministic, so a replayed webhook
cannot duplicate an invoice).

### `payment_transactions/{transactionId}` (§3.17)
Now also holds the **fiat webhook event log**: `kind: "fiat_webhook_event"`,
`provider`, `providerEventId`, `eventKind`,
`status: RECEIVED | PROCESSED | IGNORED | FAILED`, `attempts`, `event {kind,
occurredAtMs, amountMinor, currency, planKey, intentId, subscriptionId, raw}`,
`result`, `correlationId`, `createdAt`, `updatedAt`.
Document id: `fiat-event_<sha256(provider,eventId) prefix>`.
*Proposal:* if you prefer a dedicated collection, this is the one place to
rename; the behaviour (dedupe + retry-after-failure) is what matters.

### `notifications/{notificationId}` (§3.19)
`notificationId` (`ntf_<sha256(uid,kind,key)>`), `uid`, `orgId`, `kind`,
`category (billing|agents|security)`, `title`, `body` (plain text), `data`,
`readAt`, `idempotencyKeyHash`,
`channels {inApp: bool, email: "pending"|"sent"|"failed"|"skipped reason"|
"no_address"|"not_configured", emailMessageId?, emailReason?}`,
`createdAt`, `updatedAt`.

### `users/{uid}` (§3.1)
Read (not written) by notifications: `notificationPrefs` keyed by category with
`{inApp, email, push, digest, quietHours {startHour, endHour}}`, plus `email`,
`mfa.enrolled`, `devices[]`. Quiet hours are interpreted in **UTC** today.
`identity.setUserPreferences` still writes the legacy `notifications` field; it
should migrate to `notificationPrefs` (flagged, not changed).

### Knowledge (§3.6/§3.7)
`knowledge_chunks/{documentId}:{index}`: `orgId`, `collectionId`, `documentId`,
`index`, `text`, `page?`, `charStart`, `charEnd`, `headingPath?`, `sha256`,
`embedding|null`, `embeddingProvider|null`, `createdAt`, `chunkId`.
`knowledge_indexes/{documentId}`: `orgId`, `documentId`, `collectionId`,
`status (processing|ready|pending_embeddings|failed)`, `chunkCount`,
`embeddedCount`, `embeddingProvider`, `failureCode?`.
`documents/{documentId}` gains `status (processing|indexed|failed)`,
`failureCode?`, `chunkCount`, `indexedAt`, `collectionId`.

**Retrieval egress (docs §5.2, now enforced in code).** `retrieveKnowledge` /
`searchKnowledge` return the response fields `egress: "local-only" | "allow-cloud"`,
`egressUnresolved: boolean`, `unresolvedCollectionIds: string[]` (bounded to 20,
sorted), and `egressReason?: "collection_egress_unresolved"`; each result gains
`collectionId?` (from the chunk) and `egress?` (policy read from
`collections/{collectionId}.egressPolicy`). Aggregation: `local-only` if any
contributing collection is local-only, else `allow-cloud`; **any** result whose
collection cannot be resolved (chunk without `collectionId`, missing collection
document, cross-org collection, absent/unknown `egressPolicy`) makes the whole
response `local-only` with `egressUnresolved: true` — the default is never
cloud. An empty result set reports `local-only`. Only the policy tag is added;
no new document text, embeddings or storage keys are exposed.

### App Check enforcement (audit E1)

Enforcement is resolved from the validated config (`loadConfig().enforceAppCheck`),
never from a raw env read. Order: (1) validated config — production defaults to
enforced and refuses `AURELITH_ENFORCE_APP_CHECK="false"`; (2) if the config
cannot be read, `AURELITH_ENV=production` ⇒ enforced (fail closed, logged
`app_check_enforcement_fail_closed`) and every other environment ⇒ not enforced
(local/test unchanged). The same resolved value is used for the `onCall`
`enforceAppCheck` option and re-checked per request, so a missing/blank App Check
token is `APP_CHECK_FAILED` in production even when the env var is absent.

### Entitlement gate map (audit E2)

Every denied capability is `ENTITLEMENT_DENIED` with `reason: "missing_<key>"`
and `diagnostics.key`. **Rule: only new capability use is gated; reading data
already stored is never gated, so a downgrade cannot lock an org out of its own
documents, knowledge, audit trail or membership record.**

| key | gated surfaces | behaviour when absent |
|---|---|---|
| `enterprise.sso` | `configureSso`, `beginSsoLogin`, `completeSsoCallback` | denied after the org is resolved (role check first for configure) |
| `organization.audit` | `listOrgActivity`, `exportOrgAudit` | denied after the admin check |
| `organization.members` | `inviteMember`, `setMemberRoles`, `removeMember` (admin-driven only; self-removal always allowed) | denied after the role check |
| `analytics.advanced` | `getOrgAnalytics` | denied after the admin check, before scans |
| `documents.advanced` | XLSX extraction (zip container) + OCR on ingested images; CSV is plain text and always parses | XLSX: no pages, document `status:"entitlement_limited"` + `entitlementDenied:"documents.advanced"`, outcome `skipped/advanced_extraction_entitlement_required` (retry by upgrading, never a corrupt-document failure). Images: OCR record `entitlement_denied`, metadata-only ingest. CSV/text/PDF/DOCX unchanged |
| `knowledge.semantic_search` | `retrieveKnowledge` / `searchKnowledge` with `mode:"semantic"`; `mode:"auto"` only uses semantic when entitled | `ENTITLEMENT_DENIED` for explicit semantic; `auto` degrades to lexical with `degraded:true` |
| `knowledge.storage` | new knowledge ingestion/index writes only | `ENTITLEMENT_DENIED` (`reason:"missing_knowledge.storage"`). `quotaRemaining` is a **MiB** ceiling over cumulative indexed source bytes (`organizations/{orgId}.knowledgeStorageBytes`, per-document `indexedBytes` subtracted on re-ingest); crossing it is `ENTITLEMENT_DENIED reason:"knowledge_storage_quota_exceeded"` (fixable by plan change, unlike the absolute per-file limits). Reads, retrieval, cleanup and deletes never require it |
| `payments.crypto` | `createPaymentIntent` for `network:"evm"|"solana"` | `ENTITLEMENT_DENIED`; fiat intents unchanged |
| `integrations.connect` | integration connect/complete/disconnect/test (pre-existing `requireIntegrationsManage`) | `ENTITLEMENT_DENIED` |

## 2. Callables / triggers added

| Surface | Kind | Notes |
|---|---|---|
| `changeSubscription({orgId, planId, immediate})` | callable | owner of the org, or platform admin. Upgrade = immediate + prorated; downgrade = `pendingChange` at period end. |
| `renewSubscriptionsDaily` | schedule, daily 03:00 UTC | reconciles active/trialing/past_due; never invents a renewal. |
| `retrieveKnowledge({orgId, collectionId?, documentIds?, query, k, mode})` | callable | lexical BM25 / semantic cosine; honest degradation. |
| `onDocumentObjectFinalized` | Storage trigger | `orgs/{orgId}/documents/{documentId}/{fileName}`. |
| `onDocumentKnowledgeCleanup` | Firestore trigger | on delete or `deletedAt`. |
| `onUserSecurityChanged` | Firestore trigger | `users/{uid}` MFA/devices diff → security notification. |
| `fiatWebhook` | HTTPS | signature-verified, idempotent, provider-agnostic. |

## 3. Environment variables added

| Variable | Required for | Behaviour when absent |
|---|---|---|
| `AURELITH_FIAT_PROVIDER` | webhook | 503, names this variable |
| `AURELITH_FIAT_WEBHOOK_SECRET` | webhook verification | 503, names this variable |
| `AURELITH_STRIPE_SECRET_KEY` | outbound Stripe calls (customer/checkout/refund/probe) | `ConfigurationError`, **no network call** |
| `AURELITH_EMBEDDING_PROVIDER` (`vertex`\|`disabled`) | embeddings | unset = disabled → chunks stored with `embedding: null`, index `pending_embeddings` |
| `AURELITH_EMBEDDING_MODEL` (default `text-embedding-004`) | embeddings | default |
| `AURELITH_VERTEX_LOCATION` (default `us-central1`) | embeddings | default |
| `AURELITH_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` / `_FROM` | email notifications | provider `disabled`; in-app still written |

## 4. Subscription lifecycle as implemented

States (§3.16): `trialing → active → past_due → suspended → canceled` (+ `expired`).
Grace: **7 days**, measured from the first failure (`dunning.startedAt`), not from
the period end. Dunning cadence: **day 0, 3, 7** after the first failure
(`DUNNING_OFFSETS_DAYS`). On suspension, revocation keeps `knowledge.storage`
active and never touches free-tier keys; every other active paid key is set to
`revoked`.

Webhook → effect: `invoice.paid` extends the period + restores plan entitlements;
`invoice.payment_failed` → `past_due` + dunning + notification; grace expiry (scheduler)
→ `suspended` + revocation; `customer.subscription.deleted` → `canceled`, revoking
at period end (`revokeAtMs`).

## 5. Honest gaps

- No live Stripe call was made in this environment (unit tests use injected
  `fetch`; the webhook path is tested with the HMAC adapter).
- No PDF invoices (`pdfPath` unused), no tax computation (`taxMinor = 0`), no
  push transport (`push` preference is stored but never delivered).
- Quiet hours are UTC-only; no per-user timezone math.
- Email sending is best-effort and never retried by us (SMTP providers retry).

---

# Workflow engine (module H)

## Collections / fields

`workflows/{workflowId}` (client-writable by owner/admin only):
`orgId`, `name`, `description?`, `status: draft|published|disabled`, `draft`
(the editable definition), `publishedVersion` (int), `currentVersionId`,
`publishedVersionId`, `publishedAt`, `createdBy`, `createdAt`, `updatedAt`,
and for scheduled workflows `schedule {intervalMinutes, nextRunAt, nextRunAtMs,
lockedUntil, lockedUntilMs, lastRunAt}`.

`workflow_versions/{versionId}` (server-only, immutable):
`versionId`, `orgId`, `workflowId`, `version`, `graph {name, description, trigger,
nodes, edges, variables, inputs, outputs, limits}`,
`validation {valid, errors}`, `immutable: true`, `createdBy`, `createdAt`.

`workflow_runs/{runId}` (server-only):
`orgId`, `workflowId`, `workflowVersionId`, `projectId|null`,
`status: queued|running|paused|completed|failed|cancelled`, `phase`
(COMPLETED|FAILED|AWAITING_APPROVAL|TIMED_OUT|CANCELLED),
`trigger {type, id}`, `inputs`, `nodeStates {nodeId: {status, startedAtMs?,
endedAtMs?, attempts, outputSummary?, output?, errorCode?, approvalId?}}`,
`stepCount`, `outputs`, `errorCode`, `approvals [{approvalId, nodeId,
requestedAt, expiresAtMs, status, decidedBy?, decidedAt?, note?}]`,
`startedAt`, `endedAt`, `createdBy`, `correlationId`, `createdAt`, `updatedAt`.
Webhook runs use the deterministic id `wh_<sha256(workflowId,idempotencyKey)>`.

## Node types (registry: config schema, timeout, retry, approval)

| type | timeout | retry | approval | I/O |
|---|---|---|---|---|
| `trigger.manual` | 1 s | 1 | no | any→json |
| `trigger.schedule` | 1 s | 1 | no | any→json |
| `trigger.webhook` | 1 s | 1 | no | any→json |
| `ai.generate` | 30 s | 2 (transient) | no | text→text |
| `knowledge.retrieve` | 15 s | 2 (transient) | no | text→knowledge |
| `integration.http` | 15 s | 2 (transient) | no | any→json |
| `logic.branch` | 1 s | 1 | no | any→any |
| `logic.parallel` | 1 s | 1 | no | any→any |
| `approval.human` | 1 s | 1 | **yes** | any→any |
| `output.return` | 1 s | 1 | no | any→json |

Limits: `maxNodes ≤ 40`, `maxSteps ≤ 200`, `maxWallClockMs ≤ 600000`,
`maxParallel ≤ 8` (execution cap; runtime chunks branches at this bound).

## Callables / triggers

`validateWorkflow({orgId, definition})`,
`publishWorkflow({workflowId})`,
`startWorkflowRun({workflowId, inputs})`,
`approveWorkflowStep({runId, nodeId, decision, note?})`,
`cancelWorkflowRun({runId, reason?})`,
`runScheduledWorkflows` (every 5 min), `workflowWebhook` (HTTPS, HMAC).

## Env vars

`AURELITH_MODEL_PROVIDER` (`vertex|disabled`), `AURELITH_MODEL_ID`
(default `gemini-3.8-flash`), `AURELITH_VERTEX_LOCATION`. Inbound workflow
webhooks use a per-workflow `secretRef` (Secret Manager), not an env var.

## Additions to note

- `integrations/{id}.allowedHosts: string[]` — the outbound HTTP allowlist
  (`integration.http` refuses to run without it).
- Branch/approval edges carry `label: "true"|"false"|"approved"`.
- `workflows` writes are owner/admin via rules; runs and versions are
  server-only.

---

# Platform admin + privacy (module I)

## Collections

`platform_incidents/{incidentId}` (server-only; platform-admin read via rules):
`incidentId`, `title`, `severity: minor|major|critical`,
`status: investigating|identified|monitoring|resolved`, `affectedServices[]`,
`timeline[] {at, status, message, authorUid}` (capped 50), `postmortemUrl|null`,
`createdBy`, `createdAt`, `updatedAt`.

`platform_config/{key}` (callable-only; no direct client read):
`key`, `value` (boolean|string|number), `valueType`, `isPublic`, `scope`,
`orgId|null`, `updatedBy`, `updatedAt`. Reserved doc id `model_providers` holds
provider references (`secretRef` names an env var — never a key).

`deletion_tombstones/{uidHash}` (platform-admin read; server-written):
`uidHash` (sha256 prefix), `deletedAtMs`, `counts`. No PII.

`users/{uid}/export_tasks/{taskId}` (user subcollection, server-written):
`taskId`, `scope`, `uid`, `status: queued|completed|failed`, `requestedAtMs`,
`completedAtMs`, `path`, `bytes`, `downloadUrl|null`,
`downloadUrlExpiresAtMs`, `errorCode`, `recordCounts`.
Org exports use `organizations/{orgId}/export_tasks/{taskId}`.

## Storage prefixes

| Prefix | Client read | Client write |
|---|---|---|
| `users/{uid}/exports/{fileName}` | none (15-min signed URL) | none |
| `orgs/{orgId}/exports/{exportId}` | none (signed URL) | none |

## Callables / triggers (platform admin = `token.platformAdmin === true`, every mutation audited)

| Surface | Gate |
|---|---|
| `listTenants`, `getTenantDetail` | platform admin (read) |
| `suspendTenant`, `reinstateTenant` | platform admin + audit |
| `listUsers`, `setUserStatus` | platform admin + audit |
| `configureModelProviders`, `setFeatureFlag` | platform admin + audit |
| `createIncident`, `updateIncident`, `listIncidents` | platform admin (+ audit on writes) |
| `getStatusSummary` | **public** HTTPS, sanitised (status + affected services only) |
| `getPlatformMetrics` | platform admin |
| `getClientConfig` | any signed-in user, public flags only |
| `requestAccountExport`, `exportOrgData` | self (account) / org.owner or platform admin |
| `requestAccountDeletion` | self |
| `onAccountExportRequested` | Firestore trigger (async export) |
| `deleteAccountData`, `purgeExpiredData` | scheduled daily |

## Retention constants

`ACCOUNT_DELETION_GRACE_DAYS = 30`, `AUDIT_RETENTION_DAYS = 400`,
`DEFAULT_ORG_RETENTION_DAYS = 365` (`organizations.retentionDays`, clamped 7–365),
`EXPORT_RETENTION_MS = 24 h`, `MAX_EXPORT_RECORDS_TOTAL = 5 000`,
`MAX_EXPORT_BYTES = 20 MiB`.

Expiry is inclusive at the boundary (`now - createdAt >= retention`). Purge never
touches invoices, payment records, subscriptions or entitlements, and never
deletes audit events inside the window.

## Env vars

No new variables. `AURELITH_MODEL_PROVIDER` is surfaced (read-only) by
`getClientConfig`; provider secrets are referenced by env-var name only.

## `users.notificationPrefs` is client-writable (settings page)

- Field: `users/{uid}.notificationPrefs`, keyed by category
  (`billing | agents | security | product | default`), each entry
  `{inApp?, email?, push?, digest?, quietHours?: {start: "HH:mm", end: "HH:mm"}}`
  (24-hour UTC). At most 5 categories; unknown categories/keys are rejected.
- Writers: the account owner via rules (shape-only validation) and
  `setUserPreferences({notificationPrefs})`, which **deep-merges per category**
  (an update touching `billing` never erases `agents`) and returns
  `{notificationPrefs, securityForced}`.
- **Security in-app alerts cannot be disabled**: `setUserPreferences` normalises
  `security.inApp = false` to `true` and reports `securityForced: true`.
- Legacy `{startHour, endHour}` numeric quiet-hours documents remain readable;
  new writes use the `HH:mm` form.

---

# Tenancy lifecycle + collaboration

## New fields

- `organizations/{orgId}.deletionProgress {startedAtMs, updatedAtMs, deleted: {collection: n}, complete}`
  — written by the org hard-delete job (org document is deleted last).
- `organizations/{orgId}.legalHold` and `users/{uid}.legalHold`:
  `{enabled, reason, setAt, setBy} | null`. Authoritative record lives in
  `legal_holds/{scope}_{id}` with `{scope, targetId, enabled, reason, setBy, setAt}`.
- `collections/{collectionId}.shares` — **map**, keyed `user_<uid>`, value
  `{kind: "user"|"team", access: "view"|"edit", grantedBy, grantedAt}`;
  `teamShares {teamId: {access, grantedBy, grantedAt, members}}` records the team
  grant. The contract said "array"; an array of maps cannot be enforced by rules,
  so the enforced shape is a map (team grants are expanded to their members at
  share time).
- `projects/{projectId}`: `ownerUid`, `memberUids` (cap 200), `status: active|archived`.
- `teams/{teamId}`: `name`, `description`, `memberUids` (cap 100), `projectIds`.

## Callables

`setLegalHold({scope, id, enabled, reason})` (platform admin),
`deleteOrgData` (daily 05:00; 30-day grace), `deleteAccountData` (unchanged now
also skips held users), `purgeExpiredData` (skips held orgs),
`updateTeam`, `deleteTeam`, `addTeamMembers`, `removeTeamMembers`,
`createProject`, `updateProject`, `archiveProject`, `addProjectMembers`,
`removeProjectMembers`, `transferProjectOwnership`, `shareCollection`,
`revokeShare`, `listOrgActivity`.

## Constants

`ORG_DELETION_GRACE_DAYS = 30`; batches ≤400; retained on org delete:
`audit_events` + `payment_transactions` (ledger). `MAX_PROJECT_MEMBERS = 200`,
team cap 100 — both refuse explicitly (`DOCUMENT_TOO_LARGE`, no truncation).

## Integration connectors (module §8.4)

| Provider | Auth | Capabilities | Health | Revoke |
|---|---|---|---|---|
| `slack` | OAuth v2 (`chat:write`,`team:read`) | `chat.postMessage` | `auth.test` | `auth.revoke` (best effort) |
| `github` | OAuth (APP json) | `repo.read` | `GET /user` | server destroys secret version |
| `http` | bearer / `x-api-key` secret | `request` | GET base URL through the SSRF guard | secret deletion |
| `webhook_out` | HMAC signing secret (`t=,v1=`) | `post` | URL validation only | secret deletion |

- Credentials live in Secret Manager (`AURELITH_SECRET_PROJECT`); only
  `secretRef` reaches Firestore. Every write passes `assertNoTokenMaterial`.
  With no Secret Manager project, `createSecretStore()` returns the disabled
  store and every connect **fails with `ConfigurationError`** — it never falls
  back to Firestore.
- OAuth state: 32-hex, single-use, 10-minute TTL, bound to uid+org+provider,
  stored as a hash in `integration_states` (server-only). Replay, expiry and
  mismatch are `AUTH_DENIED` with distinct `reason`s.
- Circuit breaker: 3 consecutive failures → open for 60 s → half-open probe;
  `circuitOpenUntilMs` + `consecutiveFailures` are persisted per integration.
  The hourly job notifies org admins once per breaker window.
- Webhook retry schedule: 0 / 1 / 5 / 25 minutes; attempts are returned as a
  log (`WebhookDeliveryAttempt`). No live provider calls in tests; adapters
  accept an injected `fetch`.

## Workflow runtime corrections (D1–D4)

- **D1 fan-out.** `logic.parallel` with ≥2 successors executes each successor's
  *exclusive* reachable region concurrently in chunks of
  `min(limits.maxParallel ?? 4, 8)`; join nodes (reachable from two branches)
  stay in the sequential walk so their inputs are complete. `onError: continue`
  lets siblings finish; `fail_run` aborts in-flight siblings, whose results are
  discarded before any state write or checkpoint. Nested fan-out recurses.
  Per-node checkpoints are serialized through one queue (never interleaved).
  Measured: three 100 ms branches = 121 ms at `maxParallel ≥ 3`, 321 ms at
  `maxParallel = 1`; `fail_run` returns in 14 ms against 300 ms siblings.
- **D2 phase/status bijection.** `RuntimePhase` now includes `REJECTED`;
  `PHASE_STATUS` (status.ts) maps every phase to exactly one persisted status
  and `STATUS_PHASE` inverts it. `WORKFLOW_RUN_STATUS` gained `timed_out` and
  `rejected`. Compile-time assertions (`EveryPhaseMapped`,
  `EveryStatusInvertible`) plus a runtime round-trip test enforce it.
  **Migration note:** runs previously persisted as `status:"failed"` for
  timeouts/denials are now `timed_out` / `rejected`. Existing documents keep
  their old value; readers must treat all three as terminal. No backfill.
- **D3 expiry.** Expiry writes `phase: TIMED_OUT`, `status: timed_out`,
  `errorCode: AGENT_TIMEOUT` and audit `workflow.run.approval_expired` (system
  actor). Deny keeps `REJECTED` + `AGENT_PERMISSION_DENIED`. The old fixture
  asserting `status:"failed"` on deny was updated.
- **D4 lease heartbeat.** `lease.computeLeaseTarget` renews
  `schedule.lockedUntil(ms)` after every node completion, capped by
  `startedAt + limits.maxWallClockMs`; a scheduler tick skips while
  `lockedUntilMs > nowMs` (`shouldStartScheduledRun`) and never queues. A
  crashed run's lease expires after `RUN_LEASE_MS` (4 min) and the next tick
  proceeds. A failed renewal ends the run `SYNC_FAILED`.
- **Idempotent approvals.** A second decision for an already-decided node
  returns the recorded decision with `duplicate: true` (status/phase of the
  run), including a contradicting retry; agent-run semantics matched.

New run documents are created before execution (`status:"running"`, initial
`nodeStates`), so per-node checkpoints always have a home.

## Unified search (`searchOrg`)

Input `{orgId, query, filters?{kinds,collectionId,projectId,updatedAfter}, cursor?, limit≤25}`.
Ranking: field-weighted lexical over stored text; title ×3, body ×1, log term-frequency;
last query token prefix-matches (×0.5 of exact, title ×1.5 / body ×0.5 after weight);
ties by kind then id. Tokenizer imported from `knowledge/bm25` (never forked).
Hits: `{kind,id,title,snippet≤200,score,updatedAtMs,path}`; paths `/app/<kind>/<id>`.
Snippet window is centred (60 chars lead), ellipses counted in the 200 budget, never
splits a surrogate pair. No body leaves the callable.

Permissions: active member required. Admins also see draft/disabled agents and
unpublished workflows; members see `agents.status==active` and
`workflows.status==published` only. Collections are visible to admins, their
creator, or via `shares["user_<uid>"]` / `shares["team_<teamId>"]` where the caller is
currently in that team `memberUids` — *membership alone is not a share*.

Bounds: a kind with >20 000 candidates → `DOCUMENT_TOO_LARGE`
(`search_kind_too_large`); ≤400 docs/kind, ≤2 000 docs/request; `truncated` when the
result is a prefix; `cursor` is the oldest read millisecond (same-ms ties are excluded
from the next page, documented).

## Push + digest

- `users.devices[{token,platform,lastSeenAtMs}]`, max 25 (oldest dropped). Tokens are
  pruned on `messaging/registration-token-not-registered` and
  `messaging/invalid-registration-token` only; transient errors are not.
- `FcmPushProvider` is behind `PushProvider` (mirror of `EmailProvider`), batches
  ≤500 `sendEach`. `AURELITH_PUSH_ENABLED=true` is required; otherwise the disabled
  provider names the missing variable and never sends.
- Push requires `notificationPrefs.<category>.push`; quiet hours suppress it
  (00:00 wrap included); **security** bypasses quiet hours and the push pref but still
  requires a token.
- `sendDigestDaily` (07:00 UTC): users with `digest:true` on any category; unread
  notifications newer than `digestSentAt`, one email (counts by kind + top 5) and one
  push when `default.push` is on and outside quiet hours; deterministic
  `notifications/{dgst_<hash(uid,day)>}` marker makes a second same-day run a no-op;
  nothing unread → no marker. Scan bound 2 000 users/run. Claim-first means
  at-most-once per day (a crash after claiming loses that day, documented).

## Webhook-out producer

Event catalog (minimal ids/titles only): `document.indexed`, `workflow.run.completed`,
`workflow.run.failed`, `agent.run.failed`, `payment.settled`, `subscription.changed`.
Envelope `{event, version:"1", id:"evt_<hash>", occurredAt, orgId, data}`; delivery ids
`dlv_<hash(envelopeId, integrationId)>` make triggers idempotent.

Fan-out: integrations with `provider=="webhook_out"`, `status=="connected"` and
`events array-contains <event>` (`events[]` persisted at connect; webhook_out defaults to
all six when omitted).

| Attempt | Delay before it | On completion |
|---|---|---|
| 1 | 0 | success → `sent`; failure → `retrying` +1 min |
| 2 | 1 min | failure → +5 min |
| 3 | 5 min | failure → +25 min |
| 4 | 25 min | failure → `dropped`, audit `integration.delivery.dropped` + `integration_webhook_dropped` to admins |

Claim: transaction sets `attempt = attempt+1` and `leaseUntilMs = now+60 s`; a delivery
with a live lease or terminal status cannot be claimed, so overlapping invocations send
once. Signature header `x-aurelith-signature: t=<unix>,v1=<hmac-sha256>`; the receiving
verifier is `verifyStripeSignature` (same scheme).

## Independent-review fixes (X1–X9)

- **X1** connect now validates and persists `allowedHosts` (adapter defaults: slack
  `slack.com`,`*.slack.com`; github `api.github.com`; http caller-supplied, required).
  Hostname-only, lowercase, ≤20, one leading `*.` max; empty HTTP list refuses at connect
  (`allowlist_required`).
- **X2** shares are one map: `user_<uid>` and `team_<teamId>`. Team membership expands at
  read time; revoking a team removes only `team_<teamId>`; revoking a user removes only
  `user_<uid>`. Rules enforce direct user grants; team-granted reads are callable-served
  (rules cannot enumerate team membership).
- **X3** `integrations.manage` entitlement is required for connect/disconnect/test in
  addition to `org.owner|org.admin`.
- **X4** degradation uses kind `integration_degraded` (category `product`) and audits
  `integration.health.degraded` only on the transition into failure.
- **X5** health sweep: 20 concurrent, 200 connectors/tick, cursor persisted in
  `integration_states/health_cursor`; summary reports `checkedThisTick/skipped`.
- **X6** `mapProviderStatus(status, domain)`; integration 4xx → `INTEGRATION_AUTH_FAILED`
  (429/5xx → `INTEGRATION_UNAVAILABLE`); payment domain keeps payment codes.
- **X7** `expireWorkflowApprovals` sweep (every 5 min) closes expired workflow and
  agent approvals as `timed_out`/`failed` + `TIMED_OUT`/`AGENT_TIMEOUT`, audits and
  notifies the requester (`approval_expired`).
- **X8** single ceiling: `MAX_PARALLEL = 8`, validation rejects >8; runtime uses the
  same bound (no silent clamp).
- **X9** canonical suites run through `scripts/run-with-log.mjs`, which writes
  `# finished` and `# exit: N` trailers.

## Abuse control (`src/guards`)

`RATE_LIMITED` is a taxonomy addition (429, retry_later) — the docs worker must add
it to the published catalogue.

| tier | per user | per org (10×) |
|---|---|---|
| `callable.read` | 60/min | 600/min |
| `callable.write` | 20/min | 200/min |
| `inference.begin` | 30/min, 300/hour | 300/min, 3000/hour |
| `search` | 30/min | 300/min |
| `workflow.start` | 10/min | 100/min |
| `payment.intent` | 5/min | 50/min |
| `integration.connect` | 5/hour | 50/hour |
| `upload.sign` | 20/min | 200/min |

Buckets: `rate_limits/{u_<uid>|o_<orgId>}` `{windowStartMs,tokens,capacity,refillPerMs}`.
One transaction charges both buckets; contention is retried once, then
`INTERNAL_ERROR` — never fail-open. `startWorkflowRun` resolves `orgId` from the
workflow before charging (V0). `beginInferenceExecution`, `startWorkflowRun`,
`searchOrg`, `retrieveKnowledge`, `startAgentRun`, `createPaymentIntent`,
`beginIntegrationConnect`, `inviteMember`, `requestAccountExport`,
`requestAccountDeletion`, `setUserPreferences`, `recordUsageEvent` are wrapped.

Abuse sweep (`detectAbuseHourly`): >20 rate-limit rejections/hour, ≥10 auth
failures/hour, ≥5 failed payments/24h → `abuse_flags/{u_<uid>}` with
`enforcement:"none"` + `operations_alert` to platform admins. No automatic ban;
`setUserStatus` remains the only enforcement path.

## Enterprise SSO (OIDC; SAML out of scope for v1)

Callables: `configureSso` (org admin, issuer/clientId/`secretRef`/allowedDomains/
enforced, audited), `beginSsoLogin` (unauthenticated; orgSlug or domain, PKCE S256,
authorization URL), `completeSsoCallback` (unauthenticated; code exchange, ID-token
verification, JIT profile + `org.member` membership, returns `customToken`),
`checkPasswordAuthAllowed({email})` (unauthenticated; returns
`{allowed:false, orgSlug, reason:"sso_enforced"}` for enforced claimed domains).

Security: discovery cached ≤24 h under the configured issuer with https endpoints
and issuer equality; state+nonce single-use, 10-minute TTL, org+provider(+uid)
bound, only hashes stored; `alg` allowlist RS256/ES256 (never `none`/HS); JWKS
refetched once on `kid` miss; iss/aud/azp/nonce/exp/nbf/iat with ≤120 s skew;
`email_verified` required; domain must be in `allowedDomains` **and** verified in
`organizations.domainClaims`. Client secrets live only in Secret Manager
(`AURELITH_SECRET_PROJECT`); `sso_configs` stores `secretRef`.
Collections `sso_configs`, `sso_states`, `digest_markers` are server-only (rules).
Env: `AURELITH_SECRET_PROJECT`, `AURELITH_PUSH_ENABLED`, `AURELITH_INVITE_SIGNING_SECRET`.

Enforced-SSO password refusal is client-consulted before rendering password auth;
`resolveCaller` is unchanged (login itself still issues a custom token). Residual
risk: a client that ignores the check can still call the password endpoint — the
server-side guard is the custom-token-only SSO path plus domain policy; document
this if strict enforcement at Identity Platform is required.

## Domain verification (landed)

`organizations/{orgId}.domainClaims` is **server-written only**. The rules
`organizations` update allowlist no longer contains `domainClaims`; an org owner
or admin write (add, edit, delete) is denied. SSO therefore can never be pointed
at an unverified domain by a client.

Callables (exported from `src/index.ts`, all org-admin, rate-limited via
`callable.write`, audited):

- `claimDomain({orgId, domain, method?:"dns_txt"|"https_file"})` → normalises the
  DNS name, caps an org at 10 claims, issues a 32-byte token (returned once) and
  stores `{verified:false, method, tokenHash, requestedAtMs, requestedBy}` under
  `domainClaims[domain]`. Returns `dnsRecordName`
  `_aurelith-verification.<domain>`, `dnsRecordValue`
  `aurelith-verify=<token>`, and `httpsUrl`
  `https://<domain>/.well-known/aurelith-verification.txt`.
- `verifyDomainClaim({orgId, domain, method?})` → resolves the TXT record
  (`node:dns/promises resolveTxt`) or GETs the well-known file and compares
  `sha256` of the record against `tokenHash`. Success writes
  `{verified:true, method, verifiedAtMs, verifiedBy}`; failure returns
  `{verified:false, reason}` (`dns_lookup_failed` / `dns_record_mismatch` /
  `https_fetch_failed` / `https_content_mismatch`) and changes nothing. Re-verify
  is idempotent (`alreadyVerified:true`).
- `removeDomainClaim({orgId, domain})` → refused while `sso_configs/{orgId}
  .allowedDomains` contains the domain (`DOCUMENT_INVALID reason
  domain_in_use_by_sso`).

Gates tightened:

- `configureSso` (and `assertEmailDomainAllowed` at login) require a
  *structurally* verified claim — `verified === true` **plus** `method`,
  `verifiedAtMs > 0` and a 64-hex `tokenHash`; a bare `{verified:true}` is
  refused with `DOCUMENT_INVALID reason domain_not_verified`.
- `sso_configs.subjectBindings` maps `sha256(sub)` → uid. The IdP subject, not
  the email, is the account key: first login binds it; later logins must resolve
  to the same uid or `AUTH_DENIED reason subject_mismatch`. Explicit unlink is
  `configureSso({..., clearSubjectBindings:true})` (admin, audited).

## Admin surface additions

- `requestOrgDeletion({orgId, confirmSlug})` / `cancelOrgDeletion({orgId})`: owner
  only, typed slug, 30-day grace, `status:"pendingDeletion"`,
  `pendingDeletion{requestedAtMs,deleteAfterMs,requestedBy,confirmedSlug}`,
  `invitationsSuspended`, admin notification, audit; cancel restores `active`
  before the grace end and audits; repeated request is idempotent.
- `createCustomRole` / `updateCustomRole` / `deleteCustomRole`: `custom.` namespace,
  permission keys validated against `permissions`, `system:false` immutable,
  deletion refused while memberships reference the key (`role_in_use`), audited.
  Rules allow admin writes only for `custom.*`, non-system docs.
- `listIntegrations` now returns `events`, `allowedHosts`, breaker state and
  `lastCheckAtMs`; never `secretRef`/token material.
- `listOrgActivity({orgId,limit≤100,cursor?,filters?{actions≤10,actorUid,fromMs,toMs}})`
  ordered by `createdAt desc, seq desc`, opaque `nextCursor`, sanitized projection.
- `inviteMember` accepts `projectIds` (≤50, all in the org); the invitation and
  accepted membership carry the restriction, re-validated at acceptance.
- `resendInvitation` (new token, prior token revoked, same TTL, rate-limited) and
  `cancelInvitation` (status `revoked`); acceptance refuses both.

## Independent-audit fixes (B1–B8)

B1 `integrations.connect` is the single entitlement key (plans + checks agree);
B2 push is part of `createNotification` fan-out; B3 token churn is not a device
event (only new `deviceId`s alert); B4 no `collectionIds` field; B5 webhook event
ids are timestamp-free; B6 subscriptions require their own `orgId` (doc-id fallback
removed); B7 digest markers moved to `digest_markers` (not notifications);
B8 health/approval sweeps log and alert platform admins on saturation.

## Hardening notes

- All callables use `defineCallable`; SSO login callables are the only explicit
  `allowUnauthenticated` entries (state + verified token are their authority).
- HTTPS endpoints: two signed webhooks (fiat, workflow) and the public incident
  status summary. App Check is enforced on callables; it does not exist for
  server-to-server webhooks (signature-verified) or the tenant-free status page.
- `sanitizeForLog()` redacts tokens/emails and truncates to 500 chars.
- Model output never drives control flow: node activation/`onError` come from the
  static definition; only `logic.branch` evaluates its configured condition.

## Multimodal ingestion + model registry (implemented)

### Storage prefixes (confirmed against `storage.rules`)

| Prefix | Client write | Limit | Types |
|---|---|---|---|
| `orgs/{orgId}/images/{documentId}/{fileName}` | contributor | ≤20 MiB **inclusive** | `image/png`, `image/jpeg`, `image/webp` |
| `orgs/{orgId}/videos/{documentId}/{fileName}` | contributor | ≤200 MiB **inclusive** | `video/mp4`, `video/webm` |

Members read both; read-only roles and other tenants are denied. Ingestion runs
server-side on `onObjectFinalized` and never widens these rules.

### `documents/{documentId}` — multimodal fields

Common: `documentId`, `orgId`, `kind: "image" | "video"`, `title` (filename
stem, ≤200 chars), `storagePath`, `contentType`, `sizeBytes`, `status`,
`processedBy: "multimodal-ingest"`, `updatedAt`, `createdAt` (created only when
the document did not exist).

Image additions: `width`, `height` (header-probed; PNG IHDR, JPEG SOFn, WebP
VP8/VP8L/VP8X), `ocr`:

- `{status:"extracted", chars, languageCodes[]}` — Cloud Vision
  `DOCUMENT_TEXT_DETECTION`; text is chunked with `knowledge/chunk.ts` and
  written through `knowledge/store.ts`;
- `{status:"empty", languageCodes[]}` — provider answered, no text in the image;
- `{status:"unavailable", reason:"MODEL_UNAVAILABLE", variable}` — OCR disabled;
  ingestion continues;
- `{status:"failed", reason:"MODEL_UNAVAILABLE"}` — provider call failed;
  ingestion continues.

Status: `processing` → `indexed` **only when chunks were written**; otherwise
`metadata_only`. Unsupported type / bad header → `status:"failed"`,
`failureCode: DOCUMENT_INVALID`, `failureReason: "unsupported_image_type" |
"image_probe_<reason>"`. Size/type refusals also write the failed index state
via `markDocumentFailed`.

Video additions: `durationMs` (MP4 `mvhd` / WebM EBML `Duration`, head then a
bounded 1 MiB tail read; `null` when unparseable — never guessed),
`analysis: {status:"unsupported", reason:"frame_extraction_not_implemented"}`,
`status:"metadata_only"`. No text, no chunks.

Existing document under another tenant → logged, nothing written (`skipped`,
`reason:"org_mismatch"`).

### Callables / triggers

- `describeImage({orgId, documentId, prompt?})` → `{text, modelId, provider,
  latencyMs}`. Gates: active membership, active `intelligence.multimodal`
  entitlement, document exists + belongs to the org + `kind:"image"` +
  `storagePath` under that org's images prefix, size ≤4 MiB (inline base64).
  Vertex multimodal via `@google/genai` (20 s deadline, injectable client);
  `disabled` → `MODEL_UNAVAILABLE reason vision_model_disabled` (the env
  variable is named only in server-side diagnostics). Rate tier:
  `callable.write`.
- `listModelProfiles({orgId})` → `{profiles[], fetchedAtMs}`, membership-gated,
  rate tier `callable.read`, stable order (provider then id). Profiles carry
  `{id, provider, modalities, contextLimitTokens|null, capabilities,
  executionEnvironment, costClass, deprecated, available, unavailableReason?}`.
  Available today: `gemini-3.8-flash` (vertex, the `AURELITH_MODEL_ID` default).
  Listed as unavailable with reasons: `gemini-1.5-flash` (`model_retired`),
  `gemini-3.5-flash-lite` (`provider_not_wired`), `gemini-nano`
  (`on_device_runtime_not_shipped`).
- Triggers: `onImageObjectFinalized`, `onVideoObjectFinalized`
  (`onObjectFinalized`, region-pinned, retry disabled); handlers exported as
  `ingestImageObject` / `ingestVideoObject` for emulator tests.

### Env vars / constants

| Variable | Meaning | Default |
|---|---|---|
| `AURELITH_VISION_PROVIDER` | OCR adapter: `google_vision` \| `disabled` | `disabled` |
| `AURELITH_VISION_MODEL_PROVIDER` | description adapter: `vertex` \| `disabled` | `disabled` |
| `AURELITH_VISION_PROJECT` | project for Vision/Gemini (falls back to `AURELITH_PROJECT_ID`/`GCLOUD_PROJECT`) | — |
| `AURELITH_VISION_LOCATION` | Vertex location for description | `us-central1` |
| `AURELITH_VISION_MODEL_ID` | description model id | `gemini-3.8-flash` |

Constants: `VISION_INLINE_MAX_BYTES = 4 MiB` (inline analysis cap),
`VISION_MODEL_TIMEOUT_MS = 20_000`, `IMAGE_MAX_BYTES = 20 MiB`,
`VIDEO_MAX_BYTES = 200 MiB`, `IMAGE_MAX_DIMENSION = 100_000`.

### Honest gaps (multimodal)

- No live Cloud Vision or Gemini call was made; adapters are exercised with
  injected fakes only.
- No frame extraction, scene detection, transcription or thumbnail generation
  for video: the document records `analysis.status:"unsupported"` explicitly.
- OCR language hints are not sent; Cloud Vision auto-detects and the detected
  codes are recorded. No per-language accuracy claim is made.
- Image probing is header-only: an image whose header disagrees with its bytes
  (magic vs declared type, implausible dimensions) is refused, not repaired.
- MP4/WebM duration can be absent from both the first and last 1 MiB; those
  documents keep `durationMs: null`.

## Organisation analytics + audit export (implemented)

### `getOrgAnalytics({orgId, period:{fromMs,toMs}, granularity?:"day"|"week"})`

- **Gate:** active membership **and** an org admin role (`org.owner`/`org.admin`).
  A member who is not an admin gets `AUTH_DENIED` with `reason:"admin_required"`
  (server-side details) and a wire message telling them to call
  `getUsageSummary` for their own scope. Platform admins are not implicitly
  members; they need a membership like anyone else.
- **Bounds:** `toMs > fromMs`; `toMs - fromMs ≤ 90 days`; each collection scan
  `≤ 2 000` docs. Rate tier `callable.read`.
- **Sources (read-only):** `usage_events`, `inference_executions`, `agent_runs`,
  `workflow_runs`, `documents` (by `createdAt`), `payment_transactions`
  (`status:"SETTLED"`, by `settledAtMs`), and the org document's
  `usageCounters[currentPeriod]`.
- **Response:** `{period:{fromMs,toMs,granularity}, series, totals, quota,
  truncated}`. `series` is aligned arrays (`buckets` + per-bucket counts; week
  buckets are keyed by their UTC Monday). `truncated:true` means at least one
  scan hit 2 000 docs and the totals are a lower bound.
- **Null vs zero:** aggregate metrics with no samples are `null` (percentiles,
  error/success rates, token totals, payment totals, document totals). Aligned
  series values are measured counts, so an empty bucket is `0`.
- **Definitions:** inference success = `status:"succeeded"`; failure =
  `"failed"|"TIMED_OUT"|"cancelled"`; `RUNNING` counts in `requests` only.
  `errorRate = failed/(succeeded+failed)`. Percentiles are nearest-rank
  (`ceil(f*n)-1`, clamped). Runs: success = `"completed"`, failure =
  `"failed"|"timed_out"|"rejected"`, `cancelled` separate; `successRate =
  succeeded/(succeeded+failed+cancelled)`; `meanDurationMs` over terminal runs
  with `endedAtMs ≥ startedAtMs`. Money is integer minor units.
- **Quota:** always the **current billing period** (independent of the requested
  range): per metric `{committed, reserved, limit, utilisationBps}`. `limit` comes
  from the active `intelligence.cloud` / `intelligence.local` entitlement's
  `quotaRemaining`; `null` means unmetered. `utilisationBps =
  round(10000*(committed+reserved)/limit)`.
- **No PII:** ids and counts only — no emails, prompts, document text, titles or
  storage paths in the payload.

### `exportOrgAudit({orgId, fromMs, toMs, format:"jsonl"})`

- Admin-only (same gate). Rate tier `callable.write`; `consumeAppCheckToken`.
- Bounds: `toMs > fromMs`, `≤ 31 days`, `≤ 10 000` events (a larger result is
  refused with `DOCUMENT_TOO_LARGE reason audit_export_range_too_large`, never
  silently truncated).
- Writes sanitized JSONL to `orgs/{orgId}/exports/audit-<id>.jsonl`
  (server-only prefix) and an `organizations/{orgId}/export_tasks/{taskId}`
  marker with `completedAtMs` + `path`, which the existing export purge deletes
  after 24 h. Returns `{storagePath, count, expiresAtMs}`.
- Sanitized row fields: `seq, action, targetPath, targetId, actorUid, actorType,
  occurredAtIso, correlationId, metadata`. No IP, no hashes, no role arrays;
  metadata strings pass through `sanitizeForLog` (emails/tokens redacted).
- The export itself is audited: `org.audit.exported` (count/from/to/bytes in the
  hashed snapshot).

### Composite indexes added (`firestore.indexes.json`)

`inference_executions(orgId,startedAtMs)`, `agent_runs(orgId,startedAtMs)`,
`workflow_runs(orgId,startedAtMs)`, `documents(orgId,createdAt)`,
`usage_events(orgId,occurredAt)`,
`payment_transactions(orgId,status,settledAtMs)`,
`audit_events(orgId,createdAt)`.

### Honest gaps (analytics)

- No historical rollups: every request re-scans bounded ranges (≤2 000 per
  collection); totals beyond that are flagged `truncated`, not extrapolated.
- No per-user drill-down in `getOrgAnalytics`; members use `getUsageSummary`.
- `documents` counts use `createdAt`; legacy documents without that field are
  not counted in the period.
- Quota reflects the current billing period only; historical quota snapshots are
  not stored.
- Audit export is capped at 10 000 events per call and 31 days; it exports
  `audit_events` only (no platform-scope chain).


## Security hotfixes (independent review — behaviour changes)

- **H1 EVM native settlement.** `observeEvmTransfer` never substitutes the
  expected recipient: a native transfer with `tx.to === null` (contract
  deployment) is observed with `recipient: null` and `validateEvmSettlement`
  returns `PAYMENT_VERIFICATION_FAILED reason native_recipient_missing`. Native
  contract calls with value to any non-treasury address stay `recipient_mismatch`.
- **H2 plan changes are paid actions.** `changeSubscription` requires
  `paymentEvidence: {intentId}` for an immediate **upgrade**; inside the
  plan-change transaction the intent must exist, be `SETTLED`, belong to the org,
  match the target plan + currency, and have `amountMinor >= prorationMinor`
  (else `PAYMENT_VERIFICATION_FAILED`). Retrying the same intent is idempotent.
  Every plan change (upgrade, invoice-paid, provider sync) also revokes active
  org entitlement documents whose `planId` is a superseded plan
  (`revokeSupersededPlanEntitlements`, reason `plan_superseded`). Downgrades stay
  scheduled at period end and need no payment.
- **H3 workflow webhooks.** The signature now covers
  `${t}.${method}\n${path}\n${workflowId}\n${idempotencyKey}\n${rawBody}`; the
  secret is per workflow (`workflows/{id}.secretRef`, Secret Manager) and the
  deployment-wide `AURELITH_WORKFLOW_WEBHOOK_SECRET` is no longer read (missing
  or unresolvable secret ⇒ 503). Before a run starts the handler requires the
  published version's `trigger === "webhook"`, `workflows.execute` for the org,
  and an active contributor membership for the workflow owner; calls are limited
  by the new `workflow.webhook` tier (30/min per workflow, ×10 per org).
- **H4 fiat webhook lease.** Claim rows store `claimedAtMs`; a `RECEIVED` claim
  older than 5 minutes is reclaimed (`attempts + 1`) instead of being a permanent
  duplicate. `FAILED` still retries; `PROCESSED`/`IGNORED` stay terminal.
- **H5 invoice-paid idempotency.** `applyInvoicePaid` writes the period extension
  and `lastInvoiceEventId` in one transaction and returns early for a repeated
  event id; `lastGrantEventId` is written after the idempotent grant, so a crash
  re-runs the grant without extending the period again.


## Settings/account surfaces (web-proven gaps)

- `cancelAccountDeletion({})` — caller-only, allowed while
  `users/{uid}.status === "pendingDeletion"` and before the 30-day grace
  deadline; clears `deletionRequestedAt(AtMs)`, restores `active`, writes
  `deletionCancelledAtMs`, audits `account.deletion.cancelled`. Repeated cancel
  after the account is active is an idempotent success (`alreadyCancelled:true`);
  after the deadline it refuses `DOCUMENT_INVALID reason deletion_grace_expired`.
- `revokeSessions({})` — caller-only, `revokeRefreshTokens(uid)`, audits
  `user.sessions.revoked`, returns `{revokedAtMs, note}`. Honest boundary: the
  caller's current ID token remains valid until it expires (≤1 h).
- Export delivery: the export task document already stores `downloadUrl` +
  `downloadUrlExpiresAtMs` (15 min signed URL). Rules now allow the owner to
  **read** `users/{uid}/export_tasks/{taskId}` (write denied); the purge job
  clears expired `downloadUrl` fields and deletes the artefact + task after the
  24 h retention window.
- Device registration: `registerDeviceToken` returns
  `{registered, deviceCount, maxDevices, evicted}` and logs
  `device_token_evicted` when the 25-device cap drops the oldest entry (the
  eviction policy itself is unchanged).
- Push limitation (no code): browser push registration is impossible today —
  the web app has no FCM service worker, so `NEXT_PUBLIC_FIREBASE_MESSAGING_*`
  is unused for registration. Push delivery is server-side (FCM HTTP v1 with
  stored device tokens); end-user browser registration needs an FCM web app
  registration + service worker, which is out of scope for this slice.
