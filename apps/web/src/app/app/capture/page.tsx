import type { Metadata } from "next";
import { CaptureSurface } from "@/components/capture/capture-surface";

export const metadata: Metadata = {
  title: "Quick capture",
  description:
    "Add a note or a file to a knowledge collection and follow its ingestion status from the document record.",
};

export default function CapturePage() {
  return <CaptureSurface />;
}
