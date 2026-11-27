import type { Metadata } from "next";
import { BillingOverview } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Billing",
  description: "Subscription state, entitlements and usage for this workspace.",
};

export default function BillingPage() {
  return <BillingOverview />;
}
