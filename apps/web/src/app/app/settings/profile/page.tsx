import type { Metadata } from "next";
import { ProfileSettingsSurface } from "@/components/settings/profile-surface";

export const metadata: Metadata = {
  title: "Profile settings",
  description: "Display name, locale, time zone and default model, with the sink each field uses.",
};

export default function ProfileSettingsPage() {
  return <ProfileSettingsSurface />;
}
