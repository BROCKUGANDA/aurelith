/**
 * Document parsing (type detection by extension + magic bytes).
 *
 * Every parser returns page-scoped text plus a `page` number where the format has
 * one (PDF). Unsupported or mismatched types throw `DOCUMENT_INVALID` so the
 * caller marks the document failed — never a silent success with empty text.
 */

import { PDFParse } from "pdf-parse";
import mammoth from "mammoth";
import ExcelJS from "exceljs";
import { AurelithError } from "../lib/errors";
import type { SourcePage } from "./chunk";

export type DetectedKind = "txt" | "md" | "csv" | "pdf" | "docx" | "xlsx";

/**
 * Capability key for advanced extraction (spreadsheet parsing, OCR). The parsers
 * themselves never read entitlements: ingestion decides and passes `advanced`,
 * so this module stays a pure function of the bytes.
 */
export const ADVANCED_DOCUMENTS_ENTITLEMENT = "documents.advanced";
export type AdvancedDocumentsEntitlement = typeof ADVANCED_DOCUMENTS_ENTITLEMENT;

/** Kinds whose extraction is only available with `documents.advanced`. */
export function isAdvancedKind(kind: DetectedKind): boolean {
  return kind === "xlsx" || kind === "csv";
}

export interface ParseOptions {
  /**
   * `false` when the org does not hold `documents.advanced`. CSV still decodes
   * as plain text (it is text) and carries the marker; XLSX is a zip container
   * with no honest text-only reading, so it yields no pages and the marker.
   * Defaults to `true`: unit callers that parse directly keep full extraction.
   */
  readonly advanced?: boolean;
  /** Real Cloud Vision adapter, invoked only for PDFs with no extractable text. */
  readonly ocrPdf?: (data: Buffer, pageCount: number) => Promise<readonly SourcePage[]>;
}

export interface ParsedDocument {
  readonly kind: DetectedKind;
  readonly pages: readonly SourcePage[];
  readonly pageCount: number;
  /** Present when advanced extraction was skipped for lack of the entitlement. */
  readonly entitlementDenied?: AdvancedDocumentsEntitlement;
}

function extensionOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match?.[1]?.toLowerCase() ?? "";
}

function isPdfMagic(data: Buffer): boolean {
  return data.subarray(0, 5).toString("latin1") === "%PDF-";
}

function isZipMagic(data: Buffer): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
}

/**
 * Extension decides the intended parser; magic bytes must agree for binary
 * formats. A `.pdf` that is not a PDF is rejected rather than mangled.
 */
export function detectKind(fileName: string, data: Buffer): DetectedKind {
  const extension = extensionOf(fileName);
  switch (extension) {
    case "pdf":
      if (!isPdfMagic(data)) {
        throw new AurelithError("DOCUMENT_INVALID", "File is not a valid PDF.", {
          reason: "pdf_magic_mismatch",
        });
      }
      return "pdf";
    case "docx":
      if (!isZipMagic(data)) {
        throw new AurelithError("DOCUMENT_INVALID", "File is not a valid DOCX container.", {
          reason: "docx_magic_mismatch",
        });
      }
      return "docx";
    case "xlsx":
      if (!isZipMagic(data)) {
        throw new AurelithError("DOCUMENT_INVALID", "File is not a valid XLSX container.", {
          reason: "xlsx_magic_mismatch",
        });
      }
      return "xlsx";
    case "txt":
    case "md":
    case "csv":
      return extension as DetectedKind;
    default:
      throw new AurelithError("DOCUMENT_INVALID", "Unsupported document type.", {
        reason: "unsupported_document_type",
        diagnostics: { extension: extension === "" ? "(none)" : extension },
      });
  }
}

function decodeText(data: Buffer): string {
  const text = data.toString("utf8");
  // Strip a UTF-8 BOM and normalise newlines so offsets are stable.
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

async function parsePdf(data: Buffer, options: ParseOptions): Promise<SourcePage[]> {
  // pdf-parse v2: class API returning per-page text.
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const result = (await parser.getText()) as {
      text?: unknown;
      pages?: unknown;
    };
    if (Array.isArray(result.pages)) {
      const pages: SourcePage[] = [];
      for (const entry of result.pages) {
        if (typeof entry !== "object" || entry === null) continue;
        const record = entry as { num?: unknown; text?: unknown };
        const text = typeof record.text === "string" ? record.text : "";
        const pageNumber = typeof record.num === "number" ? record.num : undefined;
        if (text.trim() === "") continue;
        pages.push(pageNumber === undefined ? { text } : { page: pageNumber, text });
      }
      if (pages.length > 0) return pages;
    }
    if (typeof result.text === "string" && result.text.trim() !== "") {
      // No page structure available: keep the text, drop a page number we would
      // otherwise have to invent.
      return [{ text: result.text }];
    }
    if (options.advanced !== false && options.ocrPdf !== undefined) {
      const info = await parser.getInfo() as { total?: unknown };
      const total = typeof info.total === "number" ? info.total : 0;
      if (Number.isInteger(total) && total > 0) {
        const ocrPages = await options.ocrPdf(data, total);
        if (ocrPages.length > 0) return [...ocrPages];
      }
    }
    throw new AurelithError("DOCUMENT_INVALID", "PDF contains no extractable text.", {
      reason: "pdf_no_text",
    });
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

async function parseDocx(data: Buffer): Promise<SourcePage[]> {
  const result = await mammoth.extractRawText({ buffer: data });
  if (result.value.trim() === "") {
    throw new AurelithError("DOCUMENT_INVALID", "DOCX contains no extractable text.", {
      reason: "docx_no_text",
    });
  }
  // DOCX has no stable page model: emit one page without a page number.
  return [{ text: result.value.replace(/\r\n?/g, "\n") }];
}

/**
 * XLSX via exceljs (maintained). `xlsx@0.18.5` was removed: two unfixed
 * advisories (prototype pollution GHSA-4r6h-8v6p-xvw6, ReDoS
 * GHSA-5pgg-2g8v-p4x9) strike exactly the attacker-supplied-spreadsheet path.
 *
 * Contract preserved: one page per sheet, `## Sheet: <name>` header, CSV-ish rows
 * with the header row kept. Formulas are never evaluated — the cached `result`
 * is used, and anything unrecognised becomes its textual form.
 */
export const MAX_ROWS_PER_SHEET = 20_000;
export const MAX_COLUMNS_PER_SHEET = 256;

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return "";

  // Structured cell values from exceljs. Read known shapes by narrowing; never
  // spread the object (a malicious key must not become a property write).
  if ("text" in value && typeof value.text === "string") return value.text; // hyperlink
  if ("richText" in value && Array.isArray(value.richText)) {
    return value.richText
      .map((part: unknown) =>
        typeof part === "object" && part !== null && "text" in part && typeof part.text === "string"
          ? part.text
          : "",
      )
      .join("");
  }
  if ("result" in value) return cellToString(value.result); // formula: cached result only
  if ("error" in value && typeof value.error === "string") return value.error;
  return "";
}

function csvRow(values: readonly unknown[]): string {
  return values
    .map((value) => {
      const text = cellToString(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(",");
}

async function parseXlsx(data: Buffer): Promise<SourcePage[]> {
  const workbook = new ExcelJS.Workbook();
  // exceljs types ask for its own Buffer alias; a Node Buffer is the same bytes.
  await workbook.xlsx.load(data as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const pages: SourcePage[] = [];
  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount > MAX_ROWS_PER_SHEET || sheet.columnCount > MAX_COLUMNS_PER_SHEET) {
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Worksheet exceeds the supported grid.", {
        reason: "xlsx_grid_too_large",
        diagnostics: { rows: sheet.rowCount, columns: sheet.columnCount },
      });
    }
    const lines: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const line = csvRow(values);
      if (line.trim() !== "") lines.push(line);
    });
    if (lines.length === 0) continue;
    pages.push({ text: `## Sheet: ${sheet.name}\n${lines.join("\n")}` });
  }

  if (pages.length === 0) {
    throw new AurelithError("DOCUMENT_INVALID", "Workbook contains no non-empty sheets.", {
      reason: "xlsx_no_text",
    });
  }
  return pages;
}

export async function parseDocument(
  fileName: string,
  data: Buffer,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  const kind = detectKind(fileName, data);
  const advanced = options.advanced ?? true;
  if (kind === "xlsx" && !advanced) {
    // A workbook is a zip container: decoding it as text would invent garbage.
    // Skip the advanced extraction and say so; the caller keeps the document.
    return {
      kind,
      pages: [],
      pageCount: 0,
      entitlementDenied: ADVANCED_DOCUMENTS_ENTITLEMENT,
    };
  }
  let pages: SourcePage[];
  switch (kind) {
    case "pdf":
      pages = await parsePdf(data, options);
      break;
    case "docx":
      pages = await parseDocx(data);
      break;
    case "xlsx":
      pages = await parseXlsx(data);
      break;
    default: {
      const text = decodeText(data);
      if (text.trim() === "") {
        throw new AurelithError("DOCUMENT_INVALID", "Document is empty.", {
          reason: "empty_document",
        });
      }
      pages = [{ text }];
    }
  }
  return {
    kind,
    pages,
    pageCount: pages.length,
    // CSV is text: it parses identically without the entitlement, but the org
    // still learns that the advanced classification was not applied.
    ...(kind === "csv" && !advanced
      ? { entitlementDenied: ADVANCED_DOCUMENTS_ENTITLEMENT }
      : {}),
  };
}
