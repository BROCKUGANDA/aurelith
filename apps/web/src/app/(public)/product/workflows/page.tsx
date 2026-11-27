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
  title: "Workflows",
  description:
    "AURELITH workflows are validated graphs with per-node timeouts, retries, error policies and approval steps; invalid definitions are rejected before they are stored.",
};

export default function WorkflowsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Product · Workflows"
        title="Graphs that refuse to be wrong later"
        lead="A workflow is validated before it is stored, published by version, and executed by a runtime that bounds every node. When a graph cannot run as drawn, the product says so instead of discovering it halfway through a run."
      />

      <ContentSection
        id="validation"
        title="Validation comes first"
        description="validateWorkflow rejects a definition that cannot execute. publishWorkflow stores an immutable version."
      >
        <PointList
          points={[
            {
              term: "Structure checked",
              detail:
                "Nodes, edges and required configuration are validated as a graph; unreachable or malformed structures fail with a taxonomy error.",
            },
            {
              term: "Parallelism bounded",
              detail:
                "The default parallel branch limit is 4 and the hard ceiling is 8. A definition asking for more is rejected, never silently clamped.",
            },
            {
              term: "Versions, not edits",
              detail:
                "Publishing creates a version. A run records the version it executed.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="runtime"
        title="The runtime bounds every node"
        bordered
        description="Each node type declares its own timeout and retry policy; the runtime applies them and escalates through the node's onError policy."
      >
        <DataTable
          caption="Error policy outcomes"
          columns={["onError", "Result"]}
          rows={[
            ["fail_run", "The run stops with the node's error code."],
            ["continue", "The run proceeds, recording the node as failed."],
            ["route:<nodeId>", "Control transfers to the named node with the failure recorded."],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              Transient failures retry up to the node&apos;s declared maximum (two attempts). Approval
              and invalid-input failures never retry — retrying them would only repeat the same
              refusal.
            </p>
            <p>
              Approvals share the same expiry sweep as agent runs: every five minutes, expired
              approval steps close as timed out with an audit event and a notification.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="triggers"
        title="How runs start"
        description="Only paths that exist in the codebase are listed."
      >
        <PointList
          points={[
            {
              term: "Callable",
              detail:
                "startWorkflowRun requires org membership and the workflow's execution entitlement. Starts are rate-limited per user and per org.",
            },
            {
              term: "Schedule",
              detail:
                "runScheduledWorkflows starts due scheduled workflows on a scheduled function.",
            },
            {
              term: "Webhook",
              detail:
                "workflowWebhook accepts an inbound trigger for workflows configured with a webhook entry point.",
            },
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/docs/api", label: "Callable reference" },
          { href: "/product/agents", label: "Agents" },
          { href: "/architecture", label: "Architecture" },
        ]}
      />

      <ClosingCta
        title="Build one and validate it"
        body="The workflow builder validates as you go. A definition that cannot run is refused at save time."
        secondary={{ href: "/product/security", label: "Security next" }}
      />
    </main>
  );
}
