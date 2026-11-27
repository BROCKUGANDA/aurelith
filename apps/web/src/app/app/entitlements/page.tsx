import type { Metadata } from "next";
import { EntitlementsSurface } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Entitlements",
  description: "The sixteen canonical capability keys and their server-decided status.",
};

export default function EntitlementsPage() {
  return <EntitlementsSurface />;
}
