# AURELITH — Error Taxonomy

Status: specification. The `code` is the contract; HTTP status is a coarse hint, and user-facing
copy is versioned separately from the code so wording can change without a contract break.

**Rev 2026-11-26.** Reconciled against `ERROR_SPECS` / `ERROR_CODES` in
`functions/src/lib/errors.ts` (36 codes), which is the machine-readable source. Changes:

1. `RATE_LIMITED` added as a first-class code (§4.1) — 429, `resource-exhausted`, recovery
   `retry_later`, retryable, wire message "Rate limit reached."
2. `NETWORK_INTERRUPTED` and `INTEGRATION_RATE_LIMITED` removed from the catalogue: neither exists in
   `ERROR_CODES`, so neither can cross a trust boundary. Their UI semantics are recorded in §13.
3. Three `Retryable` cells corrected to match `ERROR_SPECS`: `MODEL_UNAVAILABLE` (No → Yes),
   `AGENT_TIMEOUT` (No → Yes), `INTERNAL_ERROR` (Yes → No).
4. §11's HTTP mapping corrected for `DOCUMENT_*`, `WORKFLOW_INVALID`, `PAYMENT_*` and
   `INTEGRATION_AUTH_FAILED`, which the code maps differently than the earlier prose claimed.
5. §12 is the generated per-code inventory (HTTP + gRPC + recovery + retryable + default message).
   It is regenerated from source, not hand-edited.

Rules for every code:

1. Every user-visible failure maps to exactly one code. `INTERNAL_ERROR` is a last resort, never a
   default.
2. `message` shown to a user is short, specific, and actionable. It never contains a stack trace,
   an internal hostname, a provider payload, or PII.
3. `retryable: true` means automatic or one-click retry is safe **without user data loss**.
4. Recovery action is a concrete next step, not "try again later".
5. Every occurrence carries a `traceId` the user can copy; the UI renders it as a copy affordance.
6. A code is never reused for a different meaning. Adding a code is additive; repurposing one is a
   breaking change.

---

## 1. Common telemetry fields

Present on every error event (one structured log line + one counter increment):

| Field | Type | Notes |
|---|---|---|
| `error.code` | string | taxonomy code |
| `error.retryable` | bool | mirrors the table |
| `http.status` | int | response status |
| `traceId` | string | joins to spans |
| `route` / `operation` | string | `/api/v1/inference` |
| `uidHash` | string | hashed, never raw in third-party sinks |
| `orgId` | string | tenant |
| `projectId` | string? | |
| `domain` | string? | `local`/`cloud`/`hybrid` when relevant |
| `modelId` / `provider` | string? | when relevant |
| `appCheck.status` | string | `verified`/`missing`/`invalid` |
| `durationMs` | int | time to failure |
| `attempt` | int | retry attempt number |
| `dependency` | string? | `firestore`/`storage`/`ai-logic`/`payment-provider` |

Counter: `errors_total{code,route,dependency,retryable}`. Alerting is on rate-of-change per code, not
on absolute counts.

---

## 2. Authentication and access

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `AUTH_REQUIRED` | Sign-in required | No credential supplied or token absent | "Sign in to continue." | Redirect to sign-in preserving the intended route | No | `auth.method`, `route.requiresAuth` |
| `AUTH_EXPIRED` | Session expired | Token expired and refresh failed | "Your session expired. Sign in again to keep your place." | Re-auth with route restore; unsaved composer text preserved locally | No | `token.iat`, `refresh.attempted`, `refresh.error` |
| `AUTH_DENIED` | Not permitted | Authenticated but authorization predicate failed (role, membership, policy) | "You don't have access to this. Ask a workspace admin if you need it." | Show required permission/plan; offer request-access path | No | `authz.permission`, `authz.roleIds`, `policyVersion`, `tenantCheck` |
| `MFA_REQUIRED` | Second factor required | Session is AAL1 but the action/route requires AAL2 (or org enforces MFA) | "Confirm it's you with your second factor." | Prompt TOTP/WebAuthn; abort the action, do not queue it | No | `mfa.enrolled`, `mfa.policy`, `action.sensitivity` |
| `APP_CHECK_FAILED` | App verification failed | Missing/invalid App Check token; wrong app id; reCAPTCHA failure | "We couldn't verify this app session. Reload the page." | Reload; if persistent, check clock/network or use a supported browser | Yes (after reload) | `appCheck.provider`, `appCheck.reason`, `appCheck.ageMs` |

**App Check enforcement resolution (2026-11-26).** Enforcement is derived from **validated config**, not
a raw env read: `loadConfig().enforceAppCheck` (production defaults true; `AURELITH_ENFORCE_APP_CHECK=false`
in production is a `ConfigurationError` at boot) → if the config cannot be read, production fails closed
with log `app_check_enforcement_fail_closed`, and non-production environments are unaffected. Test:
`functions/test/unit/app-check-enforcement.test.ts` (5 cases).

---

## 3. Model and inference

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `MODEL_UNAVAILABLE` | Model unavailable | Model id not in catalog, deprecated past sunset, or disallowed by policy | "This model isn't available right now." | Offer the nearest capable available model; show why the requested one is unavailable | Yes | `modelId`, `model.status`, `policy.allowlist`, `fallback.candidates` |
| `LOCAL_MODEL_NOT_READY` | Local model not ready | Not installed, downloading, verifying, evicted, or WebGPU unavailable | "The on-device model isn't ready yet." | Install/warm action with real progress; offer cloud if policy allows | Yes (after ready) | `localModel.state`, `localModel.sizeBytes`, `device.memoryClass`, `webgpu.available` |
| `CLOUD_MODEL_UNAVAILABLE` | Cloud model unreachable | Provider 5xx, region outage, quota on provider side, safety block at provider | "The cloud model is unreachable. You can continue on this device." | Switch to local (if capable and permitted), or queue for later | Yes (bounded) | `provider`, `provider.status`, `provider.requestId`, `upstream.latencyMs`, `fallback.decided` |
| `INFERENCE_TIMEOUT` | Inference timed out | Server/provider budget exceeded | "This answer took too long and was stopped." | Retry with a smaller context or a faster model; partial output retained if any | Yes | `budget.ms`, `elapsedMs`, `tokens.streamed`, `stage` |
| `INFERENCE_RATE_LIMITED` | Too many requests | Per-user/org token bucket exhausted | "You're sending requests faster than the limit allows." | Wait for `Retry-After` (shown as a countdown); offer a queued retry | Yes | `limit`, `remaining`, `resetAt`, `bucket` |
| `INFERENCE_QUOTA_EXCEEDED` | Quota exhausted | Plan token/run quota consumed for the period | "This workspace has used its inference quota for this period." | Show reset date, upgrade path, and (if allowed) local-model fallback | No (until reset) | `metric`, `limit`, `used`, `resetAt`, `plan.key` |
| `INFERENCE_INVALID_OUTPUT` | Model output rejected | Output failed schema validation, contained disallowed content, or was truncated mid-structure when a structured result was required | "The model's response couldn't be used." | Retry once automatically with a repair prompt; then offer manual retry / different model | Yes (1 auto) | `validation.path`, `validation.rule`, `output.tokens`, `repair.attempted` |

---

## 4. Network and sync

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `NETWORK_UNAVAILABLE` | No connection | `navigator.onLine === false` or request failed at DNS/connect | "You're offline. Work is saved on this device." | Continue offline; queued work flushes on reconnect | Yes (auto on reconnect) | `navigator.onLine`, `rtt.lastMs`, `queue.depth` |
| `SYNC_FAILED` | Sync failed | Queued local write rejected or the server was unreachable during flush | "Some changes haven't synced." | Show the failed items with per-item retry and a "copy as text" escape hatch | Yes | `queue.entryId`, `sync.attempt`, `server.code` |
| `SYNC_CONFLICT` | Edit conflict | Server version changed while the client was offline; last-write-wins would lose data | "This changed while you were offline. Choose which version to keep." | Side-by-side diff; keep-local / keep-server / merge for text | No (needs choice) | `entity.type`, `entity.id`, `local.version`, `server.version`, `fields.differing` |

---

## 4.1 Platform rate limiting

`RATE_LIMITED` is the general token-bucket refusal (non-inference, non-provider). It is emitted by
`consumeRateLimit` in `functions/src/guards/rate-limit.ts` when either the per-user or the per-org
bucket is short. Added 2026-11-26.

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `RATE_LIMITED` | Rate limit reached | Per-user or per-org token bucket empty for the requested tier (`callable.read`, `callable.write`, `inference.begin`, `search`, `workflow.start`, `payment.intent`, `integration.connect`, `upload.sign`) | "Rate limit reached." | Wait and retry after the bucket refills; show a countdown rather than a blind retry | Yes | `limit.tier`, `bucket` (`user`\|`org`), `remaining`, `resetAt` |

Semantics that the code enforces:

- One Firestore transaction charges **both** buckets; if either is short nothing is consumed
  (all-or-nothing).
- `RATE_LIMITED` is thrown **before** the expensive work it protects: `startWorkflowRun` and
  `beginInferenceExecution` refuse before creating any document
  (`functions/test/integration/x-fixes.integration.test.ts`, "rate limiter precedes expensive work").
- Contention is retried once; a second contention failure is `INTERNAL_ERROR / rate_limiter_contention`
  — the limiter never fails open.
- Org buckets are 10× the user bucket (`ORG_MULTIPLIER`). `inference.begin` and `integration.connect`
  are hourly tiers (capacity = per-hour × multiplier); the rest are per-minute.

---

## 5. Documents and knowledge

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `DOCUMENT_INVALID` | File not accepted | MIME/magic-byte mismatch, encrypted PDF, unsupported format, macro payload | "This file type isn't supported." | Show accepted types and the detected type; suggest conversion | No | `declaredMime`, `detectedMime`, `stage` (`sniff`/`parse`), `fileName.ext` |
| `DOCUMENT_TOO_LARGE` | File too large | Exceeds per-file or per-request cap | "This file is larger than the 120 MB limit." | Compress/split; offer client-side downscale for images | No | `sizeBytes`, `limitBytes`, `kind` |
| `DOCUMENT_PROCESSING_FAILED` | Couldn't process the file | Extraction/OCR/embedding stage failed, corrupt page, timeout | "We couldn't process this document." | Retry from the failed stage (no re-upload); download the error report | Yes (stage-aware) | `stage`, `page`, `extractor`, `error.raw` (internal only), `attempt` |

---

## 6. Agents and workflows

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `AGENT_PERMISSION_DENIED` | Agent blocked from a tool | (agent policy ∩ org policy ∩ user permission) rejected the call | "The agent tried to use a tool it isn't allowed to use." | Show the tool and the missing permission; admin can amend the agent version | No | `tool.key`, `denied.by` (`agent`/`org`/`user`), `runId`, `stepIndex` |
| `AGENT_EXECUTION_FAILED` | Agent run failed | Tool error, model error, invalid step output, verifier rejection | "The agent run stopped." | Show the failing step, retain completed steps, offer resume-from-step | Yes (from step) | `runId`, `stepIndex`, `step.kind`, `cause.code` |
| `AGENT_TIMEOUT` | Agent run exceeded its limit | Step cap, wall-clock cap, or approval TTL elapsed | "The run hit its time limit." | Show partial results; raise the limit in a new version if appropriate | Yes | `reason` (`step_cap`/`wall_clock`/`approval_ttl`), `stepCount`, `elapsedMs`, `limits` |
| `WORKFLOW_INVALID` | Workflow can't be published | Cycle, unreachable node, untyped edge, missing credential, policy conflict, bad node config | "This workflow has a problem that must be fixed before it can run." | Per-node/edge error list with direct navigation to the offending element | No | `validation.errors[]`, `workflowId`, `version` |

---

## 7. Integrations

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `INTEGRATION_AUTH_FAILED` | Integration needs reconnecting | Revoked/expired OAuth token, rotated API key, wrong scopes | "Slack needs to be reconnected." | Reconnect flow preserving configuration; disable dependent nodes meanwhile | No | `integration.kind`, `integrationId`, `oauth.scopesGranted`, `provider.code` |
| `INTEGRATION_UNAVAILABLE` | Integration unreachable | Provider 5xx, DNS failure, TLS failure, timeout | "The integration is temporarily unreachable." | Retry with backoff; pause the run rather than fail it when mid-workflow | Yes (bounded) | `provider`, `http.status`, `upstream.latencyMs`, `circuit.state` |

---

## 8. Commerce

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `PAYMENT_PENDING` | Payment processing | Awaiting provider confirmation or on-chain confirmations | "Payment received — waiting for confirmation." | Live status with real confirmation count; no fabricated percentage | Yes (status poll) | `intentId`, `rail`, `confirmations`, `requiredConfirmations`, `txHash` |
| `PAYMENT_FAILED` | Payment failed | Provider decline, insufficient funds, network error at submit | "The payment didn't go through." | Show a decline reason safe for the user; alternate method; nothing was charged | Yes | `intentId`, `rail`, `provider.code`, `decline.category` |
| `PAYMENT_REJECTED` | Payment rejected | Risk rules, sanctions screening, amount/intent mismatch, expired intent | "This payment was rejected." | Explain the category; create a new intent if expired | No | `intentId`, `reason`, `risk.score` (internal) |
| `PAYMENT_VERIFICATION_FAILED` | Payment couldn't be verified | Signature invalid, timestamp outside window, unknown intent, malformed payload | "We couldn't verify this payment." | Do not retry automatically; contact support with trace id | No | `provider`, `signature.valid`, `timestamp.deltaMs`, `intent.match` |
| `PAYMENT_NETWORK_MISMATCH` | Wrong network or asset | Settlement on a different chain/asset/recipient than the intent | "This payment was sent on a different network than requested." | Show expected vs received (network, asset, recipient, amount); start a recovery request | No | `expected.network`, `received.network`, `expected.asset`, `received.asset`, `txHash` |

---

## 9. Billing, entitlement, storage

| Code | Title | Cause | User message | Recovery action | Retryable | Specific telemetry |
|---|---|---|---|---|---|---|
| `ENTITLEMENT_DENIED` | Feature not in your plan | Feature not granted by plan/override, or the value's limit was reached | "This feature isn't included in your plan." | Show the plan comparison and an upgrade path; state whether a limit or a gate | No | `featureKey`, `source`, `required`, `current`, `plan.key` |
| `SUBSCRIPTION_EXPIRED` | Subscription ended | Period ended without renewal; canceled at period end | "Your subscription has ended. Your data is intact." | Choose a plan; read-only access until reactivated | No | `subscriptionId`, `endedAt`, `graceDays` |
| `SUBSCRIPTION_SUSPENDED` | Subscription suspended | Payment failure past dunning, or admin action | "Billing is suspended for this workspace." | Update payment method / contact owner; admins see the exact reason | No | `subscriptionId`, `reason`, `dunning.step` |
| `STORAGE_UNAVAILABLE` | Storage unavailable | Storage 5xx, permission error on signed URL, quota | "Files are temporarily unavailable." | Retry; documents already processed remain readable | Yes (bounded) | `bucket`, `path.prefix`, `http.status`, `op` |
| `DATABASE_UNAVAILABLE` | Data service unavailable | Firestore 5xx/unavailable/quota, or index missing (`FAILED_PRECONDITION`) | "We can't reach your workspace data right now." | Serve cached view with a stale banner; retry with backoff; surface index errors distinctly | Yes (bounded) | `op`, `http.status`, `firestore.code`, `index.missing` |
| `INTERNAL_ERROR` | Unexpected error | Unclassified exception | "Something went wrong on our side." | Copy trace id, retry; if it recurs, support can trace it | No | `exception.type`, `stack.hash`, `route`, `release` |

---

## 10. Loading-state taxonomy

Loading is a state, not an error, and it has the same honesty obligations.

| State | Trigger | UI contract | Forbidden |
|---|---|---|---|
| `idle` | nothing in flight | no spinner | showing a skeleton "just in case" |
| `optimistic` | local echo before server ack | content at 60% opacity with a subtle pending mark; cancel available | blocking the whole view |
| `indeterminate` | work of unknown duration | `loading-emblem.svg` (or a determinate bar if a total is known) + a verb phrase ("Retrieving sources…") | a percentage |
| `determinate` | total known and measurable (`chunksDone/chunksTotal`, bytes uploaded, on-chain confirmations) | percentage **or** `n/m` + progress bar | any percentage derived from elapsed time |
| `stalled` | no progress event for > 10 s while bytes/items known | switch to "still working" with a manual retry | silently hanging |
| `degraded` | fallback engaged (local↔cloud) | visible domain badge change + one-line explanation | pretending nothing changed |
| `retrying` | automatic retry in progress | attempt counter (`retry 2 of 3`) + `Retry-After` countdown | infinite retry with no counter |
| `complete` | success | content, no spinner residue | lingering skeleton |

**Honesty rule (normative).** A progress percentage is rendered only when the denominator is real
and observation-based: bytes sent/received, items processed out of a known total, on-chain
confirmations out of a required threshold. Specifically prohibited:

- time-based fake progress bars;
- percentages for model inference (unknown token count until finished) — use `indeterminate`;
- percentages for LLM "thinking";
- percentages for webhook-driven payment confirmation (use confirmation counts);
- easing animations that creep toward 90% while awaiting a response.

If a total is unknown, say what is happening ("Searching 3 collections") instead of a number.

---

## 11. Mapping to HTTP and to UI affordances

| Code family | HTTP | UI affordance |
|---|---|---|
| `AUTH_REQUIRED`, `AUTH_EXPIRED` | 401 | inline auth prompt, route preserved |
| `INTEGRATION_AUTH_FAILED` | 401 | reconnect flow for the named integration |
| `AUTH_DENIED`, `MFA_REQUIRED`, `APP_CHECK_FAILED`, `AGENT_PERMISSION_DENIED`, `ENTITLEMENT_DENIED`, `SUBSCRIPTION_SUSPENDED` | 403 | inline panel with the required plan/permission and a path forward |
| `SUBSCRIPTION_EXPIRED`, `PAYMENT_FAILED`, `PAYMENT_REJECTED` | 402 | billing/payment panel; state whether data is intact |
| `PAYMENT_PENDING` | 202 | payment result screen with real confirmation counts |
| `PAYMENT_NETWORK_MISMATCH` | 409 | expected-vs-received facts |
| `PAYMENT_VERIFICATION_FAILED` | 422 | support flow with the trace id |
| `DOCUMENT_INVALID`, `WORKFLOW_INVALID` | 400 | field-level errors, never a toast alone |
| `DOCUMENT_TOO_LARGE` | 413 | show measured size and the cap |
| `SYNC_CONFLICT`, `LOCAL_MODEL_NOT_READY` | 409 | choice UI / warm-up state |
| `RATE_LIMITED`, `INFERENCE_RATE_LIMITED` | 429 | countdown + queue option |
| `INFERENCE_QUOTA_EXCEEDED` | 429 | reset date + upgrade path |
| `*_UNAVAILABLE`, `STORAGE_UNAVAILABLE`, `DATABASE_UNAVAILABLE`, `NETWORK_UNAVAILABLE` | 503 | retry affordance + offline banner when applicable |
| `INFERENCE_TIMEOUT`, `AGENT_TIMEOUT` | 504 | partial output + retry/limit options |
| `INFERENCE_INVALID_OUTPUT` | 502 | retry once automatically, then offer a different model |
| `INTERNAL_ERROR` | 500 | error panel with copyable trace id |

A code with no mapped affordance is a taxonomy defect, caught in review.

---

## 12. Wire inventory (generated from `ERROR_SPECS`)

Regenerate from `functions/src/lib/errors.ts`; do not hand-edit. 36 codes, matching `ERROR_CODES`
exactly (0 missing, 0 extra). `message` is the wire default; the UI copy in §2–§9 may be richer.

| Code | HTTP | gRPC | Recovery | Retryable | Default message |
|---|---|---|---|---|---|
| `AUTH_REQUIRED` | 401 | unauthenticated | `sign_in` | no | Authentication is required for this operation. |
| `AUTH_EXPIRED` | 401 | unauthenticated | `refresh_token` | no | Your session has expired. Sign in again to continue. |
| `AUTH_DENIED` | 403 | permission-denied | `contact_support` | no | You do not have access to this resource. |
| `MFA_REQUIRED` | 403 | failed-precondition | `enable_mfa` | no | Multi-factor authentication is required for this operation. |
| `APP_CHECK_FAILED` | 403 | permission-denied | `reload_app_check` | yes | App integrity verification failed. |
| `MODEL_UNAVAILABLE` | 503 | unavailable | `retry_later` | yes | The requested model is not available right now. |
| `LOCAL_MODEL_NOT_READY` | 409 | failed-precondition | `wait_for_local_model` | yes | The local model is still loading. |
| `CLOUD_MODEL_UNAVAILABLE` | 503 | unavailable | `use_cloud_model` | yes | The cloud model provider is unavailable. |
| `INFERENCE_TIMEOUT` | 504 | deadline-exceeded | `retry` | yes | Inference did not complete in time. |
| `INFERENCE_RATE_LIMITED` | 429 | resource-exhausted | `retry_later` | yes | Inference rate limit reached. |
| `RATE_LIMITED` | 429 | resource-exhausted | `retry_later` | yes | Rate limit reached. |
| `INFERENCE_QUOTA_EXCEEDED` | 429 | resource-exhausted | `upgrade_plan` | no | Inference quota exhausted for the current period. |
| `INFERENCE_INVALID_OUTPUT` | 502 | data-loss | `retry` | yes | The model returned output that failed validation. |
| `NETWORK_UNAVAILABLE` | 503 | unavailable | `retry_later` | yes | A required network service is unreachable. |
| `SYNC_FAILED` | 500 | internal | `retry` | yes | Synchronization failed. |
| `SYNC_CONFLICT` | 409 | aborted | `retry` | no | The record changed while it was being synchronized. |
| `DOCUMENT_INVALID` | 400 | invalid-argument | `fix_document` | no | The document payload is invalid. |
| `DOCUMENT_TOO_LARGE` | 413 | invalid-argument | `reduce_request` | no | The document exceeds the allowed size. |
| `DOCUMENT_PROCESSING_FAILED` | 500 | internal | `retry` | yes | Document processing failed. |
| `AGENT_PERMISSION_DENIED` | 403 | permission-denied | `contact_support` | no | The agent is not permitted to perform this action. |
| `AGENT_EXECUTION_FAILED` | 500 | internal | `retry` | yes | Agent execution failed. |
| `AGENT_TIMEOUT` | 504 | deadline-exceeded | `retry` | yes | The agent exceeded its execution deadline. |
| `WORKFLOW_INVALID` | 400 | invalid-argument | `fix_document` | no | The workflow definition is invalid. |
| `INTEGRATION_AUTH_FAILED` | 401 | unauthenticated | `contact_support` | no | The integration credentials were rejected. |
| `INTEGRATION_UNAVAILABLE` | 503 | unavailable | `retry_later` | yes | The integration is unavailable. |
| `PAYMENT_PENDING` | 202 | failed-precondition | `verify_payment` | yes | The payment has not been confirmed yet. |
| `PAYMENT_FAILED` | 402 | failed-precondition | `retry` | yes | The payment failed. |
| `PAYMENT_REJECTED` | 402 | failed-precondition | `contact_support` | no | The payment was rejected. |
| `PAYMENT_VERIFICATION_FAILED` | 422 | failed-precondition | `verify_payment` | no | The payment could not be verified against the chain. |
| `PAYMENT_NETWORK_MISMATCH` | 409 | failed-precondition | `verify_payment` | no | The payment was made on a different network than requested. |
| `ENTITLEMENT_DENIED` | 403 | permission-denied | `upgrade_plan` | no | This feature requires an entitlement you do not hold. |
| `SUBSCRIPTION_EXPIRED` | 402 | failed-precondition | `upgrade_plan` | no | Your subscription has expired. |
| `SUBSCRIPTION_SUSPENDED` | 403 | failed-precondition | `contact_support` | no | Your subscription is suspended. |
| `STORAGE_UNAVAILABLE` | 503 | unavailable | `retry_later` | yes | Storage is temporarily unavailable. |
| `DATABASE_UNAVAILABLE` | 503 | unavailable | `retry_later` | yes | The database is temporarily unavailable. |
| `INTERNAL_ERROR` | 500 | internal | `contact_support` | no | An unexpected server error occurred. |

---

## 13. Names that are not codes

Both names below appeared in earlier revisions of this document. Neither is in `ERROR_CODES`, so a
server can never emit either one; they must not be handled as wire codes.

| Name | Status | Where the behaviour actually lives |
|---|---|---|
| `NETWORK_INTERRUPTED` | **removed** — client-only UI concept, no server code | the web client may distinguish a dropped stream from an offline browser; it must still surface `NETWORK_UNAVAILABLE` (the only network code on the wire) |
| `INTEGRATION_RATE_LIMITED` | **removed** — provider 429s do not get their own code | `mapProviderStatus` maps an integration 429/5xx to `INTEGRATION_UNAVAILABLE` (X6); retry/backoff is the integration layer's job, not a separate error |
