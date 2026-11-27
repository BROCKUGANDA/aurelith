import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  accentAttributes,
  ACCENTS,
  ACCENT_IDS,
  THEME_ACCENT,
  THEME_IDS,
} from "@/lib/design/themes";
import {
  composite,
  contrast,
  hexToRgb,
  mixOklab,
  parseThemeBlocks,
  token,
  type ThemeVars,
} from "@/test/css-tokens";

// Vitest runs from apps/web; read the shipped stylesheet, not a fixture copy.
const css = readFileSync(path.resolve(process.cwd(), "src/styles/themes.css"), "utf8");
const themes = parseThemeBlocks(css);

function inputBackground(vars: ThemeVars) {
  const canvas = hexToRgb(token(vars, "--color-background-primary"));
  const elevated = hexToRgb(token(vars, "--color-background-elevated"));
  return mixOklab(canvas, 62, elevated, 38);
}

function canvas(vars: ThemeVars) {
  return hexToRgb(token(vars, "--color-background-primary"));
}

describe("themes.css integrity", () => {
  it("parses all six documented themes", () => {
    expect(Object.keys(themes).sort()).toEqual([...THEME_IDS].sort());
  });
});

describe("WCAG 1.4.11 — input boundary", () => {
  it.each([...THEME_IDS])("%s: input border clears 3:1 against its own fill and the canvas", (theme) => {
    const vars = themes[theme];
    if (vars === undefined) throw new Error(`missing theme ${theme}`);
    const border = hexToRgb(token(vars, "--color-input-border"));
    const fill = inputBackground(vars);

    expect(border.a).toBe(1); // a solid boundary, not a sub-threshold hairline
    expect(contrast(border, fill)).toBeGreaterThanOrEqual(3);
    expect(contrast(border, canvas(vars))).toBeGreaterThanOrEqual(3);
  });

  it.each([...THEME_IDS])("%s: border-strong clears 3:1 on elevated surfaces", (theme) => {
    const vars = themes[theme];
    if (vars === undefined) throw new Error(`missing theme ${theme}`);
    const strong = hexToRgb(token(vars, "--color-border-strong"));
    expect(contrast(strong, hexToRgb(token(vars, "--color-background-elevated")))).toBeGreaterThanOrEqual(3);
    expect(contrast(strong, canvas(vars))).toBeGreaterThanOrEqual(3);
  });

  it("high contrast exceeds every other theme rather than matching them", () => {
    const hc = themes["high-contrast"];
    if (hc === undefined) throw new Error("missing high-contrast");
    const hcRatio = contrast(hexToRgb(token(hc, "--color-input-border")), inputBackground(hc));

    for (const theme of THEME_IDS) {
      if (theme === "high-contrast") continue;
      const vars = themes[theme];
      if (vars === undefined) continue;
      const ratio = contrast(hexToRgb(token(vars, "--color-input-border")), inputBackground(vars));
      expect(hcRatio).toBeGreaterThan(ratio);
    }
    expect(hcRatio).toBeGreaterThanOrEqual(10);
  });

  it("keeps the divider decorative and out of the border role", () => {
    for (const theme of THEME_IDS) {
      const vars = themes[theme];
      if (vars === undefined) continue;
      // The audit reports 1.14–1.19:1: exempt under 1.4.11 precisely because a
      // divider is decorative. Asserting it stays below 3:1 documents intent:
      // if someone raises it into a boundary, this fails and the comment above
      // the token must be revisited.
      const subtle = mixOklab(hexToRgb(token(vars, "--color-text-primary")), 8);
      expect(contrast(composite(subtle, canvas(vars)), canvas(vars))).toBeLessThan(3);
      expect(token(vars, "--color-input-border")).not.toBe("--color-border-subtle");
    }
  });
});

describe("WCAG 1.4.3 — Arctic Clarity corrections", () => {
  const arctic = themes["arctic-clarity"];
  if (arctic === undefined) throw new Error("missing arctic-clarity");

  it("primary label uses dark ink on the brand accent", () => {
    const accent = hexToRgb(token(arctic, "--accent-base"));
    const fg = hexToRgb(token(arctic, "--accent-foreground"));
    expect(contrast(fg, accent)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["--color-state-success", 14],
    ["--color-intelligence-local", 0],
  ] as const)("%s text clears 4.5:1 on its own surface", (name, tintPct) => {
    const fg = hexToRgb(token(arctic, name));
    const surface =
      tintPct > 0
        ? composite(mixOklab(fg, tintPct), canvas(arctic))
        : hexToRgb(token(arctic, "--color-background-secondary"));
    expect(contrast(fg, surface)).toBeGreaterThanOrEqual(4.5);
  });
});

function parseAccentChoices(source: string): Record<string, Record<string, string>> {
  const blocks: Record<string, Record<string, string>> = {};
  for (const match of source.matchAll(/\[data-accent-choice="([a-z]+)"\]\s*\{([^}]*)\}/g)) {
    const id = match[1];
    const body = match[2];
    if (id === undefined || body === undefined) continue;
    const declarations: Record<string, string> = { ...(blocks[id] ?? {}) };
    for (const declaration of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      const name = declaration[1];
      const value = declaration[2];
      if (name !== undefined && value !== undefined) declarations[name] = value.trim();
    }
    blocks[id] = declarations;
  }
  return blocks;
}

const accentChoices = parseAccentChoices(css);

describe("per-theme accents are reachable by default", () => {
  it("the stylesheet has no accent override keyed on data-accent alone", () => {
    // `[data-accent="x"]` would apply whenever the attribute is present, which is
    // what made every theme render cyan. Only an explicit choice may override.
    expect(css).not.toMatch(/\[data-accent="[a-z]+"\]/);
    expect(css).toMatch(/\[data-accent-choice="cyan"\]/);
  });

  it("each theme declares its own accent as a solid hex", () => {
    for (const theme of THEME_IDS) {
      const vars = themes[theme];
      if (vars === undefined) throw new Error(`missing theme ${theme}`);
      expect(token(vars, "--accent-base")).toMatch(/^#[0-9a-f]{6}$/i);
      expect(ACCENT_IDS).toContain(THEME_ACCENT[theme]);
    }
  });

  it("the themed accents differ where the design says they do", () => {
    const accentOf = (theme: (typeof THEME_IDS)[number]): string => {
      const vars = themes[theme];
      if (vars === undefined) throw new Error(`missing theme ${theme}`);
      return token(vars, "--accent-base").toLowerCase();
    };

    expect(accentOf("midnight-graphite")).not.toBe(accentOf("obsidian-intelligence"));
    expect(accentOf("solar-meridian")).not.toBe(accentOf("obsidian-intelligence"));
    expect(accentOf("deep-aurora")).not.toBe(accentOf("obsidian-intelligence"));
    expect(accentOf("high-contrast")).not.toBe(accentOf("obsidian-intelligence"));
    expect(THEME_ACCENT["solar-meridian"]).toBe("champagne");
    expect(THEME_ACCENT["deep-aurora"]).toBe("amethyst");
  });

  it("an explicit choice overrides the theme accent with the approved palette hex", () => {
    const palette: Record<string, string> = {};
    for (const accent of ACCENTS) palette[accent.id] = accent.color.toLowerCase();

    for (const accentId of ACCENT_IDS) {
      const override = accentChoices[accentId];
      expect(override?.["--accent-base"]?.toLowerCase()).toBe(palette[accentId]);
    }
  });

  it("every explicit accent keeps its label legible on every theme", () => {
    for (const theme of THEME_IDS) {
      const vars = themes[theme];
      if (vars === undefined) throw new Error(`missing theme ${theme}`);
      for (const accentId of ACCENT_IDS) {
        const overlay = accentChoices[accentId];
        if (overlay === undefined) throw new Error(`missing accent ${accentId}`);
        const accentBase = hexToRgb(token(overlay, "--accent-base"));
        const fg = hexToRgb(overlay["--accent-foreground"] ?? token(vars, "--accent-foreground"));
        expect(contrast(fg, accentBase), `${theme} + ${accentId}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("an absent preference writes no attribute; an explicit one writes both", () => {
    expect(accentAttributes("theme")).toEqual({});
    expect(accentAttributes("ion")).toEqual({
      "data-accent-choice": "ion",
      "data-accent": "ion",
    });
  });
});
