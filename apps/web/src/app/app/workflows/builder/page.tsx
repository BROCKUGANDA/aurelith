import { Suspense } from "react";
import type { Metadata } from "next";
import { WorkflowBuilder } from "@/components/workflows/workflow-builder";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Workflow builder",
  description: "Author a graph, validate it on the server and publish an immutable version.",
};

export default function WorkflowBuilderPage() {
  return (
    <Suspense fallback={<Skeleton className="h-[60dvh]" />}>
      <WorkflowBuilder />
    </Suspense>
  );
}
