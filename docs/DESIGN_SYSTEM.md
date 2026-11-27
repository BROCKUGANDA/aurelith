# AURELITH — Design System

Status: specification. Token names here are the contract; if a value in code differs, the token name
is still correct and the value must be reconciled. No measurements in this document are presented as
benchmarks.

---

## 1. Token architecture

Three tiers, one direction:

```
primitive  ──►  semantic  ──►  component
#55E6E0         color.intelligence.local      button.primary.bg
```

Components may only reference semantic or component tokens. A raw hex in a component is a defect.

Naming: `category.role.variant.state`, kebab-case, no abbreviations outside the approved table
(`bg`, `fg`, `bd`, `fg-subtle`).

---

## 2. Color primitives

| Token | Hex | Note |
|---|---|---|
| `color.obsidian` | `#090D16` | |
| `color.midnight` | `#101827` | |
| `color.graphite` | `#172235` | |
| `color.carbon` | `#202D40` | |
| `color.cyan` | `#55E6E0` | Aurelith Cyan |
| `color.ion` | `#528CFF` | |
| `color.amethyst` | `#A68AFF` | |
| `color.champagne` | `#D5B77A` | |
| `color.champagne-light` | `#F0DDAF` | gradient stop only |
| `color.champagne-deep` | `#A88B52` | gradient stop only |
| `color.cloud` | `#F2F5FA` | |
| `color.slate` | `#94A3B8` | |
| `color.success` | `#46C99A` | |
| `color.warning` | `#F2B95C` | |
| `color.danger` | `#F16D78` | |
| `color.white` | `#FFFFFF` | light-theme surfaces only |
| `color.ash-50` | `#F7F9FC` | light theme elevated surface |
| `color.ash-200` | `#E2E8F0` | light theme border |
| `color.ash-500` | `#64748B` | light theme secondary text |
| `color.ash-900` | `#0F172A` | light theme primary text |

---

## 3. Semantic color tokens

Every theme must define **all** of these. A theme that omits a token fails the token audit
(`npm run tokens:audit`).

### 3.1 Surfaces and text

| Token | Dark default | Role |
|---|---|---|
| `surface.canvas` | `#101827` | app background |
| `surface.raised` | `#172235` | cards, panels |
| `surface.overlay` | `#202D40` | popovers, menus, modals |
| `surface.sunken` | `#090D16` | wells, code blocks, inset areas |
| `surface.inverse` | `#F2F5FA` | inverse blocks |
| `text.primary` | `#F2F5FA` | |
| `text.secondary` | `#94A3B8` | |
| `text.tertiary` | `#64748B` | timestamps, hints |
| `text.disabled` | `#475569` | |
| `text.inverse` | `#090D16` | |
| `text.link` | `#528CFF` | |
| `border.subtle` | `#202D40` | dividers |
| `border.default` | `#2C3A50` | input borders |
| `border.strong` | `#3E4E68` | hover/focus container |
| `border.focus` | `#55E6E0` | 2 px ring, 2 px offset |

### 3.2 Action and state

| Token | Dark default | Role |
|---|---|---|
| `action.primary.bg` | `#55E6E0` | primary button |
| `action.primary.fg` | `#090D16` | primary button label (dark ink on cyan) |
| `action.primary.hover` | `#7BEDE8` | |
| `action.primary.active` | `#3FD3CD` | |
| `action.secondary.bg` | `#202D40` | |
| `action.secondary.fg` | `#F2F5FA` | |
| `action.secondary.hover` | `#2C3A50` | |
| `action.ghost.fg` | `#94A3B8` | |
| `action.ghost.hover.bg` | `#172235` | |
| `action.danger.bg` | `#F16D78` | |
| `action.danger.fg` | `#090D16` | |
| `state.success.*` | bg `#46C99A` @12%, fg `#46C99A`, bd `#46C99A` @32% | |
| `state.warning.*` | bg `#F2B95C` @12%, fg `#F2B95C`, bd @32% | |
| `state.danger.*` | bg `#F16D78` @12%, fg `#F16D78`, bd @32% | |
| `state.info.*` | bg `#528CFF` @12%, fg `#528CFF`, bd @32% | |
| `state.premium.*` | bg `#D5B77A` @12%, fg `#D5B77A`, bd @32% | enterprise tier |

### 3.3 Intelligence domain (semantic, required)

Color is never the only signal for these — each is paired with a glyph and a text label.

| Token | Value | Glyph | Meaning |
|---|---|---|---|
| `color.intelligence.local` | `#55E6E0` | `local-inference` | executing on this device |
| `color.intelligence.cloud` | `#528CFF` | `cloud-inference` | executing in the cloud |
| `color.intelligence.hybrid` | `#A68AFF` | `hybrid-execution` | routed across both |
| `color.intelligence.unavailable` | `#64748B` | `restricted-access` | domain disallowed by policy or capability |
| `color.intelligence.degraded` | `#F2B95C` | `monitoring` | available but fallback active |

`color.intelligence.unavailable` must also render a strike or a lock overlay; a grey badge alone is
insufficient (WCAG 1.4.1).

---

## 4. Gradients

| Token | Definition | Permitted use |
|---|---|---|
| `gradient.primary` | `linear-gradient(125deg, #55E6E0 0%, #528CFF 48%, #A68AFF 100%)` | hero panels, nucleus fills, progress rings |
| `gradient.cloud` | `linear-gradient(135deg, #528CFF 0%, #A68AFF 100%)` | cloud-domain surfaces |
| `gradient.local` | `linear-gradient(135deg, #55E6E0 0%, #46C99A 100%)` | local-domain surfaces |
| `gradient.premium` | `linear-gradient(135deg, #D5B77A 0%, #F0DDAF 45%, #A88B52 100%)` | plan cards, invoice headers |

Rules: never as text background at < 18 px; never behind body copy; never as a border on a focusable
element without also providing a solid `border.focus` fallback for forced-colors mode.

---

## 5. Typography

| Family | Stack | Role |
|---|---|---|
| Display | `"Space Grotesk", "Inter", system-ui, sans-serif` | H1–H3, numerals in dashboards, empty-state headlines |
| Text | `"Inter", system-ui, -apple-system, "Segoe UI", sans-serif` | body, UI labels, tables |
| Mono | `"JetBrains Mono", ui-monospace, SFMono-Regular, monospace` | code, ids, hashes, token counts, trace ids |

Self-host via `next/font/local` with `display: swap`, `size-adjust` tuned per family. No Google Fonts
network request (CSP + privacy). Fallback metrics are declared to prevent layout shift.

Fluid scale (`clamp`, 360 px → 1440 px viewport):

| Token | Size | Line height | Tracking | Weight |
|---|---|---|---|---|
| `text.display-2xl` | `clamp(2.75rem, 1.9rem + 3.8vw, 4.5rem)` | 1.02 | −0.03em | 600 |
| `text.display-xl` | `clamp(2.25rem, 1.6rem + 2.9vw, 3.5rem)` | 1.06 | −0.025em | 600 |
| `text.display-l` | `clamp(1.875rem, 1.45rem + 1.9vw, 2.75rem)` | 1.1 | −0.02em | 600 |
| `text.h1` | `clamp(1.625rem, 1.35rem + 1.2vw, 2.125rem)` | 1.18 | −0.015em | 600 |
| `text.h2` | `clamp(1.375rem, 1.2rem + 0.8vw, 1.625rem)` | 1.25 | −0.01em | 600 |
| `text.h3` | `1.125rem` | 1.35 | −0.005em | 600 |
| `text.body-l` | `1.0625rem` | 1.6 | 0 | 400 |
| `text.body` | `0.9375rem` | 1.6 | 0 | 400 |
| `text.body-s` | `0.875rem` | 1.55 | 0 | 400 |
| `text.label` | `0.8125rem` | 1.4 | 0.01em | 500 |
| `text.caption` | `0.75rem` | 1.4 | 0.02em | 500 |
| `text.mono-s` | `0.75rem` | 1.45 | 0 | 400 |
| `text.mono` | `0.8125rem` | 1.5 | 0 | 400 |

Rules: body copy never below 14 px (`0.875rem`); 12 px only for captions and mono metadata. Line
length 60–75 characters for reading surfaces (`max-width: 68ch`). Numerals in tables use
`font-variant-numeric: tabular-nums`. RTL: no `letter-spacing` on Arabic/Hebrew; use logical
properties (`margin-inline`, `padding-block`) everywhere.

---

## 6. Space, radius, elevation

**Spacing — 4 pt base**, allowed steps only: `0, 1(4), 2(8), 3(12), 4(16), 5(20), 6(24), 8(32),
10(40), 12(48), 16(64), 20(80), 24(96), 32(128)` px. Tokens: `space.1 … space.32` map to
`0.25rem … 8rem`. Half-steps (`space.0-5` = 2 px) exist only for icon-to-label gaps.

Layout rhythm: component internal padding 8/12/16; section gaps 24/32/48; page gutters 16 (mobile),
24 (tablet), 32–48 (desktop); max content width 1280 px, prose 720 px.

**Radius**

| Token | Value | Use |
|---|---|---|
| `radius.xs` | 4px | tags, checkboxes |
| `radius.sm` | 6px | inputs, small buttons |
| `radius.md` | 10px | buttons, menu items |
| `radius.lg` | 14px | cards, popovers |
| `radius.xl` | 20px | modals, panels |
| `radius.2xl` | 28px | hero surfaces |
| `radius.full` | 9999px | pills, avatars |

Nested rule: inner radius = outer radius − padding, floored at `radius.xs`.

**Elevation** (dark themes use borders + shadow; shadows are low-alpha and never the only separator)

| Token | Value | Use |
|---|---|---|
| `elevation.0` | none | flat in-page content |
| `elevation.1` | `0 1px 2px rgb(9 13 22 / 0.4)` | cards |
| `elevation.2` | `0 4px 12px rgb(9 13 22 / 0.45)` | dropdowns, popovers |
| `elevation.3` | `0 12px 32px rgb(9 13 22 / 0.55)` | modals, command palette |
| `elevation.4` | `0 24px 56px rgb(9 13 22 / 0.6)` | full-screen sheets |
| `elevation.focus` | `0 0 0 2px #55E6E0` (+ 2 px offset) | focus ring |

Elevation implies interactivity order: a surface at `elevation.3` must trap focus. Never stack
`elevation.3` inside `elevation.3`.

---

## 7. Motion

Duration tokens:

| Token | Value | Use |
|---|---|---|
| `motion.instant` | 80ms | state flips that must feel immediate (checkbox, toggle) |
| `motion.fast` | 140ms | hover, focus, small fades |
| `motion.base` | 220ms | default: popovers, tab change, list insert |
| `motion.slow` | 360ms | panel/drawer slide, accordion |
| `motion.deliberate` | 520ms | page-level transitions, first-run reveals |

Easings:

| Token | Value |
|---|---|
| `ease.standard` | `cubic-bezier(0.2, 0, 0, 1)` |
| `ease.decelerate` | `cubic-bezier(0, 0, 0, 1)` |
| `ease.accelerate` | `cubic-bezier(0.3, 0, 1, 1)` |
| `ease.emphasized` | `cubic-bezier(0.2, 0, 0, 1.2)` — overshoot, ≤ 1.2 only |

Enter uses `ease.decelerate` + `motion.base`; exit uses `ease.accelerate` + `motion.fast`. Never
animate both directions with the same duration and curve.

Springs (for drag/sheet/gesture-driven surfaces only; Framer Motion `transition.type: "spring"`):

| Token | stiffness | damping | mass | Use |
|---|---|---|---|---|
| `spring.snappy` | 420 | 30 | 0.8 | toggles, chips, selection |
| `spring.smooth` | 260 | 26 | 1 | sheets, drag-release |
| `spring.gentle` | 180 | 22 | 1 | large panels, layout shifts |

Rules: no animation of `width`/`height`/`top`/`left`; animate `transform` and `opacity` (plus
`clip-path`/`filter` where composition demands). Duration scales with distance only within a token
step. Streaming text does not animate per token (opacity-only fade per 500 ms batch at most).

**Reduced motion policy.** `prefers-reduced-motion: reduce` ⇒

- all transform/spring animations become `opacity` fades at `motion.instant` or disappear entirely;
- parallax, auto-rotation, the loading emblem's spin, and staggered list reveals are disabled
  (the emblem has this baked in);
- progress still communicates state, but via a static determinate bar plus text;
- no content is gated behind an animation completing.

`prefers-reduced-transparency: reduce` ⇒ replace translucent surfaces with opaque equivalents.
`forced-colors: active` ⇒ all semantic colors map to system colors; focus ring uses
`outline: 2px solid CanvasText`.

---

## 8. Themes

Six themes. A theme is a token override set, not a stylesheet. `data-theme` on `<html>`. Default:
`obsidian-intelligence`. The theme is a user preference, persisted per device; org policy may pin a
theme only for embedded/signage surfaces, never for personal accounts.

| Theme | Intent | canvas | raised | text.primary | action.primary.bg | Notes |
|---|---|---|---|---|---|---|
| **Obsidian Intelligence** | default, low-light deep work | `#101827` | `#172235` | `#F2F5FA` | `#55E6E0` | brand-true, highest contrast for cyan |
| **Arctic Clarity** | daylight, long reading | `#F7F9FC` | `#FFFFFF` | `#0F172A` | `#0E7C7B` | light theme; cyan darkened for AA on white (`#0E7C7B`); links `#2563EB`; borders `#E2E8F0`; secondary text `#64748B` |
| **Midnight Graphite** | OLED, minimal chroma | `#090D16` | `#101827` | `#E6EBF3` | `#55E6E0` | accents desaturated 8%; borders `#1B2537` |
| **Solar Meridian** | warm, extended sessions | `#141118` | `#1D1822` | `#F5EFE6` | `#D5B77A` | champagne-forward; cyan reserved for local-domain badges only |
| **Deep Aurora** | expressive, demo/portfolio | `#0B1220` | `#141C31` | `#EEF2FF` | `#A68AFF` | amethyst primary; cyan/ion as support; gradients permitted on hero only |
| **High Contrast** | accessibility, low vision | `#000000` | `#0A0A0A` | `#FFFFFF` | `#7BEDE8` | 21:1 text, all borders ≥ 3:1, gradients disabled, shadows removed, focus ring 3 px |

Every theme must pass: body text ≥ 4.5:1, large text ≥ 3:1, UI component boundaries ≥ 3:1, focus
indicator ≥ 3:1 against adjacent colors. Verification is automated in the token audit
(`packages/design-system/src/tokens/__tests__/contrast.test.ts`) — `planned` until the audit harness
ships in CI.

---

## 9. Component inventory

Every component declares: variants, sizes, states, slots, a11y contract, and token set. States are
the union `default | hover | focus-visible | active | selected | disabled | loading | invalid |
readonly`. Not every component implements every state; whatever is omitted must be *unreachable*,
not merely unstyled.

### 9.1 Primitives

| Component | Variants | Sizes | Notes |
|---|---|---|---|
| `Button` | primary, secondary, ghost, danger, premium | sm 28, md 36, lg 44 | icon-only requires `aria-label`; loading keeps width, swaps label for spinner |
| `IconButton` | ghost, outline, solid | 28/32/40 | 44 px hit target via pseudo-element on touch |
| `Input` | text, password, search, number, masked | sm 32, md 40 | invalid ⇒ `aria-invalid` + `state.danger.*` + helper text |
| `Textarea` | auto-grow, fixed | — | char counter only when a limit exists |
| `Select` | single, multi, combobox | sm/md | listbox pattern, typeahead required |
| `Checkbox` / `Radio` / `Switch` | — | 16/20 | switch is immediate-effect only; destructive effects require a confirm |
| `Slider` | single, range | — | value always visible in text |
| `Tooltip` | — | — | 400 ms open delay, dismiss on Esc, never contains interactive content |
| `Popover` / `Menu` / `ContextMenu` | — | — | roving tabindex, Esc closes to trigger |
| `Dialog` | modal, sheet, fullscreen | — | focus trap, restore focus, `aria-modal`, scroll lock |
| `Toast` | info, success, warning, danger | — | max 3 concurrent, 6 s default, pauses on hover/focus |
| `Tabs` | underline, segmented | — | arrow-key navigation, `aria-controls` |
| `Badge` | neutral, success, warning, danger, premium, domain-* | sm/md | domain badges always include glyph + label |
| `Avatar` | image, initials, org | 24/32/40/64 | deterministic color from id hash, never random per render |
| `Progress` | linear, ring | — | determinate requires a real value; indeterminate uses the brand motion token |
| `Skeleton` | text, block, table | — | matches final layout dimensions; no shimmer under reduced motion |
| `Divider`, `Kbd`, `CodeBlock`, `Tag` | — | — | `CodeBlock` uses mono token + copy affordance |

### 9.2 Composites

| Component | Variants | States that matter |
|---|---|---|
| `DomainSelector` | auto, local, cloud, hybrid | unavailable variants render disabled + reason tooltip |
| `MessageBubble` | user, assistant, system, tool-trace | streaming, cancelled, truncated, error, grounded/ungrounded |
| `ProvenanceStrip` | inline, expanded | shows model, domain, latency, tokens, citation count |
| `CitationChip` | page, chunk, span | resolves to drawer; unresolved is never rendered |
| `Composer` | plain, with-attachments, with-agent | offline, queueing, sending, blocked-by-policy |
| `AttachmentCard` | image, pdf, audio, generic | uploading (real %), processing, ready, failed, rejected |
| `KnowledgeCollectionCard` | — | indexing, queryable, stale-index, empty |
| `AgentCard` / `AgentVersionBadge` | draft, published, deprecated | pinned version shown on every run surface |
| `RunTrace` | compact, full | running, paused-for-approval, cancelled, failed, completed |
| `StepNode` | plan, tool, observe, verify | denied, retried, skipped |
| `ApprovalPanel` | inline, modal | pending, approved-by, expired, rejected |
| `WorkflowCanvas` | edit, read-only | validating, invalid (per-node markers), published |
| `TaskCard` / `Board` | — | blocked, overdue, agent-closed (shows actor) |
| `UsageMeter` | quota, spend, tokens | approaching (warning), exceeded (danger), unlimited |
| `PlanCard` | standard, premium | current, upgrade-target, downgrade-target |
| `InvoiceRow` | — | paid, pending, failed, refunded |
| `PaymentMethodPicker` | card, EVM, Solana | connecting, awaiting-signature, confirming (real progress), failed |
| `RoleEditor` | system, custom | immutable system role, unsaved diff |
| `PolicyDiff` | — | added, removed, modified lines with before/after |
| `AuditTable` | — | filters, export, hash-chain verified/failed |
| `EmptyState` | first-run, no-results, error | always carries the glyph of the module |
| `ErrorPanel` | inline, full-page | code, human message, recovery action, trace id copy |
| `CommandPalette` | — | query, sections, recent, no-results |

### 9.3 Forbidden components

- A "percentage" progress bar driven by a timer.
- A toast that is the only place an error is reported.
- A modal used for a single-field confirmation that a popover can do.
- Any component that reads Firestore directly.
- A "loading" spinner on a semantic control that has a real state (e.g. domain badges).

---

## 10. Glyph families

Source of truth: `brand-assets/glyphs/` (50 glyphs, 24 px grid, 1.5 stroke). The design system
re-exports them as components with a fixed `aria-hidden` default and a `size` prop restricted to
16 | 20 | 24.

| Family | Members | Where they cluster |
|---|---|---|
| Intelligence | nucleus, local-inference, cloud-inference, hybrid-execution, model, reasoning, memory, context | composer, provenance, model picker |
| Agents | planner, research, executor, verifier, orchestrator, approval, workflow | run trace, agent builder, approvals |
| Security | lock, shield, encryption, permission, consent, restricted-access, secure-storage | admin, auth, consent flows |
| Infrastructure | synchronization, connectivity, database, integration, api, webhook, monitoring | status, integrations, ops |
| Commerce | subscription, payment, wallet, evm, solana, entitlement, invoice | billing, plans, checkout |
| Navigation | search, settings, plus, chevron, close, check, menu, bell, upload, download, play, pause, filter, sort | chrome |

Rules: one glyph per concept; no emoji as iconography anywhere (including empty states, docs, and
emails); no mixing filled and stroked glyphs in one view; a glyph never replaces a text label on a
primary action.
