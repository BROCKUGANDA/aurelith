# AURELITH — Implementation Plan

**Snapshot 2026-11-27.** Phases are dependency order, not permission to omit product scope.

| Phase | State | Deliverables |
|---|---|---|
| 1. Reconnaissance | complete | repository, architecture, dependency, risk and module audits |
| 2. Technical foundation | complete | strict TypeScript, pnpm/npm workspaces, error taxonomy, testing, CI |
| 3. Design system | complete | brand assets, glyphs, six themes, tokens, primitives, motion, haptics, R3F, catalogue |
| 4. Identity and organizations | complete locally | Auth, TOTP MFA enrollment, OIDC SSO, domain claims, roles, teams, invitations, tenancy |
| 5. Hybrid intelligence | complete locally | Firebase AI Logic, browser Prompt API, routing/fallback, policy, metering, provenance |
| 6. Knowledge and multimodal | complete locally | parsing, OCR seam, versions, fusion/reranking, ACLs, citations, video frames, audio-to-knowledge |
| 7. Agents and workflows | complete locally | planner, tool registry, authorization, budgets, approvals, workflow engine and builder |
 | 8. Collaboration and enterprise | partial | projects/tasks/comments/shares/admin implemented; presence/mentions/cursors remain |
| 9. Commerce | partial | plans, subscriptions, Stripe, EVM/Solana verification, invoices, entitlements and metering implemented; plan-change payment, tax/PDF and treasury refunds remain |
 | 10. Complete UI | complete locally | mandated route families connected to real surfaces and states |
| 11. Security and scientific validation | partial | rules/threat controls and retrieval benchmark implemented; deletion completeness, broader benchmarks and tracing remain |

## Remaining execution order

1. Implement presence, mentions, anchored annotations and collaborative cursors.
2. Complete deletion beyond query caps, including Storage, export tasks and every legal-hold path.
3. Complete verified plan-change checkout, tax/PDF invoices, scheduled chain re-observation and crypto treasury refunds.
4. Add Browser Background Sync, broader model/agent/workflow benchmarks and distributed tracing.
5. Provision Firebase, Secret Manager and provider accounts.
6. Deploy rules/indexes, Functions and App Hosting to staging.
7. Run live Auth, App Check, inference, OCR/STT/TTS, Stripe and RPC smoke tests.
8. Verify monitoring notification channels and backup restore.
9. Require production Environment approval and deploy an approved release tag.
10. Observe the 15-minute error-budget window and record rollout evidence.
