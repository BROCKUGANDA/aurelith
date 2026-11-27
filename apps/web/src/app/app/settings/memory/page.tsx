import type { Metadata } from "next";
import { MemorySettingsSurface } from "@/components/settings/memory-surface";

export const metadata: Metadata = {
  title: "Memory settings",
  description: "Local conversation cache, the write outbox, and what exists server-side.",
};

export default function MemorySettingsPage() {
  return <MemorySettingsSurface />;
}
