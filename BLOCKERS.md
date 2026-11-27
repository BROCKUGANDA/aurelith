# AURELITH — Blockers

**Snapshot 2026-11-27.** Only external dependencies appear here. Internal defects belong in code and tests, not in this list.

| ID | Blocker | Exact requirement | What remains runnable |
|---|---|---|---|
| E1 | Firebase project and credentials | Blaze project, web config, App Check site/debug keys, service identity | all local suites, emulator flows and production build |
| E2 | Secret Manager | enabled API, `AURELITH_SECRET_PROJECT`, IAM per secret | SSO/configuration tests with injected stores |
| E3 | Stripe | `AURELITH_STRIPE_SECRET_KEY`, webhook secret, `AURELITH_STRIPE_PRICE_{STARTER,PRO,ENTERPRISE}` | adapter, signature, checkout/refund contract tests |
| E4 | OAuth/OIDC apps | client IDs/secrets, redirect URIs, verified issuer/domain | state/PKCE/discovery/authorization tests |
| E5 | Vertex / Speech / Vision | ADC or workload identity with required roles | planner/OCR/STT/TTS tests with injected providers |
| E6 | EVM / Solana RPC and treasury | RPC URLs, chain/cluster registry, funded treasury | transaction construction and independent validation tests |
| E7 | SMTP / FCM | SMTP credentials and `NEXT_PUBLIC_FCM_VAPID_KEY` | notification templates, preference and fan-out tests |
| E8 | Git hosting and deployment approval | repository, Actions, production Environment reviewers | every CI command can run locally |
| E9 | Production domain and DNS | domain, HTTPS certificate, App Hosting backend | metadata, service worker and smoke scripts |

None of these blockers prevents further local implementation. They prevent live verification and deployment only.
