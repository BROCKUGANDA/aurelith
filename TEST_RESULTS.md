# AURELITH — Test Results

**Snapshot 2026-11-27 (code commit `cc9c856`).** These are the commands and results observed in the current working tree.

## Runtime

| Tool | Version used |
|---|---|
| Node — typecheck, lint, builds, unit tests, web browser tests | `v26.7.0` |
| Node — Firestore/Storage emulator rules and integration tests | `v24.19.0` |
| pnpm | `10.15.0` |

The pinned `v24.4.1` runtime was not installed locally. Emulator suites were run with the installed
Node 24 LTS (`v24.19.0`); CI still pins `24.4.1` and must confirm parity before release.

## Observed gates

| Gate | Command | Result |
|---|---|---|
| Static guards | `node scripts/verify-all.mjs --fast` | **5/5 pass** — secrets, docs, brand sync, contrast |
| Frontend typecheck | `pnpm typecheck` | pass |
| Frontend lint | `pnpm lint` | pass, no warnings |
| Frontend unit | `pnpm test` | **476/476 pass**, 77 files |
| Frontend production build | `pnpm build` | pass; **123 static routes + 9 dynamic route patterns = 132** |
| Backend typecheck | `npm run typecheck` | pass |
| Backend lint | `npm run lint` | pass |
| Backend build | `npm run build` | pass |
| Backend unit | `npm test` | **670/670 pass**, 61 files |
| Firestore + Storage rules | emulator + `vitest.rules.config.ts` on Node 24 | **134/134 pass**, 2 files |
| Backend focused integration | emulator + 10 policy/inference/billing/knowledge/workflow/digest/privacy/agent/SSO files | **147 / 147 pass** |
| Playwright acceptance | `pnpm test:e2e` (runner builds a Firebase-unconfigured bundle; see `apps/web/scripts/e2e.mjs`) | **147 passed / 2 skipped** (environment-gated configured-mode specs), 0 failed |
| Retrieval determinism | `npm run eval:verify` | pass; byte-identical runs |
| Retrieval baseline | `npm run eval:check` | pass; recall@5 **94.3%** |
| Workflow/script syntax | Python YAML parse; `node --check` | pass |
| Web dependency audit | `pnpm audit --audit-level=high` | **0 high / 0 critical**; 4 moderate |
| Functions dependency audit | `npm audit --audit-level=high` | **0 high / 0 critical**; 21 moderate |

## Important regressions repaired

- Remote Config defaults, stale repository exports and unsafe test spreads no longer break typecheck.
- Integration redirects are revalidated per hop; webhook fan-out checks entitlement and circuit state.
- Browser inference cannot complete with less than the server-authorized reservation; live availability caps each hold.
- Workflow and agent model calls use policy/entitlement/quota governance; workflow RAG carries a resolved caller.
- Direct client role/policy/integration mutations are denied; knowledge ACLs and uploader-bound Storage writes are enforced.
- Organization-wide MFA policy is enforced in callables and Firestore content rules; Firebase `auth_time` is normalized to milliseconds.
- Workflow and agent approval decisions use compare-and-set claims; cancellation and entitlement revocation preserve state.
- Organization exports run through a real trigger and include sanitized commerce/integration history; owners can poll/download.
- Weekly consented digests use a persisted cursor and signed expiring unsubscribe links.
- Account deletion retains and anonymizes organization knowledge instead of destroying shared citations.
- Billing validates paid amount/status, consumes plan-change evidence once, revokes superseded entitlements and writes crypto invoices.
- CI now includes integration, dependency and contrast gates; release deploys rules/functions before App Hosting and records observation evidence.

## Not claimed

- The full Playwright suite was rerun against the current tree (147 passed / 2 skipped); the two skips are configured-mode specs that only run when a Firebase web config is supplied (`e2e/sso.spec.ts`).
- No live Firebase, Stripe, OAuth, Vertex, Vision, Speech, SMTP, FCM or RPC behavior was verified beyond the non-deployment checks in `RELEASE_STATUS.md`.
- No production deployment, monitoring-channel test, backup restore or mainnet transaction was performed.
- Billing remains closed, so App Hosting, Secret Manager, Functions deployment, CI execution and live AI inference are blocked.
- DNS-pinned outbound connections, complete deletion cursor/Storage coverage, real-time collaboration, plan-change checkout,
  tax/PDF invoices, crypto treasury refunds and broader benchmarks remain open.
