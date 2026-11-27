import type { Metadata } from "next";
import { DocumentView } from "@/components/knowledge/document-view";

export const metadata: Metadata = {
  title: "Document",
  description: "Document metadata, extracted chunks and a short-lived raw preview.",
};

export default function DocumentPage() {
  return <DocumentView />;
}
