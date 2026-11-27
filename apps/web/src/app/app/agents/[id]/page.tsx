import type { Metadata } from "next";
import { AgentDetail } from "@/components/agents/agent-detail";

export const metadata: Metadata = {
  title: "Agent run",
  description: "Agent definition, approval gates, step timeline and run budgets.",
};

export default function AgentDetailPage() {
  return <AgentDetail />;
}
