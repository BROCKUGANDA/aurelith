import { describe, expect, it } from "vitest";
import {
  EMPTY_DOCUMENT_FILTERS,
  filterDocuments,
  kindOf,
  matchesDocumentFilters,
  parseDocumentFilters,
  serialiseDocumentFilters,
} from "@/lib/knowledge/document-index";
import type { CloudDocumentRecord } from "@/lib/data/repositories/knowledge";

function doc(overrides: Partial<CloudDocumentRecord> & Pick<CloudDocumentRecord, "id">): CloudDocumentRecord {
  return {
    orgId: "o_1",
    collectionId: "c_1",
    fileName: "note.md",
    mimeType: "text/markdown",
    sizeBytes: 10,
    status: "indexed",
    checksum: null,
    chunkCount: 1,
    pageCount: null,
    failureCode: null,
    indexedAt: null,
    uploadedBy: "u_1",
    createdAt: null,
    updatedAt: null,
    ...overrides,
  } as CloudDocumentRecord;
}

describe("document kind derivation", () => {
  it("maps stored MIME types to the eight advertised kinds", () => {
    expect(kindOf("application/pdf")).toBe("pdf");
    expect(kindOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("docx");
    expect(kindOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("xlsx");
    expect(kindOf("text/plain")).toBe("txt");
    expect(kindOf("text/markdown")).toBe("md");
    expect(kindOf("text/csv")).toBe("csv");
    expect(kindOf("image/png")).toBe("image");
    expect(kindOf("video/webm")).toBe("video");
  });

  it("falls back to other for anything unrecognised", () => {
    expect(kindOf("application/octet-stream")).toBe("other");
    expect(kindOf("audio/webm")).toBe("other");
  });
});

describe("document filter predicate", () => {
  const rows = [
    doc({ id: "d_1", collectionId: "c_1", mimeType: "application/pdf", status: "indexed" }),
    doc({ id: "d_2", collectionId: "c_2", mimeType: "image/png", status: "metadata_only" }),
    doc({ id: "d_3", collectionId: "c_1", mimeType: "text/csv", status: "failed" }),
    doc({ id: "d_4", collectionId: "c_2", mimeType: "text/plain", status: "entitlement_limited" }),
  ];

  it("matches every row with no filters", () => {
    expect(filterDocuments(rows, EMPTY_DOCUMENT_FILTERS)).toHaveLength(4);
  });

  it("filters by kind, status and collection together", () => {
    expect(filterDocuments(rows, { ...EMPTY_DOCUMENT_FILTERS, kind: "image" }).map((row) => row.id)).toEqual(["d_2"]);
    expect(filterDocuments(rows, { ...EMPTY_DOCUMENT_FILTERS, status: "failed" }).map((row) => row.id)).toEqual(["d_3"]);
    expect(
      filterDocuments(rows, { kind: null, status: null, collectionId: "c_2" }).map((row) => row.id),
    ).toEqual(["d_2", "d_4"]);
  });

  it("matches a single row against a status filter", () => {
    expect(matchesDocumentFilters(rows[1]!, { ...EMPTY_DOCUMENT_FILTERS, status: "metadata_only" })).toBe(true);
    expect(matchesDocumentFilters(rows[1]!, { ...EMPTY_DOCUMENT_FILTERS, status: "indexed" })).toBe(false);
  });
});

describe("document filter serialisation", () => {
  it("drops unknown values instead of coercing them", () => {
    const parsed = parseDocumentFilters(new URLSearchParams("kind=exe&status=maybe&collection="));
    expect(parsed).toEqual(EMPTY_DOCUMENT_FILTERS);
  });

  it("round-trips valid filters", () => {
    const filters = { kind: "pdf" as const, status: "indexed" as const, collectionId: "c_1" };
    expect(serialiseDocumentFilters(filters)).toBe("?kind=pdf&status=indexed&collection=c_1");
    expect(parseDocumentFilters(new URLSearchParams(serialiseDocumentFilters(filters)))).toEqual(filters);
  });
});
