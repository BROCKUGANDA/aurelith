import type { Metadata } from "next";
import { ClosingCta, ContentSection, LinkCards, PageIntro, PointList, RelatedLinks } from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Product",
  description:
    "AURELITH combines a routing layer for local and cloud inference, versioned agents, durable knowledge collections and validated workflows behind one workspace.",
};

export default function ProductPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Product"
        title="One environment for two kinds of intelligence"
        lead="AURELITH is a workspace, not a chat wrapper. A routing layer decides per request whether a prompt runs on the device or in the cloud; knowledge, agents, workflows and an execution record sit around that decision."
      />

      <ContentSection
        id="surfaces"
        title="What the product contains"
        description="Each surface is a real module with its own contracts. Follow one to read the mechanisms it enforces."
      >
        <LinkCards
          items={[
            {
              href: "/product/intelligence",
              title: "Intelligence",
              body: "Local and cloud inference behind a policy-driven router, with a typed reason for every decision.",
            },
            {
              href: "/product/agents",
              title: "Agents",
              body: "Versioned definitions executed against a closed tool registry, with approval gates and budgets.",
            },
            {
              href: "/product/knowledge",
              title: "Knowledge",
              body: "Collections stored on the device first, with server-side ingestion and retrieval that degrade explicitly.",
            },
            {
              href: "/product/workflows",
              title: "Workflows",
              body: "Validated graphs with per-node timeouts, error policies and approval steps.",
            },
            {
              href: "/product/security",
              title: "Security",
              body: "Deny-by-default rules, tenant-scoped membership, an audit hash chain and verified payments.",
            },
            {
              href: "/pricing",
              title: "Plans and entitlements",
              body: "Capabilities are canonical entitlement keys published as data in the plan catalog. Enforcement is implemented per key.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="principles"
        title="How the parts fit together"
        bordered
        description="These are implementation rules, not aspirations: the code refuses to work any other way."
      >
        <PointList
          points={[
            {
              term: "One decision, one reason",
              detail:
                "The router returns the chosen target plus a typed reason (policy_local_only, prefer_local_fallback_cloud, no_route, and others). The UI shows that reason verbatim.",
            },
            {
              term: "Unavailable is a state",
              detail:
                "If no local runtime exists, the adapter reports unavailable and the product says so. Nothing is fabricated to fill the gap.",
            },
            {
              term: "Entitlements as data",
              detail:
                "Plans map to entitlement keys. Gated callables ask the policy engine rather than hardcoding a plan check.",
            },
            {
              term: "Everything is recorded",
              detail:
                "An inference execution stores its status, resolved source, latency, token usage and a taxonomy error code when it fails.",
            },
            {
              term: "Tenant first",
              detail:
                "Firestore collections are flat and scoped by an orgId field; rules re-derive membership on every read and write.",
            },
            {
              term: "Local-first by default",
              detail:
                "With no Firebase configuration the workspace still opens, labelled as local demo mode rather than pretending to be signed in.",
            },
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/how-it-works", label: "How a request flows" },
          { href: "/architecture", label: "Architecture" },
          { href: "/docs/getting-started", label: "Getting started" },
        ]}
      />

      <ClosingCta
        title="Open it before you configure it"
        body="The workspace runs immediately in local-first mode. Cloud inference, sign-in and sync arrive with your Firebase configuration."
      />
    </main>
  );
}
