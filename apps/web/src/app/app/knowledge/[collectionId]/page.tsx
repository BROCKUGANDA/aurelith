"use client";

import { useParams } from "next/navigation";
import { KnowledgeSurface } from "@/components/knowledge/knowledge-surface";
import { CollectionSharesPanel } from "@/components/knowledge/shares-panel";

export default function CollectionPage() {
  const params = useParams<{ collectionId: string }>();
  const collectionId = typeof params.collectionId === "string" ? params.collectionId : null;

  return (
    <div className="flex flex-col gap-6">
      <KnowledgeSurface initialCollectionId={collectionId} />
      {collectionId === null ? null : <CollectionSharesPanel collectionId={collectionId} />}
    </div>
  );
}
