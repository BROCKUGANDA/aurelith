import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLIENT_ONLY_ERROR_CODES,
  ERROR_CATALOG,
  SPEC_ERROR_CODES,
  isErrorCode,
} from "@/lib/domain/errors";

/**
 * Drift gate for the error taxonomy mirror. The server emits wire codes the web
 * client must classify; without this test a new server code (like
 * `RATE_LIMITED`) silently degraded to `INTERNAL_ERROR` in the browser.
 */
const serverSource = readFileSync(
  path.resolve(process.cwd(), "../../functions/src/lib/errors.ts"),
  "utf8",
);

function parseServerCodes(): string[] {
  const start = serverSource.indexOf("export const ERROR_CODES");
  const end = serverSource.indexOf("] as const", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return [...serverSource.slice(start, end).matchAll(/"([A-Z_]+)"/g)]
    .map((match) => match[1])
    .filter((code): code is string => code !== undefined);
}

describe("error taxonomy matches the server", () => {
  const serverCodes = parseServerCodes();

  it("parses the server catalog", () => {
    expect(serverCodes.length).toBeGreaterThan(30);
  });

  it("classifies every server code", () => {
    const client = new Set<string>(SPEC_ERROR_CODES);
    const missing = serverCodes.filter((code) => !client.has(code));
    expect(missing, `web taxonomy is missing: ${missing.join(", ")}`).toEqual([]);
    for (const code of serverCodes) expect(isErrorCode(code)).toBe(true);
  });

  it("invents no code beyond the documented client-only set", () => {
    const server = new Set(serverCodes);
    const clientOnly = new Set<string>(CLIENT_ONLY_ERROR_CODES);
    const extra = SPEC_ERROR_CODES.filter((code) => !server.has(code));
    expect([...extra].sort()).toEqual([...clientOnly].sort());
  });

  it("carries the server's RATE_LIMITED semantics (429, retry_later, retryable)", () => {
    // Anchored on the line start so `INFERENCE_RATE_LIMITED` cannot match first.
    const match = /\n {2}RATE_LIMITED: \{/.exec(serverSource);
    expect(match, "server RATE_LIMITED definition").not.toBeNull();
    const blockStart = match?.index ?? -1;
    const blockEnd = serverSource.indexOf("},", blockStart);
    const block = serverSource.slice(blockStart, blockEnd);
    expect(block).toContain("httpStatus: 429");
    expect(block).toContain('recovery: "retry_later"');
    expect(block).toContain("retryable: true");

    const definition = ERROR_CATALOG.RATE_LIMITED;
    expect(definition.retryable).toBe(true);
    expect(definition.category).toBe("network");
  });
});
