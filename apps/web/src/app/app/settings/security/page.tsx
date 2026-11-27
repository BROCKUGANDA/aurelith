import type { Metadata } from "next";
import { SecuritySettingsSurface } from "@/components/settings/security-surface";

export const metadata: Metadata = {
  title: "Security settings",
  description: "Session facts, device tokens and the account actions this server supports.",
};

export default function SecuritySettingsPage() {
  return <SecuritySettingsSurface />;
}
