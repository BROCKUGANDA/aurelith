import type { Metadata } from "next";
import Link from "next/link";
import { ContentSection, PageIntro, Prose, RelatedLinks } from "@/components/marketing/page-parts";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Terms",
  description:
    "The terms that apply to using this AURELITH deployment: accounts, acceptable use, content ownership, third-party services, availability and liability.",
};

export default function TermsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Terms"
        title="Terms of use"
        lead="These terms govern use of this AURELITH deployment. They are written to match how the product actually behaves. A contracted deployment is governed by its executed agreement, which takes precedence over this page."
      >
        <p className="text-caption text-ink-muted">Last updated 26 November 2026.</p>
      </PageIntro>

      <ContentSection id="accounts" title="Accounts and access">
        <Prose>
          <p>
            Access is provided through the identity method the deployment configures — email and
            password, Google sign-in or OIDC single sign-on for organisations. You are responsible
            for keeping your credentials confidential and for activity under your account.
          </p>
          <p>
            Organisation owners and admins manage membership, roles and policies. Removing a member
            removes their access to that organisation&apos;s records; records they created remain part of
            the organisation.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="use" title="Acceptable use" bordered>
        <Prose>
          <p>You must not use the deployment to:</p>
          <ul className="flex list-disc flex-col gap-1.5 pl-5">
            <li>break the law, infringe rights, or process material you have no right to process;</li>
            <li>attack, probe or overload the service, including attempts to bypass rate limits, App Check or security rules;</li>
            <li>upload malicious files or content designed to exploit a parser or a model;</li>
            <li>misrepresent model output as human-authored professional advice where that matters.</li>
          </ul>
          <p>
            Automated use of the callable surface is permitted only within the published rate-limit
            tiers. Exceeding them returns <code className="font-mono text-caption">RATE_LIMITED</code> and may
            be flagged for operator review.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="content" title="Your content">
        <Prose>
          <p>
            You retain ownership of documents, prompts and other content you submit. You grant the
            operator of this deployment the limited right to store, process and transmit that content
            as needed to provide the service — including sending prompts to the inference provider
            your routing policy selects.
          </p>
          <p>
            You are responsible for having a lawful basis to process any personal data contained in
            the content you upload.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="third-parties" title="Third-party services" bordered>
        <Prose>
          <p>
            The deployment relies on providers for identity, storage, inference, payments and any
            connected integrations. Their terms apply to their part of the processing. The{" "}
            <Link href="/legal/privacy" className="text-accent-ink underline underline-offset-4">
              privacy policy
            </Link>{" "}
            lists what each path sends and to whom.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="availability" title="Availability and changes">
        <Prose>
          <p>
            Features are provided as they are implemented. Capabilities the product reports as
            unavailable, planned or unconfigured are not part of the service, and a page describing
            them is not a commitment to deliver them.
          </p>
          <p>
            No uptime service-level agreement is offered by this page. A contracted deployment states
            its own service levels in its agreement.
          </p>
          <p>
            Functionality may change as the product evolves. Material changes to these terms are
            surfaced in the product or by email before they take effect.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="commercial" title="Commercial terms" bordered>
        <Prose>
          <p>
            The public plans describe entitlements as data. Card checkout is not connected in this
            deployment: plan changes and crypto settlement are implemented server-side, and no payment
            provider account is configured, so no card payment is taken through this deployment.
          </p>
          <p>
            Enterprise deployments are contracted separately. Where a signed agreement exists, its
            commercial terms, liability provisions and governing law control.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="suspension" title="Suspension and termination">
        <Prose>
          <p>
            Operators may suspend an organisation or account to address abuse, security incidents,
            non-payment or legal obligations. Where suspension is available as a product action, it
            is audited and the reason is recorded.
          </p>
          <p>
            You may request deletion of your account at any time. Deletion runs after a 30-day grace
            window, as described in the privacy policy.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="liability" title="Liability" bordered>
        <Prose>
          <p>
            To the extent permitted by law, the deployment is provided without warranties beyond
            those that cannot be excluded. Neither party is liable for indirect or consequential
            loss. Where a contracted agreement sets a liability cap, that cap applies; where none
            exists, liability is limited to the fees paid for the service in the twelve months
            before the claim.
          </p>
          <p>
            Model output is probabilistic. You are responsible for reviewing it before relying on it
            for a decision.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection id="contact" title="Contact">
        <Prose>
          <p>
            Questions about these terms:{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent-ink underline underline-offset-4">
              {CONTACT_EMAIL}
            </a>
            .
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/legal/privacy", label: "Privacy policy" },
          { href: "/legal/cookies", label: "Cookie notice" },
          { href: "/contact", label: "Contact" },
        ]}
      />
    </main>
  );
}
