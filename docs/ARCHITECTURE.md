# AURELITH — Architecture

Status: target architecture. The implemented system is a Next.js App Hosting web app plus Firebase
callables/triggers in `functions/src`; it does not contain the `packages/*` or REST route-handler
layers drawn below. `DEPENDENCY_MAP.md`, `PROJECT_STATE.md` and `AS_BUILT_ARCHITECTURE.md` describe the implemented system.

---

## 1. Shape in one page

```
                        ┌──────────────────────────────────────────┐
   browser (CSR)        │  presentation: React 19 / Next.js App     │
                        │  router, design system, TanStack Query    │
                        └───────────────┬──────────────────────────┘
                                        │ typed API client (contract-versioned)
                        ┌───────────────▼──────────────────────────┐
   edge/server (SSR)    │  server-execution: route handlers,       │
                        │  server actions, streaming responses     │
                        │  authn/authz, tenant resolution, policy  │
                        └───────┬──────────────────────┬───────────┘
                                │                      │
                 ┌──────────────▼──────┐   ┌───────────▼─────────────┐
                 │ application layer   │   │ integration layer       │
                 │ use cases, tx       │   │ AI Logic/Gemini,        │
                 │ boundaries, events  │   │ payments, email, chains │
                 └──────────┬──────────┘   └───────────┬─────────────┘
                            │                          │
                 ┌──────────▼──────────┐   ┌───────────▼─────────────┐
                 │ domain layer        │   │ infrastructure layer    │
                 │ entities, policies, │   │ Firestore, Storage,     │
                 │ invariants, errors  │   │ Functions, Dexie, HTTP  │
                 └─────────────────────┘   └─────────────────────────┘
```

Four hard rules:

1. **Domain knows nothing.** No React, no Firebase SDK, no `fetch`, no `Date.now()` (injected clock).
2. **Application orchestrates.** A use case loads aggregates, calls domain functions, persists via
   ports, and emits events. It never formats UI text.
3. **Infrastructure implements ports.** Firestore repositories, AI Logic adapters, payment
   gateways. Swappable, and swappable is tested by an in-memory adapter.
4. **Integration is a boundary object.** Third-party payload shapes stop here; they never reach the
   domain. Every integration adapter validates the external payload into a domain-typed object.

---

## 2. Bounded contexts

24 contexts. Each owns its data, its language, and its invariants. Cross-context reads go through a
published query interface; cross-context writes go through a command or a domain event — never a
direct collection write into another context's data.

| # | Context | Owns (aggregates) | Key invariants | Talks to |
|---|---|---|---|---|
| 1 | **Identity** | `users`, sessions, credentials refs, MFA factors, devices | A user has exactly one primary email normalized to lowercase; deleting a user anonymizes audit references but never breaks them | Organizations (membership), Authorization, Audit |
| 2 | **Organizations** | `organizations`, `memberships`, invitations, domain claims | A membership is unique per (orgId, uid); the last owner cannot be removed | Identity, Authorization, Billing, Audit |
| 3 | **Authorization** | `roles`, `permissions`, policy bindings, decision cache | Unknown permission ids cannot be persisted; system roles are immutable | Organizations, Administration, all contexts as a query |
| 4 | **Intelligence** | conversations, messages, message attempts, workspace settings | A message belongs to exactly one conversation; attempts are append-only | Inference, Knowledge, Audit |
| 5 | **Models** | `model_profiles`, model catalog entries, local install state | A profile referenced by a published workflow cannot be deleted, only deprecated | Inference, Administration |
| 6 | **Inference** | `inference_executions`, router decisions, stream sessions | Every execution has a terminal status; a domain decision is recorded before the first token | Models, Intelligence, Usage, Audit |
| 7 | **Conversations** | (split out when >1 consumer) thread ordering, participants, sharing rules | `updatedAt` is monotonic per conversation | Intelligence, Search |
| 8 | **Knowledge** | collections, chunks, indexes, ingest jobs | A chunk is immutable once indexed; re-index creates a new index version | Documents, Search, Inference |
| 9 | **Documents** | documents, pages, extractions, analysis results | A document is never readable before extraction reaches `ready`; checksum is unique per project | Knowledge, Storage, Audit |
| 10 | **Search** | saved queries, search projections | Projections are derived and rebuildable; authorization filters apply before truncation | Knowledge, Documents, Intelligence, Tasks |
| 11 | **Agents** | `agents`, `agent_versions`, agent policies | Versions are immutable; a run pins a version id | Orchestration, Authorization, Models |
| 12 | **Orchestration** | `agent_runs`, run steps, approvals, tool invocations | A step is appended exactly once; a denied tool never executes; approvals are single-use | Agents, Workflows, Audit, Notifications |
| 13 | **Workflows** | `workflows`, `workflow_versions`, `workflow_runs`, node states | A version is valid only if the DAG validates; runs pin a version | Orchestration, Integrations, Notifications |
| 14 | **Tasks** | projects, tasks, task links | Status transitions are validated by a state machine; closed is terminal until reopened | Projects (in Tasks), Agents, Audit |
| 15 | **Integrations** | `integrations`, credentials refs, connection health | Credentials are stored as references to Secret Manager, never as document fields | Workflows, Orchestration |
| 16 | **Notifications** | notification records, preferences, deliveries | Security-category notifications are non-suppressible | All (as event consumer) |
| 17 | **Billing** | `subscriptions`, plan catalog, invoices | A subscription has exactly one active price per period; plan changes are effective-dated | Entitlements, Payments, Usage |
| 18 | **Payments** | `payment_intents`, `payment_transactions`, reconciliation | Amount+currency+network+recipient must match the intent exactly before settlement | Billing, Entitlements, Audit |
| 19 | **Entitlements** | `entitlements`, grants, revocations | Entitlement is derived from subscription + overrides and **recomputed per request — there is no cache** (one Firestore read per gated operation; a stale cache is indistinguishable from a revocation) | Billing, all gated contexts |
| 20 | **Usage** | `usage_events`, quota counters | Usage is append-only; counters are derived and reconciled, never user-writable | Inference, Orchestration, Billing, Analytics |
| 21 | **Analytics** | aggregates, reports, exports | No content, only counts/durations/costs; opt-out honoured at write time | Usage, Inference, Orchestration |
| 22 | **Audit** | `audit_events` | Append-only, hash-chained per tenant day; never updated or deleted before retention expiry | All |
| 23 | **Administration** | policy documents, platform config, break-glass sessions | Policy change requires diff confirmation; break-glass is time-boxed and dual-approved | Authorization, Organizations, Audit |
| 24 | **Projects** | project metadata, membership projection, archival | Archived projects are read-only everywhere | Tasks, Intelligence, Documents |

### 2.1 Context map (dependency direction)

```
Identity ──► Organizations ──► Authorization ──► (query: all)
                    │
                    ├──► Billing ──► Entitlements ──► (gate: all)
                    └──► Administration ──► Authorization

Intelligence ──► Inference ──► Models
       │             │
       ├──► Knowledge ──► Documents
       └──► Search ◄── Knowledge, Documents, Tasks

Agents ──► Orchestration ──► Workflows ──► Integrations
                  │
                  └──► Notifications, Audit, Usage

Payments ──► Billing, Entitlements, Audit
Usage ──► Analytics
```

Rules:

- Dependencies point **downstream only** as drawn. `Intelligence` never imports `Payments`.
- Shared kernel is deliberately tiny: `Money`, `TenantId`, `UserId`, `Clock`, `Result`, error
  taxonomy. Anything else shared becomes a published query interface.
- An upstream context may not query a downstream context's collections directly; it calls the
  published use case (in-process) or emits an event (async).

---

## 3. Layer ownership

| Layer | Lives in | May depend on | Must not |
|---|---|---|---|
| **Presentation** | `apps/web/app/**`, `apps/web/components/**`, `packages/design-system` | application (client-safe DTOs), React, design system | Firestore SDK, domain internals, secrets |
| **Application** | `apps/web/server/use-cases/**`, `packages/application` | domain, ports | React, Firebase SDK types, `console.log` |
| **Domain** | `packages/domain/**` per context | shared kernel | any I/O, any framework, `Date.now()`, `Math.random()` |
| **Infrastructure** | `apps/web/server/infra/**`, `functions/src/infra/**` | domain, ports, Firebase SDK | domain logic (branching on business rules) |
| **Integration** | `apps/web/server/integrations/**`, `functions/src/integrations/**` | ports, vendor SDKs | persisting domain state directly |

The implemented backend is the exported Firebase callable/trigger surface in `functions/src/index.ts`.
There is no dependency-cruiser job or `dep:check` script. Domain contracts are colocated under
`apps/web/src/lib/domain` and `functions/src` rather than separate workspace packages.

Ports are declared next to the use case that needs them:

```ts
// packages/application/ports/execution-repository.ts
export interface ExecutionRepository {
  save(e: InferenceExecution): Promise<void>;
  findById(orgId: TenantId, id: ExecutionId): Promise<InferenceExecution | null>;
}
```

```ts
// functions/src/infra/firestore/execution-repository.ts
export class FirestoreExecutionRepository implements ExecutionRepository { /* ... */ }
```

---

## 4. CSR vs SSR vs server execution

AURELITH is a Next.js application with three execution lanes. Choosing the wrong lane is the most
common architectural defect, so the rules are mechanical.

| Lane | Runs | Used for | Never used for |
|---|---|---|---|
| **CSR** (client component) | Browser | Interactive state, streaming token rendering, local model invocation, Dexie reads, optimistic UI | Authorization decisions, price computation, entitlement checks |
| **SSR** (server component / RSC) | Server per request | First paint of authorized shells, tenant-scoped metadata, SEO-able marketing pages | Long-running work, per-keystroke data, secrets in props |
| **Server execution** (route handler, server action, Cloud Function) | Server/edge | Authn+authz, tenant resolution, Firestore writes for business state, provider calls, payment verification, webhook receipt | Rendering React, per-frame work |

Decision table:

| Need | Lane |
|---|---|
| Anything that decides *what a user may do* | server execution |
| Anything that writes authoritative business state | server execution |
| A list that must be correct on first paint and is user-scoped | SSR, then TanStack Query hydrates |
| A long stream (tokens, logs) | CSR over a server-execution stream endpoint |
| Background/async, retryable, > 9 min | Cloud Function (Firestore/HTTPS/Scheduled trigger) |
| Local model inference | CSR (WebGPU/WASM) — never server, the whole point is locality |

Auth is established once at the edge (Firebase ID token → verified claims in a server context),
then propagated as an explicit `RequestContext { uid, orgId, roles, policyVersion }` — never
re-derived from a client header. `orgId` from the client is treated as a *hint*; if it is not in the
caller's verified membership set, the request fails with `AUTH_DENIED` before any read.

---

## 5. State management split

One concern, one owner. Duplicated state is a bug.

| State kind | Owner | Location | Lifetime | Examples |
|---|---|---|---|---|
| **Server state** | TanStack Query | memory + optional IndexedDB persistence | per query key, invalidated by events | conversations list, messages page, tasks, runs, usage counters |
| **UI state** | Zustand (one store per feature slice) | memory | session | panel widths, composer mode, selected domain, command palette open |
| **Form state** | React Hook Form + Zod | memory | until submit/reset | create-agent, invite-member, payment form |
| **Durable local** | Dexie (IndexedDB) | browser storage | across sessions, until purge | offline message queue, document cache, local-model metadata, draft content |
| **Authoritative business state** | Firestore | server | permanent (per retention) | memberships, entitlements, subscriptions, payments, audit, agent runs |

Rules:

- TanStack Query is the **only** reader of server data in components. No `useEffect` + `fetch` for
  server data. No copying query results into Zustand.
- Zustand stores hold no server entities — only ids and UI flags. If it needs a server object, it
  takes a selector into the query cache.
- Zod schemas are the single source of truth for form validation **and** for the API boundary; the
  same schema validates the client payload server-side. Types are inferred, never hand-written
  twice.
- Dexie is a cache/queue, never a source of truth for business state. On reconnect, local queue
  entries are submitted with idempotency keys; the server decides.
- Firestore realtime listeners are attached per **active** view only; they update the TanStack Query
  cache via `setQueryData`, they do not create a parallel store.
- Optimistic updates are permitted only for operations the server can reject safely (message send,
  task transition) and must roll back on error with a visible reason.

Anti-patterns that are build-blocked or review-rejected:

- `useState` holding a fetched collection.
- A Zustand store that mirrors `subscriptions`.
- Reading `localStorage` for entitlements.
- Using Dexie to decide whether a plan feature is available.
- Passing Firestore `DocumentSnapshot` objects into components (map to DTOs at the repository).

---

## 6. Data flow: one inference request

```
composer (CSR)
  → POST /api/inference (server execution)
      authn: verify ID token → RequestContext
      authz: policy ∩ membership ∩ entitlement → allow/deny
      router: capability profile + policy + task class → domain
      if domain=local:     reject with LOCAL_EXECUTION_REQUIRED (client runs it), or stream from
                           the local worker when the request is server-relayed
      if domain=cloud:     AI Logic adapter → SSE stream
      if domain=hybrid:    plan locally, escalate, stitch
      write inference_executions (status=running, domain, decisionInputs)
      stream tokens → client
      on complete/fail: terminal status, usage_events append, audit if fallback
  ← client persists assistant message via /api/conversations/:id/messages
```

Two writes, two owners: `Inference` owns the execution record; `Intelligence` owns the message.
They are linked by `executionId`, never merged.

---

## 7. Failure and degradation model

| Failure | Detection | Behaviour |
|---|---|---|
| Cloud provider 5xx/timeout | adapter error classification | fallback per policy; visible badge; audit event; bounded retries (idempotent only) |
| Local model absent/cold | capability probe | `LOCAL_MODEL_NOT_READY` with install/warm action; never a hang |
| Firestore unavailable | SDK error + retry budget | reads serve from TanStack cache with a stale banner; writes queue when idempotent, else fail loudly |
| Auth token expired | 401 on API | single refresh attempt, then `AUTH_EXPIRED` → re-auth prompt preserving route |
| Quota exhausted | entitlement/usage check | `INFERENCE_QUOTA_EXCEEDED` before the provider call, never after |
| Network offline | navigator + failed request | offline banner, capture continues into Dexie, sync on reconnect |

Invariant: **an unavailable dependency degrades the feature, never the data.** No write is
acknowledged before the authoritative store confirms it.

---

## 8. Package layout

```
apps/web/
  app/(marketing)/            public, SSR, no auth
  app/(auth)/                 sign-in, MFA, SSO callback
  app/(app)/[orgSlug]/        authenticated shell, org-scoped
  app/api/**                  route handlers = server execution entrypoints
  components/**               presentation composition
  server/{use-cases,infra,integrations,policy}/
packages/
  domain/                     per-context entities + invariants (no I/O)
  application/                use cases + ports
  contracts/                  Zod schemas + DTOs shared by client and server
  design-system/              tokens, primitives, glyph registry
  ui-kit/                     composite app components
functions/
  src/{triggers,callable,scheduled,integrations,infra}/
firestore.rules, firestore.indexes.json, storage.rules
```

`packages/contracts` is the only package both browser and server import; it must stay free of
Node-only APIs and of Firebase SDK imports.

---

## 9. Extension points

| Need | Mechanism | Rule |
|---|---|---|
| New model provider | `ModelAdapter` port implemented in integration layer; registered in the catalog | Router sees a model provider-agnostically |
| New tool for agents | `ToolDescriptor` (schema + authorization predicate + executor) registered in a catalog | A tool without an authorization predicate cannot be registered |
| New workflow node | node type registry with input/output Zod schema and dry-run behaviour | Node must declare idempotency class |
| New payment network | `PaymentRail` port (intent creation, verification, reconciliation) | Must implement replay protection before registration |
| New admin policy | policy document schema version + evaluator | Evaluator must be pure and covered by table tests |

---

## 10. What is not built yet

`planned`, explicitly: an event bus between contexts (today: direct use-case calls plus Cloud
Function triggers on Firestore writes); a shared read model for cross-context dashboards (today:
per-context aggregates joined in the analytics query); multi-region Firestore; and a customer-facing
public API with scoped API keys (the internal API is session-authenticated only).
