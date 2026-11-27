# AURELITH — Project State

**Snapshot 2026-11-27.** This file records the current implemented tree. Code and captured test artifacts win over earlier snapshots.

## Authority model

1. Production behavior is defined by `apps/web/src`, `functions/src`, `firestore.rules`, `storage.rules` and deployment configuration.
2. A feature is not `verified` without a named local command and captured result.
3. Live provider behavior is never inferred from adapter tests. Missing credentials remain explicit blockers.
4. Client state is not authoritative for payments, entitlements, membership, policy or security permissions.

## Implemented product surface

- Next.js 16 / React 19 / TypeScript application with public, auth, onboarding, workspace, organization and platform-admin routes.
- Firebase AI Logic browser adapter, browser Prompt API local adapter, policy-aware routing, fallback, cancellation, execution provenance and server quota reconciliation.
- Versioned organization policy engine controlling execution mode, providers, models, residency and retention.
- Document ingestion for PDF, DOCX, TXT, Markdown, CSV and XLSX; Cloud Vision OCR seam; immutable document versions.
- BM25 + cosine reciprocal-rank fusion, optional reranker, collection/document ACLs, egress resolution and timestamp citations.
- Browser-canvas video frame extraction, image understanding and audio-to-knowledge through existing providers.
- Agent planner, tool registry, permission checks outside the model, budgets, approvals, cancellation and audit.
- Ten-node workflow engine with validation, parallel execution, checkpoints, schedules, signed webhooks and human approval.
- Tasks/projects with guarded transitions, dependencies, comments, milestones, attachments, ownership and optimistic versions.
 - SSO/domain claims, TOTP MFA enrollment, organization-wide MFA policy, custom roles, teams, organization policies and platform administration.
 - In-app/email/push notifications, consented weekly digest with persisted scan cursor, browser FCM registration and messaging service worker.
 - Stripe checkout/portal/refunds, EVM/Solana intents and independent verification, deterministic invoices, entitlement lifecycle, scheduled plan changes and execution metering.
 - Organization analytics, platform metrics, scientific retrieval evaluation dashboard and static component catalogue.
 - Six themes, custom glyphs, semantic tokens, accessible primitives, haptics and state-driven R3F environment.
 - Durable IndexedDB outbox with auth-epoch scoping, conversation cloud synchronization, idempotent replay and cache fallback.
- Security hardening: server-owned role/policy/integration writes, knowledge ACL rules, uploader-bound Storage writes, SSRF redirect revalidation, tier-isolated rate limits and append-only conversation messages.
- Account and organization export triggers, sanitized commerce/integration archives and owner-readable export delivery.

## Deliberate boundaries

- Firestore remains the authoritative database; no Prisma or microservice layer was introduced.
- Cloud chat uses Firebase AI Logic. Server workflow/planner calls use the existing Vertex adapter.
- Model output never authorizes a tool. Authorization is rechecked before every execution.
- Missing provider configuration fails closed and is visible to the user.
- Crypto refund approval authorizes treasury execution; it does not fabricate a chain transfer.
- Unconfigured tax is reported as `unknown`, never as zero.
- Direct client creation of agents, workflows, projects and tasks is denied; server callables enforce plan and transition rules.

 - Real Firebase/Stripe/OAuth/RPC/SMTP/FCM credentials and cloud projects.
 - Live provider verification and production deployment.
 - Real-time presence, mentions, annotations and collaborative cursors.
- Localized notification templates and per-user quiet-hour timezones.
 - Tax-provider calculation, PDF invoice rendering, crypto treasury execution and scheduled chain re-observation.
 - Customer-facing verified plan-change payment flow; upgrade UI refuses a second full-price subscription.
 - Deletion completeness beyond query caps, including every Storage and legal-hold path.
- DNS-pinned outbound connections, Browser Background Sync registration, broader scientific benchmarks and distributed tracing/live monitoring-channel verification.

## Verification snapshot

See `TEST_RESULTS.md` for exact commands, runtimes and observed results. Audited typecheck, lint, focused unit/integration/rules tests, production builds, 115 browser acceptance tests, static guards and retrieval evaluation pass. Full-suite totals and live-provider behavior are not claimed.
