# AURELITH

Hybrid intelligence operating environment — local AI and cloud AI behind one interface, with
agentic workflows, durable knowledge collections, an auditable execution record, and an
enterprise-grade design system.

Parent venture: **AI Azimara**.

The repository contains the full local product implementation across identity, intelligence,
knowledge, agents, workflows, collaboration, commerce, administration and operations. Live provider
behavior and production deployment remain environment-gated. See
[Implementation status](#implementation-status) and `PROJECT_STATE.md`.

---

## Repository layout

```
.
├─ apps/
│  └─ web/                       Next.js App Router application (the only workspace today)
│     ├─ src/app/                Routes (public surfaces + /app workspace)
│     ├─ src/components/         Design system, shell, providers, marketing
│     ├─ src/lib/domain/         Zod schemas, error taxonomy, entitlement engine
│     ├─ src/lib/db/             Dexie schema + repositories (local-first)
│     ├─ src/lib/inference/      HybridInferenceClient and its adapters
│     ├─ src/lib/design/         Typed token map, themes, boot script
│     ├─ src/styles/             tokens.css → themes.css → globals.css
│     ├─ src/stores/             Zustand stores (theme, shell, execution, privacy, auth, toast)
│     └─ e2e/                    Playwright smoke suite
├─ docs/                         Architecture, contracts, security and operations
├─ brand-assets/                 Source vectors, rasters and glyph catalogue
├─ package.json                  Workspace root (private)
├─ tsconfig.base.json            Strict shared TypeScript baseline
└─ .env.example                  Every environment variable the architecture needs
```

## Stack (pinned)

| Area | Choice | Version |
| --- | --- | --- |
| Framework | Next.js (App Router, Turbopack) | 16.4.6 |
| UI runtime | React / React DOM | 19.3.1 |
| Language | TypeScript | 5.9.3 |
| Styling | Tailwind CSS (v4, `@tailwindcss/postcss`) | 4.3.5 |
| Validation | Zod | 4.6.7 |
| Client state | Zustand | 5.1.0 |
| Server state | TanStack Query | 5.108.4 |
| Local database | Dexie + dexie-react-hooks | 4.4.7 / 4.4.0 |
| Cloud AI | Firebase (AI Logic + Auth + App Check) | 13.4.0 |
| Forms | react-hook-form + @hookform/resolvers | 7.92.0 / 7.0.9 |
| Motion | Framer Motion | 14.14.0 |
| 3D | three / @react-three/fiber / drei | 0.187.0 / 9.8.2 / 10.7.9 |
| Charts | Recharts | 3.11.1 |
| Unit tests | Vitest + Testing Library (jsdom) | 5.1.2 |
| E2E | Playwright | 1.65.1 |
| Lint | ESLint 9 + eslint-config-next (flat config) | 9.39.5 / 16.4.6 |

## Requirements

- Node **24.4.1** for local and CI verification (`.nvmrc`), pnpm **10.15.0** (declared via `packageManager`). Cloud Functions deploy on `nodejs22`. Node 26.7 is not supported for the Storage rules emulator because of an Undici cross-service lookup regression.
- A browser with IndexedDB. WebGL is optional (the hero degrades to a gradient).

## Getting started

```bash
pnpm install
cp .env.example apps/web/.env.local     # optional; empty Firebase config = local-first mode
pnpm dev                                # http://localhost:3000
```

## Scripts

Run from the repository root:

| Script | Effect |
| --- | --- |
| `pnpm dev` | Next dev server on :3000 |
| `pnpm build` | Production build |
| `pnpm start` | Production server |
| `pnpm lint` | ESLint (flat config, zero warnings budget for errors) |
| `pnpm typecheck` | `next typegen` then `tsc --noEmit` |
| `pnpm test` | Vitest unit suite |
| `pnpm test:coverage` | Vitest with v8 coverage |
| `pnpm test:e2e` | Playwright (builds, boots the production server on :3211) |
| `pnpm format` / `format:check` | Prettier (+ Tailwind class sorting) |

Playwright needs a browser once: `pnpm --filter @aurelith/web exec playwright install chromium`.

## Environment

`.env.example` is the web template. Server-only Functions configuration lives in
`functions/.env.example`; all values are placeholders.

Next.js only reads env files inside the application directory, so copy it to
`apps/web/.env.local`. Empty `NEXT_PUBLIC_FIREBASE_*` values are a **supported state**:

- the workspace runs local-first, and the shell shows a persistent "Local-first mode" notice;
- sign-in renders a configuration-required panel listing the missing keys;
- cloud inference fails with `CLOUD_MODEL_UNAVAILABLE` and a reason — never a fabricated answer.

## Architecture decisions

1. **pnpm workspaces.** pnpm 10.15.0 is available and verified; `packageManager` pins it.
   `workspaces` is also declared in `package.json` so npm workspaces still resolve.
2. **TypeScript 5.9, not 7.x.** 7.0.2 is published (native compiler), but ESLint, Vitest and
   Next's type pipeline are validated against 5.9. The strict flags requested are all enabled:
   `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`,
   `noFallthroughCasesInSwitch`, `noUncheckedSideEffectImports`.
3. **Tailwind v4 with a three-layer token system.** Primitives (`--palette-*`) → themed semantic
   tokens (`--color-background-*`, `--color-action-*`, `--color-intelligence-*`) → Tailwind
   aliases (`bg-surface`, `text-ink`, `border-line`). No component references a raw hex value.
4. **Structural tokens are derived once.** Inputs, menus, dialogs, tooltips, skeleton and
   scrollbars derive from each theme's core with `color-mix`; a theme may override any of them
   (High Contrast does, with solid borders).
5. **Theme switching is flash-free.** An inline boot script writes `data-theme`, `data-accent`
   and `data-motion` on `<html>` before first paint from the same localStorage key Zustand
   persists to; the provider keeps it in sync afterwards. Values are allowlist-validated.
6. **Local-first data is the default.** Conversations, messages, executions, collections,
   documents, agents and workflows live in IndexedDB (Dexie, schema v1). Every write is parsed by
   its Zod schema first, and every read is guarded so a storage failure becomes
   `DATABASE_UNAVAILABLE` with recovery instructions.
7. **Inference is one routed interface.** `HybridInferenceClient` (v2) probes device capability,
   applies a routing policy, builds a fallback ladder, streams tokens, records provenance and —
   when signed in — brackets the run with the backend's `beginInferenceExecution` /
   `completeInferenceExecution` callables. The local adapter talks to the browser's built-in
   Prompt API for real; when the API is absent or the model must be downloaded it returns
   `LOCAL_MODEL_NOT_READY` with the probe's reason and never emits placeholder text.
8. **Errors are data.** 37 stable codes, each with title, explanation, recovery action and
   retryability. Codes are persisted in execution records and audit events.
9. **Entitlements are data.** `PLANS` maps plan → entitlement keys; `evaluateEntitlement` is the
   only gate. The UI never checks a plan id directly. `"unlimited"` is explicit — never `-1`.
10. **Identity vs entity ids.** Entity primary keys are UUIDs; actor references are opaque strings
    because Firebase uids are not UUIDs and must not be rewritten into fake ones.
11. **Accessibility is a first-class theme.** High Contrast replaces decorative gradients with
    solid accent, uses 3px focus rings, and raises motion intensity limits. All overlays trap
    focus, close on Escape, and restore focus.
12. **Honest capability reporting.** No placeholder model output, no fake payment success, no
    "operational" claims for unwired subsystems.

## Brand integration

- `src/components/brand/Logo.tsx` — `horizontal`, `stacked`, `symbol`, `mono` variants, inline
  server-safe SVG transcribed verbatim from `brand-assets/*.svg` (`svg-source.tsx` holds the
  geometry). `mono` inherits `currentColor` for dynamic surfaces.
- `src/components/brand/LoadingEmblem.tsx` — the only animated mark, CSS-only, using the asset's
  documented hooks (`-orbit-set`, `-orbit-local/-cloud/-hybrid`, `-nucleus`) and collapsing under
  `prefers-reduced-motion` or `html[data-motion="reduced"]`.
- `src/components/brand/EndorsementLockup.tsx` — AURELITH lockup, 1px slate rule at 40%, then the
  live-text parent line "An AI Azimara company".
- `src/components/glyphs/index.tsx` — generated from `brand-assets/glyph-components.tsx`, header
  retained. Shell, navigation, status and execution surfaces use these glyphs; lucide remains only
  where the brand has no equivalent (destructive trash, copy, external-link arrows, spinner).
- Rasters: `src/app/favicon.ico`, plus `public/app-icon-192/512.png`, `public/symbol-*`,
  `public/og-card.png`, wired through metadata and `manifest.ts`.
- `/app/settings/themes` renders the logo on all six theme surfaces as an identity proof.

## Identity

- `src/lib/firebase/auth.ts` — lazy SDK access; email/password, Google popup, reset, verification,
  token claims, profile read (`users/{uid}`), organization memberships
  (`organizations/{orgId}` + `organizations/{orgId}/memberships/{uid}`), and `bootstrapUserProfile`.
- `useAuth()` exposes status, user, claims, organizations, profile error and actions.
- Routes: `/auth/sign-in`, `/auth/sign-up`, `/auth/recover`, `/auth/verify`, `/auth/mfa`.
- `/app/*` protection: unconfigured → explicitly labelled **local demo mode** (never presented as
  authenticated); configured and signed out → gate with a sign-in path; unverified → verify gate;
  profile/org read failure → degraded banner instead of a blank workspace.
- TOTP enrollment/unenrollment is implemented at `/auth/mfa`. Published organization policy can
  require a recent MFA-backed token for workspace content and org-scoped callables; Firestore rules
  enforce the same content gate while keeping policy discovery available.

## Hybrid engine v2

| Piece | Module | Behaviour |
| --- | --- | --- |
| Capability probe | `lib/inference/capabilities.ts` | WebGPU, WASM, `LanguageModel`/`window.ai` availability, memory, cores, browser, platform; sessionStorage cache keyed `aurelith.capabilities.v2`, Zod-validated on read |
| Local adapter | `local-adapter.ts` | Real `availability()` / `create()` / `prompt()` / `promptStreaming()`; aborts via the session signal; token counts reported as `null` (the API reports none) |
| Cloud adapter | `firebase-adapter.ts` | `generateContentStream` with a real `AbortSignal`, usage from provider metadata, provenance `{provider: "firebase-ai-logic", modelId, sdkVersion}` |
| Hybrid SDK adapter | `sdk-hybrid-adapter.ts` | Official Firebase AI Logic hybrid inference: `getGenerativeModel(ai, { mode: InferenceMode.* })`, `initializeDeviceModel()` on a user gesture, `response.inferenceSource` for provenance. The router maps its approved ladder onto the SDK mode so the SDK never exceeds policy. |
| Router | `router.ts` | Policies `local-only · cloud-only · prefer-local · prefer-cloud · auto · privacy-restricted · org-controlled`; decisions consider entitlement, capability, context budget and circuit state; every decision carries a typed reason |
| Fallback | `fallback.ts` | Ladder with bounded retries (2/target, exponential backoff); retries only transient codes; never retries `AUTH_*`, `ENTITLEMENT_*`, `SUBSCRIPTION_*`, `PAYMENT_*`, quota, MFA, App Check; emits `FallbackTriggered` |
| Metering | `execution-recording.ts` | `begin` before the first token, `complete` on success/failure/cancel with `{input,output}` token usage; a begin refusal aborts the run |
| UI | `/app/intelligence` | Streaming tokens, stop, retry, policy badge, per-message provenance footer (provider, model, latency, tokens, route reason, fallback) |

## Design system

- **Palette:** Obsidian `#090D16`, Midnight `#101827`, Graphite `#172235`, Carbon `#202D40`,
  Aurelith Cyan `#55E6E0`, Ion Blue `#528CFF`, Amethyst `#A68AFF`, Champagne `#D5B77A`,
  Cloud White `#F2F5FA`, Slate `#94A3B8`, Success `#46C99A`, Warning `#F2B95C`, Danger `#F16D78`.
- **Gradients:** primary `125deg` cyan→ion→amethyst; cloud, local and premium variants; an
  ambient radial pair over the page background.
- **Themes:** Obsidian Intelligence (default dark), Arctic Clarity (light), Midnight Graphite,
  Solar Meridian (warm), Deep Aurora (blue-violet), High Contrast.
- **Type:** Space Grotesk (display), Inter (UI), JetBrains Mono (code) via `next/font`, fluid
  `clamp()` scale with display/title/section/heading/body/label/caption/numeric roles.
- **Spacing:** Tailwind's 4pt scale (`p-4` = 16px … `p-20` = 80px), mirrored in
  `lib/design/tokens.ts` for canvas/chart code.
- **Motion:** 80 / 140 / 220 / 360 / 520ms with named easing curves and spring presets;
  durations are utilities (`.duration-fast`) and collapse to 1ms under reduced motion.

## Domain layer

Zod schemas and inferred types for: user, organization, membership, role/permission, project,
conversation, message, document, collection, task, agent, agentVersion, workflow,
workflowVersion, inferenceExecution, usageEvent, subscription, plan, entitlement, paymentIntent,
paymentTransaction, auditEvent, notification.

Error taxonomy and entitlement policy have executable tests
(`src/lib/domain/__tests__/`).

## Implementation status

**Implemented and locally tested**

- Monorepo, strict TypeScript, ESLint, Vitest, Playwright, CI and approved-tag release workflow.
- Custom brand assets, six themes, semantic tokens, glyphs, accessible primitives and component catalogue.
- Firebase Auth, TOTP MFA, organization MFA policy, OIDC SSO seam, teams, roles and tenant-scoped authorization.
- Firebase AI Logic browser inference, real browser Prompt API adapter, routing/fallback, provenance and server quota floors.
- Governed server-side Vertex inference for workflow/agent model calls with policy, entitlement and reservation checks.
- Document parsing/OCR seam, chunking, embeddings, ACL-aware lexical/semantic retrieval, reranking and citations.
- Agent planner, tool registry, bounded runtime, approvals and audit; validated workflow graph execution, schedules and signed webhooks.
- Tasks/projects/comments/milestones/dependencies/attachments, organization administration and analytics.
- Stripe adapter, EVM/Solana independent verification, settlement accounting, invoices, entitlements and usage ledgers.
- Weekly consented notification digest, push/email fan-out, account/org export processing and owner-readable export delivery.
- Firestore/Storage deny-by-default rules with knowledge ACLs, uploader-bound writes and server-owned security fields.
- IndexedDB cache/outbox with auth-epoch scoping and reconnect replay.

**Still incomplete or externally blocked**

- Real Firebase, Stripe, OAuth, Vertex, Vision, Speech, SMTP, FCM and RPC credentials; no live success is claimed.
- Real-time presence, mentions, anchored annotations and collaborative cursors.
- Browser Background Sync registration; reconnect/mount replay works today.
- Tax-provider calculation, PDF invoice rendering and crypto treasury refund execution.
- A customer-facing verified plan-change payment flow; the upgrade UI no longer creates a second full-price subscription.
- Broader model/agent/workflow benchmarks, distributed tracing and live monitoring-channel verification.
- Local model installation UI and provider-dependent browser coverage.

Streaming abort stops the client request; providers may still bill partial output. Firefox and Safari
report `LOCAL_MODEL_NOT_READY` when the Prompt API is absent. No unsupported capability is simulated.
