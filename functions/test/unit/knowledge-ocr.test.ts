import { beforeEach, describe, expect, it, vi } from "vitest";

const getText = vi.fn();
const getInfo = vi.fn();
const destroy = vi.fn();
vi.mock("pdf-parse", () => ({ PDFParse: class {
  getText = getText;
  getInfo = getInfo;
  destroy = destroy;
} }));

import { parseDocument } from "../../src/knowledge/parse";

describe("scanned PDF OCR fallback", () => {
  beforeEach(() => {
    getText.mockReset().mockResolvedValue({ text: "", pages: [] });
    getInfo.mockReset().mockResolvedValue({ total: 2 });
    destroy.mockReset().mockResolvedValue(undefined);
  });

  it("uses the existing Vision adapter with page numbers when native text is empty", async () => {
    const ocrPdf = vi.fn(async (_data: Buffer, pageCount: number) => [
      { page: 1, text: "Scanned invoice" }, { page: pageCount, text: "Total 42" },
    ]);
    const parsed = await parseDocument("scan.pdf", Buffer.from("%PDF-1.7 scanned fixture"), { ocrPdf });
    expect(ocrPdf).toHaveBeenCalledWith(expect.any(Buffer), 2);
    expect(parsed.pages).toEqual([{ page: 1, text: "Scanned invoice" }, { page: 2, text: "Total 42" }]);
    expect(destroy).toHaveBeenCalled();
  });

  it("never invokes OCR without the advanced entitlement", async () => {
    const ocrPdf = vi.fn();
    await expect(parseDocument("scan.pdf", Buffer.from("%PDF-1.7"), { advanced: false, ocrPdf })).rejects.toMatchObject({ code: "DOCUMENT_INVALID" });
    expect(ocrPdf).not.toHaveBeenCalled();
  });
});
