/**
 * Test-only helpers: parse the real token stylesheet and evaluate the same
 * colour maths a browser applies. Kept out of the app bundle (only tests import
 * it) so the assertions read the shipped CSS instead of a hand-copied table.
 */

export type ThemeVars = Readonly<Record<string, string>>;

const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const linearToSrgb = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const TRANSPARENT: Rgb = { r: 0, g: 0, b: 0, a: 0 };

export function hexToRgb(value: string): Rgb {
  const hex = value.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`Expected a 6-digit hex colour, received "${value}"`);
  }
  return {
    r: parseInt(hex.slice(0, 2), 16) / 255,
    g: parseInt(hex.slice(2, 4), 16) / 255,
    b: parseInt(hex.slice(4, 6), 16) / 255,
    a: 1,
  };
}

function toOklab({ r, g, b }: Rgb): { L: number; A: number; B: number } {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    B: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function fromOklab({ L, A, B }: { L: number; A: number; B: number }): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a: 1,
  };
}

/** `color-mix(in oklab, a pctA%, transparent)` semantics used by the tokens. */
export function mixOklab(a: Rgb, pctA: number, b: Rgb = TRANSPARENT, pctB = 100 - pctA): Rgb {
  const alpha = a.a * (pctA / 100) + b.a * (pctB / 100);
  if (alpha === 0) return TRANSPARENT;
  const A = toOklab(a);
  const B = toOklab(b);
  const ka = pctA / 100;
  const kb = pctB / 100;
  return {
    ...fromOklab({
      L: (A.L * ka + B.L * kb) / alpha,
      A: (A.A * ka + B.A * kb) / alpha,
      B: (A.B * ka + B.B * kb) / alpha,
    }),
    a: alpha,
  };
}

export function composite(fg: Rgb, bg: Rgb): Rgb {
  if (fg.a >= 1) return fg;
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}

export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrast(fg: Rgb, bg: Rgb): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export function parseThemeBlocks(css: string): Record<string, Record<string, string>> {
  const blocks: Record<string, Record<string, string>> = {};
  for (const match of css.matchAll(/\[data-theme="([a-z-]+)"\]\s*\{([^}]*)\}/g)) {
    const theme = match[1];
    const body = match[2];
    if (theme === undefined || body === undefined) continue;
    const declarations: Record<string, string> = { ...(blocks[theme] ?? {}) };
    for (const declaration of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      const name = declaration[1];
      const value = declaration[2];
      if (name !== undefined && value !== undefined) declarations[name] = value.trim();
    }
    blocks[theme] = declarations;
  }
  return blocks;
}

export function token(vars: ThemeVars, name: string): string {
  const value = vars[name];
  if (value === undefined) throw new Error(`Missing token ${name}`);
  return value;
}
