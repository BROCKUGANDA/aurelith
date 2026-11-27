import type { Metadata } from "next";
import { NotificationsInbox } from "@/components/notifications/surfaces";

export const metadata: Metadata = {
  title: "Notifications",
  description: "In-app billing, agent and security notifications.",
};

export default function NotificationsPage() {
  return <NotificationsInbox />;
}
