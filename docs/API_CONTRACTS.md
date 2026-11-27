# AURELITH — API Contracts

Status: the REST `/api/v1` material below is a target façade and is **not deployed**. The shipped API
is the Firebase callable/trigger surface exported from `functions/src/index.ts`; the public API page
and `functions/src/index.ts` are authoritative for callable names.

---

## 1. Conventions (apply to every contract)

| Concern | Rule |
|---|---|
| **Transport** | HTTPS only. JSON request/response (`application/json`), streaming via `text/event-stream`. |
| **Authn** | `Authorization: Bearer <Firebase ID token>`. Tokens are verified server-side on every request; no session cookies for API routes. |
| **App integrity** | `X-Firebase-AppCheck` required on all browser-originated routes; missing/invalid ⇒ `APP_CHECK_FAILED`. |
| **Authz** | Resolved from `RequestContext` (§1.1). Never from body/query. |
| **Tenant** | `orgId` in path or body is a *claim*; the server intersects it with verified memberships. |
| **Idempotency** | `Idempotency-Key: <ulid>` required on all non-GET, non-streaming mutations that create money or side effects (listed per contract). Replays within 24 h return the original result with `Idempotent-Replay: true`. |
| **Trace** | `X-Trace-Id` echoed (server-generated if absent). Every error body includes it. |
| **Errors** | Uniform envelope (§2). HTTP status is a coarse class; the `code` is the contract. |
| **Pagination** | Cursor-based: `?limit=1..100&cursor=<opaque>`. Response `{ items, nextCursor, truncated }`. Never offset. |
| **Timestamps** | RFC 3339 UTC with milliseconds (`2026-11-26T10:41:07.123Z`). |
| **Money** | `{ amountMinor: int, currency: "USD" }`. Never floats, never strings for amounts. |
| **Timeouts** | Server-enforced per contract; the client must not rely on a longer socket timeout. |
| **Retries** | Only where the contract says `retry: safe`. Non-idempotent calls must not be retried by the client without a new idempotency key. |
| **Deprecation** | `Sunset` + `Deprecation` headers, 90-day minimum notice, documented in §9. |

### 1.1 RequestContext

```json
{
  "uid": "u_01J...",
  "orgId": "o_01J...",
  "roles": ["org.member", "project.editor"],
  "permissions": ["agents.run", "knowledge.read"],
  "policyVersion": 14,
  "appCheck": { "verified": true, "appId": "..." },
  "traceId": "tr_01J..."
}
```

### 1.2 Common response headers

`X-Trace-Id`, `X-Request-Id`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`,
`Retry-After` (on 429/503), `Idempotent-Replay` (on replay).

---

## 2. Error model

```json
{
  "error": {
    "code": "INFERENCE_QUOTA_EXCEEDED",
    "message": "Monthly inference quota exhausted for this workspace.",
    "retryable": false,
    "details": { "metric": "inference.tokens", "limit": 2000000, "used": 2000000, "resetAt": "2026-12-01T00:00:00.000Z" },
    "traceId": "tr_01J...",
    "docUrl": "https://…/docs/ERROR_TAXONOMY.md#INFERENCE_QUOTA_EXCEEDED"
  }
}
```

Status mapping: `AUTH_REQUIRED|AUTH_EXPIRED` → 401; `AUTH_DENIED|MFA_REQUIRED|ENTITLEMENT_DENIED|
AGENT_PERMISSION_DENIED` → 403; `*_NOT_FOUND` → 404; validation codes (`WORKFLOW_INVALID`,
`DOCUMENT_INVALID`, `INFERENCE_INVALID_OUTPUT`) → 422; `*_RATE_LIMITED`, `INFERENCE_QUOTA_EXCEEDED`
→ 429; `PAYMENT_*` → 402/409 per code; provider/dependency failures → 503; `INTERNAL_ERROR` → 500.

`message` is safe for end users (no stack traces, no provider internals, no PII). Machine detail
goes in `details`. Full catalog: `ERROR_TAXONOMY.md`.

---

## 3. Contract template

Every contract in this document fills this template. Sections are omitted only when genuinely
inapplicable, and the omission is stated.

```
name        Unique operation name (Verb + Resource)
owner       Bounded context that owns the data written
version     v1
method/path
input       JSON Schema (strict: additionalProperties false)
output      JSON Schema
authn       mechanism(s)
authz       permission + tenant rule
errors      enumerated codes
idempotency required key + replay semantics
timeout     server budget
retry       safe | unsafe + backoff guidance
limits      rate limit, payload cap
observability spans, metrics, log fields
```

---

## 4. Inference

### 4.1 `POST /api/v1/inference` — create inference (non-streaming)

| | |
|---|---|
| owner | Inference |
| authn | Bearer ID token + App Check |
| authz | `inference.create`; caller must be active member; policy ∩ capability gate |
| idempotency | `Idempotency-Key` **required** (protects duplicate billing on retry) |
| timeout | 120 s server; provider call capped at 90 s |
| retry | safe with the same key |
| limits | 60 req/min/user, 600 req/min/org; body ≤ 256 KB |

Input

```json
{
  "orgId": "o_01J...",
  "projectId": "p_01J...",
  "conversationId": "c_01J...",
  "domain": "auto" | "local" | "cloud" | "hybrid",
  "modelProfileId": "mp_01J...",
  "messages": [{ "role": "user", "content": { "text": "…", "documentIds": ["d_01J..."] } }],
  "knowledge": { "collectionIds": ["k_01J..."], "topK": 8, "maxContextTokens": 3000 },
  "budget": { "maxCostMinor": 40, "maxLatencyMs": 30000 },
  "clientRequestId": "01J..."
}
```

`additionalProperties: false`. `messages` length 1..200; `content.text` ≤ 100 000 chars;
`documentIds` ≤ 10 and each must be `ready` and readable by the caller.

Output `201`

```json
{
  "executionId": "x_01J...",
  "resolvedDomain": "cloud",
  "fallbackReason": null,
  "model": { "id": "gemini-2.x-flash", "provider": "google" },
  "output": { "text": "…", "finishReason": "stop" },
  "citations": [{ "chunkId": "ch_01J...", "documentId": "d_01J...", "page": 4, "spanStart": 812, "spanEnd": 977, "score": 0.82 }],
  "groundingState": "grounded",
  "usage": { "inputTokens": 1840, "outputTokens": 322, "estimated": false },
  "cost": { "amountMinor": 7, "currency": "USD", "basis": "catalog-2026-11" }
}
```

Errors: `AUTH_REQUIRED`, `AUTH_EXPIRED`, `AUTH_DENIED` (policy), `APP_CHECK_FAILED`,
`ENTITLEMENT_DENIED`, `INFERENCE_QUOTA_EXCEEDED`, `MODEL_UNAVAILABLE`, `LOCAL_MODEL_NOT_READY`,
`CLOUD_MODEL_UNAVAILABLE`, `INFERENCE_TIMEOUT`, `INFERENCE_RATE_LIMITED`,
`INFERENCE_INVALID_OUTPUT`, `DOCUMENT_INVALID`, `NETWORK_UNAVAILABLE` (client-side only),
`INTERNAL_ERROR`.

Observability: span `inference.create` with attributes `domain.requested`, `domain.resolved`,
`model.id`, `fallback.reason`, `tokens.input`, `tokens.output`, `cost.minor`, `grounding.state`.
Metrics: `inference_requests_total{domain,status}`, `inference_latency_ms{domain}`, histogram buckets
50/100/250/500/1000/2500/5000/10000/30000/90000.

Behavioural notes: exactly one `inference_executions` doc is written per accepted request, before
the provider call; quota is checked **before** dispatch; a partially streamed generation is never
reported as `stop`.

### 4.2 `POST /api/v1/inference/stream` — SSE

Same input (plus `"stream": true` implied). Response `text/event-stream`:

```
event: start
data: {"executionId":"x_01J...","resolvedDomain":"cloud","model":{"id":"…"}}

event: delta
data: {"text":"partial"}

event: citation
data: {"chunkId":"ch_01J...","documentId":"d_01J...","page":4}

event: heartbeat
data: {"t":1764162067123}

event: end
data: {"usage":{"inputTokens":1840,"outputTokens":322},"cost":{"amountMinor":7,"currency":"USD"},"finishReason":"stop"}
```

Rules: `heartbeat` every 15 s so intermediaries do not idle-close; a terminal `end` or `error` event
is mandatory; client `AbortController` cancel persists `status="cancelled"` with the partial text;
resumption is not supported by this version (`planned`: `Last-Event-ID` resume for cloud streams).

Errors in stream are delivered as `event: error` with the §2 envelope body, then the connection
closes. HTTP status is 200 once the stream starts even if it later errors — this is why the client
must handle `event: error`.

### 4.3 `POST /api/v1/inference/route` — explain a routing decision (read-only)

Input `{ orgId, projectId, taskClass, requestedDomain, capabilityProfile }`; output the resolved
domain, the ordered candidate list, and the reason per candidate. No execution record is written.
Used by the UI to render disabled domain options with reasons.

---

## 5. Knowledge

### 5.1 `POST /api/v1/knowledge/ingest`

| | |
|---|---|
| owner | Knowledge |
| authz | `knowledge.write` on the collection; `scope=org` requires `org.admin` |
| idempotency | required; key derived from `documentId + indexId + embedderVersion` (re-ingesting the same input is a no-op returning the existing job) |
| timeout | 202 accepted in < 800 ms; work is async |
| retry | safe |

```json
{
  "orgId": "o_01J...",
  "collectionId": "k_01J...",
  "documentIds": ["d_01J..."],
  "index": { "kind": "hybrid", "embedder": { "provider": "google", "model": "text-embedding-00x", "dims": 768 } },
  "chunking": { "strategy": "structure-aware", "maxTokens": 480, "overlapTokens": 64 }
}
```

Output `202 { "jobId": "ing_01J...", "stage": "queued", "expectedStages": ["extract","chunk","embed","index"] }`

Progress is queried at `GET /api/v1/knowledge/ingest/{jobId}` →
`{ stage, percent: null | 0..100, chunksDone, chunksTotal, error? }`. **`percent` is `null` unless
`chunksTotal` is known**; never synthesized.

Errors: `DOCUMENT_INVALID`, `DOCUMENT_TOO_LARGE`, `DOCUMENT_PROCESSING_FAILED`, `AUTH_DENIED`,
`STORAGE_UNAVAILABLE`, `DATABASE_UNAVAILABLE`, `INTERNAL_ERROR`.

### 5.2 `POST /api/v1/knowledge/retrieve`

**Shipped as the `retrieveKnowledge` callable** (`functions/src/knowledge/retrieve.ts`); no
`/api/v1` HTTP route exists. The input and output below are the callable's exact shapes.

Input (`.strict()`):

```json
{ "orgId": "o_01J...", "collectionId": "k_01J...", "documentIds": ["d_01J..."],
  "query": "renewal terms", "k": 8, "mode": "auto" }
```

`collectionId` is optional; `documentIds` is 1–10; `query` is 2–1 000 chars; `k` defaults to 8
(1–50); `mode` is `auto` | `lexical` | `semantic` (default `auto`). Both scoping ids are validated
against the caller's org before the query runs (`collection_not_in_org`, `document_not_in_org`).

Output `200` (the callable result):

```json
{
  "mode": "lexical",
  "degraded": true,
  "reason": "embeddings_unavailable",
  "candidateCount": 120,
  "embeddedCount": 0,
  "retrievedAtMs": 1795700000000,
  "egress": "local-only",
  "egressUnresolved": true,
  "egressReason": "collection_egress_unresolved",
  "unresolvedCollectionIds": ["k_01J..."],
  "results": [
    { "chunkId": "ch_01J...", "documentId": "d_01J...", "collectionId": "k_01J...",
      "egress": "local-only", "text": "…", "score": 0.82, "page": 4,
      "charStart": 1200, "charEnd": 1640, "headingPath": ["Terms"] }
  ],
  "citations": [
    { "documentId": "d_01J...", "chunkId": "ch_01J...", "page": 4, "charStart": 1200, "charEnd": 1640 }
  ]
}
```

Rules:

1. **Per-result tags.** `collectionId` is present only when the chunk carries one; `egress` is present
   only when that collection's policy was resolved (`egressPolicy` on the collection document, same
   org). An absent tag is **not** permission.
2. **Aggregate.** `egress` is `local-only` when **any** contributing result is local-only, or when the
   result set is empty. Otherwise `allow-cloud`.
3. **Unresolved ⇒ whole response local-only.** If **any** result has no resolved egress,
   `egress: "local-only"`, `egressUnresolved: true`, `egressReason: "collection_egress_unresolved"`,
   and `unresolvedCollectionIds` lists the contributing collection ids (sorted, capped at **20**).
4. **Mode honesty.** `auto` degrades to lexical with `degraded: true` and `reason`
   (`embeddings_unavailable` / `partial_embeddings`); an explicit `semantic` request without the
   `knowledge.semantic_search` entitlement or usable embeddings refuses (`MODEL_UNAVAILABLE`) instead
   of silently downgrading.
5. **Candidate bound.** More than `20 000` candidate chunks refuses with `DOCUMENT_INVALID /
   candidate_limit_exceeded` and narrowing guidance.

### 5.2.1 Client cross-check (defence in depth)

The tags are authoritative from the server, but the web client does **not** trust them blindly:
`apps/web/src/lib/inference/egress.ts` resolves every contributing document → collection and every
collection → `egressPolicy` from Firestore before a prompt exists. It:

- refuses when a document has no `collectionId`, a collection has no/unreadable `egressPolicy`, or a
  read fails (`AUTH_DENIED / collection_egress_unresolved`, stages `collection_id`, `egress_policy`,
  `read`);
- refuses when a wire `collectionId` disagrees with the document's stored value
  (`collection_mismatch`);
- **never upgrades** a server tag: `local-only` from either the server tag or the collection document
  wins;
- passes only `EnforcedRetrievalResult[]` to `buildGroundedPrompt` (type-level guard).

This read path stays in place even though tags now exist: the contract is enforced at the inference
boundary, not by trusting a tag. See `docs/SECURITY.md` T18.

Errors: `AUTH_DENIED` (`collection_not_in_org`, `document_not_in_org`, `missing_knowledge_semantic_search`),
`MODEL_UNAVAILABLE` (explicit semantic unavailable), `DOCUMENT_INVALID` (`candidate_limit_exceeded`),
`DATABASE_UNAVAILABLE`, `INTERNAL_ERROR`.

---

## 6. Agents

### 6.1 `POST /api/v1/agents/{agentId}/runs`

| | |
|---|---|
| owner | Orchestration |
| authz | `agents.run`; agent must be `published`; caller must be able to read every input artifact |
| idempotency | required (`Idempotency-Key`); replays return the same `runId` |
| timeout | 202 within 1 s; run is async, max wall clock from the agent version |
| retry | safe with the same key |

```json
{ "orgId": "o_01J...", "projectId": "p_01J...", "agentVersionId": "av_01J...",
  "input": { }, "idempotencyKey": "01J...", "approvalMode": "as-configured" | "require-all" }
```

`agentVersionId` is required (runs pin a version). Omitting it resolves to `publishedVersionId`,
and the resolved id is echoed.

Output `202 { "runId": "r_01J...", "agentVersionId": "av_01J...", "status": "queued" }`

Progress: `GET /api/v1/agents/runs/{runId}` returns status, `stepCount`, `toolCallCount`,
`verifierVerdict`, `cost`, `errorCode`, and `steps` (capped at 50, then paginated). Steps are
append-only; `steps[i].index` is the ordering key.

Cancel: `POST /api/v1/agents/runs/{runId}/cancel` → `202`; idempotent; cooperative at step
boundaries; second call returns `200` with current status.

Errors: `AGENT_PERMISSION_DENIED`, `AGENT_EXECUTION_FAILED`, `AGENT_TIMEOUT`, `MODEL_UNAVAILABLE`,
`ENTITLEMENT_DENIED`, `INFERENCE_QUOTA_EXCEEDED`, `INTERNAL_ERROR`.

### 6.2 `POST /api/v1/agents/runs/{runId}/approvals/{approvalId}` — decide

```json
{ "decision": "approve" | "reject", "note": "optional ≤ 500 chars" }
```

Rules: caller must hold `agents.approve` **and** be an eligible approver for the run's project;
approvals are single-use and expire (`APPROVAL_EXPIRED` → 409); deciding twice returns
`409` with the first decision. Side effect: the run resumes (approve) or terminates (reject) and an
audit event `agent.approval.decided` is written.

---

## 7. Workflows

### 7.1 `POST /api/v1/workflows/{workflowId}/runs`

| | |
|---|---|
| owner | Workflows |
| authz | `workflows.run`; workflow `published`; policy validation re-run at execute time |
| idempotency | required for `trigger.type="webhook"` and any `effectful` node; key is also the run dedupe key |
| timeout | 202 within 1 s |
| retry | safe only with the same key; a new key creates a new run |

```json
{ "orgId": "o_01J...", "workflowVersionId": "wv_01J...", "input": { },
  "idempotencyKey": "01J...", "dryRun": false }
```

Output `202 { "runId": "wr_01J...", "workflowVersionId": "wv_01J...", "status": "queued" }`

`dryRun: true` executes with mocked effectful nodes; the response is `200` with
`{ "plannedNodes": [...], "mockedEffects": [...] }` and no `runId` unless `?persist=true`.

Dedupe rule: `(workflowId, idempotencyKey)` unique for 30 days. A duplicate returns the original
`runId` with `200` and `Idempotent-Replay: true`.

Errors: `WORKFLOW_INVALID`, `INTEGRATION_AUTH_FAILED`, `INTEGRATION_RATE_LIMITED`,
`INTEGRATION_UNAVAILABLE`, `AGENT_TIMEOUT`, `ENTITLEMENT_DENIED`, `INTERNAL_ERROR`.

### 7.2 `POST /api/v1/workflows/{workflowId}/versions` — publish

Validates the graph (acyclic, typed edges, resolvable credentials, policy-consistent node config)
and returns `422 WORKFLOW_INVALID` with `details.errors: [{path, message}]` per node/edge. Publishing
is version-monotonic; a publish never mutates an existing version.

---

## 8. Commerce

### 8.1 `POST /api/v1/billing/subscription/change`

| | |
|---|---|
| owner | Billing |
| authz | `billing.manage` (org owner or billing.manager) |
| idempotency | required |
| timeout | 20 s |
| retry | safe with the same key |

```json
{ "orgId": "o_01J...", "targetPlanKey": "team.pro", "quantity": 12,
  "timing": "immediate" | "period-end" }
```

Output `200`

```json
{ "subscriptionId": "sub_01J...", "status": "active", "planKey": "team.pro",
  "quantity": 12, "effectiveAt": "2026-11-26T11:00:00.000Z",
  "proration": { "amountMinor": 4200, "currency": "USD", "mode": "immediate" },
  "requiresPayment": true, "paymentIntentId": "pi_01J..." }
```

Rules: downgrades below current seat count are rejected (`details.reason="seat_conflict"`) unless
`quantity` matches active memberships; `timing="period-end"` writes `pendingChange` and returns
`effectiveAt = currentPeriodEnd`. Entitlement recomputation is triggered by the state transition, not
by the response.

Errors: `AUTH_DENIED`, `ENTITLEMENT_DENIED`, `SUBSCRIPTION_SUSPENDED`, `PAYMENT_FAILED`,
`PAYMENT_PENDING`, `INTERNAL_ERROR`.

### 8.2 `POST /api/v1/payments/intents`

```json
{ "orgId": "o_01J...", "rail": "fiat" | "evm" | "solana", "amountMinor": 9900, "currency": "USD",
  "purpose": "subscription", "reference": { "planKey": "team.pro", "period": "2026-12" },
  "network": "eip155:8453" | "solana:mainnet" | null }
```

Output `201`

```json
{ "intentId": "pi_01J...", "rail": "evm", "status": "created",
  "amount": { "amountMinor": 9900, "currency": "USD" },
  "quote": { "asset": "USDC", "amountAtomic": "9900000", "decimals": 6 },
  "recipient": "0x…", "network": "eip155:8453", "expiresAt": "2026-11-26T11:15:00.000Z",
  "clientSecret": null }
```

Rules: `quote` is frozen into the intent — settlement must match `amountAtomic`, `asset`, `network`,
and `recipient` exactly. Intents expire (15 min default) and `expired` is terminal. The client never
supplies the recipient or amount at settlement time.

**Native assets.** `asset` may be a chain's native symbol (`ETH`, `SOL`) or the literal `NATIVE`; the
implementation then stores `tokenAddress: null` and the chain's own decimals (18 for EVM native, **9** for
SOL) and derives the canonical label server-side — a client cannot choose decimals or the label. On Solana,
settlement additionally requires a `SystemProgram.transfer` to the recipient in the transaction, not merely
a lamport increase (`docs/COMMERCE.md` §6.1).

**DIFFERS (implementation vs this contract).** The shipped `createPaymentIntent` takes a discriminated
`{ network: "fiat"|"evm"|"solana" }` input with flat `chainId`/`asset`/`genesisHash` fields and returns the
intent document itself (uppercase `PENDING|SETTLED|FAILED|EXPIRED`, no `quote` object, no `clientSecret`).
`docs/DATABASE.md` §3.17 records the same correction. This endpoint contract is the target shape, not the
shipped one — the settlement rules above hold either way.

Errors: `AUTH_DENIED`, `PAYMENT_NETWORK_MISMATCH`, `PAYMENT_FAILED`, `INTERNAL_ERROR`.

### 8.3 `POST /api/v1/payments/webhooks/{provider}` — inbound webhook

Not bearer-authenticated. Verification contract, in order, all mandatory:

1. Read the **raw body** (never the parsed JSON) for signature computation.
2. Verify the provider signature header (HMAC-SHA256 for Stripe-style; EIP-191/712 signature
   recovery for on-chain notifications; `X-Signature-256` for internal relays) with the
   provider's current **and** previous secret (rotation window 24 h).
3. Reject if `|now − timestamp| > 300 s` (replay window) ⇒ `PAYMENT_VERIFICATION_FAILED` (401).
4. Deduplicate on `providerEventId`; a duplicate returns `200` with `{ "deduped": true }` and causes
   no state change.
5. Match to an intent by provider ref **and** recompute amount/currency/network/recipient; mismatch ⇒
   `PAYMENT_NETWORK_MISMATCH` / `PAYMENT_REJECTED`, alert raised, no entitlement granted.
6. Only then transition the intent and write `payment.verified` audit + `PaymentSettled.v1`.

Response contract: `200` for accepted or deduped; `4xx` only for verification failures (so the
provider does not retry a forged event); `5xx` for transient internal failures (so it does retry).
Timeout 8 s; the handler enqueues heavy work and returns fast. Retry: provider-driven, exponential;
idempotency is by `providerEventId`, not by request.

Error codes: `PAYMENT_VERIFICATION_FAILED`, `PAYMENT_REPLAY` (mapped to
`PAYMENT_VERIFICATION_FAILED` + `details.reason="replay"`), `PAYMENT_NETWORK_MISMATCH`,
`PAYMENT_REJECTED`, `INTERNAL_ERROR`.

### 8.4 `POST /api/v1/entitlements/check`

```json
{ "orgId": "o_01J...", "featureKeys": ["agents.execute", "intelligence.cloud"] }
```

`featureKeys` must be one of the **16 canonical entitlement keys** (`docs/DATABASE.md` §3.18.1). There
is no `inference.tokens.monthly` key — the token allowance rides on `intelligence.cloud` as
`quota: { key, units }` (ADR-013). An unknown or retired key is rejected, not silently reported as
`allowed:false`, because a typo must not look like a missing entitlement.

Output `200`

```json
{ "evaluatedAt": "2026-11-26T10:41:07.123Z", "policyVersion": 14, "source": "subscription",
  "entitlements": [
    { "featureKey": "agents.execute", "allowed": true, "value": { "enabled": true }, "source": "plan" },
    { "featureKey": "intelligence.cloud", "allowed": true, "source": "plan",
      "quota": { "key": "intelligence.cloud", "units": 2000000 },
      "usage": { "committed": 1430221, "reserved": 12000, "available": 557779, "period": "2026-11" } }
  ] }
```

Rules: server-authoritative; caching ≤ 60 s keyed by `(orgId, policyVersion, subscriptionVersion)`.
`usage.available = quota.units − committed − reserved`, read from the tenant `usageCounters` map
(`docs/DATABASE.md` §3.15.3). This endpoint is a **read**; it does not reserve anything, and the numbers
are a snapshot — the next `beginInferenceExecution` re-reads the counter in its own transaction. A
client must never treat a cached entitlement as authority for a write.

Errors: `ENTITLEMENT_DENIED` is **not** returned here — the endpoint reports `allowed:false` in a
200. Gated *operations* return `ENTITLEMENT_DENIED`.

### 8.5 `POST /api/v1/usage/events` — internal metering (service-to-service)

Deliberately not exposed to browsers. Authenticated by Cloud Tasks/OIDC service identity, not user
tokens.

```json
{ "orgId": "o_01J...", "metric": "inference.tokens", "quantity": 2162, "unit": "token",
  "sourceRef": { "type": "inference_execution", "id": "x_01J..." }, "occurredAt": "…",
  "billingPeriod": "2026-11", "dedupeKey": "x_01J..." }
```

Rules: append-only; `dedupeKey` unique per metric+period (exactly-once accounting despite
at-least-once delivery); counters are updated by a separate projection, and `usageCounters.drift` is
reported when the projection disagrees with the event sum.

---

## 9. Execution and orchestration contracts

All six are **callables** (not REST routes): `POST https://<region>-<project>.cloudfunctions.net/<name>`
with a Firebase callable envelope. Every one requires a verified ID token **and** an App Check token
(`enforceAppCheck`, `docs/SECURITY.md` §2). They are listed here with their implemented shapes; the
implementation is the authority for field names.

### 9.1 `beginInferenceExecution`

**implemented in `functions/src/modules/inference.ts` (`beginInferenceExecution`, line ~340).**

| | |
|---|---|
| authz | `orgId` present → caller must hold `member`/`admin`/`owner` in that org; absent → personal scope (the caller's own uid) |
| idempotency | client-chosen `executionId`; a retry while the execution is `RUNNING` returns `alreadyStarted: true` **without a second reservation** |
| timeout | 30 s; App Check token consumed |
| retry | safe with the same `executionId` |

Input

```json
{ "executionId": "x_01J...",            // optional; omit to allocate
  "mode": "local" | "cloud" | "hybrid",
  "modelId": "gemini-2.x-flash",
  "orgId": "o_01J...",                  // optional → personal scope when absent
  "projectId": "p_01J...", "conversationId": "c_01J...",
  "estimatedTokens": 8000 }             // optional; used ONLY for the reservation
```

Output `200`

```json
{ "executionId": "x_01J...", "allowed": true, "alreadyStarted": false,
  "remaining": 557779,                  // INFORMATIONAL: post-reservation snapshot
  "reservedTokens": 8000, "mode": "cloud", "provider": "firebase-ai-logic",
  "startedAtMs": 1764162067123, "metric": "inference.tokens" }
```

`remaining` is explicitly **not** a spendable budget: it is computed after the hold was taken, and the
next begin re-reads the counter inside its own transaction. `remaining: null` means unmetered.

Errors: `AUTH_DENIED` (`execution_id_taken`, `not_execution_owner`), `APP_CHECK_FAILED`,
`ENTITLEMENT_DENIED` (`missing_cloud_entitlement`, `missing_mode_entitlement` — the mode's capability
key is absent or expired), `INFERENCE_QUOTA_EXCEEDED` (`period_quota_exhausted`,
`insufficient_token_budget`), `DOCUMENT_INVALID` (`usage_scope_missing`), `SYNC_CONFLICT`
(`execution_already_finished`), `INTERNAL_ERROR` (`execution_malformed`).

### 9.2 `completeInferenceExecution`

**implemented in `functions/src/modules/inference.ts` (`completeInferenceExecution`, line ~535).**

| | |
|---|---|
| authz | the execution's own `uid`, a platform admin, or an `owner`/`admin` of its `orgId` — **mere membership is not enough** (`canAccessExecution`) |
| idempotency | one-shot: `RUNNING` → terminal. Repeating the same terminal status returns `alreadyCompleted: true` with no state change and no second usage event. A *different* terminal status is `SYNC_CONFLICT` (`classifyCompletion`) |
| timeout | 30 s; App Check token consumed |

Input

```json
{ "executionId": "x_01J...",
  "status": "succeeded" | "failed" | "cancelled",
  "tokenUsage": { "input": 1840, "output": 322 },   // optional
  "latencyMs": 2431,
  "errorCode": "INFERENCE_TIMEOUT" }                // optional
```

Output `200`

```json
{ "executionId": "x_01J...", "status": "succeeded", "alreadyCompleted": false,
  "billedTokens": 2162, "releasedReservedTokens": 8000, "overReserved": false }
```

Commit-vs-release rules (normative, `reservationOutcome()`):

1. **Only `succeeded` with `actualTokens > 0` commits.** `billedTokens = tokenUsage.input + output`.
2. **`failed` and `cancelled` release the hold and bill nothing** (`billedTokens = 0`).
3. **A release never exceeds the hold**: `release = min(reservedTokens, heldInPeriod)`. A double release
   is therefore harmless.
4. **`overReserved: true` when actual > released.** The excess is still committed — the meter never
   loses usage, and the flag is an alerting signal that the estimate was too low.
5. **Exactly one `usage_events` row per execution**, keyed by `dedupeKey = executionId`; the event id is
   written back as `usageEventId`.

Errors: `AUTH_DENIED`, `APP_CHECK_FAILED`, `DOCUMENT_INVALID` (execution missing/malformed),
`SYNC_CONFLICT` (`conflict` — a different terminal status already exists), `INTERNAL_ERROR`.

### 9.3 `reconcileStaleReservations` (scheduled)

**implemented in `functions/src/modules/inference-reconcile.ts` (`reconcileStaleReservations`).**

| | |
|---|---|
| trigger | `onSchedule`, **every 15 minutes**; 300 s timeout; batch limit 100 per tick |
| authz | none — not callable by clients; the scheduler identity invokes it |
| effect | finds executions still `RUNNING` past their **mode timeout (local 5 min / cloud 10 min / hybrid 15 min)**, transitions each to `TIMED_OUT` through the same path as completion, releases the reservation, writes the audit event |
| idempotency | a second sweep over the same execution is a no-op (terminal status) |

Rules: the sweep uses `startedAtMs <= now − MIN_EXECUTION_TIMEOUT_MS` (the 5-minute minimum) and then
filters per mode, so one query serves all three timeouts. A per-execution failure is logged and counted,
never aborts the batch. A stale hold is a **budget outage** — that is why the sweep exists and why it
runs on a schedule rather than on demand.

### 9.4 `startAgentRun`

**implemented in `functions/src/modules/agent-runs.ts` (`startAgentRun`, line ~414).**

| | |
|---|---|
| authz | `member`/`admin`/`owner` of `orgId`, plus the `agents.execute` entitlement; the agent must exist, belong to the org, and be `active` |
| idempotency | none — each call creates a run. A duplicate run is prevented by the caller's own key, not by this endpoint |
| timeout | 120 s, 512 MiB, App Check token consumed |
| limits | `plan` 1–200 steps; `maxSteps` ≤ 200, `maxWallClockMs` ≤ 600 000, `maxToolCalls` ≤ 200; defaults 20 / 60 000 / 20 |

Input

```json
{ "orgId": "o_01J...", "agentId": "a_01J...", "projectId": "p_01J...",
  "input": { "objective": "Summarise Q3 renewals", "params": { "quarter": "Q3" } },
  "plan": [ { "toolId": "usage.summary", "input": { "orgId": "o_01J..." } } ],
  "limits": { "maxSteps": 8, "maxWallClockMs": 120000, "maxToolCalls": 8 } }
```

Output `200`

```json
{ "runId": "r_01J...", "status": "paused", "phase": "AWAITING_APPROVAL",
  "stepCount": 1, "toolCallCount": 0,
  "pendingApproval": { "approvalId": "ap_01J...", "stepIndex": 0 } }
```

The response is **synchronous with the first execution pass**: the run may come back already
`completed`, `paused` (approval gate), or `failed`. `phase` is authoritative; `status` is the
six-value projection (`docs/DATABASE.md` §3.10.1).

Effects: every step is re-authorized before it executes; the pre-flight pass rejects a doomed plan
before any tool runs; budgets are enforced before each step (`AGENT_TIMEOUT` on wall clock,
`AGENT_EXECUTION_FAILED` on the step/tool-call caps); **a tool output that fails its declared
`outputSchema` fails the step and the run with `AGENT_EXECUTION_FAILED`** — never coerced or repaired.

Errors: `AGENT_PERMISSION_DENIED` (`agent_org_mismatch`, `agent_not_active`, tool denial),
`ENTITLEMENT_DENIED` (`missing_agents_execute`), `DOCUMENT_INVALID` (`plan_exceeds_max_steps`,
`approvals_cap_exceeded`, `agent_missing`), `AGENT_EXECUTION_FAILED`, `AGENT_TIMEOUT`, `APP_CHECK_FAILED`.

### 9.5 `approveAgentRunStep`

**implemented in `functions/src/modules/agent-runs.ts` (`approveAgentRunStep`, line ~512).**

| | |
|---|---|
| authz | `owner` or `admin` of the run's org **and** `agents.execute`. A plain member cannot approve their own gated step |
| idempotency | already-decided approvals return `alreadyDecided: true` with the existing verdict instead of erroring |
| timeout | 120 s, 512 MiB |
| TTL | `expiresAt = requestedAt + 15 min` (`APPROVAL_TTL_MS`) |

Input `{ "runId": "r_01J...", "approvalId": "ap_01J...", "decision": "approve" | "deny", "note": "…" }`

Output `200` `{ "runId", "status", "phase", "alreadyDecided", "approvalStatus" }`

State-machine effects (all audited):

| Decision | Effect |
|---|---|
| approve | approval `approved` with `decidedBy`/`decidedAt`; run resumes from the gated step (`AWAITING_APPROVAL` → `EXECUTING`, guard `approvalGranted`) |
| deny | approval `denied` + `note`; run → `phase: REJECTED`, `status: failed`, `errorCode: AGENT_PERMISSION_DENIED` |
| expired | approval `expired` (`decidedAt` set, no `decidedBy`); run → `phase: TIMED_OUT`, `status: failed`, `errorCode: AGENT_TIMEOUT`; audit `agent.run.approval_expired` |

Errors: `AUTH_DENIED`, `APP_CHECK_FAILED`, `DOCUMENT_INVALID` (`approval_missing`, `run_missing`,
`approval_malformed`), `SYNC_CONFLICT` (`run_already_finished`), `AGENT_TIMEOUT` (`approval_expired`).

### 9.6 `cancelAgentRun`

**implemented in `functions/src/modules/agent-runs.ts` (`cancelAgentRun`, line ~695).**

| | |
|---|---|
| authz | any `member`/`admin`/`owner` of the run's org |
| idempotency | already-terminal runs return `alreadyTerminal: true`; no state change |
| timeout | 30 s |
| effect | sets `status: cancelled`, `phase: CANCELLED`, `endedAt`, `cancelledBy`, `cancelReason`; audits `agent.run.cancelled`; the runtime checks `isCancelled()` before each step, so cancellation is cooperative at step boundaries |

Input `{ "runId": "r_01J...", "reason": "…" }` → Output `200` `{ "runId", "status", "alreadyTerminal" }`.

Errors: `AUTH_DENIED`, `APP_CHECK_FAILED`, `DOCUMENT_INVALID` (`run_missing`).

### 9.7 Registered tools

**implemented in `functions/src/orchestration/tools/` (registry in `orchestration/tool-registry.ts`).**
A tool is invocable **only** because it is registered; an unregistered `toolId` in a plan fails
authorization, so a caller or a model cannot invent capabilities. Boot fails on duplicate ids, on a
definition without an executor, and on an executor without a definition.

| | `usage.summary` | `org.members.list` |
|---|---|---|
| implementation | `orchestration/tools/usage-summary.ts` | `orchestration/tools/org-members.ts` |
| input | `{ orgId, period?: "YYYY-MM" }` | `{ orgId, status?, pageSize? (1–100, default 25), cursor? }` |
| output | `{ scope, period, metrics: map<metric,int>, total }` | `{ orgId, members: [{ memberId, uid, email, roleIds, status, invitationExpiresAtMs }], nextCursor }` |
| entitlements | none | `organization.members` |
| org roles | `viewer`, `member`, `admin`, `owner` | `owner`, `admin` |
| approval | **not required** | **required** — exposes staff identities and pending-invite addresses |
| timeout | 5 s | 10 s |
| retry | `maxAttempts: 1`, backoff 0 | `maxAttempts: 1`, backoff 0 |
| idempotency | `none` (pure read) | `none` (pure read) |
| audit | `auditInput: true`, `auditOutput: false` | `auditInput: true`, `auditOutput: false` |
| environment | `server` | `server` |

Platform ceilings: `MAX_TOOL_TIMEOUT_MS = 30_000`, `MAX_TOOL_ATTEMPTS = 2`; no tool may declare more.

`org.members.list` returns `roleIds: string[]` per ADR-008. Until the backend lands D-3 the executor
still projects a scalar `roleId`; the field is documented as the target shape and the change is tracked
in `PROJECT_STATE.md` §6 (D-3).

## 10. Internal read contracts (summary)

Authenticated, tenant-scoped, read-mostly endpoints. Authorization is resolved from `RequestContext`
(§1.1), never from the query string.

| Endpoint | Authz | Notes |
|---|---|---|
| `GET /api/v1/me` | any signed-in | profile, memberships, effective permissions, `policyVersion` |
| `GET /api/v1/orgs/{orgId}/audit` | `audit.read` | cursor pagination; filters `action`, `actor`, `from`, `to`; export via `POST …/audit/export` |
| `GET /api/v1/search` | `search.use` | permission filter applied **before** truncation; `truncated` flag mandatory |
| `GET /api/v1/analytics/usage` | `analytics.read` | aggregates only — no content; opt-out honoured at write time |
| `POST /api/v1/exports/account` | self | `202`, async; produces a signed, expiring download |
| `DELETE /api/v1/account` | self + re-auth | `202`; 30-day window; receipt endpoint |

`GET /api/v1/analytics/usage` reads aggregates derived from `usage_events` and
`inference_executions`; it never reads the `usageCounters` map directly for anything billable
(`docs/DATABASE.md` §3.15.4).

## 11. Event catalog

Naming: `<PascalEntity><PastTenseVerb>.v<N>`. Envelope:

```json
{ "id": "evt_01J...", "type": "PaymentSettled.v1", "occurredAt": "…", "orgId": "o_01J...",
  "actor": { "type": "user"|"system"|"admin", "uid": "…" }, "traceId": "tr_…",
  "producer": "payments", "data": { } }
```

Delivery: at-least-once, ordered per `(orgId, entityId)` only, dedupe by `id`. Consumers must be
idempotent. A new required field is `.v2`; adding an optional field is not a version bump.

| Event | Producer | Key data | Primary consumers |
|---|---|---|---|
| `UserCreated.v1` | Identity | uid, email, locale | Organizations (personal org), Notifications, Analytics |
| `UserDeleted.v1` | Identity | uid, requestedAt | all (anonymization), Audit |
| `OrgCreated.v1` | Organizations | orgId, ownerUid, plan | Billing, Entitlements, Audit |
| `OrgSuspended.v1` | Administration | orgId, reason, until? | Entitlements, Inference (hard block), Notifications |
| `MembershipInvited.v1` | Organizations | orgId, email, roleIds, expiresAt | Notifications, Audit |
| `MembershipActivated.v1` | Organizations | orgId, uid, roleIds | Authorization (cache bust), Notifications |
| `MembershipRemoved.v1` | Organizations | orgId, uid, reason | Authorization, Entitlements, Audit |
| `RoleChanged.v1` | Authorization | orgId, uid, before, after, actor | Audit, Notifications (security) |
| `PolicyChanged.v1` | Administration | orgId, version, diff, actor | Inference (router), Agents, Audit |
| `ConversationCreated.v1` | Intelligence | conversationId, projectId, createdBy | Search, Analytics |
| `MessageCompleted.v1` | Intelligence | messageId, conversationId, executionId, groundingState | Search, Usage, Analytics |
| `InferenceCompleted.v1` | Inference | executionId, resolvedDomain, fallbackReason, tokens, cost | Usage, Analytics, Audit |
| `InferenceFailed.v1` | Inference | executionId, errorCode, domain | Analytics, Notifications (if systemic) |
| `DocumentIngested.v1` | Documents | documentId, pages, checksum, status | Knowledge, Search |
| `KnowledgeIndexReady.v1` | Knowledge | collectionId, indexId, chunkCount | Search, Intelligence |
| `AgentPublished.v1` | Agents | agentId, versionId | Orchestration catalog, Audit |
| `AgentRunStarted.v1` | Orchestration | runId, agentId, agentVersionId, triggeredBy | Notifications, Usage |
| `AgentRunCompleted.v1` | Orchestration | runId, status, stepCount, costMinor | Usage, Analytics, Notifications |
| `AgentApprovalRequested.v1` | Orchestration | runId, approvalId, expiresAt | Notifications (approval) |
| `AgentApprovalDecided.v1` | Orchestration | runId, approvalId, decision, decidedBy | Orchestration, Audit |
| `WorkflowPublished.v1` | Workflows | workflowId, versionId | Orchestration, Audit |
| `WorkflowRunCompleted.v1` | Workflows | runId, status, durationMs | Usage, Analytics |
| `TaskAssigned.v1` | Tasks | taskId, assigneeUid, assignedBy | Notifications |
| `IntegrationConnected.v1` | Integrations | integrationId, kind, scopes | Workflows (node availability), Audit |
| `IntegrationDisconnected.v1` | Integrations | integrationId, kind, reason | Workflows (disable dependent nodes), Notifications, Audit |
| `SubscriptionChanged.v1` | Billing | orgId, from, to, effectiveAt, quantity | Entitlements, Audit, Notifications |
| `SubscriptionExpired.v1` | Billing | orgId, endedAt | Entitlements (revoke), Notifications |
| `PaymentSettled.v1` | Payments | intentId, txId, amount, rail, network | Billing, Entitlements, Audit |
| `PaymentFailed.v1` | Payments | intentId, code, reason | Billing, Notifications, Audit |
| `EntitlementGranted.v1` | Entitlements | orgId, featureKey, value, source | all gated contexts (cache bust) |
| `EntitlementRevoked.v1` | Entitlements | orgId, featureKey, reason | all gated contexts |
| `UsageThresholdReached.v1` | Usage | orgId, metric, threshold (80/100), period | Notifications, Billing |
| `AuditChainBroken.v1` | Audit | orgId, dayBucket, expectedHash | Administrations alert, on-call pager |

Event versioning rules: producers may add optional fields within a version; consumers ignore unknown
fields and must not fail on schema additions; `type` suffix is immutable per shape.

---

## 12. Deprecation log

| Contract | Deprecated | Sunset | Replacement |
|---|---|---|---|
| none yet | — | — | — |
