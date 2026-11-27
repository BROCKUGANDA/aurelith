# AURELITH — Operations

Status: local runbooks plus four deployable alert-policy definitions. Live notification channels and
production deployment are unverified. Severity levels: **P1** customer-facing outage or data/security
risk; **P2** degraded capability with a workaround; **P3** single-tenant or cosmetic.

---

## 1. Alert policies

Alerts must be actionable. An alert with no runbook link, no owner, and no threshold rationale is
deleted, not muted.

| Alert | Condition | Severity | Route | First action |
|---|---|---|---|---|
| `api_error_rate` | 5xx rate > 2% of requests for 5 min | P1 | pager | §2.7 generic triage |
| `inference_failure_rate` | `InferenceFailed` > 10% for 5 min per provider | P1 | pager | §2.1 |
| `auth_failure_rate` | sign-in failures > 15% for 5 min | P1 | pager | §2.2 |
| `firestore_unavailable` | `DATABASE_UNAVAILABLE` > 1% or p99 > 2 s for 5 min | P1 | pager | §2.3 |
| `rules_denial_spike` | `authz.denied` > 20× baseline for 10 min | P2 | pager (day) | possible rules regression — check last deploy |
| `payment_verification_failures` | > 5 `PAYMENT_VERIFICATION_FAILED` in 10 min | P1 | pager | §2.4 |
| `payment_mismatch` | any `PAYMENT_NETWORK_MISMATCH` | P1 | pager | §2.4 |
| `webhook_duplicate_rate` | duplicate provider events > 50% of deliveries for 10 min | P2 | chat + pager | §2.5 |
| `webhook_lag` | oldest unprocessed event age > 5 min | P2 | pager | §2.5 |
| `quota_burn` | any org > 80% of monthly quota in first 40% of period | P2 | chat, owner | §2.6 |
| `audit_chain_broken` | `AuditChainBroken.v1` | P1 | pager + security | §2.7 → security |
| `break_glass_used` | any break-glass session opened | P1 | pager + security | §2.7 |
| `authz_spike_foreign_tenant` | `authz.denied` with foreign `orgId` > 5 in 10 min for one uid | P1 | pager + security | §2.7 |
| `index_missing` | `FAILED_PRECONDITION` with `index` detail | P2 | pager | §2.3 |
| `function_errors` | any function error rate > 5% or cold-start p99 > 6 s | P2 | chat | inspect logs |
| `cost_anomaly` | daily spend > 150% of 7-day median | P2 | chat + owner | §2.6 |
| `storage_egress` | daily egress > 2× baseline | P2 | chat | check signed-URL issuance |

Only `internal error burst`, `inference failure burst`, `authorization denial spike` and `Firestore
unavailable` are defined in `firebase/monitoring/alerts.json`. Every other row above is a planned or
manually operated alert, not a deployed policy. Backup-restore verification automation is also not
implemented; the release workflow uploads the backup manifest but does not prove restoreability.

---

## 2. Runbooks

### 2.1 Model provider outage (Gemini / AI Logic)

**Trigger**: `inference_failure_rate`, provider 5xx, or latency p99 > 30 s.

1. Confirm scope: is it one provider, one model, one region, or all? Check the provider status page
   and our own `inference_executions` failure reasons.
2. Confirm the fallback is working: `InferenceCompleted` with `fallbackReason=provider_unavailable`
   should rise. If it is **not** rising, fallback is broken — that is the actual incident.
3. If fallback is healthy: no customer-visible incident beyond badges. Post an internal note, extend
   the observation window.
4. If fallback is unhealthy: set Remote Config `feature_flags.force_local_only = true` for affected
   tenants **whose policy allows it**. Never force local for a tenant with `domainPolicy=cloud-only`;
   instead surface `CLOUD_MODEL_UNAVAILABLE` with a queue.
5. Reduce blast radius: lower `maxInstances` on the inference function if a retry storm is
   amplifying load; ensure retries are bounded and jittered.
6. If the provider is blocking on safety/quota: check provider quota console; request increase;
   consider a secondary model in the catalog (only if it was already validated — do not hot-swap to
   an unvalidated model).
7. Comms: status page entry naming the domain ("cloud inference degraded"), not the vendor.
8. Exit criteria: failure rate back under 2% for 15 min. Then revert temporary flags in a separate,
   logged change.

### 2.2 Auth outage

**Trigger**: `auth_failure_rate`, Firebase Auth status, or a spike of `AUTH_REQUIRED` for users with
valid sessions.

1. Distinguish: (a) Auth service down, (b) our token verification broken (e.g. clock skew,
   wrong project id, JWKS fetch failure), (c) client config regression.
2. Check the most recent deploy; a config change to `authDomain`/project id is the usual culprit. If
   so, roll back hosting config immediately (§DEPLOYMENT 6).
3. If Auth itself is down: **do not** add a bypass. Serve a maintenance page with an explanation;
   local-only offline sessions continue for users with valid cached sessions until token expiry.
4. If JWKS fetch fails: check egress and the cached keys; our verifier caches JWKS with a short TTL —
   a stale cache fails closed by design. Extend the cache TTL only with an incident commander's
   approval.
5. Comms: status page "sign-in unavailable"; state whether existing sessions keep working.
6. Exit criteria: successful sign-in rate back to baseline for 15 min; verify MFA flows explicitly
   (they fail differently).

### 2.3 Firestore failure or index regression

**Trigger**: `firestore_unavailable`, p99 latency, or `index_missing`.

1. Separate the failure class from the error: `UNAVAILABLE` (transient), `RESOURCE_EXHAUSTED`
   (quota), `FAILED_PRECONDITION` (missing index / bad query), `PERMISSION_DENIED` (rules regression).
2. `FAILED_PRECONDITION` with an index detail: deploy the missing index (from the error's suggested
   link, added to `firestore.indexes.json` in a PR), wait for `READY`, then re-test the query. Do not
   "fix" it by loosening rules.
3. `PERMISSION_DENIED` spike right after a deploy: **roll back rules immediately** (§DEPLOYMENT 6).
   Rules regressions are P1 regardless of user count.
4. `RESOURCE_EXHAUSTED`: identify the hot collection (dashboard by collection + operation); throttle
   the offending feature via Remote Config; check for a client retry loop.
5. `UNAVAILABLE`/latency: Firestore incident suspected → status page, degrade to cached reads
   (clients already do), pause background jobs (Cloud Tasks: pause the queue) to reduce load.
6. Writes: never acknowledge a write that did not land. If writes fail, surface `DATABASE_UNAVAILABLE`
   and let idempotent clients retry with their existing keys.
7. Exit criteria: error rate < 0.1% for 15 min; verify no orphaned `usage_events` (reconciliation job
   run manually if the failure window crossed a billing boundary).

### 2.4 Payment misverification

**Trigger**: `payment_mismatch`, `payment_verification_failures`, a support report of "paid but no
access", or the reverse ("access but no payment").

1. **Freeze, do not fix in place.** Set Remote Config `feature_flags.payments_accept_new = false` so
   new intents are not created while the ledger is untrusted. Existing settlements continue.
2. Pull the intent, the transaction, and the provider event by trace id. Compare, exactly:
   `amountMinor`, `asset`, `network`/`chainId`, `recipient`/`toAddress`, `fromAddress`, `txHash`,
   `confirmations`.
3. Classify:
   - wrong network/asset/recipient ⇒ the user's payment is not ours; do not grant. Notify the user
     with expected vs received facts and a recovery path.
   - amount mismatch (underpayment) ⇒ mark `payment_intents.status = failed` with reason
     `underpayment`; do not grant pro-rata silently.
   - duplicate settlement for one intent ⇒ the intent state machine should have blocked it. If it did
     not, that is a P1 defect: revert the extra entitlement grant and open a postmortem.
   - provider says paid, ledger says not ⇒ reconcile by re-fetching the provider object server-side
     (never from a webhook body), then apply the single terminal transition.
4. Any manual ledger correction requires two people: a written request, an approver, and an audit
   event with the reason. There is no "just update the document" path.
5. Verify entitlements after correction: `POST /api/v1/entitlements/check` for the org; confirm the
   effective set matches the plan.
6. Comms: direct, factual, per-affected-account. No status page entry that names other customers.
7. Exit criteria: reconciliation job reports zero drift for two consecutive runs; re-enable new
   payments; postmortem within 5 business days.

### 2.5 Webhook replay storm / backlog

**Trigger**: `webhook_duplicate_rate`, `webhook_lag`, or provider retry notices.

1. Duplicates are safe by design (dedupe on `providerEventId`). Confirm dedupe is working: duplicate
   deliveries should return 200 with `{deduped:true}` and produce zero state changes. Rising
   duplicate counters with **zero** state changes = healthy dedupe, no action beyond monitoring.
2. If duplicates produce state changes: that is a dedupe bug ⇒ P1. Disable the affected consumer
   (pause the Cloud Tasks queue), fix, replay from the provider event log with idempotency intact.
3. If the queue is lagging: scale consumer concurrency (bounded by provider rate limits), and check
   whether the backlog is one provider (its retry policy) or our error rate (5xx on our side causes
   provider retries — the storm is often self-inflicted).
4. Never delete queued events to "clear" a backlog. Dead-letter after max attempts and review.
5. Exit criteria: oldest unprocessed event < 60 s and duplicate state-change count = 0.

### 2.6 Quota exhaustion / cost anomaly

1. Identify: which metric, which org(s), which feature, which actor. `usage_events` grouped by
   `metric` and `actorUid`.
2. Legitimate heavy use ⇒ notify the org owner, show the reset date, offer an upgrade.
3. Runaway loop (agent or workflow) ⇒ cancel the runs (kill switch), disable the offending
   workflow/agent version, and add a per-run cost cap if one was missing. A missing cap is a defect.
4. Abuse ⇒ rate-limit the account, require re-auth, escalate to security (§2.7).
5. Provider-side cost spike with no usage counterpart ⇒ probable retry storm or leaked key: rotate
   the provider key, then investigate.
6. Exit criteria: burn rate back within the expected envelope; reconcile counters (`usageCounters`
   vs `usage_events` sum) and record `drift`.

### 2.7 Security incident

**Includes**: `audit_chain_broken`, break-glass use, foreign-tenant denial spike, credential leak,
suspected cross-tenant access, wallet drainer, unauthorised admin.

1. **Declare and page security immediately**; assign an incident commander separate from the
   responder (separation of duties).
2. **Preserve evidence before changing anything**: snapshot the relevant `audit_events` range, the
   affected documents, and the access logs to the incident bucket. Evidence is read-only.
3. Contain: revoke sessions for the affected principal(s), rotate any exposed secret/provider key,
   disable the abused integration, and (for cross-tenant) freeze the implicated route via Remote
   Config `maintenance_mode.scope`.
4. Assess blast radius from audit: which tenants, which records, which time window. Do not speculate
   beyond what the audit records show.
5. Eradicate: fix the root cause (rules, authorization predicate, dependency), then verify with the
   specific regression test from `SECURITY.md` §3.
6. Notify per legal/contractual obligations; a named owner drafts the notice from the audit record.
7. Recovery: restore altered data from backup if needed (§4), re-issue credentials, force re-auth for
   affected users, and verify entitlement/payment ledgers.
8. Postmortem **blameless**, with timeline from audit (which is the authoritative clock), and a
   regression test that fails before the fix.

### 2.8 Generic triage (any P1)

1. Is it us or a dependency? Check the last deploy SHA, error code distribution, and dependency status.
2. Is it one tenant or all? Filter by `orgId` cardinality.
3. Stop the bleeding: roll back (code/rules/config) before diagnosing deeply. Diagnosis happens on a
   known-good system plus preserved evidence.
4. Communicate at a fixed cadence (every 30 min) even without new information.
5. Only one person changes production at a time; announce it in the incident channel.

---

## 3. On-call checklist

**At shift start (5 min)**

- [ ] Read the handoff note; note open incidents and pending deploys.
- [ ] Check the dashboard: error rate, p95 latency, inference failure rate, webhook lag, queue depth,
      quota burn, audit chain status.
- [ ] Confirm paging works (test notification) and that you can reach the runbooks.
- [ ] Confirm break-glass credentials are available and their use requires approval (§SECURITY).

**Before any prod change**

- [ ] Is there an active incident or freeze window?
- [ ] Is the change reversible in < 5 min?
- [ ] Is another human aware?
- [ ] Are gates satisfied (or is the exception documented)?

**During an incident**

- [ ] Declare severity and open an incident channel within 5 min of confirming impact.
- [ ] Preserve evidence before remediation for anything that smells like security or payment.
- [ ] Post status updates on a fixed cadence.
- [ ] Track every production change in the timeline (what, when, by whom).
- [ ] Do not hand-edit business data; use the audited admin path.

**At shift end**

- [ ] Handoff note: open incidents, temporary flags with their expiry, deploys in flight, known
      degradations.
- [ ] Revert temporary flags that were for your shift only.
- [ ] File follow-ups for anything you muted, bypassed, or worked around.

**Weekly**

- [ ] Verify backup freshness and run one restore verification (§4).
- [ ] Review muted alerts and delete or fix them.
- [ ] Review break-glass and admin action audit.
- [ ] Confirm dependency and secret rotation schedule is on track.

---

## 4. Backup and restore verification

A backup that has never been restored is a hypothesis.

**Weekly (staging)**

1. Pick the most recent daily backup.
2. Restore into a scratch Firestore database (not staging's own).
3. Run a verification script that asserts: document counts per top-level collection are within 1% of
   the backup manifest; `audit_events` hash chain verifies for each `(orgId, dayBucket)` present;
   `usage_events` sum per billing period matches the exported counter snapshot; a sample of 20
   documents deserializes against the current Zod schemas (proves schema compatibility, not just
   byte presence).
4. Record: backup timestamp, restore duration, verification result, and any anomalies.
5. Delete the scratch database.

**Monthly (prod, read-only verification)**

1. Export a recent prod backup to a scratch project.
2. Verify counts and chain integrity as above; do **not** run application code against it.
3. Confirm the restore duration against the stated RTO; if it exceeds it, the RTO is wrong and must be
   corrected publicly rather than aspirationally.

**Storage**: verify one object restore from a noncurrent version per bucket per month.

**Failure definition**: a restore that requires manual schema surgery is a failed restore. It must
produce a runbook addition and a bug.

---

## 5. Change safety practices

- One semantic change per deploy. "Rules + indexes + feature" in one release makes rollback
  impossible to reason about.
- Every temporary Remote Config flag has an owner, a creation date, and an expiry date in its
  description; an expired flag is deleted, and the code path it gated is removed.
- Kill switches exist and are tested for: cloud inference, agent execution, workflow execution,
  payment acceptance, new signups, exports.
- Dashboards are code (JSON in the repo) so an alert can be reviewed like any other change.

---

## 6. Executable monitoring, backup and verification commands

### 6.1 Apply and test monitoring

Definitions live in `firebase/monitoring/logging-metrics.json` and `alerts.json`. They create
log-based counters and count-threshold policies for internal errors, inference failures,
authorization denials and Firestore-unavailable events. Each policy names its severity and
runbook anchor. They do not fabricate a request denominator or latency SLO.

```bash
export FIREBASE_PROJECT_ID=aurelith-prod
export MONITORING_NOTIFICATION_CHANNEL=projects/aurelith-prod/notificationChannels/REPLACE
node firebase/monitoring/deploy-monitoring.mjs
```

The operator must then send a channel test and generate a synthetic staging event. Record the
received notification and incident link in the release evidence. If `gcloud alpha monitoring`
is unavailable on the operator workstation, use Cloud Shell or a current Google Cloud SDK;
do not skip alert creation silently.

### 6.2 Backup

```bash
export FIREBASE_PROJECT_ID=aurelith-prod
export BACKUP_BUCKET=PROJECT-backups-OTHER_REGION
export STORAGE_BUCKET=aurelith-prod.appspot.com
export BACKUP_CONFIRMED=yes
node scripts/backup-firebase.mjs
```

The script performs a Firestore export and recursive Storage copy to an immutable UTC prefix,
then writes a local manifest under `artifacts/backups/`. Confirm the manifest and independently
list the prefix. Managed Firestore backups and Auth exports remain required; this script does
not replace them. Never place credentials or exported customer data in git.

### 6.3 Smoke verification

```bash
export SMOKE_BASE_URL=https://YOUR-APP-HOSTING-HOST
node scripts/smoke-firebase.mjs
```

Checks `/`, `/auth/sign-in` and `/app/evaluations` for successful HTML and expected content.
It exits non-zero on transport failure, non-2xx after redirects, or missing content. It does not
claim authenticated inference, payments, WebGL or tenant isolation passed; run those dedicated
Playwright and staging checks separately.

### 6.4 Rollback

Use `docs/DEPLOYMENT.md` §8.3 and `scripts/rollback-apphosting.mjs`. The script requires an
explicit full/short commit SHA and `ROLLBACK_CONFIRMED=yes`; it creates an App Hosting rollout
from that commit rather than mutating the checkout. Confirm ACTIVE state and smoke results
before closing the incident.
