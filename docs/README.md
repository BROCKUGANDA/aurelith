# AURELITH — Engineering Documentation

Index of the specification set. Read in this order if you are new to the system: PRD → ARCHITECTURE →
DATABASE → API_CONTRACTS → SECURITY → DESIGN_SYSTEM, then the operational docs as your role requires.

**Status convention used across all documents:** `implemented` (exists in code), `partial`,
`planned` (specified, not built). Nothing in this set is a claim that unbuilt functionality exists,
and no document contains fabricated benchmarks, metrics, or screenshots. Where a specification and
the running code disagree, the code plus `PROJECT_STATE.md` are authoritative and this document set
must be corrected.

| Document | One-line description |
|---|---|
| [PRD.md](./PRD.md) | Product definition, six user categories, modules A–O with concrete acceptance criteria, non-goals. |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Domain-driven modular architecture: 24 bounded contexts, layer ownership, CSR/SSR/server-execution split, state-management ownership rules. |
| [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) | Token architecture, 6 themes, approved gradients, fluid type scale, 4 pt spacing, radii/elevation, motion tokens and reduced-motion policy, component inventory, glyph families. |
| [DATABASE.md](./DATABASE.md) | Firestore collection layouts with field types and owning context, required composite indexes, the tenant-isolation rule, deny-by-default rules policy. |
| [API_CONTRACTS.md](./API_CONTRACTS.md) | Contract template plus concrete contracts for inference, knowledge, agents, workflows, approvals, billing, payments, entitlement checks and metering; versioned event catalog. |
| [SECURITY.md](./SECURITY.md) | Layered controls (App Check → audit), risk-ranked threat model with prevention/detection/recovery/regression test per threat, hardening evidence as built, and explicitly stated limits. |
| [SSO.md](./SSO.md) | Enterprise SSO on OIDC: discovery and JWKS rules, PKCE S256, single-use state/nonce, the ID-token checklist, verified domain claims (DNS TXT or HTTPS file), JIT provisioning pinned to the IdP subject, the seven callables, the two server-only collections, and the honest gaps (SAML, SCIM, callback test). |
| [VOICE.md](./VOICE.md) | STT/TTS provider matrix and env vars, consent gate, the four callables with their gates and limits, transcript segmentation, TTS format mapping, signed-URL fallback, container duration probes with their assumptions, the retention sweep, and the voice storage prefix. |
| [MULTIMODAL.md](./MULTIMODAL.md) | Image/video ingestion: the OCR adapter and its disabled path, the four `ocr` record shapes, document status semantics (`indexed` vs `pending_embeddings`), header-only image probing, video `metadata_only` with `durationMs:null` honesty, `describeImage`'s five gates and failure mapping, and the static model registry versus `model_profiles`. |
| [ERROR_TAXONOMY.md](./ERROR_TAXONOMY.md) | Every error code with cause, user message, recovery action, retryability and telemetry; loading-state taxonomy and the honest-progress rule. |
| [DEPLOYMENT.md](./DEPLOYMENT.md) | Environments, Firebase project setup order, CLI flow, blocking CI/CD gates, rollback matrix, index and schema migration procedures. |
| [OPERATIONS.md](./OPERATIONS.md) | Alert policies and incident runbooks (provider, auth, Firestore, payments, webhook storms, quota, security), backup/restore verification, on-call checklist. |
| [TESTING.md](./TESTING.md) | Test layers and intent, the 50 user journeys with preconditions and success criteria, and the failure-injection matrix. |
| [diagrams.md](./diagrams.md) | 20 Mermaid diagrams covering context, architecture, inference/fallback, agents, authorization, RAG, offline sync, tenancy, payment rails, deployment, threats and recovery. |
| [COMMERCE.md](./COMMERCE.md) | Plan catalog, the 16-key entitlement matrix, quota-on-capability mechanics, the check path, three payment-lifecycle sequences, settlement/replay rules, refund policy, reconciliation checklist, failure taxonomy — and what is *not* implemented. |
| [AGENTS.md](./AGENTS.md) | The 15-phase run state machine with guards, the persisted-status projection, the tool contract and its two registered tools, the authorization path, budgets, approval TTL, audit fields, and the three agent callables with their zod shapes. |
| [QA_MATRIX.md](./QA_MATRIX.md) | All 50 journeys mapped to the implementing `file:line` and the test that asserts them (or `none`), with honest verified/partial/not-started counts. |
| [ACCESSIBILITY.md](./ACCESSIBILITY.md) | WCAG 2.2 AA target per surface, a computed contrast audit across all six themes (reproducible script), keyboard/focus contract, reduced-motion policy, and the gap list. |
| [PERFORMANCE.md](./PERFORMANCE.md) | Per-route budgets as targets, the measurement protocol, and the only measured number (bundle weight) with its caveat. |
| [WORKFLOWS.md](./WORKFLOWS.md) | Definition/version/run contracts, the exhaustive 25-code validation table, the node registry, execution and checkpoint semantics, real parallel fan-out (ceiling 8) and its timing bounds, idempotent approvals plus the 5-minute expiry sweep, the schedule lease, webhook triggers, two Mermaid diagrams, and the honest gaps. |
| [INTEGRATIONS.md](./INTEGRATIONS.md) | The four provider adapters (auth, capabilities, health, revoke, per-domain error mapping), the Secret Manager-only credential matrix and `assertNoTokenMaterial`, single-use OAuth state, the host allowlist written at connect, a callback sequence diagram, the circuit breaker, the hourly health sweep with its cursor, the signing scheme and delivery worker, an operator runbook, and the honest gaps (including the entitlement-key mismatch). |
| [EVENTS.md](./EVENTS.md) | The six-event external catalog, the `version: "1"` envelope and per-event `data`, `events[]` subscription and fan-out, the delivery document, the 60-second claim lease, the `0/1/5/25`-minute retry ladder and give-up path, the Stripe-scheme signature, enqueue idempotency, and the honest gaps (no ordering, at-most-once per attempt window). |
| [SEARCH.md](./SEARCH.md) | `searchOrg` end to end: the six kinds and their text fields, the exact ranking formula with a worked example, snippet construction, the permission model (admin extras, creator, `user_`/`team_` shares and who enforces each), the scan bounds and cursor, deep links, the test names, and the honest gaps. |
| [NOTIFICATIONS.md](./NOTIFICATIONS.md) | The nine typed templates and four categories, deterministic ids, the preference-gating matrix, the `smtp`/`disabled` email transport, the FCM push transport (wired only to the digest), the daily digest and its claim-first marker, the ten producer rows, and what is not delivered. |
| [EVALUATION.md](./EVALUATION.md) | Retrieval benchmark methodology (dataset versioning, label rules, metric formulas, determinism), the first measured baseline (recall@5 94.3 %, MRR 0.821), the 2-point regression protocol, and what is blocked on an embedding provider. |
| [BRAND_IMPLEMENTATION.md](./BRAND_IMPLEMENTATION.md) | Brand asset → consumer map in `apps/web`, glyph usage rules, favicon/OG wiring status, and every unconsumed asset with its target path. |

## Adjacent artifacts

| Path | Contents |
|---|---|
| [`../brand-assets/`](../brand-assets/README.md) | Logos, app icon, favicon, animation-ready loading emblem, 50-glyph library, and the brand usage rules. |
| [`../scripts/`](../scripts/README.md) | The four repo guards (secrets, docs, brand sync, verify-all) and what each prevents. |
| [`../artifacts/`](../artifacts/README.md) | Committed verification evidence: per-step logs and `summary.json` from `verify-all --record`. Never an input. |
| [`../evaluation/`](../evaluation/README.md) | The retrieval harness: production chunker + BM25, authored corpus, labelled queries, frozen baseline. |
| [`../security/`](../security/DEPENDENCY_AUDIT.md) | Dependency and supply-chain audit with advisory ids copied from the audit output, and the accepted-risk reasoning. |

## Conventions

- Money is always `{ amountMinor: int, currency }`. Never floats.
- Time is RFC 3339 UTC with milliseconds; all clock access goes through an injected `Clock`.
- An `orgId` supplied by a browser is a claim to be checked, never authority.
- A progress percentage is shown only when its denominator is real and observed.
- Every state-changing admin, agent or payment action writes a hash-chained audit event.
