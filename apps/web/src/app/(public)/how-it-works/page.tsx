import type { Metadata } from "next";
import {
  ClosingCta,
  ContentSection,
  DataTable,
  PageIntro,
  Prose,
  RelatedLinks,
} from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "How it works",
  description:
    "The path an AURELITH request takes: capability probe, routing decision, quota reservation, provider call, execution record and audit event.",
};

export default function HowItWorksPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="How it works"
        title="From a keystroke to an audit entry"
        lead="This is the actual sequence, described from the code that runs it. Each step can refuse; none of them fakes the next."
      />

      <ContentSection
        id="sequence"
        title="The sequence"
        description="Ordered as the request travels. A refusal at any step ends the request with a taxonomy code."
      >
        <DataTable
          caption="Request sequence"
          columns={["Step", "What happens", "What can refuse"]}
          rows={[
            [
              "1 · Capability probe",
              "The browser reports WebGPU, the Prompt API availability, memory, cores and platform. The result is cached per tab.",
              "Nothing — probing is read-only. The router simply sees unavailability.",
            ],
            [
              "2 · Routing",
              "The router combines policy, capability, entitlement, context budget and failure history, and returns a target plus a typed reason.",
              "no_route when no backend satisfies the policy.",
            ],
            [
              "3 · Reservation",
              "beginInferenceExecution takes a token hold in a Firestore transaction, keyed by the client's execution id.",
              "ENTITLEMENT_DENIED, INFERENCE_QUOTA_EXCEEDED, APP_CHECK_FAILED.",
            ],
            [
              "4 · Provider call",
              "The adapter calls the on-device model or Firebase AI Logic. Prompts follow the requested mode.",
              "MODEL_UNAVAILABLE, INFERENCE_TIMEOUT, provider errors mapped to taxonomy codes.",
            ],
            [
              "5 · Completion",
              "completeInferenceExecution writes the execution record and usage counters in one transaction.",
              "SYNC_CONFLICT if the execution was already finished.",
            ],
            [
              "6 · Audit",
              "The outcome is appended to the audit chain with actor, correlation id and outcome.",
              "Nothing on the request path — audit failures are reported, not swallowed.",
            ],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="no-firebase"
        title="What happens without a backend"
        bordered
        description="The workspace is usable before it is configured, and says exactly that."
      >
        <Prose>
          <p>
            With no Firebase web configuration, <code className="font-mono text-caption">/app</code> renders a
            local demo banner naming the missing keys. Records live in IndexedDB only. Sign-in is
            disabled rather than simulated, and cloud inference reports{" "}
            <code className="font-mono text-caption">MODEL_UNAVAILABLE</code> instead of returning text
            from nowhere.
          </p>
          <p>
            Adding the configuration changes the behaviour, not the interface: the same routes gain
            cloud inference, authentication and sync.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="data"
        title="Where data lives at each step"
        description="Chosen so a network loss degrades the product instead of breaking it."
      >
        <DataTable
          caption="Data placement"
          columns={["Data", "Location", "Notes"]}
          rows={[
            ["Conversations and collections", "IndexedDB on the device", "Readable without a network round trip."],
            ["Workspace records", "Firestore", "Tenant-scoped by orgId; rules re-derive membership."],
            ["Documents and media", "Cloud Storage", "Seven allowed prefixes with per-type size limits."],
            ["Inference record", "Firestore", "Status, source, latency, tokens, error code."],
            ["Integration credentials", "Secret Manager", "Firestore stores a resource reference only."],
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/architecture", label: "Architecture" },
          { href: "/product/intelligence", label: "Intelligence" },
          { href: "/docs/getting-started", label: "Getting started" },
        ]}
      />

      <ClosingCta
        title="Run it end to end"
        body="Open the workspace, send a prompt, and read the execution record it produces."
        secondary={{ href: "/security", label: "Security posture" }}
      />
    </main>
  );
}
