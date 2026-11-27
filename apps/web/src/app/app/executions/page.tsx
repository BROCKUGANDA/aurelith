import { Suspense } from "react";
import type { Metadata } from "next";
import { ExecutionsSurface } from "@/components/executions/executions-surface";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Executions",
  description:
    "Org-scoped inference executions with routing provenance, reservation accounting and token usage.",
};

export default function ExecutionsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-3">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      }
    >
      <ExecutionsSurface />
    </Suspense>
  );
}
