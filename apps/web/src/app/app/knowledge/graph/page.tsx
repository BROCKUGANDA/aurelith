import type { Metadata } from "next";
import { KnowledgeGraphSurface } from "@/components/knowledge/graph-surface";

export const metadata: Metadata = {
  title: "Knowledge graph",
  description:
    "Documents, collections and chunk counts drawn from stored links only; no similarity edges.",
};

export default function KnowledgeGraphPage() {
  return <KnowledgeGraphSurface />;
}
