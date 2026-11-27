import type { Metadata } from "next";
import { WorkflowList } from "@/components/workflows/surfaces";

export const metadata: Metadata = {
  title: "Workflows",
  description: "Graph definitions, immutable published versions and server-written runs.",
};

export default function WorkflowsPage() {
  return <WorkflowList />;
}
