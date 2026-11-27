import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock } from "@/components/ui/code-block";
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
  title: "Agent guide",
  description:
    "How AURELITH agent runs work: versioned definitions, a closed tool registry, budgets, approval gates and the failure codes the runtime returns.",
};

const RUN_EXAMPLE = `await callFunction("startAgentRun", {
  orgId: "o_01J8Z3K4",
  agentId: "a_01J8Z3K9",
  input: { objective: "Summarise this month's usage", params: {} },
  plan: [{ toolId: "usage.summary", input: { orgId: "o_01J8Z3K4" } }],
  limits: { maxSteps: 8, maxWallClockMs: 120_000, maxToolCalls: 8 },
});
// → { runId, status: "completed" | "paused" | "failed", phase, pendingApproval? }`;

export default function AgentsDocsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Documentation"
        title="Agent guide"
        lead="An agent run is a plan of registered tool calls executed under explicit budgets. The first pass is synchronous; the response tells you whether the run completed, paused for approval, or failed."
      >
        <p className="text-caption text-ink-muted">
          <Link href="/docs" className="text-accent-ink underline underline-offset-4">
            Documentation index
          </Link>
        </p>
      </PageIntro>

      <ContentSection
        id="definitions"
        title="Definitions and versions"
        description="An agent cannot exist without an executable version, and its declared capabilities are checked rather than inferred from a prompt."
      >
        <Prose>
          <p>
            The agent record belongs to an organisation. A run requires that the agent exists, belongs
            to the org passed in, is active, and that the caller holds the{" "}
            <code className="font-mono text-caption">agents.execute</code> entitlement plus membership.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="run"
        title="Starting a run"
        bordered
        description="Budgets are declared by the caller but capped by the platform."
      >
        <CodeBlock language="ts" filename="start-run.ts" code={RUN_EXAMPLE} />
        <div className="mt-4">
          <DataTable
            caption="Run limits"
            columns={["Limit", "Default", "Ceiling"]}
            rows={[
              ["Plan steps", "20", "200"],
              ["maxWallClockMs", "60,000", "600,000"],
              ["maxToolCalls", "20", "200"],
            ]}
          />
        </div>
      </ContentSection>

      <ContentSection
        id="tools"
        title="The tool registry"
        description="Boot fails on a duplicate tool id, a definition without an executor, or an executor without a definition."
      >
        <DataTable
          caption="Registered tools"
          columns={["Tool", "Entitlement", "Approval", "Timeout", "Input"]}
          rows={[
            ["usage.summary", "None (org membership)", "Not required", "5 s", "{ orgId, period? }"],
            ["org.members.list", "organization.members", "Required", "10 s", "{ orgId, status?, pageSize?, cursor? }"],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              Platform ceilings are 30 seconds and two attempts per tool. A tool output that fails its
              declared schema fails the step and the run with{" "}
              <code className="font-mono text-caption">AGENT_EXECUTION_FAILED</code> — it is never repaired.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="approvals"
        title="Approvals"
        bordered
        description="A tool that requires approval pauses the run instead of executing."
      >
        <PointList
          points={[
            {
              term: "Request",
              detail:
                "The run returns status paused, phase AWAITING_APPROVAL and a pendingApproval { approvalId, stepIndex }.",
            },
            {
              term: "Decision",
              detail:
                "approveAgentRunStep records the decision with the deciding uid, then continues or fails the run. The decision is audited.",
            },
            {
              term: "Expiry",
              detail:
                "expireWorkflowApprovals sweeps every five minutes and closes expired approvals as timed_out with a TIMED_OUT or AGENT_TIMEOUT code, an audit event and a notification to the requester.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection id="errors" title="Failure codes">
        <DataTable
          caption="Agent error codes"
          columns={["Code", "Cause"]}
          rows={[
            ["AGENT_PERMISSION_DENIED", "Org mismatch, inactive agent, or a tool the caller may not use."],
            ["ENTITLEMENT_DENIED", "The organisation lacks agents.execute."],
            ["DOCUMENT_INVALID", "Plan exceeds limits, approvals cap exceeded, or the agent does not exist."],
            ["AGENT_EXECUTION_FAILED", "A step failed, or a tool output failed its schema."],
            ["AGENT_TIMEOUT", "Wall-clock budget exhausted."],
            ["APP_CHECK_FAILED", "Attestation missing or invalid while enforcement is on."],
          ]}
        />
      </ContentSection>

      <ContentSection id="cancellation" title="Cancellation" bordered>
        <Prose>
          <p>
            cancelAgentRun stops a run that has not reached a terminal state. Steps already executed
            remain in the run record; the cancellation itself is recorded with its actor.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/product/agents", label: "Agents overview" },
          { href: "/docs/api", label: "API reference" },
          { href: "/docs/integrations", label: "Integration guide" },
        ]}
      />

      <ClosingCta
        title="Inspect a run in the workspace"
        body="The agents surface shows run state, step history and pending approvals with the same codes listed here."
        secondary={{ href: "/product/workflows", label: "Workflow runtime" }}
      />
    </main>
  );
}
