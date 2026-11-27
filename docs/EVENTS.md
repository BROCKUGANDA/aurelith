# AURELITH — External events (outbound webhooks)

**Snapshot 2026-11-26, turn 14.** Read from `functions/src/integrations/events.ts`,
`functions/src/integrations/events-triggers.ts`, `functions/src/integrations/deliveries.ts` and
`functions/src/integrations/adapters.ts`, and checked against `functions/test/unit/x1-x6-events.test.ts`
(10 cases) and `functions/test-results/{unit,integration}.log` (440 / 129 tests, both `# exit: 0`).

This is the **producer** side. The subscriber-side signing scheme is deliberately the same one the platform
already verifies for Stripe, so a receiver can reuse the verifier it already trusts.

| Source | What it provides |
|---|---|
| `functions/src/integrations/events.ts` | the catalog, `buildWebhookEnvelope`, `selectWebhookIntegrations`, `enqueueWebhookEvent`, the retry ladder |
| `functions/src/integrations/events-triggers.ts` | five Firestore triggers, each a thin transition check |
| `functions/src/integrations/deliveries.ts` | the every-minute worker, the lease claim, give-up handling |
| `functions/src/integrations/adapters.ts` | `postSignedWebhook`, `signWebhookPayload` |
| `docs/INTEGRATIONS.md` | connector lifecycle, `events[]` at connect, the operator runbook |

---

## 1. The catalog

`WEBHOOK_EVENTS` (6 values). Nothing outside this list can be subscribed to: `readIntegrationEvents`
filters an arbitrary `events[]` against it, and the connect config schema is a `z.enum` of exactly these.

| Event | Emitted when | `sourceId` in the envelope id |
|---|---|---|
| `document.indexed` | `documents/{id}.status` becomes `indexed` | `document:<documentId>` |
| `workflow.run.completed` | `workflow_runs/{id}.status` becomes `completed` | `workflow_run:<runId>:completed` |
| `workflow.run.failed` | `status` becomes `failed`, `timed_out` or `rejected` | `workflow_run:<runId>:<status>` |
| `agent.run.failed` | `agent_runs/{id}.status` becomes `failed` | `agent_run:<runId>` |
| `payment.settled` | a `payment_transactions` document is **created** with `status: "SETTLED"` | `payment_transaction:<transactionId>` |
| `subscription.changed` | `subscriptions/{id}.status` changes to a different value | `subscription:<subscriptionId>:<status>` |

Every trigger is a **transition** check, not a state broadcast: each returns early when the status is
unchanged from `before`, so a re-write of the same document does not emit a second event. `payment.settled`
is a create trigger and therefore already one-shot per transaction.

---

## 2. Envelope

```json
{
  "event": "workflow.run.failed",
  "version": "1",
  "id": "evt_…",
  "occurredAt": "2026-11-26T13:20:41.512Z",
  "orgId": "o_…",
  "data": { }
}
```

| Field | Type | Construction |
|---|---|---|
| `event` | string | one of the six |
| `version` | `"1"` | `WEBHOOK_EVENT_VERSION` — a literal, so a shape change must bump it |
| `id` | string | `evt_` + first 24 hex of `sha256("<event>\n<orgId>\n<sourceId>\n<nowMs>")` |
| `occurredAt` | ISO 8601 | `new Date(nowMs).toISOString()` |
| `orgId` | string | the document's `orgId`; the trigger aborts if it is absent |
| `data` | object | per-event, below |

### 2.1 `data` per event

| Event | `data` fields |
|---|---|
| `document.indexed` | `documentId`, `title` (`title` else `name` else `null`) |
| `workflow.run.completed` / `workflow.run.failed` | `runId`, `workflowId`, `phase`, `errorCode` |
| `agent.run.failed` | `runId`, `agentId`, `errorCode` |
| `payment.settled` | `transactionId`, `intentId`, `planId`, `amountMinor`, `currency`, `chain` |
| `subscription.changed` | `subscriptionId`, `status` |

Every field is selected explicitly; no document is forwarded whole. There is no customer email, no address,
no prompt text and no token in any payload.

---

## 3. Subscription matching and fan-out

`enqueueWebhookEvent` runs one query:

```
integrations
  where orgId == <orgId>
  where provider == "webhook_out"
  where status == "connected"
  where events array-contains <event>
  limit 50
```

`events[]` is persisted on the integration at connect time (`docs/INTEGRATIONS.md` §1.3 for the schema; the persisted field is `docs/DATABASE.md` §3.12). A
`webhook_out` connected **without** an explicit `events` list defaults to **all six** — intentional, so a
subscriber does not silently miss an event added later; it also means "subscribe to nothing" is not
expressible.

For each matching integration a delivery document is created:

```
integration_deliveries/dlv_<sha256("<envelopeId>\n<integrationId>")[:28]>
```

`create()` is used, not `set()`: a repeated enqueue tolerates gRPC `6` / `already-exists` and does not
reset an in-flight delivery's attempt counter. The id is deterministic **for a given envelope id** — see the
gap in §8.

**Fan-out limit: 50 integrations per event.** Beyond that the rest are silently not notified; there is no
second page and no metric for the overflow.

---

## 4. Delivery document

| Field | Type | Meaning |
|---|---|---|
| `deliveryId` | string | `dlv_<hash>`, == doc id |
| `integrationId` | string | target connector |
| `orgId` | string | tenant |
| `event` | string | catalog value |
| `envelope` | map | the full envelope from §2 |
| `status` | string | `pending` → `retrying` → `sent` \| `dropped` |
| `attempt` | int | incremented by the **claim**, before the HTTP call |
| `dueAtMs` | int | earliest time this attempt may run |
| `leaseUntilMs` | int? / null | claim lease; `null` when not in flight |
| `lastAttemptAtMs` | int? | last claim time |
| `lastStatusCode` | int? / null | HTTP status of the last attempt |
| `lastErrorCode` | string? / null | transport/provider code of the last attempt |
| `sentAt` | Timestamp? | set on success |
| `createdAt` / `updatedAt` | Timestamp | |

Rules: platform admin may read, nobody may write from a client
(`match /integration_deliveries/{id} { allow read: if isPlatformAdmin(); allow write: if false; }`).

---

## 5. Delivery worker

`processWebhookDeliveries` — `schedule: "every 1 minutes"`, region `FUNCTIONS_REGION`, 300 s timeout,
256 MiB, `retryCount: 0`.

Per tick:

1. Query `status in ["pending","retrying"] && dueAtMs <= now`, `limit(50)` (`DELIVERY_BATCH_LIMIT`).
2. **Claim in a transaction.** Re-read the document, apply `canClaimDelivery`
   (`status` is `pending`/`retrying` **and** `dueAtMs <= now` **and** `leaseUntilMs <= now`), then set
   `attempt = attempt + 1`, `leaseUntilMs = now + 60 s` (`DELIVERY_LEASE_MS`), `lastAttemptAtMs`.
   A document with a live lease cannot be claimed, so two overlapping invocations cannot double-send.
3. Re-read the integration. If it is not `status == "connected"` with `provider == "webhook_out"`, mark
   `dropped`, audit `integration.delivery.dropped` (reason `integration_not_connected`), and stop.
4. Resolve `config.url` and `secretRef`. Missing URL, no Secret Manager project, or a failed secret read
   ends the attempt with `integration_url_missing` / `secret_store_unavailable`, which follows the same
   retry ladder as an HTTP failure.
5. `postSignedWebhook` — the URL is re-validated through `assertSafeHttpUrl` (the host is its own allowlist
   entry, so loopback/private/metadata ranges are refused), 10 s `AbortController` timeout, POST with the
   signature header.
6. Success → `status: sent`, `sentAt`, lease cleared.
7. Failure → `nextAttemptDelayMinutes(attempt)`; `null` ends the ladder.

### 5.1 Retry ladder

`WEBHOOK_RETRY_MINUTES = [0, 1, 5, 25]`, `MAX_WEBHOOK_ATTEMPTS = 4`. The delay is applied to
`dueAtMs = now + delay × 60 000`:

| Claimed attempt | Delay before it (from previous failure) | On failure |
|---|---|---|
| 1 | 0 (immediately after enqueue) | `retrying`, due +1 min |
| 2 | 1 min | `retrying`, due +5 min |
| 3 | 5 min | `retrying`, due +25 min |
| 4 | 25 min | **give up**: `dropped` |

Give-up side effects: status `dropped`, `lastErrorCode` from the last attempt, audit
`integration.delivery.dropped` (`actor: system:webhook-deliveries`, payload includes `attempts`), and one
`notifyOrgAdmins` with kind **`integration_webhook_dropped`** (category `agents`) under idempotency key
`webhook_dropped:<deliveryId>`.

**DIFFERS → the briefing called the give-up audit `integration_webhook_dropped`.** In the code that string
is the *notification kind*; the audit action is `integration.delivery.dropped`. Both exist; they are not
the same name. The document records the code.

### 5.2 Signature

```
x-aurelith-signature: t=<unix seconds>,v1=<hex hmac-sha256(secret, "<t>.<raw body>")>
```

- Built by `signWebhookPayload`, which delegates to the fiat `computeStripeSignature` — the **same**
  scheme Stripe uses, so a receiver verifies it with `verifyStripeSignature`.
- The verifier accepts **multiple `v1=` values** (a key-rotation window) and rejects timestamps outside
  **±300 s** (`STRIPE_TOLERANCE_SECONDS`), including future ones.
- The signature covers the exact serialized body (`JSON.stringify(envelope)`); a receiver must verify the
  **raw** body it received, not a re-serialization.
- This is a *shared secret* HMAC, not a public-key signature: verification requires the same secret the
  connector stored in Secret Manager, so receiver-side verification is only possible if the two parties
  share it out of band. There is no JWKS/Ed25519 mode.

Test: `webhook events and deliveries > signs with t=,v1= that the receiving verifier accepts, and rejects
tampering`.

---

## 6. Enqueue idempotency — what it actually covers

`enqueueWebhookEvent` is idempotent **per invocation**: the delivery id is derived from the envelope id, and
`create()` refuses a second document with the same id.

But the envelope id itself contains `nowMs` (`sha256("<event>\n<orgId>\n<sourceId>\n<nowMs>")`). A Firestore
trigger re-delivery therefore produces a **different** envelope id and a new delivery — the same logical
event can be delivered twice. The triggers are configured with `retry: false`, which narrows the window: a
trigger that throws is not retried by the platform, so the duplicate-on-retry case requires a manual replay
of the source write.

---

## 7. Operating this

| Situation | What to look at |
|---|---|
| No webhook arrived | `integrations` where `events array-contains <event>` and `status == "connected"`; a delivery row exists? then read its `status`/`lastErrorCode` |
| `dropped` with `integration_not_connected` | the connector was disconnected mid-flight; reconnect and re-emit the source transition |
| `dropped` after 4 attempts | receiver is rejecting or unreachable; `lastStatusCode` says which. There is **no replay endpoint** — re-emit the source event |
| Signature failures at the receiver | check that the receiver hashes the raw body and that its clock is within ±300 s |
| Nothing at all, org has many connectors | the fan-out caps at 50 integrations per event (§3) |

---

## 8. Honest gaps

| Gap | Reality |
|---|---|
| **No ordering guarantee** | deliveries are independent documents claimed in arbitrary order; a later event can arrive first, and the worker processes 50 per minute so a backlog reorders naturally |
| **At-most-once per attempt window, not exactly-once** | the lease prevents two workers from sending the same attempt, but a crash **after** the HTTP request and **before** the `sent` write leaves the document `retrying`, so the next attempt re-sends. Receivers must be idempotent on `envelope.id` |
| **Envelope id is not stable across trigger retries** | `nowMs` is in the hash, so a re-run of the same transition creates a new envelope (§6) |
| **No replay / redelivery API** | a dropped event is gone; recovery means re-emitting the source transition, which may be impossible for a create-only trigger (`payment.settled`) |
| **No event log or metrics** | the only durable evidence is the delivery document; nothing counts enqueued-vs-dropped per org |
| **Fan-out cap 50** | beyond 50 subscribed connectors the rest are silently skipped |
| **Shared-secret HMAC only** | no asymmetric signing, no per-subscriber key pairs; rotation is whatever secrets management does |
| **`subscription.changed` org fallback** | if a subscription document has no `orgId`, the trigger uses the **document id** as `orgId`, which fans out to integrations of that id — a mis-shaped document can target the wrong tenant |
| **No payload schema versioning beyond `"1"`** | `version` is a literal; consumers must tolerate additive fields |

---

## 9. Tests

| Test | Assertion |
|---|---|
| `webhook events and deliveries > builds a versioned envelope with a deterministic id` | §2 shape and id derivation |
| `webhook events and deliveries > fans out only to connected, subscribed webhook_out integrations` | §3 filter |
| `webhook events and deliveries > follows the 0/1/5/25 retry ladder and gives up after four` | §5.1 |
| `webhook events and deliveries > leases prevent a second claim` | §5 step 2 |
| `webhook events and deliveries > signs with t=,v1= that the receiving verifier accepts, and rejects tampering` | §5.2 |

All five live in `functions/test/unit/x1-x6-events.test.ts` (10 tests total) and are part of
`functions/test-results/unit.log` (30 files / 440 tests, `# exit: 0`). There is no emulator-level test that
drives a Firestore transition through to a delivery row.
