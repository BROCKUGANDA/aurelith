# AURELITH — Dependency Map

**Snapshot 2026-11-27.**

```mermaid
flowchart TD
  Identity[Identity / Auth / MFA / SSO] --> Organizations[Organizations]
  Organizations --> Memberships[Memberships / Roles / Teams / Policy]
  Memberships --> Authorization[Authorization / Entitlements / Usage]
  Memberships --> Projects[Projects / Tasks / Collaboration]
  Memberships --> Conversations[Conversations / Intelligence]
  Conversations --> Local[Local Prompt API]
  Conversations --> Cloud[Firebase AI Logic]
  Conversations --> Policy[Policy / Quota / Execution records]
  Memberships --> Knowledge[Knowledge / Documents / Multimodal]
  Knowledge --> Parsing[Parsing / OCR / Versions]
  Knowledge --> Retrieval[Embeddings / Fusion / Reranking]
  Knowledge --> Access[ACL / Egress / Citations]
  Memberships --> Agents[Agents / Orchestration / Tools]
  Agents --> Runtime[Planner / Runtime / Approvals / Audit]
  Memberships --> Workflows[Workflows / Schedules / Webhooks]
  Memberships --> Integrations[Integrations / Notifications]
  Memberships --> Commerce[Billing / Payments / Entitlements / Analytics]
```

## Trust boundaries

- Browser: presentation, local Prompt API, IndexedDB cache/outbox, wallet signing.
- Firebase callables: authenticated commands, tenant authorization, policy and entitlement enforcement.
- Firestore rules: deny-by-default resource access and field constraints.
- Server triggers/jobs: ingestion, reconciliation, notifications, payments, analytics and retention.
- External providers: Firebase AI Logic, Vertex, Cloud Vision, Speech/TTS, Stripe, OAuth providers, EVM/Solana RPC, SMTP and FCM.

## Authoritative state

- Firestore: organizations, policy, definitions, runs, billing, entitlements, audit and server-written operational records.
- Storage: documents, media, voice artifacts and exports.
- IndexedDB: local-first drafts, cached reads and durable pending operations; never authoritative for money or permissions.
