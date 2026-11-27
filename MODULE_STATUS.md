# AURELITH — Module Status

**Snapshot 2026-11-27.** Status is based on the current source and captured local gates, not the earlier 11:38 snapshot.

Status vocabulary:

- `verified-local`: implemented and exercised by automated tests against the real local code path.
- `implemented-local`: implemented and type/lint checked; live provider behavior is not claimed.
- `partial`: a real subset works, with the remaining boundary stated explicitly.
- `blocked-live`: code and configuration exist, but real credentials or infrastructure are required.

| Module | Status | Evidence | Remaining boundary |
|---|---|---|---|
| **A. Intelligence workspace** | `verified-local` | `apps/web/src/app/app/intelligence/page.tsx`; `lib/intelligence/conversation.ts`; `lib/intelligence/cloud-repository.ts`; `lib/db/repositories/intelligence.ts`; `functions/src/modules/conversations.ts` | Live Firebase AI Logic calls require project configuration. Chat is not a document-grounded research workflow unless knowledge context is explicitly supplied. |
| **B. Hybrid intelligence engine** | `verified-local` | `lib/inference/{local-adapter,firebase-adapter,router,hybrid-client,execution-recording}.ts`; `functions/src/modules/{inference,inference-reconcile,policies}.ts` | Browser Prompt API availability is device-dependent; cloud execution requires Firebase/Vertex credentials. |
| **C. Model management** | `implemented-local` | `functions/src/models/*`; `apps/web/src/components/models/*`; `apps/web/src/app/app/models/*` | Provider health is configuration-based, not a live probe. |
| **D. Multimodal** | `verified-local` | `functions/src/multimodal/*`; `functions/src/modules/media.ts`; `apps/web/src/lib/knowledge/media.ts`; `apps/web/src/components/knowledge/media-understanding.tsx` | Live OCR, vision, STT and embeddings require provider credentials. Video understanding uses browser-extracted frames. |
| **E. Knowledge / RAG** | `verified-local` | `functions/src/knowledge/{parse,chunk,embed,store,ingest,retrieve,access,fusion,rerank,versions,reconcile}.ts`; `apps/web/src/components/knowledge/*` | Live semantic quality depends on configured embeddings/reranker. Entity extraction is not implemented. |
| **F. Document intelligence** | `verified-local` | `functions/src/knowledge/parse.ts`; `functions/src/multimodal/vision.ts`; `apps/web/src/components/knowledge/document-view.tsx` | PDF OCR uses Cloud Vision when configured. DOCX/PDF/XLSX parser behavior is tested locally; live OCR is not. |
| **G. Agentic OS** | `verified-local` | `functions/src/orchestration/*`; `functions/src/modules/{agent-planner,agent-runs,agent-definitions}.ts`; `apps/web/src/components/agents/*` | Model planning requires configured Vertex. Browser/sandbox execution environments are not exposed; tools execute server-side only. |
| **H. Workflow automation** | `verified-local` | `functions/src/workflows/*`; `apps/web/src/components/workflows/*`; `apps/web/src/lib/workflows/*` | Loops are deliberately rejected. Live AI/HTTP calls depend on configuration and approved hosts. |
| **I. Tasks and projects** | `verified-local` | `functions/src/collaboration/{tasks,task-state,projects,project-members}.ts`; `apps/web/src/components/workspace/*`; `apps/web/src/app/app/tasks/[id]/page.tsx` | Presence and cursors are not implemented. |
| **J. Search and discovery** | `verified-local` | `functions/src/search/*`; `apps/web/src/components/search/search-surface.tsx`; `functions/src/knowledge/access.ts` | Unified search is lexical; semantic search is available through knowledge retrieval, not the unified result list. |
| **K. Voice and real-time interaction** | `verified-local` | `functions/src/voice/*`; `apps/web/src/components/voice/voice-surface.tsx`; `apps/web/src/components/settings/browser-push.ts`; `apps/web/src/app/firebase-messaging-sw.js/route.ts` | Live STT/TTS/FCM requires credentials and a configured browser push key. |
| **L. Collaboration** | `partial` | `functions/src/collaboration/*`; task comments/milestones/dependencies/attachments; collection shares; project membership transactions | Real-time presence, mentions, annotations and collaborative cursors do not exist. |
| **M. Administration** | `verified-local` | `functions/src/{modules/organizations,modules/roles,modules/policies,admin,sso,domains}/*`; `functions/src/lib/mfa.ts`; `apps/web/src/components/organization/*`; `apps/web/src/app/admin/*` | TOTP and organization-wide MFA policy are implemented; live OIDC requires issuer/client credentials. |
| **N. Notifications** | `verified-local` | `functions/src/notifications/*`; `apps/web/src/components/notifications/*`; `/unsubscribe`; browser push registration and service worker | Weekly consented digest and signed unsubscribe are implemented; live SMTP/FCM delivery requires configuration. |
| **O. Analytics and observability** | `implemented-local` | `functions/src/analytics/*`; `functions/src/admin/metrics.ts`; `apps/web/src/components/analytics/*`; `firebase/monitoring/*` | Historical rollups, distributed tracing and live alert-channel verification remain external/operational work. |
| **Commerce** | `partial` | `functions/src/billing/*`; `functions/src/payments/*`; `functions/src/modules/commerce.ts`; `apps/web/src/components/billing/*`; `apps/web/src/components/admin/refunds-panel.tsx` | Live Stripe/RPC, tax/PDF invoices, customer plan-change checkout and crypto treasury execution remain. |
| **Integration connectors** | `implemented-local` | `functions/src/integrations/*`; `apps/web/src/components/integrations/*` | Live OAuth apps and Secret Manager are required. |
| **Design system** | `verified-local` | `apps/web/src/lib/design/*`; `apps/web/src/components/ui/*`; `apps/web/src/components/glyphs/*`; `brand-assets/*`; `/app/evaluations/catalogue` | Framer Motion is installed but route transitions do not use it. |
| **Offline and sync** | `verified-local` | `apps/web/src/lib/data/{outbox,cloud-cache,firestore-io}.ts`; `functions/src/modules/conversations.ts` | Background Sync registration is not implemented; replay occurs on mount/reconnect. |
| **Evaluation** | `verified-local` | `evaluation/*`; `apps/web/src/app/app/evaluations/*`; `apps/web/src/components/evaluations/*` | Current benchmark covers retrieval, not every model/agent/workflow category. |
| **Release and operations** | `blocked-live` | `apphosting.yaml`; `.github/workflows/{ci,deploy}.yml`; `scripts/{backup-firebase,rollback-apphosting,smoke-firebase,observe-release}.mjs`; `docs/{DEPLOYMENT,OPERATIONS}.md` | CI/release automation is implemented; no Firebase project, production credentials, reviewers or live provider accounts are configured. |

## Current audited verification

- Backend focused unit: **92 / 92**.
- Firestore + Storage rules: **134 / 134**.
- Backend focused integration: **147 / 147**.
- Frontend focused unit: **26 / 26**.
- Production build: **123 static routes + 9 dynamic route patterns**.
- Playwright acceptance: **115 / 115**.
- Retrieval evaluation: deterministic; **recall@5 94.3%**.
- Static guards: **5 / 5**; dependency audits: **0 high / 0 critical** in both trees.
- Full unit suites were not rerun; exact commands and runtime caveats are in `TEST_RESULTS.md`.
