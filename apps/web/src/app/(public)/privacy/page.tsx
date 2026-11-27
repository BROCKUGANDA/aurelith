import type { Metadata } from "next";
import Link from "next/link";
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
  title: "Privacy",
  description:
    "What AURELITH stores, where it stays local, when data leaves the device, and the controls the product gives you over inference, analytics and records.",
};

export default function PrivacyOverviewPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Privacy"
        title="Local first, by design rather than by policy"
        lead="The workspace keeps conversations and collections on the device in IndexedDB. Data leaves only when you use a cloud path, connect an integration or sync through Firebase — and the product names the path in use."
      />

      <ContentSection
        id="stays-local"
        title="What stays on the device"
        description="These stores are browser-owned. Clearing site data removes them; no server copy exists unless a sync path wrote one."
      >
        <DataTable
          caption="Device-local data"
          columns={["Store", "Contents", "Lifetime"]}
          rows={[
            ["IndexedDB", "Conversations, collections, document metadata", "Until cleared or deleted in the app"],
            ["localStorage · aurelith.theme.v1", "Theme, accent, motion preference", "Until changed"],
            ["localStorage · aurelith.onboarding.*", "Setup step, draft answers, completion marker", "Until cleared"],
            ["sessionStorage · aurelith.capabilities.v2", "Cached device capability probe", "Tab session"],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="leaves"
        title="When data leaves the device"
        bordered
        description="Four paths exist. Each requires an action that names the destination."
      >
        <PointList
          points={[
            {
              term: "Cloud inference",
              detail:
                "A cloud-mode request sends the prompt and its context to the configured provider (Firebase AI Logic / Gemini). A local-only policy refuses to egress instead.",
            },
            {
              term: "Workspace sync",
              detail:
                "With Firebase configured, workspace records, documents and audit events are written to Firestore and Cloud Storage under your organisation.",
            },
            {
              term: "Integrations",
              detail:
                "Only a connected integration sends anything, and only to its allowlisted hosts. The integration catalog states exactly what each connector can read or write.",
            },
            {
              term: "Payments",
              detail:
                "Payment flows send plan and amount data to the configured payment provider or blockchain network; no workspace content is involved.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="controls"
        title="Controls in the product"
        description="Each control is an implemented behaviour, not a request form."
      >
        <PointList
          points={[
            {
              term: "Routing policy",
              detail:
                "local-only, cloud-only, prefer-local, prefer-cloud, auto and privacy-restricted. The decision and its reason are shown for every request.",
            },
            {
              term: "Analytics opt-out",
              detail:
                "The consent record and the onboarding preference are stored per user; an opt-out is honoured at write time for analytics events.",
            },
            {
              term: "Export",
              detail:
                "requestAccountExport answers 202 and produces a signed, expiring download rather than an inline dump.",
            },
            {
              term: "Deletion",
              detail:
                "requestAccountDeletion starts a 30-day window with a receipt endpoint; deletion removes account data across the modules it touches.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="no-trackers"
        title="No advertising or third-party analytics scripts"
        description="The web application ships without advertising tags, session recorders or third-party analytics bundles."
      >
        <Prose>
          <p>
            Beyond the Firebase SDKs and the App Check attestation provider a deployment enables,
            the client loads no third-party scripts: no advertising tags, no session recorders, no
            analytics bundles.
          </p>
          <p>
            The full statement of data categories, retention and sub-processors is in the{" "}
            <Link href="/legal/privacy" className="text-accent-ink underline underline-offset-4">
              privacy policy
            </Link>
            . Storage keys and cookies are listed in the{" "}
            <Link href="/legal/cookies" className="text-accent-ink underline underline-offset-4">
              cookie notice
            </Link>
            .
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/legal/privacy", label: "Privacy policy" },
          { href: "/legal/cookies", label: "Cookie notice" },
          { href: "/security", label: "Security posture" },
        ]}
      />

      <ClosingCta
        title="Try the private path"
        body="Open the workspace and route a prompt with a local-only policy. Without an on-device model it refuses; it does not quietly fall back to the cloud."
        secondary={{ href: "/product/intelligence", label: "How routing works" }}
      />
    </main>
  );
}
