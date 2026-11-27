import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACCENTS, THEME_ACCENT, THEME_IDS } from "@/lib/design/themes";
import { palette } from "@/lib/design/tokens";

/**
 * Scripted token audit (not eyeballed): every colour alias declared in
 * tokens.css must be classified in cn.ts's COLOR_TOKENS, and every alias that is
 * actually used in a `text-*` / `bg-*` / `border-*` class must be one of them.
 * tailwind-merge silently drops a class it cannot classify, which is how a
 * primary button lost its label colour.
 */

const srcRoot = path.resolve(process.cwd(), "src");

function read(relative: string): string {
  return readFileSync(path.join(srcRoot, relative), "utf8");
}

function aliasTokensFromCss(): string[] {
  const css = read("styles/tokens.css");
  const block = css.slice(css.indexOf("@theme inline"));
  const names = [...block.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((match) => match[1]);
  return [...new Set(names.filter((name): name is string => name !== undefined))];
}

function colorTokensFromCn(): string[] {
  const source = read("lib/utils/cn.ts");
  const block = source.slice(source.indexOf("const COLOR_TOKENS"));
  const names = [...block.matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]);
  return [...new Set(names.filter((name): name is string => name !== undefined))];
}

function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "node_modules") continue;
        walk(full);
      } else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out;
}

describe("cn() colour classification", () => {
  const aliases = aliasTokensFromCss();
  const classified = colorTokensFromCn();

  it("declares every token alias in COLOR_TOKENS", () => {
    const missing = aliases.filter((alias) => !classified.includes(alias));
    expect(missing).toEqual([]);
  });

  it("includes accent-ink, which five components use", () => {
    expect(classified).toContain("accent-ink");
    const css = read("styles/tokens.css");
    expect(css).toContain("--color-accent-ink:");
  });

  it("classifies every alias actually used in a text/bg/border class", () => {
    const aliasSet = new Set(aliases);
    const used = new Set<string>();
    const classPattern = /(?:^|[\s"'`:(])(?:text|bg|border|ring|fill|stroke|from|via|to)-([a-z][a-z0-9-]*)/g;

    for (const file of filesUnder(srcRoot)) {
      if (file.includes(`${path.sep}test${path.sep}`)) continue;
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(classPattern)) {
        const token = match[1];
        if (token !== undefined && aliasSet.has(token)) used.add(token);
      }
    }

    const unclassified = [...used].filter((token) => !classified.includes(token));
    expect(unclassified).toEqual([]);
    // The scan must actually find usages, otherwise it proves nothing.
    expect(used.size).toBeGreaterThan(10);
  });

  it("keeps the primitive palette reachable through the theme map", () => {
    expect(Object.keys(palette).length).toBeGreaterThanOrEqual(13);
    for (const theme of THEME_IDS) {
      expect(ACCENTS.some((accent) => accent.id === THEME_ACCENT[theme])).toBe(true);
    }
  });
});
