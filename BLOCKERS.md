# AURELITH — Blockers

**Snapshot 2026-11-27.** Only external dependencies appear here. Internal defects belong in code and tests, not in this list.

| ID | Blocker | Exact requirement | Status (2026-11-27) | What remains runnable |
|---|---|---|---|---|
| E1 | Firebase project and credentials | Blaze project, web config, App Check site/debug keys, service identity | Partial: project `gen-lang-client-0044712111` active, AURELITH web app registered, AI Logic provisioned, debug-token exchange works; Blaze/App Hosting blocked by closed billing | all local suites, emulator flows and production build |
| E2 | Secret Manager | enabled API, `AURELITH_SECRET_PROJECT`, IAM per secret | Blocked: API enablement refused while billing is closed | SSO/configuration tests with injected stores |
| E3 | Stripe | `AURELITH_STRIPE_SECRET_KEY`, webhook secret, `AURELITH_STRIPE_PRICE_{STARTER,PRO,ENTERPRISE}` | Partial: test secret authenticates, three monthly test prices exist; live webhook endpoint needs deployment | adapter, signature, checkout/refund contract tests |
| E4 | OAuth/OIDC apps | client IDs/secrets, redirect URIs, verified issuer/domain | Partial: Google client IDs registered, Slack pair validates, GitHub credentials present; production redirect URIs need hosted domain | state/PKCE/discovery/authorization tests |
| E5 | Vertex / Speech / Vision | ADC or workload identity with required roles | Partial: AI Platform enablement is a noop; live calls need billing/ADC; Speech enablement refused while billing is closed | planner/OCR/STT/TTS tests with injected providers |
| E6 | EVM / Solana RPC and treasury | RPC URLs, chain/cluster registry, funded treasury | Partial: Base Sepolia chain 84532 and Solana devnet health verified; no funded treasury, no transaction submitted | transaction construction and independent validation tests |
| E7 | SMTP / FCM | SMTP credentials and `NEXT_PUBLIC_FCM_VAPID_KEY` | Partial: Resend SMTP logins succeed, VAPID public key configured; live delivery needs deployment/ADC | notification templates, preference and fan-out tests |
| E8 | Git hosting and deployment approval | repository, Actions, production Environment reviewers | Partial: repo public with Apache-2.0; CI runners never start (GitHub billing lock) | every CI command can run locally |
| E9 | Production domain and DNS | domain, HTTPS certificate, App Hosting backend | Resolved differently: Firebase App Hosting remains blocked by closed billing, but the product is hosted on Cloudflare Workers at `https://aurelith.aiazimara.com` (custom domain, post-deploy smoke test passed) | metadata, service worker and smoke scripts |
