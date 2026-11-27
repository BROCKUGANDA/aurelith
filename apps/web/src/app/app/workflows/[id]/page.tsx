import { Suspense } from "react";
import type { Metadata } from "next";
import { WorkflowDetail } from "@/components/workflows/surfaces";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Workflow",
  description: "Publish a version, start a run and follow the server's node states.",
};

export default function WorkflowDetailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-[60dvh]" />}>
      <WorkflowDetail />
    </Suspense>
  );
}
