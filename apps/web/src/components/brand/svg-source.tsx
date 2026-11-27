/**
 * AURELITH logo geometry — transcribed verbatim from brand-assets/*.svg.
 *
 * Source of truth is the SVG masters in brand-assets/ (another worker owns that
 * directory). This module exists so the app can inline the mark server-side with
 * no network fetch and no SVG loader dependency; the numbers below are the
 * masters' paths, not a redraw. Do not edit geometry here without regenerating
 * from brand-assets.
 */

export interface EmblemArc {
  readonly d: string;
  readonly stroke: string;
}

/** 64 x 64 grid, centre 32,32, radius 21, stroke 5, butt caps. */
export const EMBLEM_ARCS: readonly EmblemArc[] = [
  { d: "M 32 11 A 21 21 0 0 0 13.81 42.5", stroke: "#55E6E0" },
  { d: "M 32 11 A 21 21 0 0 1 50.19 42.5", stroke: "#528CFF" },
  { d: "M 50.19 42.5 A 21 21 0 0 1 13.81 42.5", stroke: "#A68AFF" },
];

export const EMBLEM_NUCLEUS = { cx: 32, cy: 32, r: 7 } as const;

export const EMBLEM_INK = "#F2F5FA";

/**
 * The drawn wordmark: eight geometric letterforms, cap height 30, stem 4.2,
 * advance 25.5. Authored inside a group translated to (84, 21.5) and scaled 0.7
 * in the horizontal lockup; the stacked lockup uses (42.96, 113.3) at 0.62.
 */
export const WORDMARK_PATHS: readonly { readonly d: string; readonly transform?: string }[] = [
  { d: "M 10 0 L 0.6 30 M 10 0 L 19.4 30 M 3.7 21.5 H 16.3" },
  { d: "M 0.4 0 V 20.4 A 9.6 9.6 0 0 0 19.6 20.4 V 0", transform: "translate(25.5 0)" },
  {
    d: "M 0.4 30 V 0 H 10.5 C 16.2 0 19.6 3.6 19.6 8.6 C 19.6 13.6 16.2 17.2 10.5 17.2 H 0.4 M 9.6 17.2 L 19.6 30",
    transform: "translate(51 0)",
  },
  { d: "M 19.6 0 H 0.4 V 30 H 19.6 M 0.4 15 H 15.6", transform: "translate(76.5 0)" },
  { d: "M 0.4 0 V 30 H 18.6", transform: "translate(102 0)" },
  { d: "M 10 0 V 30", transform: "translate(119.7 0)" },
  { d: "M 0 0 H 20 M 10 0 V 30", transform: "translate(137.8 0)" },
  { d: "M 0.4 0 V 30 M 19.6 0 V 30 M 0.4 15 H 19.6", transform: "translate(163.8 0)" },
];

export const HORIZONTAL_VIEWBOX = "0 0 216 64";
export const STACKED_VIEWBOX = "0 0 200 140";
export const SYMBOL_VIEWBOX = "0 0 64 64";

export const HORIZONTAL_WORDMARK_TRANSFORM = "translate(84 21.5) scale(0.7)";
export const STACKED_WORDMARK_TRANSFORM = "translate(42.96 113.3) scale(0.62)";
export const STACKED_EMBLEM_TRANSFORM = "translate(58 4) scale(1.3125)";

export const WORDMARK_STROKE_WIDTH = 4.2;
