# App Hosting deployment runbook (AURELITH)

Scope: repo → Firebase project → Cloud Functions + Firestore/Storage rules +
Firebase App Hosting for `apps/web` (Next.js App Router, SSR).

The only deploy commands shown are ones this repo already uses
(`functions/package.json`, root `package.json`) or that were confirmed against
the local Firebase CLI (`firebase-tools` 15.37.0, `<command> --help`). Anything
that could not be confirmed from the repo/CLI is marked
`verify against provider docs`.

**`firebase.json` and App Hosting:** the relationship is declared with the
CLI-supported `apphosting` block (`backendId`, `rootDir`, `ignore` — the shape
printed by `firebase deploy --only apphosting` detailed help in
`firebase-tools` 15.37.0):

```json
"apphosting": {
  "backendId": "aurelith-web",
  "rootDir": "apps/web",
  "ignore": ["node_modules", ".git", ".next"]
}
```

`rootDir` must contain `apphosting.yaml`, which is why
`apps/web/apphosting.yaml` exists alongside the canonical root copy. There is
deliberately **no `hosting` block**: a classic Firebase Hosting site would be a
second, conflicting front door for the same web app; App Hosting owns serving
(its own backend + Cloud Run service). Deploying with
`firebase deploy --only apphosting` (or `--only apphosting:aurelith-web`)
uses this block; the backend must already exist (step 8).

---

## 0. What is already in the repo

| File | Purpose |
|---|---|
| `apphosting.yaml` | Canonical App Hosting config (runConfig + web env). |
| `apps/web/apphosting.yaml` | Operative copy; App Hosting reads it from the backend root directory (`apps/web`). Keep identical to the root file. |
| `firebase.json` | Functions/rules/indexes/storage/emulators only (`predeploy` builds functions). |
| `.firebaserc.example` | Project aliases `default`/`staging`/`production`. |
| `functions/.env.example` | Every env var `functions/src/**` reads. |
| `.env.example` | Every env var `apps/web/src/**` reads (all `NEXT_PUBLIC_*`). |

---

## 1. Prerequisites — must exist before step 2

- Node.js ≥ 22.11 and pnpm 10.15 (`package.json` `engines`/`packageManager`).
- Firebase CLI matching the repo: `firebase --version` → 15.x (15.37.0 used here).
- A Google Cloud project on the **Blaze** plan (Functions, App Hosting and
  Secret Manager require billing; `verify against provider docs` for current
  App Hosting billing rules).
- `gcloud` CLI authenticated for the same account (steps 3, 6).

```bash
firebase login
gcloud auth login
```

## 2. Create/choose the project and web app

```bash
cp .firebaserc.example .firebaserc        # then edit aliases to real project ids
firebase use --add                        # pick the project, name the alias
```

A Firebase **Web app** registration is required for App Hosting
(`--app <webAppId>`). Create it in the console (Project settings → Your apps)
or `firebase apps:create web aurelith-web` (`verify against provider docs`:
flag set depends on CLI version). Record the app id.

## 3. Enable APIs

```bash
gcloud services enable \
  firebase.googleapis.com \
  firestore.googleapis.com \
  storage.googleapis.com \
  cloudfunctions.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  --project <project-id>
```

Exact API list for App Hosting (`firebaseapphosting.googleapis.com`) —
`verify against provider docs`; enable it too if `gcloud services list` does not
already show it.

## 4. Create Firestore

Must exist before deploying rules or starting functions.

```bash
firebase firestore:locations --project <project-id>
firebase firestore:databases:create "(default)" --location <location-id> --project <project-id>
```

Database id and `--location` are confirmed CLI flags; use the id `(default)`
unless the code is changed to a named database (`verify against provider docs`).
Firestore **Native** mode is required (the code uses the Firestore SDK).

## 5. Deploy rules, indexes, storage rules

```bash
firebase deploy --only firestore:rules,firestore:indexes,storage --project <project-id>
```

Same targets as `functions/package.json` → `deploy`. The default Storage bucket
(`<project-id>.appspot.com`) must exist before storage rules deploy
(`verify against provider docs`).

Validate locally first (emulators; Java 21 on PATH is required by the Firestore
emulator):

```bash
npm --prefix functions run test:rules
```

## 6. Secrets and server environment

Two distinct mechanisms — do not mix them:

1. **Secret Manager (referenced by code).** SSO client secrets and integration
   credentials are stored in Secret Manager in `AURELITH_SECRET_PROJECT`
   (`functions/src/integrations/secrets.ts`); `sso_configs.secretRef` must match
   `projects/<project>/secrets/<name>/versions/<n>` (validated by
   `configureSso`). Create them at connect/configure time or up front:

   ```bash
   firebase functions:secrets:set <SECRET_NAME> --project <project-id>   # prompts for the value
   ```

   (Flag confirmed from `firebase functions:secrets:set --help`; this command
   creates/updates the secret and, with `--force`, offers to wire it into
   functions. This repo does not declare per-function `secrets:` bindings, so
   only secrets read through Secret Manager at runtime — SSO/integration — need
   it. `verify against provider docs` before relying on `--force`.)

2. **Plain function environment variables** listed in `functions/.env.example`
   (`AURELITH_INVITE_SIGNING_SECRET`, `AURELITH_WORKFLOW_WEBHOOK_SECRET`,
   `AURELITH_FIAT_WEBHOOK_SECRET`, `AURELITH_STRIPE_SECRET_KEY`,
   `AURELITH_SMTP_*`, `AURELITH_GITHUB_*`, `AURELITH_SLACK_*`, chain registries,
   retention, provider switches). How these reach deployed v2 functions depends
   on the CLI's env-file support for the deployed project
   (`.env.<project-id>`); `verify against provider docs` and prefer the Cloud
   Functions/Cloud Run console for secret-bearing values rather than committing
   an env file. Values must exist **before** the functions deploy in step 7 because `config.ts`
   validates on first call and `AURELITH_EVM_CHAINS` / `AURELITH_SOLANA_CHAINS`
   are required.

Set `AURELITH_ENV=production` and `AURELITH_ENFORCE_APP_CHECK=true` for
production: config validation refuses to boot production with enforcement off.

## 7. Deploy Cloud Functions

Must exist before the web app is useful: Firestore (step 4), rules (step 5),
server env (step 6).

```bash
npm --prefix functions run build
firebase deploy --only functions --project <project-id>
```

`firebase.json` runs `npm --prefix functions run build` as `predeploy`, so the
explicit build is only a pre-flight check. Region is pinned in code
(`FUNCTIONS_REGION`, default `us-central1`) and must match
`NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION` in `apphosting.yaml`.

## 8. Create the App Hosting backend

Must exist before step 9: web app id (step 2), APIs (step 3), Firestore (step 4),
`apps/web/apphosting.yaml` committed.

```bash
firebase apphosting:backends:create \
  --project <project-id> \
  --app <webAppId> \
  --backend aurelith-web \
  --root-dir apps/web \
  --runtime nodejs22 \
  --primary-region <region>
```

All flags above are confirmed from `firebase apphosting:backends:create --help`
(15.37.0). `--primary-region` must be an App Hosting-supported region
(`verify against provider docs`); it does not have to equal the Functions
region, but latency-sensitive callables should.

Then set the web env values for this backend (Firebase console → App Hosting →
backend → Environment, or the equivalent CLI command if your CLI exposes one —
`verify against provider docs`). At minimum replace the empty
`NEXT_PUBLIC_FIREBASE_*` values from Project settings → Web app, and set
`NEXT_PUBLIC_APP_URL` to the backend hostname once known. `NEXT_PUBLIC_*` is
inlined at **build** time, so values must be present before a rollout builds.

Confirmation:

```bash
firebase apphosting:backends:list --project <project-id>
```

## 9. First rollout and domain binding

The repo must be connected to a Git provider for the backend (App Hosting builds
from a branch/commit), or deploy from the local source tree using the
`apphosting` block in `firebase.json` (source upload; CLI 15.37.0):

```bash
firebase apphosting:rollouts:create aurelith-web --git-branch main --project <project-id>
# or pin a commit:
firebase apphosting:rollouts:create aurelith-web --git-commit <sha> --project <project-id>
# or deploy the local source tree through firebase.json (same backendId):
firebase deploy --only apphosting --project <project-id>
```

Rollout flags are confirmed from `firebase apphosting:rollouts:create --help`;
`--only apphosting`/`--only apphosting:<backendId>` is confirmed by the CLI's
App Hosting deploy targeting (`checkValidTargetFilters` + `getBackendConfigs`).
Git connection is created when the backend is created (console flow) —
`verify against provider docs` for connecting an existing backend via CLI.

Bind the custom domain in the console (App Hosting → Domains) after the first
successful rollout; update `NEXT_PUBLIC_APP_URL` to the final origin and roll
out again (build-time inlining).

## 10. App Check verification

1. Register the web app with reCAPTCHA Enterprise in App Check (console), put the
   site key in `NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY` and roll out again.
2. Ensure `AURELITH_ENFORCE_APP_CHECK=true` and `AURELITH_ENV=production` for the
   functions deployment (step 6/7).
3. Smoke test: call a callable from the browser (works) and from a plain
   unauthenticated request without an App Check token (must fail
   `APP_CHECK_FAILED`). The unit test `test/unit/app-check-enforcement.test.ts`
   pins the production behaviour; end-to-end token validation requires the real
   reCAPTCHA key (`verify against provider docs`).

## 11. Smoke checks

Local (all commands from repo scripts):

```bash
npm --prefix functions run lint
npm --prefix functions run typecheck
npm --prefix functions test
npm --prefix functions run test:rules
npm --prefix functions run test:integration
pnpm build          # builds apps/web via the root script
```

Production:

- Open the backend URL: public pages render, no `MISSING_FIREBASE_ENV_KEYS`.
- Sign in, create an org, check `getClientConfig`/`getStatusSummary`.
- Upload a document → ingestion writes chunks (needs the plan's
  `knowledge.storage`/`documents.advanced` entitlements) → retrieve lexical.
- Call a gated capability without its entitlement → `ENTITLEMENT_DENIED`.
- Verify an SSO domain claim before `configureSso` (claim → verify → configure).

## 12. Rollback / operations

- Roll back the web tier from the App Hosting console (previous rollout) —
  `firebase apphosting:rollouts:list`/`describe` availability depends on CLI
  version (`verify against provider docs`).
- Roll back functions with `firebase deploy --only functions --project <id>`
  from the previous commit (Cloud Functions keeps prior revisions; traffic
  shifting is a console action — `verify against provider docs`).
- Never rotate `AURELITH_INVITE_SIGNING_SECRET` casually: it invalidates
  outstanding invitations.

## 13. Known uncertainties (explicitly not invented)

- App Hosting env patching and Git-connection commands beyond
  `backends:create`/`rollouts:create` were not verified against this CLI.
- Exact API enablement list for App Hosting and the required `--primary-region`
  set are provider-doc facts.
- Whether deployed v2 functions pick up `.env.<project-id>` files is
  provider-doc dependent; the safe path is the Cloud console for secret-bearing
  values.
- Firestore database id `(default)` and the Storage default bucket name are the
  code's expectations; confirm per project.
