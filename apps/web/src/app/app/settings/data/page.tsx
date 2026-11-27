import type { Metadata } from "next";
import { DataSettingsSurface } from "@/components/settings/data-surface";

export const metadata: Metadata = {
  title: "Account data",
  description: "Export, deletion and the inventory of data the platform stores.",
};

export default function DataSettingsPage() {
  return <DataSettingsSurface />;
}
