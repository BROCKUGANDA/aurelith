import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  adminGate,
  kindRoute,
  metricText,
  nextSearchIndex,
  searchErrorCopy,
} from "@/lib/data/admin-repo";

describe("platform admin gate", () => {
  it("reports signed-out before checking claims", () => {
    expect(adminGate(null, false)).toBe("signed-out");
    expect(adminGate({ platformAdmin: true }, false)).toBe("signed-out");
  });

  it("denies a signed-in user without the claim", () => {
    expect(adminGate(null, true)).toBe("denied");
    expect(adminGate({}, true)).toBe("denied");
    expect(adminGate({ platformAdmin: false }, true)).toBe("denied");
  });

  it("allows only the explicit platformAdmin claim", () => {
    expect(adminGate({ platformAdmin: true }, true)).toBe("allowed");
  });
});

describe("metrics null handling", () => {
  it("renders null and undefined as no data, never as zero", () => {
    expect(metricText(null)).toBe("no data");
    expect(metricText(undefined)).toBe("no data");
  });

  it("keeps a real zero distinguishable from unknown", () => {
    expect(metricText(0)).toBe("0");
    expect(metricText(0)).not.toBe(metricText(null));
  });

  it("applies an optional formatter only to real values", () => {
    expect(metricText(1250, (value) => `${value} ms`)).toBe("1250 ms");
    expect(metricText(null, (value) => `${value} ms`)).toBe("no data");
  });
});

describe("search keyboard movement", () => {
  it("returns -1 for an empty result list", () => {
    expect(nextSearchIndex(-1, 0, 1)).toBe(-1);
  });

  it("moves down and wraps past the last row", () => {
    expect(nextSearchIndex(-1, 3, 1)).toBe(0);
    expect(nextSearchIndex(0, 3, 1)).toBe(1);
    expect(nextSearchIndex(2, 3, 1)).toBe(0);
  });

  it("moves up and wraps before the first row", () => {
    expect(nextSearchIndex(0, 3, -1)).toBe(2);
    expect(nextSearchIndex(1, 3, -1)).toBe(0);
  });

  it("lifts an out-of-range index back into the list", () => {
    expect(nextSearchIndex(99, 3, 1)).toBe(1);
  });
});

describe("search result routing and errors", () => {
  it("routes collections to the knowledge route used by this app", () => {
    expect(
      kindRoute({
        kind: "collections",
        id: "a b",
        title: "t",
        snippet: "s",
        score: 1,
        updatedAtMs: 0,
        path: "/app/collections/a",
      }),
    ).toBe("/app/knowledge/a%20b");
  });

  it("trusts the server path for other kinds", () => {
    expect(
      kindRoute({
        kind: "documents",
        id: "doc-1",
        title: "t",
        snippet: "s",
        score: 1,
        updatedAtMs: 0,
        path: "/app/documents/doc-1",
      }),
    ).toBe("/app/documents/doc-1");
  });

  it("maps an oversized candidate set to an actionable filter suggestion", () => {
    const error = new AurelithError("DOCUMENT_TOO_LARGE", { context: { reason: "too_many_candidates" } });
    expect(searchErrorCopy(error)).toContain("Add a filter");
  });

  it("explains a permission failure without pretending the index is empty", () => {
    const error = new AurelithError("AUTH_DENIED");
    expect(searchErrorCopy(error)).toContain("no longer have access");
  });
});
