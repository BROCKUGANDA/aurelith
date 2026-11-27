import type { Metadata } from "next";
import { BillingOverview } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Subscription",
  description: "Current subscription state and lifecycle details.",
};

export default function SubscriptionPage() {
  return <BillingOverview />;
}
