import type { Metadata } from "next";
import { ActivitySurface } from "@/components/activity/activity-surface";

export const metadata: Metadata = {
  title: "Activity",
  description:
    "Your notifications plus, for organization admins, recent audit activity from the server.",
};

export default function ActivityPage() {
  return <ActivitySurface />;
}
