# AURELITH — QA Matrix

**Audited 2026-11-27 against the implemented tree.** This matrix replaces the stale 2026-11-26
snapshot. `verified-local` means an automated test exercises the real local code path;
`implemented-local` means the path exists and is type/lint checked; `blocked-live` means provider
credentials or infrastructure are still required; `partial` names the missing boundary.

| # | Journey | Implemented path | Status | Remaining boundary |
|---|---|---|---|---|
| 1 | Registration | `apps/web/src/app/auth/sign-up`; `lib/firebase/auth.ts` | implemented-local | live Firebase project |
| 2 | Sign-in | `apps/web/src/app/auth/sign-in`; `lib/hooks/use-auth.tsx` | implemented-local | live Firebase project |
| 3 | MFA enrolment + org enforcement | `apps/web/src/app/auth/mfa`; `functions/src/lib/mfa.ts`; policy engine; rules tests | verified-local | live factor enrollment |
| 4 | SSO sign-in | `functions/src/sso/*`; `domains/claims.ts`; organization SSO UI | implemented-local | live OIDC issuer/client; SAML absent |
| 5 | Onboarding | `apps/web/src/app/onboarding`; `components/onboarding` | verified-local | completion marker is local |
| 6 | Device detection | `lib/inference/capabilities.ts` | verified-local | device-dependent |
| 7 | Local model initialization | `lib/inference/local-adapter.ts` | implemented-local | supported browser/model required |
| 8 | Cloud model initialization | `lib/firebase/client.ts`; `lib/inference/firebase-adapter.ts` | blocked-live | Firebase AI Logic configuration |
| 9 | Local inference | `lib/inference/local-adapter.ts`; intelligence page | implemented-local | Prompt API support |
| 10 | Cloud inference | Firebase AI Logic adapter; intelligence page | blocked-live | Firebase AI Logic configuration |
| 11 | Hybrid fallback | `lib/inference/{router,fallback,hybrid-client}.ts` | verified-local | live provider quality |
| 12 | Offline capture | Dexie repositories; intelligence page | implemented-local | local device storage |
| 13 | Offline knowledge access | `lib/data/cloud-cache.ts`; knowledge repositories | verified-local | previously cached records only |
| 14 | Reconnect sync | `lib/data/outbox.ts`; auth-epoch-scoped replay bridge | verified-local | Browser Background Sync absent |
| 15 | Document upload | `lib/knowledge/upload.ts`; Storage rules; ingestion trigger | verified-local | live Storage |
| 16 | Document analysis | `functions/src/{knowledge,multimodal}/*`; document UI | implemented-local | live OCR/vision credentials |
| 17 | Knowledge create + ingest | collection/document repositories; `knowledge/ingest.ts` | verified-local | live embeddings optional |
| 18 | Knowledge retrieval | `knowledge/retrieve.ts`; `retrieveKnowledge` | verified-local | live semantic quality |
| 19 | Research flow | `/app/research`; retrieval callable | partial | not a persistent multi-step research graph |
| 20 | Agent create | `modules/agent-definitions.ts`; agents UI | implemented-local | plan/entitlement gates |
| 21 | Agent configure | `components/agents/agent-detail.tsx` | implemented-local | live model planning |
| 22 | Agent execute | `modules/agent-runs.ts`; governed model wrapper | verified-local | live Vertex provider |
| 23 | Approval gate | agent/workflow approval callables | verified-local | live notifications |
| 24 | Tool execution + denial | `orchestration/{runtime,authorize,tool-registry}.ts` | verified-local | server-only execution |
| 25 | Workflow create | `workflow-definitions.ts`; builder UI | implemented-local | plan/entitlement gates |
| 26 | Workflow publish | `workflows/callables.ts`; immutable versions | verified-local | none local |
| 27 | Workflow execute | `workflows/{runtime,callables,schedule,webhook}.ts` | verified-local | live AI/HTTP providers |
| 28 | Project create | `collaboration/projects.ts`; projects UI | verified-local | none local |
| 29 | Team invite | `modules/organizations.ts`; `collaboration/teams.ts` | verified-local | live email delivery |
| 30 | Real-time collaboration | comments, milestones, dependencies, attachments, shares | partial | presence, mentions, annotations, cursors absent |
| 31 | Organization create | `modules/organizations.ts` | verified-local | live email/Firebase |
| 32 | Roles | `lib/authz.ts`; `modules/roles.ts`; rules | verified-local | permission catalog governance |
| 33 | Policies | `modules/policies.ts`; policy editor; rules | verified-local | live rollout |
| 34 | Integration connect | `integrations/{callables,state,adapters,secrets}.ts` | implemented-local | live OAuth apps/Secret Manager |
| 35 | Integration revoke | disconnect callable; secret destruction | implemented-local | live provider revocation |
| 36 | Subscription purchase | plans, settlement, lifecycle, entitlements | implemented-local | live Stripe/RPC |
| 37 | Subscription upgrade | proration + single-use `plan_change` evidence API | partial | customer-facing verified payment flow absent |
| 38 | Subscription downgrade | `billing/change-plan.ts`; scheduled changes | verified-local | live scheduler |
| 39 | Subscription cancel | lifecycle + renewal scheduler | verified-local | live provider |
| 40 | Fiat payment | Stripe adapter; signed webhook; lifecycle | implemented-local | live Stripe credentials |
| 41 | EVM payment | chain observer; validator; settlement | implemented-local | live RPC/treasury |
| 42 | Solana payment | chain observer; validator; settlement | implemented-local | live RPC/treasury |
| 43 | Reconciliation | inference sweeper; abandoned-intent grace; settlement ledger | partial | scheduled chain re-observation/treasury refunds absent |
| 44 | Entitlement grant | `modules/entitlements.ts`; plan sync | verified-local | live provider events |
| 45 | Entitlement revoke | entitlement callable; superseded-plan revocation | verified-local | live provider events |
| 46 | Usage limits | transactional reservations; server billing floor; governed server inference | verified-local | live provider usage quality |
| 47 | Invoice/receipt retrieval | invoice list; paid/admin-only receipt callable | verified-local | PDF rendering/tax provider absent |
| 48 | Account export | account + org triggers; ZIP; owner-readable delivery UI | verified-local | live signed URLs |
| 49 | Account deletion | request, grace, purge, tombstones | partial | capped deletion/storage/hold completeness remains |
| 50 | Admin incident handling | `admin/platform.ts`; operations UI | implemented-local | live monitoring channels |

## Highest-risk remaining boundaries

1. Payment reconciliation and crypto refunds require live RPC/treasury configuration and scheduled chain re-observation.
2. Account/org deletion must be proven complete beyond query caps, including Storage and every legal-hold path.
3. Collaboration presence, mentions, anchored annotations and cursors are not implemented.
4. Production credentials, monitoring channels and deployed-rule verification remain external blockers.
5. The upgrade UI deliberately refuses to create a second full-price subscription until a verified plan-change payment flow exists.

Exact commands and observed results belong in `TEST_RESULTS.md`; this matrix intentionally publishes no stale test totals.
