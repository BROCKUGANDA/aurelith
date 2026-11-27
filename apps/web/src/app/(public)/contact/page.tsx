import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT_EMAIL } from "@/lib/site";
import { ContentSection, PageIntro, PointList, Prose, RelatedLinks } from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Contact",
  description:
    "How to reach the AURELITH team: email for product, deployment and security questions, and why this page has no contact form.",
};

export default function ContactPage() {
  const mailto = `mailto:${CONTACT_EMAIL}`;

  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Contact"
        title="One address, a real inbox"
        lead="AURELITH has no contact callable, so a form on this page could not deliver anything. Email is the supported channel, and this page tells you what to include so the first reply is useful."
      >
        <p className="text-body text-ink">
          <a
            href={mailto}
            className="inline-flex items-center rounded-md bg-accent px-5 py-2.5 text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
          >
            Email {CONTACT_EMAIL}
          </a>
        </p>
        <p className="text-caption text-ink-muted">
          The address is the deployment&apos;s support mailbox, set with{" "}
          <code className="font-mono">NEXT_PUBLIC_CONTACT_EMAIL</code>. Until a deployment sets it, the
          default above is shown.
        </p>
      </PageIntro>

      <ContentSection
        id="what-to-include"
        title="What to include"
        description="This is the difference between a guess and a diagnosis."
      >
        <PointList
          points={[
            {
              term: "Deployment and environment",
              detail:
                "The URL you were using and whether the workspace showed the local demo banner (no Firebase) or an authenticated session.",
            },
            {
              term: "What you expected and what happened",
              detail:
                "If the product showed an error, include its code (for example MODEL_UNAVAILABLE) and the correlation id when one is displayed.",
            },
            {
              term: "Reproduction steps",
              detail:
                "The route, the policy you selected if inference was involved, and whether the same action fails twice.",
            },
            {
              term: "Security reports",
              detail:
                "Mark the subject “security” and describe the impact. Please do not open a public issue for a vulnerability. No bounty programme is offered or implied.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="no-form" title="Why there is no form" bordered>
        <Prose>
          <p>
            A form that posts nowhere is worse than no form. Adding one would require a server-side
            handler with its own rate limit, spam control and delivery guarantee; none of that exists
            in this codebase today. Rather than fake it, this page hands you a mailto link.
          </p>
          <p>
            For commercial and deployment questions, the{" "}
            <Link href="/enterprise" className="text-accent-ink underline underline-offset-4">
              Enterprise page
            </Link>{" "}
            lists what the plan includes and what it deliberately does not claim.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/docs", label: "Documentation" },
          { href: "/security", label: "Security posture" },
          { href: "/enterprise", label: "Enterprise" },
        ]}
      />
    </main>
  );
}
