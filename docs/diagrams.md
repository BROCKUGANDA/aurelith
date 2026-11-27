# AURELITH — Diagrams

Status: mixed target and as-built diagrams. Diagrams showing `/api/v1`, `packages/*`, Firebase
Hosting or generic Cloud Run SSR are target-state only. The deployed topology is App Hosting +
Cloud Functions + Firestore/Storage/Auth as recorded in `DEPENDENCY_MAP.md`.

---

## 1. System context

```mermaid
flowchart LR
    U1["Individual / Professional"]
    U2["Team member / Owner"]
    U3["Enterprise admin"]
    U4["Platform admin (AI Azimara)"]

    S["AURELITH<br/>hybrid intelligence workspace"]

    G["Firebase AI Logic / Gemini"]
    F["Firebase Auth · Firestore · Storage · Functions"]
    P["Payment provider (fiat)"]
    E["EVM RPC / indexer"]
    SO["Solana RPC"]
    I["Third-party integrations<br/>Slack · GitHub · HTTP"]

    U1 --> S
    U2 --> S
    U3 --> S
    U4 --> S

    S --> F
    S --> G
    S --> P
    S --> E
    S --> SO
    S --> I

    S -.-> L["On-device model<br/>(WebGPU / WASM)"]
```

The on-device model is inside the user's browser, not a service: it is drawn dashed to make that
explicit.

---

## 2. Application architecture

```mermaid
flowchart TB
    subgraph presentation["Presentation (CSR)"]
        R["Next.js App Router"]
        DS["design-system + glyphs"]
        Q["TanStack Query"]
        Z["Zustand (UI state)"]
        DX["Dexie (offline queue/cache)"]
    end

    subgraph edgeserver["Server execution (SSR / route handlers / functions)"]
        API["/api/v1 route handlers"]
        CTX["RequestContext<br/>authn · tenant · permissions"]
        POL["Policy engine"]
        UC["Use cases (application)"]
    end

    subgraph domain["Domain (pure)"]
        D1["Identity · Organizations"]
        D2["Inference · Models"]
        D3["Knowledge · Documents"]
        D4["Agents · Orchestration"]
        D5["Workflows · Integrations"]
        D6["Billing · Payments · Entitlements · Usage"]
        D7["Audit · Administration"]
    end

    subgraph infra["Infrastructure + integration"]
        FS["Firestore repositories"]
        ST["Cloud Storage"]
        AI["AI Logic adapter"]
        PAY["Payment rails (fiat / EVM / Solana)"]
        INT["Integration adapters"]
    end

    R --> Q
    R --> Z
    R --> DX
    R --> DS
    R --> API
    API --> CTX --> POL --> UC
    UC --> domain
    UC --> FS
    UC --> ST
    UC --> AI
    UC --> PAY
    UC --> INT
    FS --> DB[("Firestore")]
    ST --> B[("Buckets")]
```

---

## 3. Hybrid inference (sequence)

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (CSR)
    participant A as API /inference
    participant R as Router
    participant P as Policy gate
    participant L as Local worker
    participant G as AI Logic
    participant F as Firestore

    C->>A: POST /api/v1/inference (Idempotency-Key)
    A->>A: verify ID token + App Check
    A->>F: resolve membership(orgId, uid)
    F-->>A: roleIds, permissions, policyVersion
    A->>P: entitlement + domain policy check
    P-->>A: allowed, effectiveDomain
    A->>R: route(taskClass, capabilityProfile, policy)
    R-->>A: decision = hybrid
    A->>F: write inference_execution (status=running, decisionInputs)
    A->>L: plan locally (short context)
    L-->>A: draft + confidence
    alt confidence below floor or context overflow
        A->>G: escalate with assembled context
        G-->>A: stream tokens
    else local sufficient
        A-->>C: stream tokens (domain=local)
    end
    A->>F: finalize execution (status, tokens, cost, fallbackReason)
    A->>F: append usage_event
    A-->>C: done (executionId, usage, cost)
```

---

## 4. Local ↔ cloud fallback (sequence)

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as API
    participant R as Router
    participant G as Cloud provider
    participant L as Local model

    C->>A: request (domain = auto)
    A->>R: decide
    R->>G: attempt cloud
    alt provider 5xx or timeout inside budget
        G--xR: CLOUD_MODEL_UNAVAILABLE
        R->>L: is local ready and permitted?
        alt local ready
            L-->>R: tokens
            R-->>A: response (domain=local, fallbackReason=provider_unavailable)
            A->>A: write audit inference.fallback + badge state
        else local not ready
            R-->>A: LOCAL_MODEL_NOT_READY
            A-->>C: error with install/warm action
        end
    else cloud ok
        G-->>R: tokens
        R-->>A: response (domain=cloud)
    end
    A-->>C: terminal result
```

The fallback is *observable*: the response carries `fallbackReason`, the UI changes the domain badge,
and an audit event is written. Silent fallback is a defect.

---

## 5. Agent orchestration

```mermaid
flowchart TB
    START(["Run requested<br/>agentVersion pinned"]) --> AUTH{"Authorization<br/>agent policy ∩ org policy ∩ user"}
    AUTH -- denied --> DENY["run = failed<br/>AGENT_PERMISSION_DENIED"]
    AUTH -- allowed --> PLAN["step: plan"]
    PLAN --> CAPS{"step cap / wall clock /<br/>cost cap reached?"}
    CAPS -- yes --> TIMEOUT["run = failed<br/>AGENT_TIMEOUT"]
    CAPS -- no --> TOOL{"next action is a tool?"}
    TOOL -- no --> OBS["step: observe"]
    TOOL -- yes --> APPR{"approval required?"}
    APPR -- yes --> WAIT["run = paused<br/>AgentApprovalRequested"]
    WAIT --> DEC{"decision"}
    DEC -- rejected --> STOP["run = failed"]
    DEC -- expired --> TIMEOUT
    DEC -- approved --> EXEC
    APPR -- no --> EXEC["step: tool<br/>authorization predicate"]
    EXEC --> OBS
    OBS --> VER{"verifier passes?"}
    VER -- no, replan --> CAPS
    VER -- yes --> DONE(["run = completed<br/>verifierVerdict"])
    VER -- fatal --> FAIL["run = failed<br/>AGENT_EXECUTION_FAILED"]
```

---

## 6. Tool authorization

```mermaid
flowchart LR
    CALL["Tool call proposed<br/>(key + args)"] --> REG{"registered tool<br/>with predicate?"}
    REG -- no --> REJECT1["deny: unregistered"]
    REG -- yes --> A1{"agent version<br/>allows tool?"}
    A1 -- no --> REJECT2["deny: denied.by=agent"]
    A1 -- yes --> A2{"org policy<br/>allows tool?"}
    A2 -- no --> REJECT3["deny: denied.by=org"]
    A2 -- yes --> A3{"user holds<br/>required permission?"}
    A3 -- no --> REJECT4["deny: denied.by=user"]
    A3 -- yes --> EGR{"effectful and<br/>egress policy blocks?"}
    EGR -- yes --> REJECT5["deny: egress"]
    EGR -- no --> APPR{"approval required?"}
    APPR -- yes --> PEND["await approval<br/>(single use, TTL)"]
    APPR -- no --> RUN["execute with<br/>idempotency key"]
    PEND --> RUN
    REJECT1 --> LOG["audit agent.run.denied<br/>+ step status=denied"]
    REJECT2 --> LOG
    REJECT3 --> LOG
    REJECT4 --> LOG
    REJECT5 --> LOG
```

An unregistered tool cannot be added to an agent: registration requires a predicate, and the
predicate is what this diagram evaluates.

---

## 7. Knowledge ingestion

```mermaid
flowchart TB
    UP["Upload / document ready"] --> VAL{"magic bytes + size<br/>+ type allowed?"}
    VAL -- no --> REJ["status = rejected<br/>DOCUMENT_INVALID / TOO_LARGE"]
    VAL -- yes --> Q["quarantine object"]
    Q --> EX["extract text + spans<br/>(native / OCR planned)"]
    EX -- fail --> FAIL["status = failed<br/>stage=extract"]
    EX --> CH["structure-aware chunking<br/>maxTokens/overlap"]
    CH --> EMB["embed (embedder version)"]
    EMB -- fail --> FAIL2["status = failed<br/>stage=embed"]
    EMB --> IDX["write chunks with indexId<br/>build vector + keyword index"]
    IDX --> READY["index status = ready"]
    READY --> SWAP["collection.activeIndexId = new"]
    SWAP --> GC["old index retained until<br/>queryable, then retired"]
```

Re-ingest with a new embedder creates a **new** `indexId`; the previous index keeps serving reads
until the new one is ready.

---

## 8. RAG retrieval

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as API /knowledge/retrieve
    participant Z as Authorizer
    participant S as Search (vector + keyword)
    participant F as Firestore

    C->>A: query, collectionIds, topK, maxContextTokens
    A->>Z: filter by membership + collection access + egress
    Z-->>A: allowed collection set (deny-by-default)
    A->>S: hybrid search over allowed collections
    S->>F: vector query + keyword query
    F-->>S: candidates with scores
    S-->>A: ranked candidates
    A->>A: apply token budget, drop below-floor chunks
    A-->>C: chunks + contextTokens + truncated + indexId
    Note over A: egress=local-only chunks are flagged<br/>and blocked at the inference boundary
```

Authorization filters apply **before** truncation, otherwise a denial becomes a silent relevance
bias.

---

## 9. Offline sync

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant C as Client
    participant DX as Dexie (queue)
    participant A as API
    participant F as Firestore

    U->>C: submit while offline
    C->>DX: enqueue {clientMessageId, payload, attempts}
    C-->>U: optimistic echo (pending)
    Note over C: offline banner; reload preserves queue
    C->>C: connectivity restored
    loop per queued entry
        C->>A: POST with clientMessageId (idempotency)
        alt accepted
            A->>F: write + audit
            A-->>C: 201 (serverVersion)
            C->>DX: remove entry
        else conflict
            A-->>C: 409 SYNC_CONFLICT (server version)
            C-->>U: diff + choose version
        else transient failure
            A-->>C: 503
            C->>DX: backoff, keep entry
        end
    end
```

---

## 10. Identity and authorization

```mermaid
flowchart TB
    REQ["Request"] --> T{"ID token present<br/>and valid?"}
    T -- no --> E401["AUTH_REQUIRED"]
    T -- yes --> AC{"App Check<br/>valid?"}
    AC -- no --> E403["APP_CHECK_FAILED"]
    AC -- yes --> BIND["bind RequestContext<br/>uid, traceId"]
    BIND --> ORG{"orgId claimed?"}
    ORG -- yes --> MEM{"membership active<br/>for uid in orgId?"}
    ORG -- no --> SINGLE{"exactly one<br/>active membership?"}
    SINGLE -- no --> E403B["AUTH_DENIED<br/>(ambiguous tenant)"]
    SINGLE -- yes --> MEM
    MEM -- no --> E403C["AUTH_DENIED"]
    MEM -- yes --> PERM{"permission holds<br/>(roles ∩ policy)?"}
    PERM -- no --> E403D["AUTH_DENIED + authz.denied audit"]
    PERM -- yes --> MFA{"action requires AAL2?"}
    MFA -- yes, not satisfied --> EMFA["MFA_REQUIRED"]
    MFA -- no / satisfied --> OK["authorized<br/>policyVersion pinned"]
```

---

## 11. Multi-tenant data model

```mermaid
erDiagram
    USERS ||--o{ MEMBERSHIPS : "has"
    ORGANIZATIONS ||--o{ MEMBERSHIPS : "contains"
    ORGANIZATIONS ||--o{ ROLES : "defines (custom)"
    ROLES }o--o{ PERMISSIONS : "composes"
    ORGANIZATIONS ||--o{ PROJECTS : "owns"
    PROJECTS ||--o{ CONVERSATIONS : "contains"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    PROJECTS ||--o{ DOCUMENTS : "contains"
    PROJECTS ||--o{ TASKS : "contains"
    ORGANIZATIONS ||--o{ COLLECTIONS : "owns"
    COLLECTIONS ||--o{ CHUNKS : "indexed into"
    COLLECTIONS ||--o{ INDEXES : "versioned by"
    DOCUMENTS ||--o{ CHUNKS : "produce"
    ORGANIZATIONS ||--o{ AGENTS : "owns"
    AGENTS ||--o{ AGENT_VERSIONS : "versions"
    AGENT_VERSIONS ||--o{ AGENT_RUNS : "pinned by"
    ORGANIZATIONS ||--o{ WORKFLOWS : "owns"
    WORKFLOWS ||--o{ WORKFLOW_VERSIONS : "versions"
    WORKFLOW_VERSIONS ||--o{ WORKFLOW_RUNS : "pinned by"
    ORGANIZATIONS ||--o{ INFERENCE_EXECUTIONS : "records"
    ORGANIZATIONS ||--o{ USAGE_EVENTS : "meters"
    ORGANIZATIONS ||--|| SUBSCRIPTIONS : "billed by"
    SUBSCRIPTIONS ||--o{ INVOICES : "generates"
    ORGANIZATIONS ||--o{ PAYMENTS : "initiates"
    PAYMENTS ||--o{ TRANSACTIONS : "settles via"
    ORGANIZATIONS ||--o{ ENTITLEMENTS : "granted"
    ORGANIZATIONS ||--o{ AUDIT_EVENTS : "audited"
    ORGANIZATIONS ||--o{ INTEGRATIONS : "connects"

    USERS {
        string uid PK
        string email
        bool analyticsOptOut
    }
    ORGANIZATIONS {
        string orgId PK
        string slug
        string plan
        int retentionDays
    }
    MEMBERSHIPS {
        string orgId PK
        string uid PK
        array roleIds
        string status
    }
    PAYMENTS {
        string intentId PK
        string rail
        int amountMinor
        string status
    }
    AUDIT_EVENTS {
        string eventId PK
        string action
        string prevHash
        string hash
    }
```

Every child document also carries an `orgId` field even when the path implies it — collection-group
queries and rules both depend on it.

---

## 12. API / integration boundaries

```mermaid
flowchart LR
    subgraph client["Client boundary"]
        B["Browser"]
    end
    subgraph ours["AURELITH controlled"]
        EDGE["Hosting + App Check"]
        API["/api/v1<br/>(bearer token only)"]
        FUNC["Cloud Functions<br/>(triggers, tasks)"]
        DB[("Firestore / Storage")]
        ADP["Adapters<br/>(ports)"]
    end
    subgraph external["External"]
        AI["AI Logic"]
        PAY["fiat provider"]
        CH1["EVM RPC"]
        CH2["Solana RPC"]
        INTG["Slack / GitHub / HTTP"]
    end

    B -->|HTTPS + ID token| EDGE --> API
    API --> DB
    API --> ADP
    FUNC --> DB
    ADP --> AI
    ADP --> PAY
    ADP --> CH1
    ADP --> CH2
    ADP --> INTG
    PAY -.->|webhook, signature verified| API
    CH1 -.->|confirmation poll| FUNC
    CH2 -.->|confirmation poll| FUNC
    INTG -.->|inbound webhook, verified| API
```

Third-party payload shapes stop at the adapter; they never reach domain types unconverted. Both
webhook arrows are verified (signature + timestamp window) before any business logic runs.

---

## 13. Subscription lifecycle

```mermaid
stateDiagram-v2
    [*] --> trialing: start trial
    trialing --> active: first payment settled
    trialing --> expired: trial ends unpaid
    active --> past_due: renewal payment failed
    past_due --> active: payment recovered
    past_due --> suspended: dunning exhausted
    suspended --> active: payment recovered
    suspended --> canceled: admin or owner cancels
    active --> canceled: cancel at period end
    canceled --> [*]: period ends (SubscriptionExpired.v1)
    active --> active: plan change (immediate or period end)
    expired --> active: resubscribe
```

Entitlement recomputation is triggered by every transition, not by the client. `past_due` keeps
access during dunning; `suspended` blocks writes but preserves data.

---

## 14. Fiat payment lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as API
    participant F as Firestore
    participant P as Fiat provider
    participant W as Webhook handler

    C->>A: POST /payments/intents {rail:fiat, amount, purpose}
    A->>F: create intent (amount frozen, expiresAt)
    A-->>C: intentId (+ provider client secret)
    C->>P: confirm payment (provider SDK)
    P-->>C: 3DS / result
    P->>W: webhook (signed, raw body)
    W->>W: verify signature + timestamp window
    W->>W: dedupe on providerEventId
    W->>F: match intent, recompute amount/currency
    alt exact match
        W->>F: intent=succeeded, transaction record
        W->>F: PaymentSettled.v1 → entitlements
        W-->>P: 200 accepted
    else mismatch
        W->>F: intent=failed (reason), alert
        W-->>P: 200 (no retry loop for a business rejection)
    end
```

---

## 15. Ethereum (EVM) payment lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant C as Client + wallet
    participant A as API
    participant F as Firestore
    participant R as EVM RPC / indexer
    participant V as Verifier (function)

    C->>A: POST /payments/intents {rail:evm, network:eip155:8453}
    A->>F: intent with quote {asset USDC, amountAtomic, recipient}
    A-->>C: intentId, quote, recipient, expiresAt
    C->>C: wallet shows server-built payload (human-readable)
    C->>R: submit transaction
    C-->>A: txHash
    A->>F: transaction status=seen
    loop until confirmations reached
        V->>R: getReceipt(txHash)
        R-->>V: logs, confirmations
        V->>F: update confirmations (real count)
    end
    alt exact match: asset, amountAtomic, recipient, network, confirmations >= threshold
        V->>F: transaction=confirmed, intent=succeeded
        V->>F: PaymentSettled.v1 → entitlement
    else mismatch or reorg
        V->>F: transaction=reorged|failed, intent=failed
        V->>F: alert + PAYMENT_NETWORK_MISMATCH
    end
```

---

## 16. Solana payment lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant C as Client + wallet
    participant A as API
    participant F as Firestore
    participant R as Solana RPC
    participant V as Verifier (function)

    C->>A: POST /payments/intents {rail:solana, network:solana:mainnet}
    A->>F: intent + quote + memo/reference
    A-->>C: intentId, reference, expiresAt
    C->>R: submit transfer with reference
    C-->>A: signature
    A->>F: transaction status=seen
    V->>R: getSignatureStatuses + getTransaction
    R-->>V: slot, confirmation status, memo
    V->>F: update confirmation status
    alt reference + amount + recipient match and status finalized
        V->>F: confirmed → intent=succeeded
    else mismatched reference or amount
        V->>F: intent=failed, alert
    end
```

Solana confirmation levels are recorded explicitly (`processed` / `confirmed` / `finalized`); the
grant threshold is `finalized` for money movement.

---

## 17. Entitlement lifecycle

```mermaid
stateDiagram-v2
    [*] --> derived: subscription or grant exists
    derived --> effective: evaluated per request
    effective --> effective: policyVersion / subscriptionVersion changes
    effective --> limited: usage reaches plan limit
    limited --> effective: period reset
    effective --> revoked: grant revoked / subscription expired / org suspended
    limited --> revoked: subscription suspended
    revoked --> effective: resubscribe or re-grant
    note right of effective
        Never cached longer than 60 s.
        Never trusted from the client.
        Every gated write re-checks.
    end note
```

---

## 18. Deployment topology

```mermaid
flowchart TB
    subgraph user["User"]
        BR["Browser"]
        MOB["Mobile web"]
    end
    subgraph edge["Edge"]
        H["Firebase Hosting<br/>SSR + CDN + HSTS + CSP"]
        AC["App Check<br/>(reCAPTCHA Enterprise)"]
    end
    subgraph gcp["Google Cloud (single primary region)"]
        RUN["SSR runtime<br/>(Cloud Run / Functions)"]
        FN["Cloud Functions<br/>triggers · callables · tasks"]
        AUTH["Identity Platform"]
        FS[("Firestore Native")]
        GCS[("Cloud Storage")]
        SM["Secret Manager"]
        RC["Remote Config"]
        TQ["Cloud Tasks + DLQ"]
        LOG["Cloud Logging / Monitoring"]
    end
    subgraph ext["External providers"]
        GEM["AI Logic / Gemini"]
        STRIPE["Fiat provider"]
        ETH["EVM RPC"]
        SOL["Solana RPC"]
    end

    BR --> H
    MOB --> H
    H --> AC --> RUN
    RUN --> AUTH
    RUN --> FS
    RUN --> GCS
    RUN --> GEM
    RUN --> SM
    FN --> FS
    FN --> GCS
    FN --> TQ
    FN --> STRIPE
    FN --> ETH
    FN --> SOL
    FN --> SM
    RUN --> RC
    RUN --> LOG
    FN --> LOG
```

`(planned)`: multi-region Firestore and a read replica. Today: one primary region, with backups
exported cross-region.

---

## 19. Security threat model

```mermaid
flowchart LR
    subgraph actors["Threat actors"]
        ATK["External attacker"]
        INS["Malicious insider"]
        AGT["Compromised agent config"]
        DEP["Supply chain"]
        ACC["Accidental misconfig"]
    end
    subgraph surfaces["Entry points"]
        S1["Sign-in / reset / OAuth"]
        S2["API routes (bearer + App Check)"]
        S3["Client SDK → rules"]
        S4["Uploaded documents / retrieved chunks"]
        S5["Webhooks (inbound)"]
        S6["Outbound URLs (integrations)"]
        S7["Agent tools"]
        S8["Build / dependencies"]
    end
    subgraph controls["Controls"]
        C1["MFA · rate limit · session rotation"]
        C2["membership ∩ policy ∩ permission"]
        C3["deny-by-default rules · field allowlists"]
        C4["untrusted-content envelope · approvals"]
        C5["signature + timestamp + dedupe"]
        C6["egress proxy · resolve-then-pin"]
        C7["per-call tool authorization · caps"]
        C8["lockfile · SBOM · release-age gate"]
        C9["CSP · sanitizer · Trusted Types"]
        C10["hash-chained audit · alerting"]
    end
    subgraph outcomes["Highest-impact outcomes"]
        O1["Account takeover"]
        O2["Cross-tenant access"]
        O3["Unauthorized money movement"]
        O4["Data exfiltration"]
        O5["Undetected insider action"]
    end

    ATK --> S1 --> C1
    ATK --> S2 --> C2
    ATK --> S3 --> C3
    ATK --> S5 --> C5
    INS --> S2 --> C10
    AGT --> S7 --> C7
    DEP --> S8 --> C8
    ACC --> S3 --> C3
    S4 --> C4
    S6 --> C6
    C9 --> S4
    C1 --> O1
    C2 --> O2
    C3 --> O2
    C5 --> O3
    C7 --> O3
    C4 --> O4
    C6 --> O4
    C10 --> O5
```

Full per-threat detail (asset, preconditions, detection, recovery, regression test) is the table in
`SECURITY.md` §3.

---

## 20. Failure and recovery

```mermaid
flowchart TB
    REQ["Request"] --> D1{"Dependency healthy?"}
    D1 -- Firestore down --> F1["serve cached read + stale banner<br/>writes fail loudly<br/>DATABASE_UNAVAILABLE"]
    D1 -- Storage down --> F2["documents unreadable<br/>processed text still available<br/>STORAGE_UNAVAILABLE"]
    D1 -- cloud model down --> F3{"local ready<br/>and permitted?"}
    F3 -- yes --> R1["fallback → local<br/>badge change + audit inference.fallback"]
    F3 -- no --> R2["queue or fail<br/>CLOUD_MODEL_UNAVAILABLE"]
    D1 -- auth down --> F4["existing sessions continue<br/>new sign-ins blocked<br/>maintenance page"]
    D1 -- quota exhausted --> F5["block before dispatch<br/>INFERENCE_QUOTA_EXCEEDED"]
    D1 -- webhook backlog --> F6["dedupe protects integrity<br/>scale consumers, DLQ overflow"]
    D1 -- all healthy --> OK["normal path"]

    R1 --> REC["record terminal status<br/>append usage + audit"]
    R2 --> REC
    F1 --> REC
    F2 --> REC
    F5 --> REC
    OK --> REC
    REC --> VERIFY["client reconciles<br/>server remains authoritative"]
```

Recovery principle: **degrade the feature, never the data.** No write is acknowledged before the
authoritative store confirms it, and every degradation is visible to the user.
