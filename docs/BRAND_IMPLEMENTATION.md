# AURELITH — Brand Implementation

**Snapshot 2026-11-26, turn 6.** `brand-assets/` is the design source; `apps/web` is the consumer. This
document is the mapping between them, verified by reading both trees.

Status: **present** (consumed by code that ships), **pending** (asset exists, nothing consumes it).

---

## 1. Asset → consumer map

| Brand asset | Consumed at | How | Status |
|---|---|---|---|
| `logo-symbol.svg` | `apps/web/src/components/brand/svg-source.tsx:19` (`EMBLEM_ARCS`) → `components/brand/Logo.tsx:50` (`variant="symbol"`) | path data transcribed verbatim (butt caps preserved, see the file header) | **present** |
| `logo-primary-horizontal.svg` | `svg-source.tsx` (`WORDMARK_PATHS`, `HORIZONTAL_WORDMARK_TRANSFORM`) → `Logo.tsx:133` (default variant) | emblem + wordmark composed inline, no network fetch | **present** |
| `logo-primary-stacked.svg` | `svg-source.tsx` (`STACKED_WORDMARK_TRANSFORM`) → `Logo.tsx:75-99` | same geometry, stacked transform | **present** |
| `logo-mono-light.svg` / `logo-mono-dark.svg` | `Logo.tsx:17` (`variant="mono"`), `:104` | single-ink via `currentColor` — the *behaviour* of both files is reproduced by one variant | **present** (as behaviour, not as file) |
| `logo-endorsement-horizontal.svg` | `components/brand/EndorsementLockup.tsx:47` | emblem + wordmark + 40%-slate rule + live text "An AI Azimara company" | **present** |
| `loading-emblem.svg` | `components/brand/LoadingEmblem.tsx` + `LoadingEmblem.module.css` | re-implemented as a CSS module so the animation is scoped and `data-motion`-aware; same geometry | **present** |
| `glyphs/*.svg` (50 files) | `apps/web/src/components/glyphs/index.tsx` (50 `export function …Glyph`) | generated from the same contract; identical header rules (currentColor, size set, `aria-hidden` unless `title`) | **present** |
| `glyph-components.tsx` | not imported by the app | the app has its own copy at `components/glyphs/index.tsx`; two sources now exist | **pending** (deduplicate) |
| `glyphs/manifest.json` | not imported | nothing reads it at runtime; it remains the generator input | **pending** (keep as build input only) |
| `brand-assets/raster/favicon.ico` | `apps/web/src/app/favicon.ico` | Next.js serves `apps/web/src/app/favicon.ico` automatically | **present** |
| `brand-assets/raster/app-icon-192.png`, `apps/web/public/app-icon-512.png` | `apps/web/public/app-icon-*.png` | byte-identical copies (verified by size + md5) | **pending wiring** — no `metadata.icons` references them |
| `brand-assets/raster/symbol-192.png`, `apps/web/public/symbol-512.png`, `apps/web/public/symbol-64.png` | `apps/web/public/symbol-*.png` | byte-identical copies | **pending wiring** — nothing references them |
| `brand-assets/raster/og-card.png` | `apps/web/public/og-card.png` | byte-identical copy | **pending wiring** — `apps/web/src/app/layout.tsx` declares `openGraph` **without** `images` |
| `app-icon.svg` (vector) | — | only the raster is deployed | **pending** (optional; SVG icons in a web manifest would use it) |

Verification of the copies: `apps/web/public/{app-icon-192,app-icon-512,og-card,symbol-64,symbol-192,symbol-512}.png`
are byte-identical to `brand-assets/raster/` (same sizes; `md5sum` of `apps/web/public/symbol-512.png` matches on both
sides).

---

## 2. Glyph usage rules (as implemented)

Enforced by the component contract in `components/glyphs/index.tsx:9-17`:

1. **Decorative vs titled.** With no `title`, the component renders `aria-hidden` and no `role`. With
   `title`, it becomes `role="img"` with `<title>` as the accessible name. A glyph is never the *only*
   label on a primary action.
2. **Size set.** `size` defaults to 24 and is documented as 16 / 20 / 24 (12 only for dense table
   chrome). Non-integer scaling is discouraged because it destroys the 1.5 px stem.
3. **Stroke inheritance.** `fill="none"`, `stroke="currentColor"`, `strokeWidth={1.5}`, round caps and
   joins are set once on the root `<svg>`; children carry no stroke. Tinting is done by setting CSS
   `color` on an ancestor — never by passing a colour prop.
4. **One glyph per concept.** `local-inference` / `cloud-inference` always ship with a text label; the
   domain colour is never the only signal (`docs/ACCESSIBILITY.md` §1, 1.4.1).

Consumers in the app today: intelligence composer, knowledge, agents, workflows, auth pages
(`ConsentGlyph`, `LockGlyph`, `PermissionGlyph`, `CheckGlyph`), themes settings. 50 of 50 glyphs exist;
a subset is used.

---

## 3. Logo clear space and layout enforcement

`docs/../brand-assets/README.md` §4 specifies 0.25 × emblem height of clear space. In code:

| Rule | Enforcement | Status |
|---|---|---|
| Emblem and wordmark keep their authored relative scale | `svg-source.tsx` stores the transform (`scale(0.7)` horizontal, `0.62` stacked) as constants, not per-call numbers | present |
| Mark is never animated outside `LoadingEmblem` | `Logo.tsx:33` comment + no animation classes on the component | present |
| Mark is never recoloured except via `mono` | variant enum is the only colour switch | present |
| Clear space | **not enforced by code** — no padding/margin token wraps `<Logo>`; consumers place it freely | **gap** (by design: clear space is a review rule, but nothing measures it) |
| Minimum sizes (16 px symbol, 96 px horizontal) | not enforced; `Logo` accepts `height` and callers choose | **gap** |
| Do not place the mark on `danger` fields | not enforced | **gap** (review-only) |

The pragmatic reading: geometry is enforced (a dev cannot redraw the mark), proportions are enforced
(constants), and *placement* is not. Placement is the part that breaks in a hurry, so it is worth a
`<Logo>`-aware lint rule or a Storybook-style visual check at some point.

---

## 4. Favicon, app icon and Open Graph

| Surface | Wiring | Status |
|---|---|---|
| Favicon | `apps/web/src/app/favicon.ico` (Next serves it at `apps/web/src/app/favicon.ico`) | **present** |
| PWA / touch icon | `metadata.icons` **not declared** in `apps/web/src/app/layout.tsx:27-47`; the PNGs sit unreferenced in `public/` | **pending** |
| Web app manifest | none (`apps/web/src/app/manifest.ts` absent) | **pending** |
| Open Graph image | `layout.tsx:37-45` declares `openGraph { type, siteName, title, description, url }` with **no `images`**; `apps/web/public/og-card.png` is therefore never served to a crawler | **pending — highest-value brand gap** |
| Twitter card | no `twitter` block | **pending** |
| `metadataBase` | `layout.tsx:28` uses `NEXT_PUBLIC_APP_URL` (falls back to `http://localhost:3000`) | present (config-dependent) |

The exact target for the OG wiring (a one-file change in `apps/web/src/app/layout.tsx`, **not** made
here because `apps/web` is out of scope):

```ts
openGraph: { /* existing fields */,
  images: [{ url: "/og-card.png", width: 1200, height: 630, alt: "AURELITH — one intelligence environment, multiple execution environments" }],
},
twitter: { card: "summary_large_image", images: ["/og-card.png"] },
icons: { icon: "/favicon.ico", apple: "/app-icon-192.png", other: [{ rel: "icon", url: "/app-icon-512.png", sizes: "512x512" }] },
```

---

## 5. Pending assets, with the exact target

| Asset | Target path | Why it is pending |
|---|---|---|
| `apps/web/public/app-icon-192.png` / `apps/web/public/app-icon-512.png` | `apps/web/src/app/layout.tsx` → `metadata.icons` | declared files exist; nothing references them |
| the three `symbol-*.png` sizes | same `metadata.icons` (or a future `apps/web/src/app/manifest.ts`) | same |
| `apps/web/public/og-card.png` | `apps/web/src/app/layout.tsx` → `metadata.openGraph.images` + `twitter.images` | same, and it is the asset a link preview needs |
| `glyph-components.tsx` | should *become* `apps/web/src/components/glyphs/index.tsx` (replace the copy) | two generated sources for one contract is how they drift |
| `glyphs/manifest.json` | build-time generator input only | not a runtime asset; keep out of `public/` |
| vertical endorsement lockup | `apps/web/src/components/brand/EndorsementLockup.tsx` when a vertical layout is needed | **the asset does not exist**: no stacked endorsement SVG in `brand-assets/` (`planned` there too) |
| `.icns` | macOS bundle | not produced |

---

## 6. What is verified vs assumed

- **Verified by reading both trees:** every "present" row (imports/greps above), byte-identical raster
  copies (size + md5), the glyph contract text, the `openGraph` object lacking `images`.
- **Not verified:** rendered appearance (no visual regression suite), clear-space compliance of any
  actual layout, contrast of the mark on every surface (the mark is a 5 px stroke on a transparent
  background — it relies on the consumer's surface contrast, which `docs/ACCESSIBILITY.md` audits
  separately).
- **Known drift risk:** `svg-source.tsx` is a transcription. If `brand-assets/*.svg` changes, that copy
  does not — the header says so, but nothing enforces it. A checksum test over the path data would.
