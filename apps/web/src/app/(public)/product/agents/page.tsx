import type { Metadata } from "next";
import {
  ClosingCta,
  ContentSection,
  DataTable,
  PageIntro,
  PointList,
  Prose,
  RelatedLinks,
} from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Agents",
  description:
    "AURELITH agents are versioned definitions executed against a closed tool registry, with per-step authorization, budgets, approval gates and typed failure codes.",
};

export default function AgentsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Product · Agents"
        title="Agents that can only do what is registered"
        lead="An agent is a definition with an executable version. A run is a plan of tool steps that is validated, budgeted and re-authorized step by step. A tool exists to the model only because it is in the registry."
      />

      <ContentSection
        id="run"
        title="How a run proceeds"
        description="startAgentRun performs the first pass synchronously. The response may already be completed, paused at an approval gate, or failed."
      >
        <PointList
          points={[
            {
              term: "Pre-flight validation",
              detail:
                "The plan is checked before any tool runs; a doomed plan is rejected with DOCUMENT_INVALID rather than partially executed.",
            },
            {
              term: "Per-step authorization",
              detail:
                "Every step is re-authorized against the caller's memberships and roles before its tool executes.",
            },
            {
              term: "Budgets enforced mid-run",
              detail:
                "Step count, wall clock and tool-call caps are checked before each step. Exceeding them fails the run with AGENT_TIMEOUT or AGENT_EXECUTION_FAILED.",
            },
            {
              term: "Approvals",
              detail:
                "A tool that requires approval pauses the run at AWAITING_APPROVAL and returns an approval id. Expired approvals are swept every five minutes and closed with an audit event and a notification.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="tools"
        title="The registered tools, as they exist"
        description="A tool is invocable only because it is registered. Bootstrap fails on duplicate ids, a definition without an executor, or an executor without a definition."
        bordered
      >
        <DataTable
          caption="Registered tools"
          columns={["Tool", "Entitlement", "Approval", "Timeout"]}
          rows={[
            ["usage.summary", "None — org membership", "Not required", "5 s"],
            ["org.members.list", "organization.members", "Required — exposes staff identities", "10 s"],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              Tool outputs are validated against their declared schema. An output that fails the
              schema fails the step and the run with <code className="font-mono text-caption">AGENT_EXECUTION_FAILED</code> —
              it is never coerced into shape or repaired to look successful.
            </p>
            <p>
              Platform ceilings are 30 seconds per tool and two attempts; no tool may declare more.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="limits"
        title="Limits you can predict"
        description="Defaults and ceilings are published, not discovered at runtime."
      >
        <DataTable
          caption="Run limits"
          columns={["Limit", "Default", "Ceiling"]}
          rows={[
            ["Steps per plan", "20", "200"],
            ["Wall clock", "60,000 ms", "600,000 ms"],
            ["Tool calls", "20", "200"],
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/docs/agents", label: "Agent guide" },
          { href: "/product/workflows", label: "Workflows" },
          { href: "/docs/api", label: "Callable reference" },
        ]}
      />

      <ClosingCta
        title="Inspect the contracts"
        body="The agent guide lists every tool, budget and error code the runtime can return."
        secondary={{ href: "/product/knowledge", label: "Knowledge next" }}
      />
    </main>
  );
}
