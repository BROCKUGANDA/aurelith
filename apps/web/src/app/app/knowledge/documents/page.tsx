import { Suspense } from "react";
import type { Metadata } from "next";
import { KnowledgeDocumentsSurface } from "@/components/knowledge/documents-surface";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Documents",
  description: "Every document in the organisation, filterable by kind, status and collection.",
};

export default function KnowledgeDocumentsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-3">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-24" />
        </div>
      }
    >
      <KnowledgeDocumentsSurface />
    </Suspense>
  );
}
