# AURELITH — Commerce

**Snapshot 2026-11-26, turn 8.** Derived from the implementation, not from intent:

| Source | What it provides |
|---|---|
| `functions/src/billing/plans.ts` | plan catalog, canonical keys, free tier, quote assertion, intent TTL |
| `functions/src/payments/types.ts` | intent record shape, chain and status enums, strict reader |
| `functions/src/payments/index.ts` | `createPaymentIntent`, `verifyEvmPayment`, `verifySolanaPayment` |
| `functions/src/payments/settle.ts` | `settleVerifiedPayment` — the only path from payment to entitlement |
| `functions/src/payments/chains/evm.ts`, `chains/solana.ts` | read-only chain observation |
| `functions/src/billing/evm-validation.ts`, `solana-validation.ts` | settlement policy judgement |
| `functions/src/payments/fiat/webhook.ts`, `fiat/adapters.ts` | fiat webhook + the one registered adapter |
| `functions/src/modules/entitlements.ts` | `checkEntitlement`, `grantEntitlement`, `revokeEntitlement` |
| `functions/src/lib/metrics.ts` | the meter registry (server vs client authority, caps) |
| `docs/DATABASE.md` §3.14–3.18 | the contract these collections are supposed to satisfy |

Where this document and that contract disagree, **§14 lists the drift** rather than hiding it.

---

## 1. Plan catalog (exactly as implemented)

`PLAN_LIST` in `functions/src/billing/plans.ts`. Prices are **minor units** — integer cents — and the
catalog is code, so changing a price is a reviewed deploy, never a config edit or a client value.

| Plan id | Price | Currency | Period | Entitlement keys | Quota (rides on) | Display |
|---|---|---|---|---|---|---|
| `starter` | `2900` | USD | 30 days (`intervalDays`) | 7 (`STARTER_KEYS`) | `intelligence.cloud` **200 000** | Starter |
| `pro` | `9900` | USD | 30 days | 13 (`PRO_KEYS`) | `intelligence.cloud` **2 000 000** | Pro |
| `enterprise` | `49900` | USD | 30 days | 16 (`ENTERPRISE_KEYS`) | `intelligence.cloud` **20 000 000** | Enterprise |

Key expansion (the arrays are cumulative — `PRO_KEYS` spreads `STARTER_KEYS`, `ENTERPRISE_KEYS` spreads
`PRO_KEYS`):

- **STARTER_KEYS (7):** `intelligence.local`, `intelligence.cloud`, `knowledge.storage`,
  `knowledge.semantic_search`, `documents.advanced`, `agents.create`, `agents.execute`
- **+ PRO_KEYS (6 more):** `intelligence.multimodal`, `workflows.create`, `workflows.execute`,
  `integrations.connect`, `analytics.advanced`, `organization.members`
- **+ ENTERPRISE_KEYS (3 more):** `organization.audit`, `enterprise.sso`, `payments.crypto`

`resolvePlan()` throws `PAYMENT_REJECTED` (`reason: "unknown_plan"`) for anything not in the map — it
never falls back to a default. `assertPlanQuote()` compares the client's echoed amount and currency to
the catalog and throws `PAYMENT_REJECTED` (`reason: "quote_mismatch"`) — the client may repeat the
price, never set it.

### 1.1 Seat limits — not in the catalog

There is **no seat field in `PlanDefinition`**. `seatLimit: 5` is written as a constant when an
organization is created (`functions/src/modules/organizations.ts:206`), and `organizations.seatLimit`
is documented in `docs/DATABASE.md` §3.2. So today a plan does not grant seats; a fixed 5 is stamped on
every new org regardless of plan. Anything else is unimplemented — see §13.

### 1.2 Free tier

`FREE_TIER_ENTITLEMENTS` is seeded on organization creation, not sold:

| Key | `quotaRemaining` |
|---|---|
| `intelligence.local` | 20 000 |
| `knowledge.storage` | 200 |
| `agents.create` | 5 |

---

## 2. Entitlement matrix

The 16 canonical keys (`CANONICAL_ENTITLEMENT_KEYS`) × what grants them.

| # | Key | Free tier | Starter | Pro | Enterprise | Quota carrier |
|---|---|---|---|---|---|---|
| 1 | `intelligence.local` | ✅ 20 000 | ✅ | ✅ | ✅ | — (free tier meters it) |
| 2 | `intelligence.cloud` | — | ✅ 200 000 | ✅ 2 000 000 | ✅ 20 000 000 | **yes** |
| 3 | `intelligence.multimodal` | — | — | ✅ | ✅ | — |
| 4 | `knowledge.storage` | ✅ 200 | ✅ | ✅ | ✅ | — |
| 5 | `knowledge.semantic_search` | — | ✅ | ✅ | ✅ | — |
| 6 | `documents.advanced` | — | ✅ | ✅ | ✅ | — |
| 7 | `agents.create` | ✅ 5 | ✅ | ✅ | ✅ | — |
| 8 | `agents.execute` | — | ✅ | ✅ | ✅ | — |
| 9 | `workflows.create` | — | — | ✅ | ✅ | — |
| 10 | `workflows.execute` | — | — | ✅ | ✅ | — |
| 11 | `integrations.connect` | — | — | ✅ | ✅ | — |
| 12 | `analytics.advanced` | — | — | ✅ | ✅ | — |
| 13 | `organization.members` | — | — | ✅ | ✅ | — |
| 14 | `organization.audit` | — | — | — | ✅ | — |
| 15 | `enterprise.sso` | — | — | — | ✅ | — |
| 16 | `payments.crypto` | — | — | — | ✅ | — |

**No `inference.*` entitlement key exists.** The namespace is retired; `inference.tokens` survives only
as a *metric* name (§12). Regression test: `functions/test/unit/plans.test.ts` ("never emits a retired
inference.* key").

### 2.1 How a quota rides on its capability key

`PlanDefinition.quota = { key, units }`, and `settleVerifiedPayment` writes the allowance **onto the
same entitlement document** as the capability:

```ts
const quotaUnits = plan.quota?.key === key ? plan.quota.units : undefined;
tx.create(ref, { key, scope: "org", orgId, status: "active", source: "payment",
                 planId, intentId, transactionId,
                 ...(quotaUnits === undefined ? {} : { quotaRemaining: quotaUnits }),
                 expiresAtMs, expiresAt, grantedBy, … });
```

One document per key, with a **deterministic id**: `ent_${sha256(`${orgId}\n${key}\n${intentId}`).slice(0,30)}`.
Two grants of the same key for the same intent would collide on that id — which is the mechanism, not an
accident: settlement inside a transaction cannot create a duplicate.

### 2.2 The check path — no cache

`checkEntitlement` (`functions/src/modules/entitlements.ts`, 20 s timeout) takes
`{ orgId?, key, units? }` (exactly one of orgId/uid implied by presence; `units` defaults to 1) and:

1. `requireMember` when `orgId` is supplied,
2. `authz.getEntitlementsForOrg(orgId)` **or** `authz.getEntitlementsForUser(uid)` — a Firestore read,
3. `evaluateEntitlement(records, { key, units }, nowMs)` — pure: status, expiry, `quotaRemaining`,
4. returns `{ key, scope, allowed, reason, quotaRemaining, expiresAtMs, checkedAtMs }`.

**There is no cache.** Every call reads Firestore; `functions/src/lib/authz-firestore.ts` has no TTL
layer. `docs/DATABASE.md` §3.18.2 now says the same — the earlier "cached in memory ≤ 60 s" wording was
wrong and has been removed.

### 2.3 Enforced gates — the nine keys that guard capability use

`requireOrgEntitlement(source, orgId, key, nowMs)` (`functions/src/lib/authz.ts`) is the gate helper: an
active record for `key` or `ENTITLEMENT_DENIED` with `reason: "missing_<key>"` and
`diagnostics: { key, scope: "org" }`. It runs **after** membership/role authorization and **before** the
work it protects. One implementation hardcodes its reason: `integrations.connect` →
`missing_integrations_connect`.

| Key | Gated callables / paths | Behaviour when absent |
|---|---|---|
| `enterprise.sso` | `configureSso`, `beginSsoLogin`, `completeSsoCallback` | `ENTITLEMENT_DENIED / missing_enterprise.sso`; domain-claim callables are **not** gated |
| `organization.audit` | `listOrgActivity`, `exportOrgAudit` | `ENTITLEMENT_DENIED / missing_organization.audit` |
| `organization.members` | `inviteMember`, `setMemberRoles`, admin-driven `removeMember` | `ENTITLEMENT_DENIED / missing_organization.members`; **self-removal (leave) is exempt** |
| `analytics.advanced` | `getOrgAnalytics` | `ENTITLEMENT_DENIED / missing_analytics.advanced` |
| `documents.advanced` | knowledge ingest advanced extraction (XLSX/CSV path) and image OCR | **non-fatal degradation**: XLSX → outcome `skipped`, `reason: "advanced_extraction_entitlement_required"`, document `status: "entitlement_limited"` + `entitlementDenied`; CSV still decodes as text and records the denial; OCR records `ocr.status: "entitlement_denied", key: "documents.advanced"` and the image stays `metadata_only` |
| `knowledge.semantic_search` | `retrieveKnowledge` with `mode:"semantic"`; `mode:"auto"` embedding selection | explicit semantic → `ENTITLEMENT_DENIED / missing_knowledge.semantic_search`; `auto` silently **degrades to lexical** with `degraded:true`, `reason:"embeddings_unavailable"` |
| `knowledge.storage` | new index write (`reserveKnowledgeStorageBytes`) | absent → `ENTITLEMENT_DENIED / missing_knowledge.storage`; ceiling → `ENTITLEMENT_DENIED / knowledge_storage_quota_exceeded` when the document would push `organizations/{orgId}.knowledgeStorageBytes` past `quotaRemaining` MiB. Reading/deleting existing data is unaffected |
| `payments.crypto` | `createPaymentIntent` when `network` is `evm` or `solana` | `ENTITLEMENT_DENIED / missing_payments.crypto`; **fiat intents stay ungated** |
| `integrations.connect` | `beginIntegrationConnect`, `completeIntegrationCallback`, `disconnectIntegration`, `testIntegration` | `ENTITLEMENT_DENIED / missing_integrations_connect`; `listIntegrations` / `listIntegrationHealth` are ungated |

**Invariant.** Only **new capability use** is gated. A downgrade must not freeze an org out of its stored
data: ordinary reads (lexical retrieval, document download, listing its own records) and deletion paths
are never entitlement-gated, and a member can always leave. Where the paid capability *is* an export or
analysis surface (`organization.audit` export, `analytics.advanced`), the capability itself is gated —
that is the product being sold, not access to the underlying bytes.

Capability gating never blocks access to data you already have; it blocks producing new paid artefacts
(exports, analyses, generated content).

Other gated keys outside this nine: `intelligence.local`/`cloud`/`multimodal`, `agents.create`/`execute`,
`workflows.create`/`execute` (see their own modules; `agents.execute` is tested in
`functions/test/integration/agent-runs.integration.test.ts`).

Enforcement evidence: `functions/test/integration/entitlement-gates-org.integration.test.ts` (members,
audit, analytics; includes the self-leave exemption),
`entitlement-gates-billing.integration.test.ts` (payments.crypto, documents.advanced XLSX/CSV,
knowledge.storage including the MiB ceiling, integrations.connect),
`knowledge.integration.test.ts` ("gates explicit semantic on the entitlement while lexical stays
available"), `sso.integration.test.ts` ("refuses to configure SSO without the enterprise.sso
entitlement").

---

## 3. Payment intent

`createPaymentIntent` (`functions/src/payments/index.ts:92`, 30 s timeout, admin-only:

`requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS)`) resolves the plan, asserts the quote, and writes
one intent with **every settlement-deciding field derived server-side**: amount, currency, chain/chainId,
asset, token address, decimals, recipient, and (Solana) the cluster genesis hash. The client supplies
`planId`, `network`, and an echoed amount/currency.

| Field | Meaning |
|---|---|
| `status` | `PENDING` → `SETTLED` \| `FAILED` \| `EXPIRED` (`INTENT_STATUSES`) |
| `chain` | `fiat` \| `evm` \| `solana` (`PAYMENT_CHAINS`) |
| `chainId` / `tokenAddress` / `assetDecimals` | EVM only (`null` for native coin) |
| `asset` | EVM token symbol, SPL mint, or fiat currency code |
| `genesisHash` | Solana only — the cluster identity, not a nickname |
| `expiresAtMs` | `quoteExpiry(now)` = **now + 1 h** (`PAYMENT_INTENT_TTL_MS`) |
| `subscriptionPeriodDays` | copied from `plan.intervalDays` at creation |

`createPaymentIntent` refuses to create a **fiat** intent when no provider is configured
(`INTEGRATION_UNAVAILABLE`, `reason: "fiat_provider_not_configured"`) — better to fail than to take
money the server cannot confirm.

---

## 4. Fiat lifecycle

`fiatWebhook` (`functions/src/payments/fiat/webhook.ts:37`) is the only `onRequest` endpoint in the
system. Its contract, in order:

1. read the **raw body** (never the parsed JSON),
2. verify the signature through the provider adapter,
3. reject on signature failure with **401** and process nothing,
4. parse the event **after** verification,
5. settle / fail / record-refund inside a transaction keyed by a deterministic ledger id.

```mermaid
sequenceDiagram
    autonumber
    participant P as Fiat provider
    participant W as fiatWebhook (onRequest)
    participant A as FiatProviderAdapter (hmac)
    participant S as settleVerifiedPayment
    participant F as Firestore

    P->>W: POST raw body + signature header
    W->>A: verify(rawBody, header)
    A->>A: parse t=…,v1=…; |now − t| ≤ 300 s
    A->>A: HMAC-SHA256(secret, `${t}.${rawBody}`) vs each v1 (timingSafeEqual)
    alt signature invalid
        A-->>W: { valid: false, reason }
        W-->>P: 401 (nothing processed)
    else signature valid
        A-->>W: { valid: true }
        W->>W: parse event { eventId, type, amountMinor, currency }
        W->>F: read intent by provider metadata
        alt type = payment.succeeded
            W->>S: settleVerifiedPayment({ ledgerId: fiat:<provider>:<eventId>, … })
            S->>F: transaction — replay check, intent→SETTLED, entitlements, subscription, audit
            S-->>W: { status: SETTLED, alreadySettled }
            W-->>P: 200
        else type = payment.failed
            W->>F: markIntentFailed(intentId, providerId, eventId)
            W-->>P: 200
        else type = payment.refunded
            W->>F: create payment_transactions row status=REFUNDED
            W->>F: audit action="manual_review"
            Note over W,F: entitlements are NOT revoked — see §9
            W-->>P: 200
        end
    end
```

Files: `payments/fiat/webhook.ts` (endpoint), `payments/fiat/adapters.ts` (verification),
`payments/settle.ts` (settlement). The signature scheme is `t=<unix seconds>,v1=<hex hmac>` over
`` `${t}.${rawBody}` ``, tolerance **300 s**, compared with `timingSafeEqual`; multiple `v1` values are
accepted so a key rotation can overlap.

**Only one adapter is registered.** `ADAPTER_FACTORIES = { hmac: … }` — a reference implementation, not
Stripe and not Coinbase. See §13.

---

## 5. EVM lifecycle

`verifyEvmPayment` (`payments/index.ts:233`, 120 s, App Check required) takes
`{ intentId, txHash }`. The chain adapter **reads only** and returns an observation; the validator
judges it; settlement is atomic.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (admin)
    participant V as verifyEvmPayment
    participant R as EVM RPC (viem)
    participant J as validateEvmSettlement
    participant S as settleVerifiedPayment
    participant F as Firestore

    C->>V: { intentId, txHash }
    V->>F: loadIntent(intentId) — parsePaymentIntent (fails closed)
    V->>R: observeEvmTransfer({ rpcUrl, chainId, txHash, recipient, tokenAddress })
    R->>R: getChainId() → mismatch becomes PAYMENT_NETWORK_MISMATCH
    R->>R: receipt + parseEventLogs(erc20Abi) or native value
    R-->>V: { observed, latestBlock, confirmations = latestBlock − minedBlock + 1 }
    V->>J: validateEvmSettlement(observed, intent, policy{ requiredConfirmations })
    alt amount / asset / recipient / chain wrong
        J-->>V: throws PAYMENT_REJECTED or PAYMENT_NETWORK_MISMATCH
    else confirmations below policy
        J-->>V: PAYMENT_PENDING (reason confirmations_below_policy)
    else all match
        J-->>V: ok
        V->>S: settleVerifiedPayment({ ledgerId: evmTransactionLedgerId(chainId, txHash), amountAtomic, confirmations, blockRef })
        S->>F: one transaction — replay, intent→SETTLED, entitlements, subscription, audit
        S-->>V: { status: SETTLED }
        V-->>C: settled
    end
```

`evmTransactionLedgerId(chainId, txHash)` makes the ledger id a function of the chain and the
transaction, so the same hash on another chain cannot collide and the same hash twice cannot double-settle.

---

## 6. Solana lifecycle

`verifySolanaPayment` (`payments/index.ts:314`, 120 s, App Check required) takes
`{ intentId, signature }`.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (admin)
    participant V as verifySolanaPayment
    participant R as Solana RPC (@solana/web3.js)
    participant J as validateSolanaSettlement
    participant S as settleVerifiedPayment
    participant F as Firestore

    C->>V: { intentId, signature }
    V->>F: loadIntent(intentId)
    V->>R: observeSolanaTransfer({ rpcUrl, genesisHash, signature, recipient, mint })
    R->>R: getGenesisHash() → cluster mismatch becomes PAYMENT_NETWORK_MISMATCH
    R->>R: getTransaction(signature) — memo/reference, SPL transferChecked or system transfer
    R-->>V: { observed: amount, mint, recipient, commitment }
    V->>J: validateSolanaSettlement(observed, intent, policy{ requiredCommitment })
    alt commitment below policy
        J-->>V: PAYMENT_PENDING (reason commitment_below_policy)
    else amount / mint / recipient / cluster wrong
        J-->>V: PAYMENT_REJECTED or PAYMENT_NETWORK_MISMATCH
    else all match
        J-->>V: ok
        V->>S: settleVerifiedPayment({ ledgerId: solanaTransactionLedgerId(genesisHash, signature), … })
        S->>F: one transaction — replay, intent→SETTLED, entitlements, subscription, audit
        V-->>C: settled
    end
```

Solana specifics that are real in the code: the cluster is identified by **genesis hash** (not a URL
nickname), the commitment ladder is ranked `processed < confirmed < finalized`
(`commitmentAtLeast`), and atomic units are u64-bounded (`SOLANA_MAX_ATOMIC = 2^64 − 1`).

### 6.1 Native SOL (supported)

`createPaymentIntent` accepts `asset: "SOL"` (or `"NATIVE"`) on `network: "solana"`; the intent stores
`tokenAddress: null`, `assetDecimals` = the cluster's configured native decimals (**9** by default; `config.ts` allows 0–18) and the canonical `asset: "SOL"` label. The client never chooses
the decimals or the label.

Verification takes a separate path in both layers:

| Layer | Native behaviour |
|---|---|
| `observeSolanaTransfer` (`mint === null`) | finds the recipient's account index in the **parsed** transaction, computes `postBalances[i] − preBalances[i]` in lamports, and requires a parsed **`SystemProgram.transfer` whose `destination` is the intent recipient** |
| `validateSolanaSettlement` (`expected.mint === null`) | refuses if the observation is an SPL delta or `nativeTransferToRecipient !== true` → `PAYMENT_VERIFICATION_FAILED / native_transfer_missing`; exact lamports still enforced |

The SystemProgram check is the point: a lamport increase alone can be a rent refund or an unrelated
transfer that happens to touch the treasury. "Balance went up" is not a payment; "a system transfer of the
exact amount to this recipient is in this transaction" is.

Tests (`functions/test/unit/solana-native.test.ts`, 4 cases, inside `functions/test-results/unit.log` —
440 tests / 30 files):
`verifies a system transfer with the exact expected lamports`,
`refuses a lamport increase without a SystemProgram.transfer to the recipient`,
`refuses underpayment`, `leaves the SPL path unchanged`.

---

## 7. Settlement — the only path to an entitlement

`settleVerifiedPayment` (`payments/settle.ts:49`) runs in **one Firestore transaction**:

1. re-read the intent (state may have changed since the chain read),
2. **refuse replays** via the deterministic ledger document id,
3. write the `payment_transactions` ledger row (`status: SETTLED`),
4. mark the intent `SETTLED` with `settledTransactionId`, `settledAmountAtomic`, `confirmations`,
5. `tx.create` one entitlement per plan key (deterministic id, `quotaRemaining` on the quota carrier),
6. extend the subscription period — `periodStart = max(now, currentPeriodEnd)`, so it **never shortens**,
7. append the audit event `payment.settled` with the before/after snapshot.

Failure handling, verbatim from the code:

| Situation | Result |
|---|---|
| ledger doc exists, same intent, `SETTLED` | returns `{ alreadySettled: true }` — no second grant |
| ledger doc exists, different intent | `PAYMENT_VERIFICATION_FAILED` (`transaction_replay`) |
| intent `SETTLED` but no ledger | `INTERNAL_ERROR` (`settled_without_ledger`) — never re-grant on the flag alone |
| intent not `PENDING` | `PAYMENT_REJECTED` (`intent_not_pending`) |
| `now ≥ expiresAtMs` | `PAYMENT_FAILED` (`intent_expired`) |

Any throw aborts all seven steps. There is no partial settlement path.

---

## 8. What `payment_transactions` holds — two roles

One collection, two document shapes (`docs/DATABASE.md` §3.17 has the field tables):

1. **Ledger row** for a settled or refunded payment. The **document id is the replay guard**:
   `evm:<chainId>:<txHash>`, `solana:<genesisHash>:<signature>`, `fiat:<provider>:<eventId>`. Two
   verifications of the same transfer collide on one document, and the second returns the first
   settlement instead of granting twice.
2. **Fiat webhook event log** — `kind: "fiat_webhook_event"`, id
   `fiat-event_<sha256(provider\neventId)[:32]>`, status `RECEIVED | PROCESSED | IGNORED | FAILED`,
   with `attempts`. This is the dedupe mechanism **and** the retry mechanism: `PROCESSED`/`IGNORED` are
   terminal and a duplicate returns 200; `FAILED` is re-claimed by the next delivery (`attempts + 1`).

The dual role is deliberate: the dedupe key and the ledger already key on the same provider identity, so
a second collection would need its own reconciliation. It is documented because an operator querying
"transactions" will see both shapes and must filter on `kind`.

## 9. Refunds

**Re-confirmed against the shipped handler** (`functions/src/payments/fiat/webhook.ts:245-262`):
`charge_refunded` and `payment_refunded` record the event and return
`result: { reason: "refund_requires_manual_review", refundRecorded: true }` with audit action
`payment.refund_recorded`. The comment in the handler is the policy: *"record it and flag it, but never
revoke automatically."*

So: **refunds are recorded, not processed.** Entitlements are not revoked, the subscription period is
not shortened, no money moves back, and no invoice is credited. An operator reads the audit entry and
decides. Automated refund issuance, proration of a refund, and automatic claw-back are all unimplemented
(§16).

## 10. Failure taxonomy (operator-facing)

| Code | Cause in this code | Operator action |
|---|---|---|
| `PAYMENT_PENDING` | confirmations/commitment below policy (`confirmations_below_policy`, `commitment_below_policy`) | wait and re-verify; nothing is wrong unless it stays pending past the intent TTL |
| `PAYMENT_FAILED` | `intent_expired`; provider `payment.failed` event | ask the buyer to re-initiate; the old intent cannot settle |
| `PAYMENT_REJECTED` | `quote_mismatch`, `unknown_plan`, `intent_not_pending`, amount/asset/recipient mismatch | if `quote_mismatch`, the client is stale; otherwise the payment did not match the intent |
| `PAYMENT_VERIFICATION_FAILED` | signature invalid, timestamp outside 300 s, invalid tx hash, `transaction_replay` | **do not retry blindly** — for replay, check the ledger for the existing settlement |
| `PAYMENT_NETWORK_MISMATCH` | RPC chain id ≠ intent `chainId`, or Solana genesis ≠ intent `genesisHash` | the buyer paid on the wrong network; recovery is manual (§9) |
| `INTEGRATION_UNAVAILABLE` | `fiat_provider_not_configured` | provision a provider adapter before enabling card payments |
| `NETWORK_UNAVAILABLE` | RPC unreachable (15 s timeout, one retry) | retry; escalate if the provider is down |

---

## 11. Daily reconciliation (operator)

There is now a **scheduled job**, `renewSubscriptionsDaily` (`functions/src/billing/renewals.ts`),
running **every day at 03:00 UTC**. It reconciles `active`, `trialing` and `past_due` rows and never
invents a renewal: a period advances only when the provider reports one. Per subscription it returns
one of `renewed | past_due | suspended | none | failed`; a configuration problem means "no probe", not a
fabricated renewal.

What it does:

1. `canceled` / `expired` → `none` (no work).
2. `active` / `trialing` → probe the provider; unpaid or unreachable → `past_due` + dunning + notification.
3. `past_due` → if the grace window (`GRACE_PERIOD_DAYS = 7` from `dunning.startedAt`) has elapsed →
   `suspended` + `revokePaidEntitlements` + notification.
4. `pendingChange` whose `effectiveAtMs` has passed → apply the plan change.

### 11.1 The daily checklist

1. **Event log sweep.** Count `fiat_webhook_event` rows by status. `FAILED` rows are the queue: each one
   had a verified signature and threw, so the provider will retry — check that it did, and that
   `attempts` is advancing. A `FAILED` row that is not retried within the provider's window is a lost
   payment.
2. **`IGNORED` review.** `IGNORED` is terminal and deliberate (e.g. an event that arrived before the
   invoice it needs). Confirm each is genuinely irrelevant; an `IGNORED` payment event that should have
   settled is a P1.
3. **Ledger ↔ intent.** Every `payment_transactions` row with `kind` absent should have an intent in
   `SETTLED` whose `settledTransactionId` matches. A `SETTLED` intent with no ledger row is
   `INTERNAL_ERROR` state — do not re-grant.
4. **Subscriptions.** Every paying org has `currentPeriodEndMs` in the future, or a `pendingChange`, or a
   `dunning` record explaining why not.
5. **Dunning cadence.** For each `past_due`, check `dunning.step` advanced on the `[0, 3, 7]` offsets and
   that `nextAttemptAtMs` is in the future. A `past_due` with no dunning record is a state-machine bug.
6. **Suspension audit.** Each `suspended` org should show one `subscription.suspended` audit event and
   its paid keys revoked, with `knowledge.storage` still `active`.
7. **Record the run.** Date, counts (events by status, renewals, suspensions, mismatches), and any P1.

## 12. Metering (how quota is actually consumed)

`functions/src/lib/metrics.ts` is the registry. Authority is per metric, not global:

| Metric | Authority | Cap per period |
|---|---|---|
| `inference.tokens`, `inference.runs` | **server** | — |
| `local.inference.tokens` | client, capped | 5 000 000 |
| `local.inference.runs` | client, capped | 20 000 |
| `documents.uploaded` | client, capped | 1 000 |
| `documents.bytes` | client, capped | 500 000 000 |
| `sync.operations` | client, capped | 100 000 |
| `agent.runs`, `agent.steps` | server | — |
| `workflow.runs`, `workflow.steps` | server | — |
| `storage.bytes`, `knowledge.chunks` | server | — |

`assertClientMayReport(metric)` refuses a client report for any server-authoritative metric; only the
local runtime knows its own counts, which is why those five are client-authoritative **and capped**.

---

## 13. Subscription lifecycle and dunning (implemented)

**This section replaces an earlier "not implemented" line.** The state machine shipped after the first
version of this document; the constants below are read from
`functions/src/billing/subscription-state.ts` digit-for-digit.

### 13.1 States and the persisted projection

```
trialing → active → past_due → suspended → canceled
                      ↑ ↓ (dunning step, payment recovered)
                                  suspended → expired (lapsed)
```

Six states (`SUBSCRIPTION_STATES`): `trialing`, `active`, `past_due`, `suspended`, `canceled`, `expired`.
`canceled` and `expired` are terminal (no outgoing edges).

`PERSISTED` is the normative projection — every state must decide all three columns, so a new state
cannot be added without deciding them:

| State | `status` written | `entitlementsActive` | Notification | Meaning |
|---|---|---|---|---|
| `trialing` | `trialing` | **true** | — | full access, no charge yet |
| `active` | `active` | **true** | — | paid and current |
| `past_due` | `past_due` | **true** | `payment_failed` | payment failed, inside grace |
| `suspended` | `suspended` | **false** | `subscription_suspended` | grace expired, paid features revoked |
| `canceled` | `canceled` | **false** | — | ends at period end |
| `expired` | `expired` | **false** | — | lapsed without renewal |

An illegal transition throws `SYNC_CONFLICT` / `illegal_subscription_transition` with `{from,to}` — the
state machine is enforced, not advisory.

### 13.2 Grace and dunning constants

| Constant | Value | Meaning |
|---|---|---|
| `GRACE_PERIOD_DAYS` | **7** | days of retained access, measured from **the first failure** (`dunning.startedAt`), not from the period end |
| `DUNNING_OFFSETS_DAYS` | **`[0, 3, 7]`** | attempts on the failure day, day 3, day 7 |
| `MAX_DUNNING_STEP` | **2** | `DUNNING_OFFSETS_DAYS.length - 1`; `dunningStepFor(failures)` is capped here |

The grace window starts at the first failure because the period end has already passed by then — a
customer whose renewal fails on the 1st does not keep access until the 8th *after* the period, they keep
it for seven days from the failure.

### 13.3 What each transition does

| Transition | Reason | Effect on entitlements | Notification |
|---|---|---|---|
| `trialing → active` | `trial_converted` | plan entitlements granted | — |
| `trialing/active → past_due` | `trial_payment_failed` / `payment_failed` | **kept active**; `dunning` written | `payment_failed` with the next attempt time |
| `past_due → past_due` | `dunning_step` | kept active; `step`/`offsetDays` advance | — |
| `past_due → active` | `payment_recovered` | kept/restored | — |
| `past_due → suspended` | `grace_expired` | **revoked** (see 13.4) | `subscription_suspended` |
| `suspended → active` | `payment_recovered` | restored by `grantPlanEntitlements` | — |
| `suspended → expired` | `lapsed` | stays revoked | — |
| `* → canceled` | `canceled` | revoked at `revokeAtMs` (the period end), not immediately | — |

### 13.4 Suspension revocation set

`revokePaidEntitlements` (`functions/src/billing/entitlements-sync.ts`) revokes every active **paid**
capability key:

`intelligence.local`*, `intelligence.cloud`, `intelligence.multimodal`, `knowledge.semantic_search`,
`documents.advanced`, `agents.create`*, `agents.execute`, `workflows.create`, `workflows.execute`,
`integrations.connect`, `analytics.advanced`, `organization.members`, `organization.audit`,
`enterprise.sso`, `payments.crypto`

with two deliberate exceptions:

- **`knowledge.storage` is kept** (`SUSPENSION_KEEP_KEYS = ["knowledge.storage"]`), reduced to read-only
  access. Suspension removes the ability to buy more storage or run new work; it does not hold a
  customer's documents hostage.
- **Free-tier keys are never touched** (`FREE_TIER_ENTITLEMENTS`: `intelligence.local` quota,
  `knowledge.storage` quota, `agents.create` quota). A suspended customer keeps the same local-model
  allowance a free user has, because those grants are seeded on organization creation, not sold.

(`*` a key appears both as a paid plan key and in the free tier; the free-tier grant survives, the paid
grant is revoked.)

---

## 14. Proration

`functions/src/billing/proration.ts`, integer minor units only — no float ever touches money.

```
periodMs       = periodEndMs − periodStartMs
remainingMs    = periodEndMs − clamp(now, periodStart, periodEnd)
deltaMinor     = toPriceMinor − fromPriceMinor
prorationMinor = round_half_up(deltaMinor × remainingMs / periodMs)
```

Implemented with `BigInt` (`(abs(n) * 2 + d) / (2d)`), clamped to the safe-integer range
(`proration_overflow` on breach), and it returns `remainingBasisPoints` for display/audit. Sign
convention: **positive = the customer owes money (upgrade), negative = credit owed (downgrade)**. The
module records a figure; it does not move money.

| Change | Behaviour | Who may call |
|---|---|---|
| Upgrade (`immediate: true`, higher price) | applied immediately with the prorated charge recorded on `subscriptions.proration` | **org owner** or **platform admin** (`AUTH_DENIED` / `owner_or_platform_admin_required` for anyone else) |
| Downgrade | written to `pendingChange { planKey, effectiveAt, effectiveAtMs, requestedAt, requestedBy }` and applied at period end by the daily job | same |

`changeSubscription({ orgId, planId, immediate })` — `immediate` defaults to `false`; an upgrade with
`immediate: false` is still scheduled, so the caller must ask for the behaviour they want.

---

## 15. Stripe adapter

`functions/src/payments/fiat/stripe.ts`. Registered alongside the reference `hmac` adapter, so a
provider-agnostic webhook routes on `AURELITH_FIAT_PROVIDER`.

### 15.1 Signature verification

`t=<unix-seconds>,v1=<hex>[,v1=<hex>…]`; the signed payload is `` `${t}.${rawBody}` ``; HMAC-SHA256;
compared with `timingSafeEqual`; **multiple `v1` values accepted** so a secret rotation can overlap;
timestamps outside **±300 s** (`STRIPE_TOLERANCE_SECONDS = 300`) rejected in **both** directions
(a future timestamp is as suspicious as an old one).

### 15.2 Event normalisation

| Stripe type | Internal kind |
|---|---|
| `checkout.session.completed` | `checkout_completed` |
| `invoice.paid` | `invoice_paid` |
| `invoice.payment_failed` | `invoice_payment_failed` |
| `customer.subscription.created` | `subscription_created` |
| `customer.subscription.updated` | `subscription_updated` |
| `customer.subscription.deleted` | `subscription_deleted` |
| `charge.refunded` | `charge_refunded` |
| anything else | `unknown` — recorded and acknowledged with 200, never a 500 |

Fields are read defensively (`metadata.orgId` → `client_reference_id` → `subscription_details.metadata.orgId`;
`amount_paid` → `amount_total` → `amount_due` → `amount`), so one provider schema change degrades a field
rather than the whole event.

### 15.3 Outbound calls

- **Idempotency key is mandatory** on every create-style POST (`createCustomer`, checkout, refund);
  the type requires it, so a caller cannot forget.
- One network chokepoint (`stripeFetch`): **10 s timeout**, **2 attempts** on 5xx/timeout, 429 and 5xx
  treated as retryable, bounded at 3 attempts regardless of what a caller passes.
- **`ConfigurationError` before any network call** when `AURELITH_STRIPE_SECRET_KEY` is absent — the
  adapter fails loudly and locally rather than timing out against a provider it cannot authenticate to.

### 15.4 Inbound webhook

- No `AURELITH_FIAT_PROVIDER` or `AURELITH_FIAT_WEBHOOK_SECRET` → **503 naming the exact missing
  environment variable** (`missingEnv` in the body), because a 500 tells the operator nothing.
- Bad signature → **401**, nothing processed, no event-log row.
- Duplicate delivery → **200** with `{duplicate: true}` and no reprocessing (deterministic log id).
- Unknown type → **200**, recorded as `IGNORED`.

---

## 16. Remaining limitations (stated, not omitted)

| Item | Reality |
|---|---|
| **Tax / VAT** | `taxMinor` is `null` and `taxStatus` is `unknown` until a provider calculates it; zero is never fabricated |
| **Refund automation** | fiat refund records/provider calls exist; crypto treasury execution and full post-refund entitlement reconciliation remain incomplete |
| **PDF invoices** | JSON receipts exist for paid invoices; PDF rendering is not implemented |
| **ERC-721 / ERC-1155** | `erc20Abi` transfers only |
| **EIP-712 / permit / meta-transactions** | verification reads a mined transaction only |
| **Seat-based pricing** | seat limits are stored but not fully enforced at invitation acceptance |
| **Push notifications** | per-event push fan-out is implemented; live FCM delivery still requires credentials |
| **Live provider verification** | no live Stripe call was made in this environment; unit tests inject `fetch` and the webhook path is tested through the HMAC adapter |

---

## 17. Contract drift — resolved in Rev 1.3

The four drift rows from the first version of this document were **documentation defects**, and
`docs/DATABASE.md` now states the implemented shapes:

| Was | Now |
|---|---|
| `payment_intents.status ∈ created\|pending\|requires_action\|succeeded\|failed\|expired` | **`PENDING\|SETTLED\|FAILED\|EXPIRED`**, documented with a pre-production migration note (§3.17) |
| entitlements wrote `featureKey` / `value` / `quota: {key,units}` | **`key` / `status` / `source` / `planId` / `quotaRemaining`** (§3.18) — the *plan* carries `quota`, the *grant* carries `quotaRemaining` |
| entitlement lookups "cached in memory ≤ 60 s" | **no cache**; recomputed per request, with the performance implication stated (§3.18, `docs/ARCHITECTURE.md` §2) |
| `payment_transactions.status ∈ seen\|confirming\|confirmed\|reorged\|failed` | ledger rows are **`SETTLED` \| `REFUNDED`**; webhook rows are **`RECEIVED\|PROCESSED\|IGNORED\|FAILED`** (§3.17) |

No code changed for this: the code was right and the contract was behind. The single pre-production
migration is fixture renaming (no deployed tenant, no production data).
