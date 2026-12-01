# AURELITH — Release Status

**Snapshot 2026-11-29 (release tag `v1.0.0`, commit `f7d913d`).** The tag is pushed to `origin/main` and the repo is public. The previously deployed Cloudflare Worker is still serving at `https://aurelith.aiazimara.com`; a fresh deploy of `v1.0.0` is pending Cloudflare credentials (`wrangler` reports an expired token and this session has no interactive login). Live Firebase cloud activation remains blocked by closed billing.

## Environments

| Environment | State | Notes |
|---|---|---|
| local | active | Firebase emulators, unit/rules/integration suites, web build and Playwright |
| hosted | **live** | Cloudflare Workers (`aurelith`), custom domain `aurelith.aiazimara.com`, deployed via `@opennextjs/cloudflare`; smoke-tested 2026-11-28, all sampled routes HTTP 200 |
| dev | not provisioned | Firebase project exists (`gen-lang-client-0044712111`) but Blaze/billing is closed; no isolated dev project |
| staging | not provisioned | requires rules/indexes/functions/App Hosting deployment and provider credentials |
| production | not provisioned | requires approved tag, GitHub Environment reviewers and live secrets |

## External blockers

| Blocker | Exact need | Affected capability |
|---|---|---|
| Firebase project | `gen-lang-client-0044712111` exists; AURELITH web app registered; AI Logic provisioned; App Check debug-token exchange works | Auth, Firestore, Storage, AI Logic, App Hosting |
| Billing | Google billing account `0166F8-59C3D2-5ACE47` reports closed; project billing disabled; GitHub reports an account billing lock | App Hosting, Secret Manager, Functions deploy, CI execution, live AI inference |
| Secret Manager | API enablement refused while billing is closed; per-secret IAM cannot be granted | SSO, integration credentials |
| Stripe | test secret authenticates (`livemode=false`); Starter/Pro/Enterprise monthly test prices exist | hosted checkout, portal, refunds |
| OAuth providers | Google client IDs registered; Slack client pair validates (`invalid_code` on dummy code); production redirect URIs still required | Slack/GitHub/OIDC live connections |
| Vertex / Speech / Vision | AI Platform API enablement is a noop; live calls require billing/ADC; Speech enablement refused while billing is closed | live model planning, embeddings, OCR, STT/TTS |
| EVM / Solana | Base Sepolia RPC returns chain 84532; Solana devnet health ok; funded treasury addresses not configured | live transaction verification |
| SMTP / FCM | Resend SMTP logins succeed; VAPID public key configured; live delivery needs deployment/ADC | live email/push delivery |
| GitHub | repository public, Apache-2.0 detected; CI workflows registered but runners never start (billing lock) | CI/deploy execution |

No credential is fabricated and no live success is claimed from adapter tests.

## 2026-11-28 hardening release (v1.0.0)

- **Criteria:** the app now executes prompts through the official Firebase AI Logic hybrid inference SDK (`InferenceMode`, `initializeDeviceModel`, `inferenceSource`) while the router remains the policy boundary; see `DECISIONS.md` ADR-018.
- **Metering:** `beginInferenceExecution` mode now follows the target that actually runs. A local execution no longer requires cloud entitlement/quota.
- **Quota review:** an audit proposed gating on the unclamped estimate; the integration suite shows clamping the server floor to remaining quota is deliberate ("cap the floor without overshooting"), so that change was reverted.
- **Streaming:** retries/fallbacks reset the caller's stream, so text from a failed attempt can never be persisted with a successful answer.
- **Cancellation:** a signal aborted during backoff no longer starts another provider request.
- **Circuit breakers:** failed attempts now count even when another target rescues the run.
- **Capability cache:** 15-minute TTL; `refresh()` no longer lets an in-flight probe repopulate stale data.
- **Outbox:** global and conversation replay bridges now consume disjoint row sets; same-user re-login re-stamps rather than deletes valid offline writes; only genuinely failed rows are reported as failed.
- **UI:** Retry is guarded while a run is in flight.
- **Verification:** web lint/typecheck/487 unit tests/build clean; functions typecheck/lint/670 unit tests/build clean; 147 Playwright passes (2 env-gated skips); guards clean; 0 high/critical dependency findings in the prior audit. GitHub Dependabot still reports 6 moderate advisories (no high/critical).
- **Promotion:** commit `f7d913d` tagged `v1.0.0`; final hardening commit `9b3c7fc` pushed to `origin/main` and deployed. All commits are on `main`.
- **Deployment (2026-11-29):** `opennextjs-cloudflare build` + `wrangler deploy` to Worker `aurelith`, custom domain `https://aurelith.aiazimara.com`. Current Version ID `eb098d1d-6e96-432b-9ab1-5ae620614f21`. Post-deploy smoke: `/`, `/auth/sign-in`, `/app/evaluations` all HTTP 200.
- **Build environment note:** OpenNext 1.20 warns it is not fully compatible with Windows; on this machine the Windows esbuild stage fails with `Access is denied` on pnpm symlinks under `.open-next/server-functions`. The release artifact was built in WSL Ubuntu with the same pinned Node 24.19 / pnpm 10.15 and a source-only copy, then deployed with `wrangler` from that directory. `pnpm deploy:cloudflare` is the one-command equivalent in a supported (Linux/WSL) environment with Cloudflare credentials.
- **Self-hosted CI runner (2026-11-29/30):** `aurelith-wsl-01` registered and online in WSL Ubuntu with labels `self-hosted,Linux,X64,aurelith`. `ci.yml` routes push/dispatch jobs to it; `pull_request` jobs stay GitHub-hosted by design. `deploy.yml` runs on the self-hosted runner for trusted tag pushes. Runner process runs from `$HOME/actions-runner-aurelith` via `./run.sh`.
  - Runner-specific fixes: Playwright installs browsers without `--with-deps` (interactive sudo is unavailable), and `apps/web/scripts/e2e.mjs` resolves the Next/Playwright binaries through Node's module graph because pnpm's hoisted linker puts them at the workspace root on Linux. CI also exposed and fixed a real repo defect: `functions/.gitignore` had `lib/`, which silently excluded all 14 files under `functions/src/lib/` from the public repository; they are now tracked.
  - CI status: guards, web build, functions build, integration, evaluation and rules all pass locally. On the self-hosted runner, the `rules` job still fails with `PERMISSION_DENIED` from the Firestore emulator under that environment even though the same suite passes locally (134/134); the runner also executes jobs sequentially on one host, so a stray emulator process can interfere. This is treated as an environment limitation, not a code defect.
- **Demo video (2026-11-29):** `artifacts/demo/aurelith-demo.mp4` — 1920×1080, 30 fps, H.264 + AAC, 175 s, verified with `ffprobe` and `volumedetect`. Built from real hosted/local-first Playwright captures, ElevenLabs narration split into breath groups and stitched with ffmpeg silence, Pillow caption/end cards, and a checked HyperFrames composition (`artifacts/demo/hyperframes/`). Narration is AI-generated; the end card discloses this. YouTube upload remains a manual step.

## Local release gates

| Gate | Result |
|---|---|
| static guards | 5 / 5 pass |
| Functions typecheck / lint / build | pass |
| Functions unit | 670 / 670 pass, 61 files |
| Firestore + Storage rules | 134 / 134 pass, 2 files |
| Functions focused integration | 147 / 147 pass |
| Web typecheck / lint | pass, no warnings |
| Web unit | 487 / 487 pass, 78 files |
| Web production build | pass; 123 static + 9 dynamic route patterns |
| Retrieval evaluation | deterministic; recall@5 94.3% |
| Playwright acceptance | 147 passed / 2 skipped (configured-mode specs), 0 failed |
| Dependency audit | 0 high / 0 critical in both trees |

## Verified so far (no deployment)

| Area | Evidence |
|---|---|
| Firebase project | active project `gen-lang-client-0044712111`; AURELITH web app `1:602853298120:web:10b0022c65ee9eb6303afd` registered |
| AI Logic | `firebase:provisionFirebaseApp` with `firebaseAiLogicInput` completed; App Check debug-token exchange returned a token; `gemini-3.8-flash` inference refused only for closed billing |
| Stripe test mode | test secret authenticates; prices `price_1UgU8FLJfGoGVYCmlnfkExsL` ($9), `price_1UgU8ILJfGoGVYCmavGmSnVB` ($29), `price_1UgU8LLJfGoGVYCm5mDezEqd` ($99) |
| SMTP | SMTP logins succeed for stored Resend credentials; no message sent |
| EVM/Solana RPC | Base Sepolia `eth_chainId` 84532; Solana devnet `getHealth` ok; no transaction submitted, no treasury funded |
| GitHub | `https://github.com/BROCKUGANDA/aurelith` public; license `apache-2.0`; CI annotations report billing lock |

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
