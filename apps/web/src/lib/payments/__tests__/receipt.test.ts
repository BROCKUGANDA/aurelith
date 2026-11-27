import { describe, expect, it } from "vitest";
import { downloadStructuredReceipt } from "../receipt";

describe("structured receipt", () => {
  it("uses a JSON download and never labels it a PDF", () => {
    let href = ""; let name = "";
    const create = URL.createObjectURL;
    URL.createObjectURL = () => "blob:receipt";
    URL.revokeObjectURL = () => undefined;
    const anchor = { click() {}, set href(value: string) { href = value; }, set download(value: string) { name = value; } };
    const original = document.createElement.bind(document);
    document.createElement = (() => anchor) as unknown as typeof document.createElement;
    try {
      downloadStructuredReceipt({ format: "application/json", filename: "receipt-1.json", document: { type: "aurelith.receipt" } });
      expect(href).toBe("blob:receipt"); expect(name).toBe("receipt-1.json");
    } finally { document.createElement = original; URL.createObjectURL = create; }
  });
});
