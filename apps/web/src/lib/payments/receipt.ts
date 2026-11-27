export interface StructuredReceipt {
  readonly format: "application/json";
  readonly filename: string;
  readonly document: unknown;
}

/** Download an honest structured receipt. No PDF claim is made. */
export function downloadStructuredReceipt(receipt: StructuredReceipt): void {
  const blob = new Blob([JSON.stringify(receipt.document, null, 2)], { type: receipt.format });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = receipt.filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
