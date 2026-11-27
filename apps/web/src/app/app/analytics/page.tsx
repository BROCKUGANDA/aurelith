import type { Metadata } from "next";
import { AnalyticsSurface } from "@/components/analytics/analytics-surface";

export const metadata: Metadata = {
  title: "Analytics",
  description: "Organization activity, reliability and quota analytics.",
};

export default function AnalyticsPage() {
  return <AnalyticsSurface />;
}
