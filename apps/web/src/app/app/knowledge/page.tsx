import type { Metadata } from "next";
import { KnowledgeSurface } from "@/components/knowledge/knowledge-surface";

export const metadata: Metadata = {
  title: "Knowledge",
  description:
    "Collections, documents, uploads and grounded retrieval for this workspace. Server-backed; ingestion runs on the backend.",
};

export default function KnowledgePage() {
  return <KnowledgeSurface />;
}
