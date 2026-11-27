# AURELITH — Brand Assets

All artwork in this directory is **hand-authored SVG** (vector primitives, no raster, no external
references, no scripts). Files are self-contained and safe to inline into HTML/JSX. Every file
declares an explicit `viewBox` and carries `<title>`/`<desc>` metadata for assistive technology.

Status: **implemented** unless a line is explicitly marked `planned`.

---

## 1. What the mark means

The emblem is three 120° orbital arcs enclosing a single nucleus.

| Element | Meaning | Color |
|---|---|---|
| Upper-left arc, ends open at bottom-left | **Local execution** — on-device inference, offline operation | Aurelith Cyan `#55E6E0` |
| Upper-right arc | **Cloud execution** — Firebase AI Logic / Gemini, hosted agents | Ion Blue `#528CFF` (→ Amethyst in the app icon) |
| Bottom arc | **Hybrid continuity** — the route between the two that never breaks | Amethyst `#A68AFF` |
| Nucleus (filled disc) | The shared intelligence layer: one model surface, one memory, one policy boundary | Cloud White `#F2F5FA` |

The arcs are equal in length by construction, not by accident: **no execution domain is
subordinate**. Do not resize, reorder, or recolor them individually.

Geometry (64 × 64 grid, center `32,32`, radius `21`, stroke `5`):

```
M 32 11        A 21 21 0 0 0 13.81 42.5    (local,    sweep 0)
M 32 11        A 21 21 0 0 1 50.19 42.5    (cloud,    sweep 1)
M 50.19 42.5   A 21 21 0 0 1 13.81 42.5    (hybrid,   sweep 1)
circle 32,32 r7                            (nucleus)
```

All three arcs use `stroke-linecap="butt"`. This is deliberate and load-bearing: round caps at the
three junctions leave two uncovered wedges inside the ring (a visible pinch at every seam, worst at
512 px), while butt caps cut each arc on the shared radius and produce a clean radial joint. Do not
"soften" the ends back to round.

The arcs are continuous at their three junctions — a colour change, not a gap. At 16–24 px the mark
reads as a single continuous tricolour ring with a white nucleus, which is intentional: the arc
boundaries must not create visual noise at small sizes. At 64 px and above, the three segments and
their joints are legible.

---

## 2. File inventory

| File | viewBox | Use |
|---|---|---|
| `logo-symbol.svg` | 0 0 64 64 | Emblem alone. App chrome, avatars, watermarks, favicons, social avatars. |
| `logo-primary-horizontal.svg` | 0 0 216 64 | Default lockup. Navigation bars, document headers, email signatures. |
| `logo-primary-stacked.svg` | 0 0 200 140 | Square/vertical placements: splash, print covers, merchandise, badges. |
| `logo-mono-light.svg` | 0 0 216 64 | Single-ink lockup for **light** surfaces. Ink = `currentColor`, default `#090D16`. |
| `logo-mono-dark.svg` | 0 0 216 64 | Single-ink lockup for **dark** surfaces. Ink = `currentColor`, default `#F2F5FA`. |
| `app-icon.svg` | 0 0 512 512 | Installable PWA / store tile. 512 px, corner radius 116 (22.6%). |
| `favicon.svg` | 0 0 32 32 | Browser tab. Simplified stroke weights for sub-32 px rendering. |
| `loading-emblem.svg` | 0 0 128 128 | Animation-ready emblem with CSS hooks (see §9). |
| `logo-endorsement-horizontal.svg` | 0 0 400 64 | Parent-brand endorsement lockup (§7). |
| `glyphs/*.svg` | 0 0 24 24 | 50 UI glyphs (§8). |
| `glyphs/manifest.json` | — | Machine-readable glyph manifest: name, family, viewBox, element markup, title. |
| `glyph-components.tsx` | — | Generated React module: one component per glyph + `GLYPHS` + `GlyphName`. |
| `raster/app-icon-{512,192,64,32}.png` | 512×512 … 32×32 | Raster tiles derived from `app-icon.svg`. |
| `raster/symbol-{512,192,64,32}.png` | 512×512 … 32×32 | Transparent-background emblem rasters. |
| `raster/favicon.ico` | 16 / 32 / 48 | Multi-size icon, rendered from `favicon.svg`. |
| `raster/og-card.png` | 1200×630 | Open Graph / social card (§11). |

Every raster is generated from the SVG masters above; never redraw or hand-edit a PNG. Regeneration
commands and the font caveat are in §11.

`planned`: `.icns` (macOS bundle icon), a `.woff2` of the drawn wordmark (§10), and a
`logo-endorsement-stacked.svg`. Generate the first two from the masters when a macOS build or a
wordmark webfont is actually needed; do not redraw.

---

## 3. Color

### 3.1 Core palette

| Token | Hex | Role |
|---|---|---|
| `obsidian` | `#090D16` | Base surface (dark theme), mono-light ink |
| `midnight` | `#101827` | Raised surface, page background in dark themes |
| `graphite` | `#172235` | Cards, panels, input wells |
| `carbon` | `#202D40` | Borders, dividers, hover fills |
| `cyan` (Aurelith Cyan) | `#55E6E0` | Local intelligence, focus ring, primary accent |
| `ion` (Ion Blue) | `#528CFF` | Cloud intelligence, links, primary action on dark |
| `amethyst` | `#A68AFF` | Hybrid routing, agent surfaces, generative states |
| `champagne` | `#D5B77A` | Premium/enterprise tier, billing accents |
| `cloud` (Cloud White) | `#F2F5FA` | Primary text on dark, nucleus fill |
| `slate` | `#94A3B8` | Secondary text, metadata, disabled text |
| `success` | `#46C99A` | Success, healthy, local-model ready |
| `warning` | `#F2B95C` | Degraded, quota approaching, pending |
| `danger` | `#F16D78` | Error, destructive, revoked |

### 3.2 Approved gradients (the only gradients permitted)

| Name | Angle | Stops | Use |
|---|---|---|---|
| `primary` | 125° | `#55E6E0` 0% → `#528CFF` 48% → `#A68AFF` 100% | Nucleus in app icon, hero moments, progress fills |
| `cloud` | 135° | `#528CFF` 0% → `#A68AFF` 100% | Cloud-inference surfaces and forecast charts |
| `local` | 135° | `#55E6E0` 0% → `#46C99A` 100% | Local-inference surfaces, offline-confirmed states |
| `premium` | 135° | `#D5B77A` 0% → `#F0DDAF` 45% → `#A88B52` 100% | Enterprise tier, invoices, plan cards |

No other gradient, no mesh, no glow. Gradients are decorative; text and icons must never rely on
them for contrast. In SVG, approximate 125°/135° with
`x1="0%" y1="100%" x2="100%" y2="0%"` (125°) and `x1="0%" y1="0%" x2="100%" y2="100%"` (135°).

### 3.3 Contrast

`slate #94A3B8` on `obsidian #090D16` is 6.9:1 — acceptable for body text. `cyan #55E6E0` on
`obsidian` is 12.9:1. `ion #528CFF` on `obsidian` is 6.1:1. `champagne #D5B77A` on `obsidian` is
8.9:1. Never place `cyan`, `amethyst`, or `champagne` as text on `cloud #F2F5FA` without
darkening two steps; use the light-theme token overrides in `docs/DESIGN_SYSTEM.md`.

---

## 4. Clear space

Define **H** = the full height of the emblem (arc outer edge to arc outer edge; 64 units in the
master grid).

- Minimum clear space = **0.25 H** on every side, measured from the outermost ink.
- In the horizontal lockup, clear space is measured from the emblem's left edge and from the
  wordmark's right edge; the 20-unit gap between emblem and wordmark is fixed and may not be
  reduced.
- In the stacked lockup, clear space from the emblem's top and the wordmark's baseline is `0.25 H`
  of the emblem as drawn.

Nothing (text, rules, images, container edges) may enter this zone. Background color change is
not a substitute for clear space.

---

## 5. Minimum sizes

| Asset | Digital min | Print min | Notes |
|---|---|---|---|
| Emblem (`logo-symbol.svg`) | 16 px | 6 mm | At 16 px the stroke resolves to 1.25 px; do not go below. |
| Horizontal lockup | 96 px wide | 25 mm wide | Below 96 px, the wordmark stems fall under 1 px. |
| Stacked lockup | 72 px wide | 20 mm wide | |
| Favicon | 16 px | — | Use `favicon.svg` (thicker stroke, 2.6/32) or `logo-symbol.svg`; both hold up. |
| App icon | 48 px | — | Tile radius scales proportionally. |

If the placement cannot meet the minimum, use the emblem alone or drop the mark entirely. Never
compress the wordmark, never re-track it to fit.

---

## 6. Do / Don't

**Do**

- Use `logo-primary-horizontal.svg` as the default; it is the reference lockup.
- Use `currentColor` mono files when the surface color is dynamic (themes, user-generated banners).
- Keep the emblem and wordmark at their authored relative scale (wordmark cap height = 0.328 ×
  emblem height in the horizontal lockup).
- Place the mark on `obsidian`, `midnight`, `graphite`, or `cloud`. On photography, use an
  `obsidian` scrim at ≥ 72% opacity behind the lockup.
- Keep the favicon and app icon visually identical in hue; only stroke weight is simplified.

**Don't**

- Don't recolor, reorder, shorten, or thicken the three arcs.
- Don't rotate, skew, outline, add drop shadows, bevels, glows, or inner shadows to any lockup.
- Don't place the emblem inside another container shape (circle, rounded square) except for the
  app-icon tile, which is already composed.
- Don't reconstruct the wordmark in another typeface. The letters are drawn as geometry, not set
  in a font, and will not match if retyped.
- Don't use the emblem as a bullet, separator, spinner substitute for anything but loading, or as
  a mask for photography.
- Don't put the mark on `danger` or saturated `warning` fields.
- Don't animate the primary lockup. Animation is confined to `loading-emblem.svg`.
- Don't crop the arcs to fit an aspect ratio; use the stacked lockup instead.

---

## 7. Parent brand — "AI Azimara" endorsement lockup

AURELITH is a product of **AI Azimara**. Where the corporate parent must be visible (legal pages,
press, investor material, enterprise contracts, event signage), use an endorsement lockup, not a
co-branded mark.

Specification:

- Lockup order: AURELITH emblem + wordmark, then a 1 × cap-height vertical rule, then the parent
  line. The rule is `slate #94A3B8` at 40% opacity on **both** surfaces: a `graphite #172235` rule on
  Obsidian measures ~1.2:1 and is effectively invisible, which defeats the purpose of a rule. Slate
  at 40% reads as a hairline on dark and on light without competing with the parent line.
- Parent line text: `An AI Azimara company` — Inter Medium, sentence case, cap height 0.42 × the
  AURELITH wordmark cap height, color `slate #94A3B8`, tracking 0.
- Minimum clear space between the rule and each neighbor = 0.5 × the parent line cap height.
- The parent line never appears standalone as a logo, never inherits the AURELITH gradient, and is
  never set in the AURELITH wordmark face.
- On surfaces narrower than 240 px, drop the parent line and use `AI Azimara` in running text
  instead.

**Implemented:** `logo-endorsement-horizontal.svg` (400 × 64) — the **dark-surface** variant (Cloud
White wordmark, Slate parent line). A light-surface variant (Obsidian wordmark) is `planned`; until
it exists, use `logo-mono-light.svg` plus the parent line as running text. Divider at x = 228, parent line at
x = 243, cap height 8.8, baseline y = 36.4. The `<text>` element keeps the parent line editable and
declares `Inter, 'Segoe UI', system-ui, -apple-system, sans-serif`; with Inter installed the line
renders exactly to the spec, and on a machine without it the declared fallback is used (see §11 for
the raster consequence).

`planned`: `logo-endorsement-stacked.svg` (vertical variant) is not authored.

---

## 8. Glyph library contract

50 glyphs in `glyphs/`, each `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`,
`stroke-width="1.5"`, round caps and joins, no text, no fills other than `none`/`currentColor`, no
`href`, no `<script>`.

- **Optical grid**: 24 unit box, 20 unit live area (2 → 22), 1.5 stroke ⇒ inner crisp band is
  1.5–22.5. Smallest detail is a 1.1-unit dot (`nucleus`), largest is the 18-unit `menu` rule.
- **Sizes**: render at 16, 20, or 24 px only (12 px only for dense table chrome, never below).
  Non-integer scaling is forbidden — it destroys the 1.5 px stem.
- **Color**: glyphs inherit from `color`. Never set `stroke` on the file. To tint, set CSS `color`
  on the parent or use `currentColor` in a wrapper.
- **Optical alignment**: vertically center on the text baseline group, not the line box, using
  `-0.125em` relative offset for 16 px pairings.
- **Accessibility**: decorative glyphs get `aria-hidden="true"`. Meaningful glyphs need a visible
  label or adjacent text; the embedded `<title>` is a fallback, not a substitute for a label.
- **Animation**: 150–220 ms `stroke-dashoffset` draw-on is permitted for state changes, never for
  list rows or repeated chrome.
- **Machine-readable form**: `glyphs/manifest.json` is the generated, deterministically ordered
  registry (`{name, family, viewBox, paths, title}` in family order, alphabetical within family).
  `paths` is an ordered array of **serialised drawing-element markup** (`<path …/>`, `<circle …/>`,
  `<rect …/>`, `<ellipse …/>`), not bare `d` strings — the glyphs use primitives, and dropping them
  would lose geometry.
- **React form**: `glyph-components.tsx` is generated from the manifest — one component per glyph
  (`NucleusGlyph`, `LocalInferenceGlyph`, …), plus `GLYPHS` and `GlyphName`. It imports only
  `react` **types**, sets `fill="none"`/`stroke="currentColor"`/`strokeWidth={1.5}` on the root
  `<svg>`, and becomes `role="img"` with a `<title>` only when a `title` prop is passed. It is
  staged for later copy into `apps/web`; it is not part of the app build from here.
- **Regenerating**: run the generator against `glyphs/*.svg`; never hand-edit either generated file.
  Both are byte-stable for identical input, so a diff means a glyph actually changed.

| Family | Glyphs |
|---|---|
| Intelligence | `nucleus`, `local-inference`, `cloud-inference`, `hybrid-execution`, `model`, `reasoning`, `memory`, `context` |
| Agents | `planner`, `research`, `executor`, `verifier`, `orchestrator`, `approval`, `workflow` |
| Security | `lock`, `shield`, `encryption`, `permission`, `consent`, `restricted-access`, `secure-storage` |
| Infrastructure | `synchronization`, `connectivity`, `database`, `integration`, `api`, `webhook`, `monitoring` |
| Commerce | `subscription`, `payment`, `wallet`, `evm`, `solana`, `entitlement`, `invoice` |
| Navigation | `search`, `settings`, `plus`, `chevron`, `close`, `check`, `menu`, `bell`, `upload`, `download`, `play`, `pause`, `filter`, `sort` |

Semantic pairing rules: `local-inference`/`cloud-inference` always appear with a text label —
color alone never distinguishes execution domain (WCAG 1.4.1). `entitlement` means "access
granted by plan", `permission` means "access granted by role"; do not swap them.

---

## 9. `loading-emblem.svg` animation contract

Animation is authored in an internal `<style>` block. No script. Hook points:

| Selector | Drives |
|---|---|
| `#aurelith-orbit-set` | Slow rotation of all three arcs (`--aurelith-spin-duration`, default 7.2s) |
| `#aurelith-orbit-local`, `-cloud`, `-hybrid` | Per-arc draw-on (`--aurelith-draw-duration`, staggered 0 / 20% / 40%) |
| `#aurelith-nucleus` | Scale + opacity pulse (`--aurelith-pulse-duration`, default 1.9s) |
| `.aurelith-orbit-path` | The stroke-dash draw itself |

Rules:

- `@media (prefers-reduced-motion: reduce)` is honoured inside the file: animation off, arcs drawn
  solid. Do not override this.
- The rotating group is `transform-box: fill-box; transform-origin: 50% 50%` so inlining into
  arbitrary containers does not break the pivot.
- Use only for work in progress with unknown duration. Do not show it for operations that resolve
  in under 300 ms (see `docs/ERROR_TAXONOMY.md` loading-state taxonomy), and never show a
  percentage next to it unless the percentage is real.

---

## 10. Wordmark construction

The wordmark is drawn, not typeset: eight geometric letterforms on a 30-unit cap height, 4.2-unit
stem, 25.5-unit advance, 20-unit letter width. Baseline `y=30`, apex/overshoot `y=0`.

If the wordmark must be produced in a new medium (embroidery, signage, laser), use the SVG path
data — it is the source of truth. Substituting Space Grotesk produces a different `R` and `A` and
is an unapproved variant.

`planned`: a `.woff2` of "Aurelith Wordmark" (drawn letters exported as a font) does not exist.
Do not author one without design sign-off; text lockups in product UI should use
`logo-primary-horizontal.svg` as an image, not live text in a webfont.

---

## 11. Raster exports and the social card

Everything in `raster/` is generated from the SVG masters. Source of truth is always the SVG.

| File | Source | Notes |
|---|---|---|
| `app-icon-512.png` | `app-icon.svg` | Store/PWA tile, 512 × 512, baked corner radius. |
| `app-icon-192.png`, `app-icon-64.png`, `app-icon-32.png` | `app-icon.svg` | Downsampled by direct re-render, not by resizing the 512. |
| `symbol-512/192/64/32.png` | `logo-symbol.svg` | Transparent background. |
| `favicon.ico` | `favicon.svg` | Multi-size 16 / 32 / 48, rendered large (256) then reduced per size. |
| `og-card.png` | composed (see below) | 1200 × 630. |

### 11.1 Open Graph card

Composition, all within the approved palette:

- Background: flat `Obsidian #090D16`, full bleed.
- Emblem at left: `logo-symbol.svg` at 3.625× (ring ink ≈ 210 px), ink top ≈ y 200.
- Wordmark: the drawn letters at 2.2× (cap height ≈ 66), optically centred on the ring's centre,
  starting x ≈ 339.
- One tagline line at x 96, baseline y 440, 28 px, `Slate #94A3B8`:
  `One intelligence environment. Multiple execution environments.`
- No product screenshot, no fabricated UI, no metrics, no partner logos. A social card that implies
  shipped functionality which does not exist is a brand and legal problem, not a design choice.

### 11.2 Regeneration and the font caveat

- Rasters: `cairosvg` (2.9) renders each SVG at its target pixel size; `favicon.ico` is assembled
  with Pillow (ImageMagick is not installed on the build machine — Pillow was the available path).
- The OG card's tagline and the endorsement lockup's parent line are **live text**, not outlines.
  They declare `Inter, 'Segoe UI', system-ui, -apple-system, sans-serif`. The build machine used for
  the shipped `og-card.png` did **not** have Inter installed, so the rasterised tagline is the first
  available fallback (a Segoe UI-class face), not Inter. Regenerate on a machine with Inter
  installed for a face-exact card; the layout is unaffected.
- Type sizes for live text are therefore approximate across fallbacks. The drawn wordmark and the
  emblem are path geometry and are pixel-exact everywhere.
- Bump the card only from the masters. Do not composite new elements onto an existing PNG.
