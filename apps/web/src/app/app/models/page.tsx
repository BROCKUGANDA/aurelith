import type { Metadata } from "next";
import { ModelsSurface } from "@/components/models/models-surface";

export const metadata: Metadata = {
  title: "Models",
  description:
    "The model registry this deployment declares, and your default model preference.",
};

export default function ModelsPage() {
  return <ModelsSurface />;
}
