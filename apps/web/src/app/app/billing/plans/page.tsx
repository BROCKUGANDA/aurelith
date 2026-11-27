import type { Metadata } from "next";
import { PlansSurface } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Plans",
  description: "Server plan catalog with proration preview and scheduled downgrades.",
};

export default function PlansPage() {
  return <PlansSurface />;
}
