import type { Metadata } from "next";
import { InvoicesSurface } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Invoices",
  description: "Provider-issued invoices for this workspace.",
};

export default function InvoicesPage() {
  return <InvoicesSurface />;
}
