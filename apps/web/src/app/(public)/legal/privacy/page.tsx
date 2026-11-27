import type { Metadata } from "next";
import Link from "next/link";
import { ContentSection, DataTable, PageIntro, PointList, Prose, RelatedLinks } from "@/components/marketing/page-parts";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy policy",
  description:
    "What data AURELITH processes, which providers receive it, how long records are kept, and how to export or delete an account.",
};

export default function LegalPrivacyPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Legal"
        title="Privacy policy"
        lead="This policy describes the processing performed by the AURELITH software and the services a deployment configures. The operator of a deployment is the controller of the data in it; AI Azimara provides the software."
      >
        <p className="text-caption text-ink-muted">Last updated 26 November 2026.</p>
      </PageIntro>

      <ContentSection
        id="data"
        title="Data the product processes"
        description="Grouped by where it originates."
      >
        <DataTable
          caption="Data categories"
          columns={["Category", "Examples", "Purpose"]}
          rows={[
            ["Identity", "Email address, display name, auth provider, organisation memberships", "Authentication and authorization"],
            ["Workspace content", "Conversations, documents, collections, agents, workflows", "The service itself"],
            ["Execution records", "Mode requested, resolved source, status, latency, token counts, error code", "Billing metering and diagnostics"],
            ["Audit events", "Actor, action, target, outcome, correlation id, hashed before/after state", "Governance and incident review"],
            ["Usage counters", "Per-period counters derived from usage events", "Entitlement enforcement"],
            ["Billing records", "Plan, intent id, transaction reference, amounts", "Settlement and provisioning"],
            ["Device capability probe", "WebGPU, Prompt API availability, memory, cores, browser", "Choosing an inference path; stays on the device"],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="providers"
        title="Providers that may receive data"
        bordered
        description="Only those the deployment configures. A local-first deployment with no configuration sends nothing."
      >
        <PointList
          points={[
            {
              term: "Google Cloud / Firebase",
              detail:
                "Authentication, Firestore, Cloud Storage, Cloud Functions and, for cloud inference, Firebase AI Logic (Gemini). Prompt text and context are sent on a cloud-mode request.",
            },
            {
              term: "Payment providers",
              detail:
                "A configured fiat provider (Stripe) receives payment intent metadata. For crypto rails, the configured EVM or Solana RPC provider observes the chain; the treasury address and amount are public by nature.",
            },
            {
              term: "Speech providers",
              detail:
                "Voice features are disabled unless a speech provider is configured. When enabled, audio is sent to that provider for transcription or synthesis and retained per the documented window.",
            },
            {
              term: "Connected integrations",
              detail:
                "Slack, GitHub, an HTTP endpoint or an outbound webhook receive only what the connector's catalog entry states, and only while connected.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="retention" title="Retention" description="Configured windows, not open-ended storage.">
        <DataTable
          caption="Retention by record type"
          columns={["Record", "Retention"]}
          rows={[
            ["Audit events", "400 days under a global retention policy enforced by a daily purge job. Per-plan values are declared but not yet enforced."],
            ["Account after a deletion request", "30-day grace window, then deletion runs."],
            ["Voice artefacts", "1–365 days from configuration; default 30. Enforced by a retention sweep."],
            ["Workspace content", "Until deleted by the organisation or the account is deleted."],
            ["Usage counters", "Current and prior billing periods."],
            ["Device-local records", "Until you clear site data or delete them in the workspace."],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="controls" title="Your controls" bordered>
        <Prose>
          <p>
            You can export your account data (<code className="font-mono text-caption">requestAccountExport</code>{" "}
            produces a signed, expiring download), request account deletion (30-day grace), opt out of
            product analytics, and choose a routing policy that keeps inference on the device.
          </p>
          <p>
            Organisation owners can export organisation data where the plan&apos;s audit-export
            entitlement allows it, and platform administrators can place records on legal hold.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="transfers" title="Where processing happens">
        <Prose>
          <p>
            Inference, storage and functions run in the region the deployment configures (the
            repository default is <code className="font-mono text-caption">us-central1</code>). Cloud
            inference requests are processed by the configured Gemini model in that deployment&apos;s
            Google Cloud project.
          </p>
          <p>
            No international-transfer mechanism is asserted by this page; a contracted deployment
            documents its own transfer basis.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="rights" title="Requests and contact" bordered>
        <Prose>
          <p>
            Use the export and deletion controls in the workspace where they are available. For
            anything else — access, correction, objection, or a question about this policy — email{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent-ink underline underline-offset-4">
              {CONTACT_EMAIL}
            </a>
            . If the deployment is operated by your organisation, its administrator is the first
            point of contact.
          </p>
          <p>
            See the <Link href="/privacy" className="text-accent-ink underline underline-offset-4">privacy overview</Link>{" "}
            for the product-level description and the{" "}
            <Link href="/legal/cookies" className="text-accent-ink underline underline-offset-4">cookie notice</Link>{" "}
            for local storage keys.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/privacy", label: "Privacy overview" },
          { href: "/legal/cookies", label: "Cookie notice" },
          { href: "/terms", label: "Terms" },
          { href: "/security", label: "Security posture" },
        ]}
      />
    </main>
  );
}
