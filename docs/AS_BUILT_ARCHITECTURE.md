# AURELITH — As-Built Architecture

**Reconciled 2026-11-27 with `apps/web/src`, `functions/src`, Firestore/Storage rules and deployment workflows.**
This document describes implemented code. Live provider credentials and production deployment remain external blockers.

## 1. System context

```mermaid
flowchart LR
  User[User] --> Web[Next.js App Router]
  Web --> Auth[Firebase Auth]
  Web --> Firestore["Firestore"]
  Web --> Storage["Cloud Storage"]
  Web --> Callables[Cloud Functions callables]
  Web --> AI[Firebase AI Logic]
  Web --> Local[Browser Prompt API]
  Callables --> Firestore
  Callables --> Storage
  Callables --> Vertex[Vertex AI]
  Callables --> Vision[Cloud Vision]
  Callables --> Speech[Speech / TTS]
  Callables --> Stripe[Stripe]
  Callables --> Chains[EVM / Solana RPC]
  Callables --> OAuth[OAuth / OIDC providers]
  Callables --> Mail[SMTP]
  Callables --> FCM[FCM]
```

## 2. Application architecture

```mermaid
flowchart TD
  Routes[apps/web/src/app] --> Components[React components]
  Components --> Repos[apps/web/src/lib/data repositories]
  Components --> Inference[HybridInferenceClient]
  Repos --> SDK[Firebase web SDK]
  Repos --> Cache["IndexedDB cache / outbox"]
  SDK --> Rules[Firestore / Storage rules]
  Inference --> Local[Local adapter]
  Inference --> Cloud[Firebase AI Logic adapter]
  Inference --> Meter[Execution recorder]
  Meter --> Functions[functions/src]
  Functions --> Domain[Domain modules]
  Domain --> Admin[Firebase Admin SDK]
  Admin --> Firestore["Firestore"]
  Admin --> Bucket["Storage"]
  Domain --> Adapters[Provider adapters]
```

## 3. Browser hybrid inference

```mermaid
sequenceDiagram
  participant UI as Intelligence page
  participant H as HybridInferenceClient
  participant R as Router
  participant M as Execution recorder
  participant L as Local adapter
  participant F as Firebase AI Logic
  UI->>H: prompt + model + policy
  H->>R: route request
  R-->>H: provider + fallback ladder
  H->>M: begin execution
  M->>Functions: reserve quota
  Functions-->>M: reservation or refusal
  alt local selected
    H->>L: prompt / promptStreaming
    L-->>H: output or LOCAL_MODEL_NOT_READY
  else cloud selected
    H->>F: generateContentStream
    F-->>H: stream + provider usage
  end
  H->>M: complete success/failure/cancel
  M->>Functions: commit no less than reservation
```

## 4. Local/cloud fallback

```mermaid
flowchart TD
  Request[Inference request] --> Policy{Policy permits target}
  Policy -- no --> Deny[AUTH_DENIED]
  Policy -- yes --> Entitlement{Entitlement and quota available}
  Entitlement -- no --> Quota[ENTITLEMENT_DENIED or QUOTA_EXCEEDED]
  Entitlement -- yes --> Reserve[Reserve server floor]
  Reserve --> Local{Try local first}
  Local -- ready --> Output[Stream output]
  Local -- unavailable --> Cloud{Cloud permitted}
  Cloud -- yes --> Firebase[Firebase AI Logic]
  Cloud -- no --> Failure[MODEL_UNAVAILABLE]
  Firebase -- transient failure --> Retry[Bounded retry]
  Retry --> Firebase
  Firebase -- success --> Output
  Output --> Settle[Commit max reported or reserved tokens]
```

## 5. Agent orchestration

```mermaid
flowchart LR
  Start[startAgentRun] --> Auth[Membership + agents.execute]
  Auth --> Plan[Caller plan or governed model planner]
  Plan --> Budget[Step and tool budgets]
  Budget --> Runtime[Agent runtime]
  Runtime --> Authz[Reauthorize each tool]
  Authz --> Approval{Human approval required}
  Approval -- yes --> Pause[AWAITING_APPROVAL]
  Pause --> Decide[Admin approve or deny]
  Decide --> Runtime
  Approval -- no --> Tool[Tool execution]
  Tool --> Verify[Output verification]
  Verify --> Complete[COMPLETED or FAILED]
```

## 6. Tool authorization

```mermaid
sequenceDiagram
  participant Model as Planner / model
  participant Runtime as Agent runtime
  participant Registry as Tool registry
  participant Authz as Authorization service
  participant Tool as Server tool
  Model->>Runtime: requested tool + input
  Runtime->>Registry: resolve tool contract
  Registry-->>Runtime: schema + permissions + environment
  Runtime->>Authz: caller + org + tool + resource
  Authz-->>Runtime: allow or deny
  alt denied
    Runtime->>Runtime: record AGENT_PERMISSION_DENIED
  else allowed
    Runtime->>Tool: validated input
    Tool-->>Runtime: validated output
    Runtime->>Runtime: audit + checkpoint
  end
```

## 7. Knowledge ingestion

```mermaid
flowchart TD
  Upload[Metadata created before bytes] --> Object[Storage object finalized]
  Object --> Trigger[onDocumentObjectFinalized]
  Trigger --> Tenant[Validate document and path org]
  Tenant --> Egress[Read collection egress]
  Egress --> Parse[PDF / DOCX / TXT / MD / CSV / XLSX]
  Parse --> OCR[Cloud Vision only for allow-cloud]
  Parse --> Chunk[Deterministic chunks]
  Chunk --> Embed[Vertex embeddings only for allow-cloud]
  Embed --> Index["knowledge_chunks / indexes"]
  Index --> Usage[Storage and processing metering]
```

## 8. RAG retrieval

```mermaid
sequenceDiagram
  participant Caller as Authenticated caller
  participant API as retrieveKnowledge
  participant ACL as Document / collection ACL
  participant DB as Firestore chunks
  participant Rank as BM25 / cosine / reranker
  Caller->>API: org + query + mode
  API->>ACL: authorize collection/documents
  API->>DB: bounded candidate query
  DB-->>API: candidate chunks
  API->>ACL: filter every candidate
  API->>Rank: lexical, semantic or hybrid ranking
  Rank-->>API: ranked chunks + citations
  API->>API: aggregate egress policy
  API-->>Caller: results, citations, degradation reason
```

## 9. Offline synchronization

```mermaid
flowchart TD
  Write[User write] --> Transport[Firestore transport]
  Transport -- success --> Cache[Update IndexedDB cache]
  Transport -- network failure --> Outbox["Durable outbox"]
  Outbox --> Mount[Replay on mount]
  Outbox --> Online[Replay on online event]
  Mount --> Epoch{Actor and session generation match}
  Online --> Epoch
  Epoch -- no --> Drop[Drop stale row]
  Epoch -- yes --> Replay[Ordered idempotent replay]
  Replay --> Retry[Retry transient failure]
  Replay --> Permanent[Record permanent failure]
```

Browser Background Sync registration is not implemented; mount/reconnect replay is the current path.

## 10. Identity and authorization

```mermaid
flowchart TD
  Login[Firebase Auth] --> Token[Verified ID token]
  Token --> Claims[Email / platformAdmin / MFA / auth_time]
  Claims --> Caller[resolveCaller]
  Caller --> Memberships["Active memberships"]
  Caller --> Roles["Custom roles"]
  Caller --> Permissions[System + custom permission union]
  Permissions --> Policy[Published organization policy]
  Policy --> MFA[Recent MFA when required]
  MFA --> Callable[Authorized callable]
  Callable --> Rules[Defense-in-depth Firestore rules]
```

## 11. Multi-tenant data model

```mermaid
flowchart TD
  User["users/{uid}"] --> Membership["organizations/{orgId}/memberships/{uid}"]
  Membership --> Org["organizations/{orgId}"]
  Org --> Projects[projects]
  Org --> Conversations[conversations / messages]
  Org --> Knowledge[collections / documents / chunks]
  Org --> Agents[agents / versions / runs]
  Org --> Workflows[workflows / versions / runs]
  Org --> Commerce[subscriptions / invoices / entitlements]
  Org --> Audit[audit_events]
  Org --> Integrations[integrations / deliveries]
  Org --> Exports[export_tasks]
```

Every organization-owned record carries `orgId`; server authorization and rules verify membership rather than trusting the browser-supplied tenant.

## 12. API and integration boundaries

```mermaid
flowchart LR
  Web[Web client] --> Callable[Firebase callables]
  Web --> Firestore[Direct permitted reads/writes]
  Callable --> OAuth[OAuth / OIDC]
  Callable --> Secret[Secret Manager]
  Callable --> HTTP[Manual-redirect SSRF guard]
  Callable --> Queue[integration_deliveries]
  Queue --> Breaker[Circuit breaker]
  Queue --> Signed[Signed webhook POST]
  External[External providers] --> Webhook[Verified inbound webhooks]
```

No `/api/v1` REST façade is deployed.

## 13. Subscription lifecycle

```mermaid
stateDiagram-v2
  [*] --> trialing
  trialing --> active: paid / verified trial
  active --> past_due: payment failed
  past_due --> active: payment recovered
  past_due --> suspended: grace expired
  active --> canceled: cancellation
  canceled --> expired: period ends
  suspended --> active: reactivation
  active --> active: plan change
```

## 14. Fiat payment lifecycle

```mermaid
sequenceDiagram
  participant UI as Billing UI
  participant API as Commerce callable
  participant Stripe as Stripe
  participant WH as fiatWebhook
  participant DB as Firestore
  UI->>API: create checkout / portal
  API->>Stripe: hosted session
  Stripe-->>UI: redirect
  Stripe->>WH: signed event
  WH->>WH: raw-body signature + timestamp
  WH->>DB: deterministic claim / lease
  WH->>DB: validate amount, currency, status
  WH->>DB: invoice + subscription + entitlements
```

## 15. Ethereum payment lifecycle

```mermaid
sequenceDiagram
  participant UI as Wallet UI
  participant API as createPaymentIntent
  participant Chain as EVM RPC
  participant Verify as verifyEvmPayment
  participant DB as Firestore
  UI->>API: plan + chain + asset
  API-->>UI: frozen recipient / amount / expiry
  UI->>Chain: sign and broadcast transaction
  UI->>Verify: intent + tx hash
  Verify->>Chain: independent observation
  Verify->>Verify: network / asset / recipient / amount / confirmations
  Verify->>DB: atomic ledger + invoice + subscription + entitlements
```

## 16. Solana payment lifecycle

```mermaid
sequenceDiagram
  participant UI as Wallet UI
  participant API as createPaymentIntent
  participant Chain as Solana RPC
  participant Verify as verifySolanaPayment
  participant DB as Firestore
  UI->>API: plan + cluster + asset
  API-->>UI: frozen recipient / amount / expiry
  UI->>Chain: sign and submit transaction
  UI->>Verify: intent + signature
  Verify->>Chain: independent transaction / balance-delta observation
  Verify->>Verify: cluster / mint / recipient / amount / commitment
  Verify->>DB: atomic ledger + invoice + subscription + entitlements
```

## 17. Entitlement lifecycle

```mermaid
stateDiagram-v2
  [*] --> active: grant / verified payment
  active --> revoked: admin revocation
  active --> expired: time or quota exhausted
  active --> revoked: higher plan superseded
  revoked --> active: explicit regrant
  expired --> active: renewal
```

## 18. Deployment topology

```mermaid
flowchart TD
  Tag[Approved release tag] --> CI[Successful CI]
  CI --> Approval[GitHub production Environment]
  Approval --> Backup[Firestore export + Storage copy]
  Backup --> Rules[Rules / indexes / Storage rules]
  Rules --> Functions[Cloud Functions]
  Functions --> Hosting[Firebase App Hosting]
  Hosting --> Smoke[Authenticated + public smoke]
  Smoke --> Observe[15-minute observation]
  Observe --> Evidence[Uploaded release evidence]
```

## 19. Security threat model

```mermaid
flowchart TD
  Actor[Untrusted client / model / provider] --> Input[Input boundary]
  Input --> Validate[Zod + size/type limits]
  Validate --> Auth[Verified identity]
  Auth --> Tenant[Membership + tenant binding]
  Tenant --> Policy[RBAC + organization policy + MFA]
  Policy --> Tool[Tool authorization]
  Tool --> Egress[SSRF + collection egress controls]
  Egress --> Audit[Audit + rate limits]
  Audit --> Response[Redacted error or authorized result]
```

## 20. Failure and recovery architecture

```mermaid
flowchart TD
  Failure[Operation failure] --> Classify[Stable error taxonomy]
  Classify --> Retryable{Retryable}
  Retryable -- yes --> Retry[Bounded retry / backoff]
  Retryable -- no --> Recover[User recovery action]
  Retry --> Circuit[Circuit breaker / quota release]
  Circuit --> Checkpoint[Durable checkpoint]
  Checkpoint --> Resume[Resume or cancel]
  Recover --> Export[Export / restore / reauthenticate]
  Resume --> Audit[Audit outcome]
```
