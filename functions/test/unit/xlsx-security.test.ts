/**
 * XLSX parsing security regression tests.
 *
 * `xlsx@0.18.5` was removed for two unfixed advisories that strike exactly this
 * path: prototype pollution (GHSA-4r6h-8v6p-xvw6) and ReDoS
 * (GHSA-5pgg-2g8v-p4x9). Parsing now runs through exceljs, and these tests pin
 * the properties that made the swap necessary:
 *
 *   1. hostile cell values (`__proto__`, `constructor`, `polluted`) stay data;
 *   2. parsing them does not add or change keys on `Object.prototype`;
 *   3. a formula payload is read via its cached result, never evaluated;
 *   4. a very long single-cell string completes inside a documented budget.
 */

import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { detectKind, parseDocument } from "../../src/knowledge/parse";

/** Documented wall-clock budget for parsing a pathological 200 kB cell. */
const REDOS_BUDGET_MS = 5_000;
const HOSTILE_CELL_BUDGET_MS = 5_000;

async function workbookBuffer(build: (workbook: ExcelJS.Workbook) => void): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

function snapshotPrototype(): { keys: string[]; serialized: string } {
  const keys = Object.keys(Object.prototype).sort();
  return { keys, serialized: JSON.stringify(keys) };
}

describe("xlsx contract", () => {
  it("detects by extension and zip magic", async () => {
    const buffer = await workbookBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Sheet1");
      sheet.addRow(["name", "amount"]);
      sheet.addRow(["invoice", 42]);
    });
    expect(detectKind("report.xlsx", buffer)).toBe("xlsx");
    expect(() => detectKind("report.xlsx", Buffer.from("%PDF-1.7"))).toThrow(
      expect.objectContaining({ code: "DOCUMENT_INVALID" }),
    );
  });

  it("emits one page per sheet with the header row kept", async () => {
    const buffer = await workbookBuffer((workbook) => {
      const first = workbook.addWorksheet("Invoices");
      first.addRow(["id", "amount"]);
      first.addRow([1, 42]);
      const second = workbook.addWorksheet("Totals");
      second.addRow(["total"]);
      second.addRow([42]);
    });

    const parsed = await parseDocument("report.xlsx", buffer);
    expect(parsed.kind).toBe("xlsx");
    expect(parsed.pages).toHaveLength(2);
    expect(parsed.pages[0]?.text).toContain("## Sheet: Invoices");
    expect(parsed.pages[0]?.text).toContain("id,amount");
    expect(parsed.pages[0]?.text).toContain("1,42");
    expect(parsed.pages[1]?.text).toContain("## Sheet: Totals");
  });

  it("does not evaluate formulas; it reads the cached result", async () => {
    const buffer = await workbookBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Calc");
      sheet.addRow(["label", "value"]);
      sheet.addRow(["sum", { formula: "SUM(A1:A1048576)", result: 42 }]);
    });
    const parsed = await parseDocument("calc.xlsx", buffer);
    expect(parsed.pages[0]?.text).toContain("sum,42");
    expect(parsed.pages[0]?.text).not.toContain("SUM(");
  });
});

describe("hostile cell values cannot pollute prototypes", () => {
  it("keeps __proto__/constructor/polluted as plain text", async () => {
    const before = snapshotPrototype();

    const buffer = await workbookBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Attack");
      sheet.addRow(["__proto__", "constructor", "polluted", "toString"]);
      sheet.addRow(["a", "b", "c", "d"]);
      // Object-literal-looking text must stay text.
      sheet.addRow(['{"__proto__":{"polluted":true}}', "[[prototype]]", "constructor.prototype"]);
    });

    const startedAt = Date.now();
    const parsed = await parseDocument("attack.xlsx", buffer);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(HOSTILE_CELL_BUDGET_MS);
    const text = parsed.pages.map((page) => page.text).join("\n");
    expect(text).toContain("__proto__");
    expect(text).toContain("polluted");
    // The cell is preserved as data; CSV escaping doubles its quotes.
    expect(text).toContain('{""__proto__"":{""polluted"":true}}');

    // The invariants that matter: nothing was written to the prototype chain.
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(({} as Record<string, unknown>)["__proto__"]).toBe(Object.prototype);
    const after = snapshotPrototype();
    expect(after.keys).toEqual(before.keys);
    expect(after.serialized).toBe(before.serialized);
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("survives a formula-bomb style sheet", async () => {
    const before = snapshotPrototype();
    const buffer = await workbookBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Bomb");
      sheet.addRow(["value"]);
      for (let row = 0; row < 500; row += 1) {
        sheet.addRow([{ formula: "SUM(A1:A1048576)", result: row }]);
      }
    });

    const startedAt = Date.now();
    const parsed = await parseDocument("bomb.xlsx", buffer);
    expect(Date.now() - startedAt).toBeLessThan(HOSTILE_CELL_BUDGET_MS);
    expect(parsed.pages[0]?.text).not.toContain("SUM");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(snapshotPrototype().keys).toEqual(before.keys);
  });
});

describe("ReDoS budget", () => {
  it("parses a very long single-cell string within the documented budget", async () => {
    // A pathological cell: no delimiters, repeated near-miss quote characters.
    const hostile = `"${"a\"".repeat(50_000)}`;
    const buffer = await workbookBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Long");
      sheet.addRow(["payload"]);
      sheet.addRow([hostile]);
    });

    const startedAt = Date.now();
    const parsed = await parseDocument("long.xlsx", buffer);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(REDOS_BUDGET_MS);
    expect(parsed.pages[0]?.text).toContain("payload");
    // The cell is CSV-escaped, not silently dropped.
    expect(parsed.pages[0]?.text.length).toBeGreaterThan(1_000);
  });
});
