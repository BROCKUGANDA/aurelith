import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import bundled from "../data/retrieval-v1.json";

describe("bundled evaluation provenance", () => {
  it("is byte-for-byte the committed measured result, not a derived fixture", () => {
    const source = readFileSync(
      resolve(process.cwd(), "../../evaluation/results/2026-11-26T09-50-36-730Z.json"),
      "utf8",
    );
    const copy = readFileSync(
      resolve(process.cwd(), "src/components/evaluations/data/retrieval-v1.json"),
      "utf8",
    );
    expect(copy).toBe(source);
    expect(bundled.queries.count).toBe(40);
    expect(bundled.perQuery).toHaveLength(40);
  });
});
