# AURELITH — Release Status

**Snapshot 2026-11-27.** No release has been deployed. Audited local gates pass; full-suite totals and live cloud activation are not claimed.

## Environments

| Environment | State | Notes |
|---|---|---|
| local | active | Firebase emulators, unit/rules/integration suites, web build and Playwright |
| dev | not provisioned | requires Firebase project and public web configuration |
| staging | not provisioned | requires rules/indexes/functions/App Hosting and provider credentials |
| production | not provisioned | requires approved tag, GitHub Environment reviewers and live secrets |

## External blockers

| Blocker | Exact need | Affected capability |
|---|---|---|
| Firebase project | Blaze project, web config, App Check keys, service identity | Auth, Firestore, Storage, AI Logic, App Hosting |
| Secret Manager | enabled API and per-secret IAM | SSO, integration credentials |
| Stripe | secret key, webhook secret, recurring Price IDs | hosted checkout, portal, refunds |
| OAuth providers | client IDs/secrets and redirect URIs | Slack/GitHub/OIDC live connections |
| Vertex / Speech / Vision | ADC or workload identity | live model planning, embeddings, OCR, STT/TTS |
| EVM / Solana | RPC URLs, chain/cluster registry, treasury addresses | live transaction verification |
| SMTP / FCM | SMTP credentials and VAPID key | live email/push delivery |
| GitHub | repository, Actions and production reviewers | CI/deploy execution |

No credential is fabricated and no live success is claimed from adapter tests.

## Local release gates

| Gate | Result |
|---|---|
| static guards | 5 / 5 pass |
| Functions typecheck / lint / build | pass |
| Functions focused unit | 92 / 92 |
| Firestore + Storage rules | 134 / 134 |
| Functions focused integration | 147 / 147 |
| Web typecheck / lint | pass |
| Web focused unit | 26 / 26 |
| Web production build | pass; 123 static + 9 dynamic route patterns |
| Retrieval evaluation | deterministic; recall@5 94.3% |
| Playwright acceptance | 115 / 115 |
| Dependency audit | 0 high / 0 critical in both trees |

Exact commands, runtimes and non-claims are in `TEST_RESULTS.md`.

## Deployment path

1. Provision Firebase project, Secret Manager and live provider secrets.
2. Configure public Firebase/App Check values and HTTPS smoke URL.
3. Deploy to staging and verify Auth, inference, rules, payments and provider behavior.
4. Push an approved `vMAJOR.MINOR.PATCH` tag and require successful CI for that commit.
5. Require GitHub `production` Environment approval and synthetic smoke credentials.
6. Run pre-deploy backup and deploy Firestore rules/indexes, Storage rules and Functions.
7. Deploy App Hosting, then run authenticated inference and public smoke tests.
8. Run the 15-minute observation window and upload backup/smoke/rollout evidence.

The deployment workflow is `.github/workflows/deploy.yml`. Rollback and backup procedures are in `docs/DEPLOYMENT.md` and `docs/OPERATIONS.md`.
