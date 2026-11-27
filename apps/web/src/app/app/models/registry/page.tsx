import type { Metadata } from "next";
import { ModelRegistrySurface } from "@/components/models/model-registry-surface";

export const metadata: Metadata = {
  title: "Model registry",
  description:
    "Every declared model profile grouped by provider, with availability and unavailable reasons verbatim.",
};

export default function ModelRegistryPage() {
  return <ModelRegistrySurface />;
}
