import type { Metadata } from "next";
import { AgentsSurface } from "@/components/agents/agents-surface";

export const metadata: Metadata = {
  title: "Agents",
  description: "Agent definitions, tool permissions and run history for this workspace.",
};

export default function AgentsPage() {
  return <AgentsSurface />;
}
