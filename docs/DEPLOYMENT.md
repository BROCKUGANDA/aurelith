# AURELITH — Deployment

> **Executable App Hosting path:** `.github/workflows/deploy.yml` deploys the existing
> `firebase.json` → `apphosting` backend (`aurelith-web`, root `apps/web`) only from a
> semantic `vMAJOR.MINOR.PATCH` tag whose commit is on `main`. The GitHub `production`
> Environment must have required reviewers; approval is deliberately separate from tag creation.
> See the runbook at the end of this document. The older Hosting examples below remain
> migration guidance, not the implemented deployment path.

Status: specification. The app is a managed Firebase deployment (Firebase Hosting + Firestore +
Auth + Storage + Cloud Functions + AI Logic). There is no self-hosted variant in v1.

---

## 1. Environments

| Env | Purpose | Project | Data | Access | Deploy trigger |
|---|---|---|---|---|---|
| `dev` | integration, everyone writes | `aurelith-dev` | synthetic only | all engineers | every merge to `main` |
| `staging` | pre-release verification, load/security checks | `aurelith-stg` | synthetic + seeded fixtures | engineers + QA; no customer data ever | tag `stg-*` or manual |
| `prod` | customers | `aurelith-prod` | real | break-glass only for humans; CI service account for deploys | release tag `v*` after staging sign-off |

Hard rules:

- **No production data in dev/staging.** Data promotion is schema promotion, never record copying.
  An export may be anonymized by a scripted, reviewed transform _only_ if a bug demands real shapes;
  the default is fixtures.
- **Separate service accounts per environment**; the prod deployer cannot read staging secrets and
  vice versa.
- **Separate Firebase Apps per platform per env** so App Check tokens cannot cross environments.
- Feature flags live in Remote Config, keyed by environment, with a documented owner and expiry.

---

## 2. Firebase project setup order

Order matters: App Check before any client traffic, indexes before any query ships, rules before
storage buckets are used.

### 2.1 Bootstrap (once per project)

1. **Create the project**, enable billing (Functions + AI Logic require Blaze), set the org and
   region. Choose a single primary region for Firestore and Functions; note it — Firestore location
   is immutable.
2. **Identity Platform / Auth**
   - Enable providers: Email/Password, Google, Microsoft.
   - Email templates: customize sender domain + SPF/DKIM/DMARC on the sending domain; verify.
   - Authorized domains: the Hosting domains + `localhost` (dev only).
   - Password policy: min 12, require email verification before first privileged action.
   - Enable **multi-factor**: TOTP + WebAuthn (phone SMS off by default — SIM-swap cost).
   - For enterprise SSO: configure SAML/OIDC per tenant later, at the org level.
3. **Firestore**
   - Create in Native mode, region = chosen primary.
   - Deploy `firestore.rules` and `firestore.indexes.json` **before** any client build references a
     query (missing index surfaces as `DATABASE_UNAVAILABLE` → `FAILED_PRECONDITION`, which is the
     single most common launch-day incident).
   - Enable point-in-time recovery if available; set the backup schedule (§5).
4. **Storage**
   - Default bucket, single region, uniform bucket-level access on.
   - Deploy `storage.rules` first. No public objects; access only through short-lived signed URLs
     issued by Functions.
   - Lifecycle rules: quarantine prefix expires in 24 h, temp exports expire in 7 days.
5. **AI Logic + Gemini**
   - Enable the Gemini API for the project; link the Firebase AI Logic service.
   - Create server-side API keys restricted to the Gemini API; **never** ship a key to the client —
     AI Logic proxies with App Check.
   - Record model allowlist + per-model quota intentions in Remote Config, not in code.
6. **App Check**
   - Register web apps with **reCAPTCHA Enterprise** (create the site key, add the domains).
   - Enforcement in **monitor** mode for one full release, then **enforce** for Firestore, Storage,
     Functions, and AI Logic. Enforcement before launch is mandatory in prod.
   - Debug tokens per developer device, named, expiring, and revoked on offboarding.
7. **Remote Config**
   - Parameters: `model_allowlist`, `feature_flags`, `limits.*`, `maintenance_mode`,
     `min_client_version`, `error_copy_version`.
   - Template per environment; publish with a change note.
8. **Cloud Functions**
   - Node runtime = current LTS; region co-located with Firestore.
   - Set `maxInstances` per function (cost control) and `concurrency` deliberately.
   - Secrets in Secret Manager; grant the function service accounts per-secret accessor.
   - Enable Cloud Tasks queue for async work (ingest, exports, reconcile) and a dead-letter queue.
9. **Hosting**
   - Two sites: `app` (the product) and `marketing`. `app` targets SSR (web frameworks) with a
     Cloud Functions/Cloud Run backend; `marketing` is static.
   - Custom domains + managed certificates; HSTS preload only after all subdomains are HTTPS.
10. **Quotas and alerts** (§4) — before opening traffic.
11. **Service account for CI** — least privilege: `roles/firebasehosting.admin`,
    `roles/cloudfunctions.deploy`, `roles/datastore.user` (index deploy),
    `roles/firebaserules.admin`, `roles/secretmanager.secretAccessor` on named secrets only,
    `roles/run.admin` if SSR on Cloud Run. Key created as a workload-identity federation
    credential where the CI supports it; a long-lived JSON key is a last resort with a 90-day
    rotation.

### 2.2 `firebase.json` intent (shape, not the file)

```jsonc
{
  "hosting": [
    { "target": "app", "public": "apps/web/.next/static", "frameworksBackend": { "region": "…" },
      "headers": [ { "source": "**", "headers": [
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },
        { "key": "Content-Security-Policy", "value": "…see SECURITY.md §2.1…" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Permissions-Policy", "value": "microphone=(self), camera=(), geolocation=()" } ] } ] },
    { "target": "marketing", "public": "apps/marketing/out" }
  ],
  "firestore": { "rules": "firestore.rules", "indexes": "firestore.indexes.json" },
  "storage": { "rules": "storage.rules" },
  "functions": { "source": "functions", "runtime": "nodejs22" },
  "emulators": { "auth": {}, "firestore": {}, "storage": {}, "functions": {}, "hosting": {}, "ui": {} }
}
```

---

## 3. CLI setup and deploy flow

```bash
# one-time
npm i -g firebase-tools
firebase login                     # human; CI uses workload identity federation
firebase use --add                 # alias: dev | staging | prod
firebase emulators:start --only auth,firestore,storage,functions,hosting

# per release (CI does this; humans do not run prod deploys)
npm ci
npm run lint && npm run typecheck && npm test -- --run
npm run test:rules                 # rules-unit-testing against the emulator
npm run build
firebase deploy --only firestore:rules --project "$PROJECT"     # rules first
firebase deploy --only firestore:indexes --project "$PROJECT"   # then indexes (long-running)
firebase deploy --only functions,hosting --project "$PROJECT"   # then code
```

Order rationale: rules before code prevents a window where new code queries collections that are
still closed; indexes before code prevents `FAILED_PRECONDITION` on first query. Index builds take
minutes to hours — the pipeline **waits** for index readiness (`firebase firestore:indexes` state
poll) before deploying the code that needs them.

---

## 4. CI/CD gates

Every gate blocks. A red gate is fixed, not bypassed; an override requires a written exception in the
PR with an owner and an expiry date.

| # | Gate | Command (representative) | Fail condition |
|---|---|---|---|
| 1 | Install integrity | `pnpm install --frozen-lockfile`; `npm ci` | lockfile drift |
| 2 | Lint + typecheck | `pnpm lint`; `pnpm typecheck`; Functions equivalents | any error |
| 3 | Unit tests | web + Functions Vitest suites | failure |
| 4 | Integration tests | `npm run test:integration` (emulator) | failure |
| 5 | Rules tests | `npm run test:rules` | tenant, field or authoritative-write failure |
| 6 | Build | web + Functions production builds | failure |
| 7 | Dependency audit | `pnpm audit`; `npm audit --audit-level=high` | high/critical advisory |
| 8 | Secret/docs/brand/contrast guards | `scripts/verify-all.mjs --fast` | any finding |
| 9 | E2E + accessibility | Playwright against the built app | critical-path or serious/critical axe failure |
| 10 | Release preflight | successful CI for the tag SHA; production config assertion | missing/failed gate or unsafe config |
| 11 | Deploy + smoke | rules/indexes/storage → Functions → App Hosting; public + authenticated smoke | backup, deploy, health or inference failure |
| 12 | Observation | 15-minute recorded HTTP/security-header window | failed check |

SBOM generation, route-JS budgets, dependency-boundary tooling and full production error-budget
telemetry are not implemented and are not represented as release gates.

---

## 5. Backups, index and data migrations

### 5.1 Backups

- Firestore: scheduled managed backups daily, 14-day retention (prod), plus weekly export to a
  separate bucket in a different region, 90-day retention (see `OPERATIONS.md` §4 for restore
  verification).
- Storage: object versioning on tenant buckets, 30-day noncurrent retention.
- Secret Manager: versions retained; deletion requires a 30-day destroy delay.
- Auth users: exportable via `firebase auth:export` on a schedule; user records are also mirrored in
  `/users` for recovery of profile fields.

### 5.2 Index migration procedure

Indexes are additive-only in normal operation.

1. Add the index to `firestore.indexes.json` and open a PR; CI runs the emulator index check
   (`firebase emulators:exec` with the query executed against the emulator — a query without an
   index fails there first).
2. Merge and deploy indexes to `dev`, then `staging`. Poll build state until `READY`.
3. Only then deploy code that issues the query.
4. After two releases with no rollback, remove indexes that are provably unused (query inventory
   script cross-referenced with `firestore.indexes.json`). Never remove an index in the same release
   as the code change that stopped using it.

**Removing an index is a one-way door** for rollback: after deletion, rolling back the code fails
queries until the index rebuilds. Consequence: never combine "drop index" with "ship feature".

### 5.3 Data (schema) migration procedure

Firestore has no migrations table; migrations are code.

1. Every document carries `schemaVersion`. Readers tolerate N−1. Writers write N.
2. A migration is a **background Cloud Function** that processes documents in idempotent batches
   keyed by doc id, with a checkpoint object in the deployment bucket
   (`gs://<project>-migrations/<migrationId>.json` → `{ status, cursor, processed, failed }`). The
   checkpoint is deliberately not a Firestore document: it must not appear in the application
   contract, must not be client-readable, and must survive a rules deploy.
3. Sequence: (a) deploy readers that tolerate both shapes, (b) deploy the migration, (c) run it to
   completion, (d) only after verification, deploy writers of the new shape, (e) later remove the
   tolerant branch in a separate release.
4. Dry run is mandatory: the function supports `dryRun: true` and logs a diff count without writes.
5. Rollback is "stop the migration"; the old shape remains readable because readers were deployed
   first. A destructive migration (field removal) requires a backup snapshot immediately before and a
   documented restore point.

---

## 6. Rollback

| Failure surface | Rollback mechanism | Time to effect | Caveat |
|---|---|---|---|
| Hosting/SSR code | `firebase hosting:rollback` to the previous release, or re-deploy the previous tag | < 2 min | SSR backend on Cloud Run keeps the previous revision — route traffic back |
| Cloud Functions | deploy the previous tag's functions; or set traffic to the previous revision | 2–5 min | In-flight invocations finish on the old revision |
| Rules | re-deploy the previous `firestore.rules` / `storage.rules` from git | < 1 min | Re-deploy immediately; rules regressions are the highest-severity rollback |
| Remote Config | publish the previous template version (UI keeps history) | < 1 min (client poll ≤ 5 min) | Clients cache; a hard-refresh may be needed |
| Indexes | not rollback-able quickly | 10 min – hours | See §5.2 — that is why index changes are isolated |
| Data migration | stop the function; readers are tolerant | immediate | Partially migrated data is a valid state by design |
| Model/provider config | revert the allowlist in Remote Config | < 5 min | In-flight requests use the old config |

Rollback drill: staging performs a code rollback and a rules rollback once per release cycle; the
result is recorded in the release notes. A rollback that has never been drilled is not a rollback.

### 6.1 Deploy freeze windows

No prod deploys during: active P1 incidents, business-critical customer events declared by the
account team, or the last business day of a month (billing reconciliation). Emergency fixes require
an incident commander's approval and still pass gates 1–9.

---

## 7. Cost and quota guardrails

| Guardrail | Setting | Consequence if missing |
|---|---|---|
| Functions `maxInstances` | per function, tuned | runaway billing from a retry loop |
| Firestore daily read/write budget alert | 70% / 90% / 100% of forecast | silent cost spike |
| AI Logic per-org token quota | plan-derived, enforced pre-dispatch | denial-of-wallet |
| Storage egress alert | daily threshold | accidental public export |
| Cloud Tasks queue rate + max concurrency | explicit | integration provider bans |
| Budget alert on the billing account | 50/80/100% | surprise invoice |

All of these are created in §2.1 step 10, before traffic. An environment without its budget alerts
is not considered "deployed".

---

## 8. Executable App Hosting release and rollback runbook

### 8.1 One-time platform prerequisites

1. Create the Firebase project, web app and App Hosting backend as described in
   `firebase/APP_HOSTING.md` §§1–8. The backend id is `aurelith-web` and its root is `apps/web`.
2. Set real `NEXT_PUBLIC_FIREBASE_*`, `NEXT_PUBLIC_APP_URL` and App Check values in the
   App Hosting backend environment **before** a build. `NEXT_PUBLIC_*` is inlined at build time.
3. Create a GitHub Environment named `production` with required reviewers, deployment-branch
   restrictions and no self-approval. Configure these Environment secrets/variables:

   | Kind | Name | Purpose |
   |---|---|---|
   | Secret | `GOOGLE_APPLICATION_CREDENTIALS` | Deployment service-account JSON; use workload identity federation where possible |
   | Variable | `FIREBASE_PROJECT_ID` | Production Firebase project |
   | Variable | `BACKUP_BUCKET` | Separate-region backup bucket, immutable access recommended |
   | Variable | `STORAGE_BUCKET` | Application default Storage bucket |
   | Variable | `SMOKE_BASE_URL` | Deployed HTTPS origin |

   The deploy identity needs App Hosting rollout, Firestore export and Storage read permissions.
   Do not grant project Owner. A long-lived JSON key must be rotated at least every 90 days.
4. Create and test a Cloud Monitoring notification channel, then apply the starter policies:

   ```bash
   export FIREBASE_PROJECT_ID=aurelith-prod
   export MONITORING_NOTIFICATION_CHANNEL=projects/aurelith-prod/notificationChannels/REPLACE
   node firebase/monitoring/deploy-monitoring.mjs
   ```

   Trigger a synthetic staging error and verify delivery. Applying definitions without a paging
   test is not monitoring sign-off. Rate policies and cost/SLO policies still require platform
   telemetry and must be tuned from observed traffic, not invented thresholds.

### 8.2 Release

```bash
# CI must be green on main. Create an annotated release locally, then push it.
git tag -a v1.2.3 -m "Release v1.2.3"
git push origin v1.2.3
```

The workflow validates the semantic tag, proves its commit is on `main`, requires a successful CI run
for that SHA, validates non-empty HTTPS Firebase/App Check/smoke configuration, waits for the required
Environment reviewer, exports Firestore and copies Storage, then deploys Firestore rules/indexes,
Storage rules, Functions and App Hosting in that order. It runs an authenticated synthetic-account
inference smoke test, the public smoke script and a 15-minute observation window, then uploads the
evidence. A failed backup, deployment, smoke or observation check fails the release.

The authenticated smoke requires `AURELITH_SMOKE_EMAIL` and `AURELITH_SMOKE_PASSWORD`; absence is a
hard failure, never a silent skip. Tenant-isolation and payment-reconciliation smoke remain additional
staging runbooks and are not claimed by the public HTTP check.

### 8.3 Rollback

1. Declare the incident and record the last known-good full commit SHA. Preserve logs/evidence.
2. Obtain incident-commander approval, then run:

   ```bash
   export FIREBASE_PROJECT_ID=aurelith-prod
   export APPHOSTING_BACKEND_ID=aurelith-web
   export ROLLBACK_CONFIRMED=yes
   node scripts/rollback-apphosting.mjs --to LAST_KNOWN_GOOD_COMMIT_SHA
   ```

3. Wait for the new rollout to become ACTIVE in Firebase App Hosting. Set
   `SMOKE_BASE_URL=https://YOUR-BACKEND-HOST` and run `node scripts/smoke-firebase.mjs`.
4. Verify authenticated critical paths and the 15-minute error window. Record duration and
   outcome in the incident. A rollout request is not a completed rollback.

Rules and data are not rolled back by this script. For a rules regression, deploy the last
known-good rules in a separately reviewed change. Never restore a data backup over production
as a first response; restore into a scratch database and follow `docs/OPERATIONS.md` §4.
