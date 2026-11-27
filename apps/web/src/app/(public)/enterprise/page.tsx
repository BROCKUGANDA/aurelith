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
  title: "Enterprise",
  description:
    "AURELITH Enterprise: OIDC single sign-on with enforced-domain policy, custom roles, audit export, crypto settlement and the limits that come with a phased product.",
};

export default function EnterprisePage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Enterprise"
        title="Governance you can read in the code"
        lead="The Enterprise plan is where SSO, custom roles and audit export live. Each capability maps to a canonical entitlement key in the plan catalog; the labels on this page are display names, not runtime keys."
      >
        <div className="rounded-md border border-line bg-surface-secondary/60 p-4">
          <p className="text-caption text-ink-muted">
            Enterprise is published as a contract plan in the plan catalog. Card checkout is not
            connected in this deployment; plan changes and crypto settlement are implemented
            server-side, and no payment provider account is configured.
          </p>
        </div>
      </PageIntro>

      <ContentSection
        id="sso"
        title="Single sign-on: OIDC, PKCE, verified domains"
        description="SAML is out of scope for v1. The flow that exists is OIDC with a code exchange the server performs."
      >
        <PointList
          points={[
            {
              term: "Configured by an org admin",
              detail:
                "configureSso stores the issuer, client id, an allowed-domain list, an enforcement flag and a Secret Manager reference. The client secret itself is never stored in Firestore.",
            },
            {
              term: "Browser gets an authorization URL only",
              detail:
                "beginSsoLogin issues PKCE S256, a single-use state and a nonce with a ten-minute TTL, and returns the provider's authorization URL.",
            },
            {
              term: "Verification is strict",
              detail:
                "completeSsoCallback exchanges the code, verifies the ID token against the issuer's JWKS with an RS256/ES256 allowlist, checks issuer, audience, nonce, expiry and skew, and requires email_verified.",
            },
            {
              term: "Domains must be claimed",
              detail:
                "A domain is usable for SSO only after it is claimed and verified; domain claims are written server-side and cannot be added by a client.",
            },
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              When SSO is enforced for a domain, the sign-in surface refuses password authentication
              for that domain and points at the organisation&apos;s SSO route. That check is
              client-consulted: the server-side control is the custom-token-only SSO path plus the
              verified-domain policy. Strictly enforcing the refusal at the identity provider is a
              deployment decision and is not claimed here.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="governance"
        title="Governance surface"
        bordered
        description="What Enterprise adds, as entitlement data."
      >
        <DataTable
          caption="Enterprise entitlements (canonical keys)"
          columns={["Canonical entitlement key", "Enterprise value"]}
          rows={[
            ["enterprise.sso", "Included on this plan only"],
            ["organization.audit", "Included — audit export is gated separately"],
            ["organization.members", "Included"],
            ["payments.crypto", "Included"],
            ["workflows.execute", "Included"],
            ["agents.execute", "Included"],
            ["intelligence.cloud (quota)", "20,000,000 units per period, declared in the catalog"],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              Audit history is retained for 400 days under a global retention policy enforced by the
              purge job. The catalog also declares a per-plan{" "}
              <code className="font-mono text-caption">audit.retention.days</code> value (1095 for
              Enterprise); that value is display data today and is not yet enforced per plan.
            </p>
          </Prose>
        </div>
        <div className="mt-4">
          <Prose>
            <p>
              Custom roles are first-class records: createCustomRole, updateCustomRole and
              deleteCustomRole manage role ids that appear in membership role sets. Organization
              policies and per-tenant suspension are handled by the administrative surface, which
              requires the platform admin claim.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="limits"
        title="What Enterprise does not claim"
        description="Stated plainly so procurement can price the gap."
      >
        <PointList
          points={[
            {
              term: "No certification claim",
              detail:
                "No SOC 2, ISO 27001, HIPAA or similar certification is claimed on this site. The security page describes mechanisms, which is all the codebase can substantiate.",
            },
            {
              term: "No data-residency guarantee",
              detail:
                "Functions and Firestore run in the region the deployment configures. Nothing in the product asserts a residency commitment beyond that configuration.",
            },
            {
              term: "No SAML",
              detail: "SAML 2.0 identity providers are not supported in v1; OIDC only.",
            },
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/security", label: "Security posture" },
          { href: "/pricing", label: "Plans" },
          { href: "/contact", label: "Contact" },
        ]}
      />

      <ClosingCta
        title="Talk to us about a deployment"
        body="Email is the support channel; the contact page explains what to include and why there is no form."
        primary={{ href: "/contact", label: "Contact" }}
        secondary={{ href: "/docs/getting-started", label: "Getting started" }}
      />
    </main>
  );
}
