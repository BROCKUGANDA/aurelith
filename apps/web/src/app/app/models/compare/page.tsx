import type { Metadata } from "next";
import { ModelCompareSurface } from "@/components/models/model-compare-surface";

export const metadata: Metadata = {
  title: "Compare models",
  description:
    "Side-by-side comparison of declared model attributes. No benchmarks, no measured latency.",
};

export default function ModelComparePage() {
  return <ModelCompareSurface />;
}
