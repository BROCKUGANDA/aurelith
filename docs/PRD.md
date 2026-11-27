# AURELITH — Product Requirements

Status markers used throughout: **implemented** (exists in code today), **partial**,
**planned** (specified, not built). This document is a specification, not a status report; where
the two conflict, `PROJECT_STATE.md` (owned by the application repo) wins.

---

## 1. Product definition

AURELITH is a hybrid intelligence operating environment. It gives one workspace for:

- **local inference** (on-device model execution, offline-capable),
- **cloud inference** (Firebase AI Logic / Gemini),
- **agentic execution** (planner → research → executor → verifier with human approval gates),
- **knowledge and RAG** (ingest, chunk, index, retrieve, cite),
- **multimodal work** (text, image, audio, documents),
- **enterprise administration** (orgs, roles, policy, audit),
- **commerce** (subscriptions, entitlements, fiat + Ethereum + Solana payments).

The differentiator is not any single capability; it is that all of them share one identity, one
policy boundary, one memory surface, and one audit trail, and that the system degrades to local
execution rather than to failure.

### 1.1 Design constraints (non-negotiable)

1. **Offline-first for capture, online-authoritative for business state.** Business records
   (entitlements, payments, memberships) are never decided on the client.
2. **Tenant isolation is server-enforced.** Every org-scoped read/write carries `orgId`; the
   server derives the tenant from verified membership, never from client input.
3. **Every model call is attributable.** An inference execution record exists for every
   generation, with model, domain (local/cloud/hybrid), latency, tokens, and cost basis.
4. **No silent degradation.** A fallback from cloud to local changes the visible execution domain
   badge and emits an audit event.
5. **Honest UI.** No fabricated progress, no invented metrics, no "unhackable" security claims.

---

## 2. User categories

| # | Category | Primary job | Key constraints |
|---|---|---|---|
| U1 | Individual | Use AI privately across devices, work offline, pay for a plan | Single user, self-owned data, no admin surface, must work on a degraded network |
| U2 | Professional | Produce research, documents, and automations with agents on client work | Client confidentiality, export, provenance/citations, mixed local/cloud policy |
| U3 | Team member | Collaborate in shared projects, consume agents/workflows built by others | Sees only projects they are a member of; cannot change org policy |
| U4 | Team owner / manager | Invite, assign roles, publish agents/workflows, watch usage | Cannot exceed org plan; cannot read other tenants; can delegate admin |
| U5 | Enterprise admin | Enforce policy (data residency, model allowlists, approval gates), SSO, audit, billing | Policy changes are audited and reversible; cannot bypass own policy |
| U6 | Platform admin (AI Azimara internal) | Operate the platform: incidents, quotas, provider config, tenant lifecycle | Break-glass access is time-boxed, dual-approved, and fully audited |

Role matrix baseline (full model in `ARCHITECTURE.md` §4 and `SECURITY.md` §3):

| Capability | U1/U2 | U3 | U4 | U5 | U6 |
|---|---|---|---|---|---|
| Own projects/conversations | RW | RW | RW | RW | — |
| Org projects | — | R (member) | RW | RW | — |
| Invite members | — | — | ✓ | ✓ | — |
| Change roles | — | — | ✓ (below self) | ✓ | — |
| Policy authoring | — | — | — | ✓ | — |
| Audit read | own | — | org | org | all (break-glass) |
| Billing | own | — | org | org | — |
| Provider/global config | — | — | — | — | ✓ |

---

## 3. Module inventory

Module codes A–O are used as prefixes in `DATABASE.md`, `API_CONTRACTS.md`, and `TESTING.md`.

### A. Intelligence workspace

The conversational and canvas surface where work happens.

Features
- A1 Multi-conversation workspace with folders, pin, archive, search (`planned`: folders).
- A2 Message composer with attachments (image, PDF, text, audio), slash commands, and an explicit
  execution-domain selector (Auto / Local only / Cloud only / Hybrid).
- A3 Per-message provenance strip: model, domain, latency, token count, citations used.
- A4 Streaming responses with cancel; partial output is retained on cancel with a `truncated`
  marker.
- A5 Regenerate with a different domain, preserving prior attempts as siblings.
- A6 Inline tool/agent invocations rendered as collapsible trace cards (tool, args hash, result
  summary, duration).
- A7 Offline capture: composer accepts input offline, queues it, and flushes on reconnect.

Acceptance criteria
- AC-A1 Given a signed-in user on a supported browser, when they send a message with domain
  `Auto`, then exactly one `inference_executions` record is written with `resolvedDomain` ∈
  {local, cloud, hybrid} within 1 s of stream completion.
- AC-A2 Given a stream in progress, when the user cancels, then the assistant message persists with
  `status="cancelled"`, the partial text is preserved, and no further tokens are appended.
- AC-A3 Given a message that used retrieval, when it is displayed, then every citation resolves to
  a `knowledge_chunks` document the caller is authorized to read; unresolvable citations are
  dropped, not shown as dead links.
- AC-A4 Given the network drops mid-stream, when the client reconnects, then the message shows
  `NETWORK_INTERRUPTED` with a retry affordance and the server-side record remains authoritative.
- AC-A5 Given offline mode, when the user submits text, then it is stored locally with a
  client-generated `clientMessageId`, and on reconnect it is either accepted (201) or rejected with
  `SYNC_CONFLICT` naming the conflicting version.

### B. Hybrid intelligence engine

Routing, fallback, and capability negotiation between local and cloud execution.

Features
- B1 Capability probe: at startup, detect local model availability, device memory class, WebGPU
  support, and network reachability; produce a `CapabilityProfile`.
- B2 Router: given task class, policy, and capability profile, choose `local`, `cloud`, or
  `hybrid` (plan local + escalate on low confidence / context overflow).
- B3 Policy gate: org policy may force `local-only` (no egress), `cloud-only`, or allowlist models
  by id; policy wins over user preference.
- B4 Fallback ladder: cloud → local (when cloud unavailable) and local → cloud (when the task
  exceeds local context or the local model reports low confidence), each transition emitting
  `INFERENCE_FALLBACK` audit + visible badge.
- B5 Deterministic replay metadata: router decisions store inputs (capability profile id, policy
  version, task class) so a decision is explainable after the fact.
- B6 Cost/latency budget per request; exceeding budget aborts rather than silently upgrading.

Acceptance criteria
- AC-B1 Given org policy `localOnly` and a user selecting `Cloud`, when they submit, then the
  request is rejected client-side with an explanation and server-side with `AUTH_DENIED` (policy),
  and no provider call is made.
- AC-B2 Given cloud provider 503, when a request is in flight, then the router falls back to local
  if the capability profile says the local model is ready, the response carries
  `executionDomain="local"` and `fallbackReason="provider_unavailable"`, and an audit event is
  written.
- AC-B3 Given no local model and no network, when a request is submitted, then the UI shows
  `LOCAL_MODEL_NOT_READY` (if local is the only allowed domain) or `NETWORK_UNAVAILABLE`, with a
  recovery action — never a blank failure.
- AC-B4 Given identical inputs and the same stored decision metadata, when replayed, then the
  router produces the same domain choice (pure function over stored inputs).

### C. Model management

Features
- C1 Model registry: cloud models (provider, id, context window, modalities, cost basis) and local
  models (quantization, size, memory requirement, capabilities).
- C2 `model_profiles`: org-level presets binding a task class to a preferred model and fallback.
- C3 Local model lifecycle: download, verify checksum, install, warm, evict; surfaced as explicit
  states.
- C4 Allowlist/denylist enforcement at the router, not at the UI.
- C5 Deprecation: models can be marked `deprecated` with a sunset date; requests warn and continue
  until sunset, then fail with `MODEL_UNAVAILABLE`.

Acceptance criteria
- AC-C1 Given a model marked `deprecated`, when selected, then the UI shows a warning with the
  sunset date and the response still succeeds until sunset.
- AC-C2 Given a local model download with a checksum mismatch, then installation fails with
  `LOCAL_MODEL_NOT_READY`, the partial artifact is deleted, and the user sees a retry action.
- AC-C3 Given an org allowlist excluding model X, when a workflow references X, then publishing the
  workflow fails validation with a field-level error, not at runtime.

### D. Multimodal

Features
- D1 Image input: attach, downscale client-side, describe/analyze via vision-capable model.
- D2 Audio input: record, transcribe (K voice), attach transcript to the message.
- D3 Document input: see F.
- D4 Generated media artifacts stored as `documents` with `kind="generated"` and provenance
  (prompt hash, model, seed if supported).
- D5 Modality-aware routing: unsupported modality on the chosen domain produces
  `MODEL_UNAVAILABLE` with the nearest capable alternative offered.

Acceptance criteria
- AC-D1 Given a 40 MB HEIC upload, when the file exceeds the client downscale budget, then it is
  transcoded client-side to ≤ 8 MB before upload, and the original is never transmitted.
- AC-D2 Given a model without vision on a local-only policy, when the user attaches an image, then
  the composer blocks submission and explains which policy/model combination is missing.
- AC-D3 Given a transcription failure, then the audio is retained, the message is marked
  `DOCUMENT_PROCESSING_FAILED` (media variant), and retry does not re-upload the blob.

### E. Knowledge / RAG

Features
- E1 Collections: named, org- or user-scoped knowledge containers with retention and egress policy.
- E2 Ingest pipeline: extract → normalize → chunk (structure-aware, overlapping) → embed → index;
  each stage is independently retryable and observable.
- E3 Multiple index kinds per collection (`vector`, `keyword`, `hybrid`), with the index version
  recorded on each chunk.
- E4 Retrieval: hybrid search with metadata filters, rerank, and a token budget; returns chunks
  with source spans.
- E5 Grounding contract: a grounded answer must cite; if retrieval returns nothing above the
  relevance floor, the answer states that no sources were found.
- E6 Re-indexing: changing the embedder produces a new `knowledge_indexes` version; old chunks are
  retained until the new index is queryable, then garbage-collected.

Acceptance criteria
- AC-E1 Given a 300-page PDF, when ingestion completes, then every chunk has `indexId`,
  `sourceSpan {start,end}`, `checksum`, and the collection reports `chunkCount` equal to the sum of
  per-document chunk counts.
- AC-E2 Given a retrieval request with `topK=8` and a token budget of 3000, then the returned
  context never exceeds the budget and chunks are ordered by final score descending.
- AC-E3 Given no chunk above the relevance floor, then the answer contains zero citations and the
  `groundingState="ungrounded"` flag is set and shown to the user.
- AC-E4 Given a re-index in progress, when queried, then reads continue to use the previous index
  version and `indexId` on returned chunks reflects that version.

### F. Document intelligence

Features
- F1 Upload with type/size validation, virus-adjacent checks (content-type sniff, magic bytes,
  macro-bearing formats rejected), and storage quarantine.
- F2 Extraction: text, tables, page/region spans; OCR path for scanned pages (`planned`).
- F3 Structured analysis: summarization, entity/field extraction into a typed schema, diff against
  a prior version.
- F4 Page-anchored citations: any generated claim links back to `{documentId, page, bbox?}`.
- F5 Lifecycle states: `quarantined → processing → ready | failed | rejected`, visible to the user.

Acceptance criteria
- AC-F1 Given a file whose declared MIME is `application/pdf` but whose magic bytes are a ZIP, then
  upload is rejected with `DOCUMENT_INVALID` and nothing is persisted outside the quarantine path.
- AC-F2 Given a 120 MB file over the configured limit, then the request fails fast with
  `DOCUMENT_TOO_LARGE` including the actual limit; no partial upload is retained.
- AC-F3 Given extraction failure, then the document is `failed`, the error is classified
  (`DOCUMENT_PROCESSING_FAILED` with a `stage` field), and retry resumes from the failed stage.
- AC-F4 Given a completed analysis, then every extracted field carries a page reference or is
  explicitly marked `unattributed`.

### G. Agentic OS

Features
- G1 Agent definition: role, system policy, allowed tools, allowed domains (local/cloud), memory
  scope, max steps, budget, and approval requirements.
- G2 Agent versioning: immutable `agent_versions`; runs pin a version.
- G3 Execution loop: plan → act → observe → verify, with a hard step cap and a wall-clock cap.
- G4 Tool authorization: each tool call is checked against (agent policy ∩ org policy ∩ user
  permission) before dispatch; denials are recorded, not swallowed.
- G5 Human approval gates: designated tools/steps require an explicit approval object with
  approver identity and timestamp.
- G6 Run trace: append-only step log with inputs hashed, outputs summarized, and a final verifier
  verdict.
- G7 Kill switch: owner/admin can cancel a run; cancellation is cooperative at step boundaries and
  recorded.

Acceptance criteria
- AC-G1 Given an agent whose policy excludes tool `wallet.transfer`, when the planner emits that
  call, then the run records `AGENT_PERMISSION_DENIED` on the step, the run continues or halts per
  `onDenied` policy, and no side effect occurs.
- AC-G2 Given `maxSteps=6`, when the loop reaches step 7, then the run terminates with
  `AGENT_TIMEOUT` (`reason="step_cap"`), the trace is complete through step 6, and partial results
  are retained.
- AC-G3 Given a step requiring approval, when no approval exists, then the run is `paused` and
  resumable; approvals expire after a configured TTL and expiry is recorded.
- AC-G4 Given a run pinned to `agent_versions/v3`, when the agent is edited to v4 mid-run, then the
  running instance is unaffected and v4 applies only to new runs.
- AC-G5 Given a cancellation request, then no new step starts after the current step's boundary,
  and the run's final state is `cancelled`, not `failed`.

### H. Workflow automation

Features
- H1 Visual/DAG definition: trigger (manual, schedule, event, webhook), nodes (tool, agent,
  transform, branch, delay, approval), edges with conditions.
- H2 Validation at publish: cycle detection, unreachable nodes, untyped edges, missing credentials,
  policy conflicts.
- H3 Versioning: `workflow_versions` immutable; runs pin a version; publish is explicit.
- H4 Execution: deterministic ordering, per-node retry with backoff, node-level timeout, run
  cancellation, and idempotency keys for side-effecting nodes.
- H5 Dry run with mocked side effects and a diff of produced artifacts.
- H6 Run history with per-node status, inputs (redacted per policy), outputs, and duration.

Acceptance criteria
- AC-H1 Given a cyclic graph, when the user publishes, then validation fails naming the cycle path,
  and no version is created.
- AC-H2 Given a node fails with a retryable integration error, when retries are exhausted, then the
  run is `failed` with the failing node id, upstream nodes are not re-executed, and the run is
  resumable from that node.
- AC-H3 Given a duplicate webhook delivery with the same idempotency key, then exactly one side
  effect occurs and the second delivery returns the first run's id.
- AC-H4 Given a dry run, then no external integration is invoked (verified by a call counter on the
  integration adapter) and the produced artifact list matches a real run's shape.
- AC-H5 Given publish of version N+1 while a run of version N is active, then the active run
  completes on N and its trace records `workflowVersion=N`.

### I. Tasks and projects

Features
- I1 Projects as the collaboration and permission unit; every conversation, document, task, and run
  belongs to a project (or a personal project).
- I2 Tasks: title, description, assignee, status (`todo/doing/blocked/done`), due date, labels,
  linked artifacts (conversation, document, agent run).
- I3 Task↔agent linkage: an agent run can create/close tasks with an audit link both ways.
- I4 Views: board, list, and per-project activity feed.
- I5 Archive/restore with retention policy; deletion is soft then hard on schedule.

Acceptance criteria
- AC-I1 Given a member with `viewer` on a project, when they attempt to transition a task, then the
  action is unavailable in UI and rejected server-side with `AUTH_DENIED`.
- AC-I2 Given a task closed by an agent run, then the task records `closedBy={type:"agent_run",id}`
  and the run trace records the task id.
- AC-I3 Given a project archived, then its artifacts are read-only, background jobs skip them, and
  restore is lossless.

### J. Search

Features
- J1 Unified search across conversations, messages, documents, knowledge chunks, tasks, agents,
  workflows, and runs.
- J2 Scoped search (workspace / project / collection) with permission filtering applied **before**
  ranking truncation.
- J3 Query syntax: free text plus field filters (`type:`, `project:`, `after:`, `domain:`).
- J4 Result ranking merges lexical and semantic scores; exact ids always rank first.
- J5 Save search as a view (`planned`).

Acceptance criteria
- AC-J1 Given a user without access to project P, when they search a term that exists only in P,
  then zero results reference P and no snippet content leaks.
- AC-J2 Given a query with `type:document after:2026-01-01`, then all results satisfy both filters.
- AC-J3 Given a full-text query, then p95 result assembly is bounded by the configured result cap
  (no unbounded fan-out), and the response declares `truncated: true` when capped.

### K. Voice

Features
- K1 Push-to-talk and continuous capture with VAD; explicit microphone permission with a pre-prompt
  explaining retention.
- K2 Local-first transcription when a local ASR model is available and policy permits; otherwise
  cloud transcription with a visible indicator.
- K3 Transcript editing before submission; the raw audio is retained only per retention policy.
- K4 Voice-driven commands are parsed into explicit, confirmable actions — never executed silently.
- K5 Read-aloud of answers using the platform speech API with a stop control.

Acceptance criteria
- AC-K1 Given microphone permission denied, then the feature degrades to upload-audio with an
  explanation; no silent retry loop.
- AC-K2 Given local transcription is selected by policy, then no audio leaves the device and the UI
  states "processed on this device".
- AC-K3 Given a voice command that would mutate data, then nothing is written until the user
  confirms the parsed action.

### L. Collaboration

Features
- L1 Shared projects with role-based access; explicit membership records only (no link-sharing).
- L2 Presence and typing indicators scoped to a project channel (ephemeral, not persisted).
- L3 Comments/annotations on documents and messages with mentions.
- L4 Change feed per project with actor, action, target, and timestamp.
- L5 Export: project bundle (markdown + JSON manifest) that preserves provenance.

Acceptance criteria
- AC-L1 Given two members editing the same document comment thread, then ordering is by server
  timestamp and no comment is lost on concurrent insert.
- AC-L2 Given a removed member, then their live session loses project access within one auth token
  refresh and their in-flight writes are rejected.
- AC-L3 Given an export, then the bundle contains every referenced artifact or an explicit
  `missing` entry; it never silently omits.

### M. Administration

Features
- M1 Org settings: name, domain, default policy, retention, data residency preference.
- M2 Membership: invite (email or domain-claim), role assignment, suspension, removal.
- M3 Role editor: system roles are immutable; custom roles compose permissions from a fixed catalog.
- M4 Policy engine UI: model allowlist, domain policy, approval requirements, egress rules,
  retention, with a diff preview and audit of each change.
- M5 SSO (SAML/OIDC) configuration with IdP metadata validation, JIT provisioning toggle, and
  enforced-SSO mode.
- M6 Audit log viewer with filters and export (`planned`: SIEM streaming).
- M7 Impersonation: forbidden for tenant admins; platform-admin support sessions are read-only
  unless explicitly elevated, time-boxed, and dual-approved.

Acceptance criteria
- AC-M1 Given a policy change, then a diff is shown before commit, the change is audited with
  before/after, and it takes effect for new requests within 60 s without a deploy.
- AC-M2 Given enforced SSO, when a password login is attempted, then it is refused with
  `MFA_REQUIRED`/SSO-specific guidance and no session is created.
- AC-M3 Given a custom role referencing a permission not in the catalog, then save fails
  validation; unknown permissions can never be persisted.
- AC-M4 Given a member removed from the org, then their memberships, project access, and entitlement
  resolution all fail closed on the next request.

### N. Notifications

Features
- N1 Channels: in-app inbox, email, web push (`planned`), webhook (org-level).
- N2 Categories with per-user preferences: approvals, run results, billing, security, product.
- N3 Digesting and quiet hours per user timezone.
- N4 Delivery records with provider message ids and failure classification.
- N5 Security-category notifications (new device, password/MFA change, role change) are
  non-suppressible.

Acceptance criteria
- AC-N1 Given a user disables the `product` category, then product notifications are not enqueued
  for them, but security-category notifications still deliver.
- AC-N2 Given an approval request, then the approver receives an in-app notification within 5 s and
  an email within 60 s, both deep-linking to the approval.
- AC-N3 Given a delivery failure, then the record is `failed` with a classified reason, retried per
  policy, and never marked delivered on provider acceptance alone.

### O. Analytics

Features
- O1 Product analytics for the workspace: usage by module, active users, inference volume and
  domain mix, agent run success rate, workflow run duration, quota consumption.
- O2 Cost attribution: per org, per project, per model, per domain, with the cost basis recorded on
  each execution (not recomputed later from mutable price tables).
- O3 Reliability views: error-code distribution, retry success rate, provider latency.
- O4 Privacy: analytics never include message content; identifiers are pseudonymous and
  tenant-scoped; opt-out honoured at the collection layer.
- O5 Export to CSV and a signed aggregate endpoint for enterprise reporting.

Acceptance criteria
- AC-O1 Given any analytics query, then the response contains only counts/durations/costs — never
  message text, document content, or prompts.
- AC-O2 Given a cost report for a period, then the sum of per-execution costs equals the reported
  total exactly (integer minor units, no float drift).
- AC-O3 Given a user who opted out, then their events are not written to analytics collections, and
  aggregate queries do not include them retroactively.
- AC-O4 Given an unreliable provider period, then error distribution is queryable by code and
  domain, and the numbers reconcile with `inference_executions` counts.

---

## 4. Cross-cutting requirements

| ID | Requirement | Acceptance |
|---|---|---|
| X1 | Accessibility: WCAG 2.2 AA for all core flows | Keyboard-complete, visible focus, ≥4.5:1 text contrast, no color-only meaning, respects reduced motion |
| X2 | Offline: capture and read of cached content | Cold start offline shows last-synced state with an explicit offline banner |
| X3 | Performance budgets (client) | Route JS ≤ 250 KB gzip for the workspace shell; LCP ≤ 2.5 s p75 on mid-tier mobile |
| X4 | Internationalization | ICU messages, RTL-safe layout, no concatenated strings |
| X5 | Observability | Every request carries a trace id surfaced in error UI as a copyable reference |
| X6 | Data portability | Account export produces JSON + markdown within 24 h of request |
| X7 | Deletion | Account/org deletion completes within 30 days with a verifiable receipt |
| X8 | Auditability | Every state-changing admin/agent/payment action produces an `audit_events` record |

---

## 5. Explicit non-goals (v1)

- Training or fine-tuning foundation models on customer data.
- A general-purpose marketplace for third-party agents (only org-internal publishing).
- Fiat payout/settlement to customers; AURELITH collects, it does not disburse.
- Self-hosted deployment for customers; the deployment model is managed Firebase.
- Real-time collaborative text editing (CRDT editor). Comments and presence only.
- Claims of formal security certification. See `SECURITY.md` §9 for honest limits.
