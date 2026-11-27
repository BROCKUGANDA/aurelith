import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { QUERY_KEY_ROOTS } from "@/lib/data/query-keys";

/**
 * Lint-style guard: every literal `queryKey: [...]` in `src/**` must start with
 * a registered root. Removing the org prefix from a tenant query fails here
 * before it can leak another tenant's cached data.
 */
const SRC = path.resolve(process.cwd(), "src");

function walk(dir: string): string[] {
  const entries: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      entries.push(...walk(full));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".test.ts") && !entry.endsWith(".test.tsx")) {
      entries.push(full);
    }
  }
  return entries;
}

interface LiteralKey {
  readonly file: string;
  readonly line: number;
  readonly root: string;
}

function collectLiteralKeys(): LiteralKey[] {
  const keys: LiteralKey[] = [];
  for (const file of walk(SRC)) {
    const source = readFileSync(file, "utf8");
    source.split("\n").forEach((text, index) => {
      const match = /queryKey:\s*\[\s*"([^"]+)"/.exec(text);
      if (match?.[1] !== undefined) {
        keys.push({ file: path.relative(SRC, file), line: index + 1, root: match[1] });
      }
    });
  }
  return keys;
}

describe("query key literals are tenant-scoped", () => {
  const keys = collectLiteralKeys();

  it("finds query keys to check", () => {
    expect(keys.length).toBeGreaterThan(10);
  });

  it("starts every literal key with a known root", () => {
    const roots = new Set<string>(QUERY_KEY_ROOTS);
    const offenders = keys.filter((entry) => !roots.has(entry.root));
    expect(
      offenders,
      offenders.map((entry) => `${entry.file}:${entry.line} starts with "${entry.root}"`).join("\n"),
    ).toEqual([]);
  });

  it("never keys a tenant query by a bare id", () => {
    const bareIdRoots = new Set(["project", "project-members", "shares", "tasks", "projects", "workflow", "integrations"]);
    expect(keys.filter((entry) => bareIdRoots.has(entry.root))).toEqual([]);
  });
});
