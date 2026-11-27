import type { Metadata } from "next";
import { ExecutionDetail } from "@/components/executions/execution-detail";

export const metadata: Metadata = {
  title: "Execution",
  description:
    "One inference execution: provenance, timing, token usage, reservation accounting and outcome.",
};

export default function ExecutionDetailPage() {
  return <ExecutionDetail />;
}
