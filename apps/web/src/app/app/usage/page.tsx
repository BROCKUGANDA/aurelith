import type { Metadata } from "next";
import { UsageSurface } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Usage",
  description: "Committed and reserved usage by metric, per billing period.",
};

export default function UsagePage() {
  return <UsageSurface />;
}
