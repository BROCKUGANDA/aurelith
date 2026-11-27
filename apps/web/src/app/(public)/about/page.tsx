import type { Metadata } from "next";
import Link from "next/link";
import { ClosingCta, ContentSection, PageIntro, PointList, Prose, RelatedLinks } from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "About",
  description:
    "AI Azimara builds AURELITH, a hybrid intelligence operating environment with honest states, typed contracts and governance built into the runtime.",
};

export default function AboutPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="About"
        title="AI Azimara"
        lead="AURELITH is built by AI Azimara as a working environment for intelligence that has to answer to someone: a team, a policy, an auditor. This page states what the product is and how it is engineered — there are no team photographs to pad it with."
      />

      <ContentSection
        id="why"
        title="Why this product exists"
        description="The gap AURELITH was written against."
      >
        <Prose>
          <p>
            Most AI products assume one backend and one trust model. Real organisations have both:
            material that must never leave a device, and work that is only practical at cloud scale.
            AURELITH treats that as one routing problem with an auditable answer, rather than two
            products stitched together with a settings toggle.
          </p>
          <p>
            The second assumption we rejected is that a demo has to pretend. Every surface in this
            product is allowed to say “unavailable”, and it says it with the reason and the recovery
            step.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="principles"
        title="Engineering principles"
        bordered
        description="These are enforced by tests and code review, not slogans."
      >
        <PointList
          points={[
            {
              term: "Truthful states",
              detail:
                "No fabricated data, no empty success, no silent fallback. Unimplemented capability renders as unavailable with the missing reason.",
            },
            {
              term: "Typed everything",
              detail:
                "Zod schemas at boundaries; a closed error taxonomy with recovery text; strict TypeScript throughout the web app.",
            },
            {
              term: "Contracts before screens",
              detail:
                "A callable declares its authorization rule, idempotency behaviour and error codes before a surface consumes it.",
            },
            {
              term: "Accessibility as a gate",
              detail:
                "Every routed page is audited with axe in the end-to-end suite; serious and critical findings fail the build.",
            },
            {
              term: "Governance in the runtime",
              detail:
                "Roles, entitlements, audit chaining and payment verification are code paths, not policy documents.",
            },
            {
              term: "One design language",
              detail:
                "Six token-complete themes and one component library; no per-page palettes or bespoke controls.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="status" title="Where the product is today" description="Stated without rounding up.">
        <Prose>
          <p>
            The foundation is implemented: local-first workspace, routing, entitlements, agent and
            workflow runtimes, knowledge ingestion and retrieval, integrations, payments verification,
            audit chaining and enterprise SSO. Billing checkout is not connected in this phase and
            the product says so on the pricing page. Feature availability still depends on the
            deployment&apos;s configuration — a workspace with no Firebase project runs in local demo
            mode.
          </p>
          <p>
            The <Link href="/docs" className="text-accent-ink underline underline-offset-4">documentation</Link>{" "}
            is the authority for exact contracts; where it and a marketing page disagree, the
            documentation wins.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/contact", label: "Contact" },
          { href: "/architecture", label: "Architecture" },
          { href: "/terms", label: "Terms" },
        ]}
      />

      <ClosingCta
        title="Read the product before you talk to us"
        body="The documentation covers architecture, contracts and the honest list of limits."
        primary={{ href: "/docs", label: "Documentation" }}
        secondary={{ href: "/contact", label: "Contact" }}
      />
    </main>
  );
}
