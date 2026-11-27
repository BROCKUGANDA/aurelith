import { describe, expect, it } from "vitest";
import { readDocumentHistory } from "@/lib/knowledge/document-history";

describe("document history", () => {
  it("keeps every immutable version and identifies the current version", async () => {
    const history = await readDocumentHistory({ currentVersion: 2, versionHistory: [1, 2] }, async (version) => ({
      version, chunkCount: version === 1 ? 3 : 1, indexedAt: version === 1 ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z",
    }));
    expect(history.currentVersion).toBe(2);
    expect(history.versions.map((entry) => entry.version)).toEqual([2, 1]);
    expect(history.versions[0]?.current).toBe(true);
  });
});
