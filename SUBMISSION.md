# AURELITH — Submission Package

## Platform and project summary

**Selected platform:** Web / Chrome — Firebase App Hosting, Next.js App Router and Firebase AI Logic.

AURELITH is a hybrid intelligence operating environment for professionals and teams that need useful
AI without surrendering control of sensitive work. It routes requests between genuine on-device
inference and Firebase AI Logic, applies organization policy and entitlements before execution, and
records model provenance, token usage and audit events. Knowledge retrieval, document processing,
agents and workflows use the same authorization and execution boundaries.

## Submission-period work and existing-app disclosure

AURELITH's submitted repository was built during Sprint 3 (11–27 November 2026). The work represented
by this submission includes the Next.js product, Firebase/Firestore data model, security rules,
Cloud Functions, Firebase AI Logic adapter, on-device adapter, hybrid router, knowledge ingestion and
retrieval, agent/workflow runtimes, commerce verification, collaboration, administration, design
system, automated tests, CI and deployment automation.

No previous public deployment or public usage is claimed. The parent venture is AI Azimara; AURELITH
is the product being submitted.

## Value proposition

Most AI workspaces make privacy a setting rather than an execution boundary. AURELITH makes it a
routing rule: local-only collections stay local, organization policy can restrict providers/models
and residency, and cloud fallback is denied when it would violate policy. Teams get one workspace for
conversation, grounded knowledge, bounded agents and auditable workflows without building separate
governance infrastructure.

The primary audience is privacy-conscious professional teams, consultancies and regulated
organizations that need cloud-quality reasoning while retaining explicit control over where data and
tools can execute.

## Features demonstrated

- Streaming hybrid inference with real browser Prompt API support and Firebase AI Logic cloud fallback.
- Local-only, cloud-only, prefer-local, prefer-cloud, automatic, privacy-restricted and organization-controlled policies.
- Grounded knowledge search with ACL filtering, citations, lexical/semantic/hybrid modes and explicit egress degradation.
- Document ingestion for PDF, DOCX, TXT, Markdown, CSV and XLSX, plus image/video processing through compatible providers.
- Bounded agent runs with planner selection, tool authorization, approval checkpoints, retries and audit trails.
- Versioned visual workflows with triggers, branches, parallel/sequential execution, approval and cancellation.
- Team administration with custom roles, organization policy, MFA enforcement, usage, billing and audit.
- Offline-first browser cache and durable outbox replay, six themes, responsive layouts and keyboard-accessible overlays.

## Firebase AI Logic runtime evidence

The project does not merely name Firebase AI Logic in documentation. The runtime path is:

1. `apps/web/src/lib/firebase/client.ts` initializes the Firebase app and returns the Firebase AI Logic instance.
2. `apps/web/src/lib/inference/firebase-adapter.ts` imports `getGenerativeModel` from `firebase/ai`.
3. **`apps/web/src/lib/inference/sdk-hybrid-adapter.ts` uses the official Firebase AI Logic hybrid inference SDK**: `getGenerativeModel(ai, { mode: InferenceMode.PREFER_ON_DEVICE | ONLY_ON_DEVICE | PREFER_IN_CLOUD | ONLY_IN_CLOUD, inCloudParams, onDeviceParams })`, `model.initializeDeviceModel()` on user activation, `generateContentStream()` with a real abort signal, and `response.inferenceSource` (`ON_DEVICE` / `IN_CLOUD`) for honest provenance.
4. `apps/web/src/lib/inference/hybrid-client.ts` maps each router-approved target/ladder pair to that SDK mode, so the SDK can only choose between targets policy has already allowed. On-device responses report no token counts (`null`, never `0`); in-cloud responses use provider usage metadata.
5. `/app/intelligence` invokes that client, initializes the device model on the send gesture, and displays provider/model provenance for the response.

The current default is `gemini-3.8-flash`, a supported Firebase AI Logic model. App Check is part of the
production configuration; no fabricated model output is used when cloud or local capability is absent.

## Judging-criteria alignment

| Criterion | Evidence in the project |
|---|---|
| Technological Implementation | Direct Firebase AI Logic hybrid SDK calls (`InferenceMode`, `initializeDeviceModel`, `inferenceSource`), genuine on-device adapter, server-authorized quota reservations, policy/fallback/cancellation, provider provenance, 487 web unit tests, 670 backend unit tests, 147 backend integration tests and 134 security-rule tests. |
| Design | Complete product shell and workflows, 132 static routes plus 9 dynamic patterns, six themes, responsive and keyboard-accessible interaction, 147 passing Playwright acceptance/accessibility tests (2 environment-gated skips). |
| Potential Impact | Concrete privacy/connectivity problem for professional and regulated teams; local-only data boundaries, collection-level egress controls, citations, approvals and audit trails address it end to end. |
| Quality of Idea | Hybrid inference is governed as an organizational execution policy rather than presented as a generic chatbot or a model picker. The same policy boundary covers knowledge, agents and workflows. |

## Submission requirements

- **Open-source license:** Apache License 2.0 in `LICENSE`; `package.json` declares `Apache-2.0`.
- **Public source repository:** `https://github.com/BROCKUGANDA/aurelith` (public, Apache-2.0 detected). CI workflows are registered but GitHub runners never start because of an account billing lock; CI status is therefore not green.
- **Hosted project:** **https://aurelith.aiazimara.com** — AURELITH runs on Cloudflare Workers via the `@opennextjs/cloudflare` adapter with a custom domain on the `aiazimara.com` zone (apex A record serves existing AI Azimara infrastructure, so the product follows the per-venture subdomain convention). The `v1.0.0` hardening release was deployed 2026-11-29 (Worker version `eb098d1d-6e96-432b-9ab1-5ae620614f21`); all routes returned HTTP 200 in the post-deploy smoke test (`/`, `/pricing`, `/auth/sign-in`, `/app`, `/security`).
- **Demonstration video:** the three-minute storyboard and recording checklist are in `DEMO_SCRIPT.md`; the public YouTube URL is recorded in `RELEASE_STATUS.md` after publication.
- **Free access:** the hosted product has no paid access requirement for judging.
- **English materials:** repository documentation and demo narration are English.

## Honest gaps at this snapshot

- **Demo video:** a 2m55s H.264/AAC demo is produced at `artifacts/demo/aurelith-demo.mp4` from real hosted and local-first screens, breath-grouped narration and Pillow caption cards; the HyperFrames project beside it is editable. Uploading it publicly to YouTube is the remaining manual step — no public URL exists yet.
- **CI status:** trusted workflows now run on a registered self-hosted runner (`aurelith-wsl-01`, labels `self-hosted,Linux,X64,aurelith`), so the GitHub billing lock no longer blocks CI. Fork PRs deliberately stay on GitHub-hosted runners so untrusted code never runs on the credential-bearing host.
- **Live cloud inference:** the Firebase project exists and AI Logic is provisioned, but `gemini-3.8-flash` inference is refused while project billing is closed. The hosted demo exercises the honest unconfigured/degraded states and on-device capability detection; no fabricated model output is shown.
- **Org-controlled policy intake:** the router enforces the `orgPolicy` field when supplied, but no call site yet loads the published organization policy document into `RouteInputs`. This is a wiring gap, not a rules gap — the server callable still enforces policy before any metered run.

## Judge quick start

1. Open the hosted URL from `RELEASE_STATUS.md`.
2. Use the public landing page to inspect the product narrative and design.
3. Sign in with the judge account supplied through the submission form, not credentials committed to the repository.
4. Open **Intelligence**, send a prompt, and inspect the provider/model provenance footer.
5. Open **Knowledge**, retrieve a grounded answer and follow its source citations.
6. Open **Agents** or **Workflows** to inspect bounded execution and approval behavior.
7. Review `.github/workflows/ci.yml` and `TEST_RESULTS.md` for reproducible verification.
