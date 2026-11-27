import type { Metadata } from "next";
import { NotificationPreferences } from "@/components/notifications/surfaces";

export const metadata: Metadata = {
  title: "Notification preferences",
  description: "Per-category delivery preferences and global email/push defaults.",
};

export default function NotificationSettingsPage() {
  return <NotificationPreferences />;
}
