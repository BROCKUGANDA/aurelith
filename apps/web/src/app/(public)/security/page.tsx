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
  title: "Security posture",
  description:
    "AURELITH security mechanisms: deny-by-default rules, App Check configuration, tenant isolation, audit hash chaining, verified payment settlement and abuse limits.",
};

export default function SecurityPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Security"
        title="Mechanisms, not assurances"
        lead="This page describes what the implementation enforces and what a deployment must configure. It deliberately makes no certification or guarantee claims — those would not be verifiable from this codebase."
      />

      <ContentSection
        id="isolation"
        title="Tenant isolation"
        description="Two independent gates on every operation: the store's rules and the callable that owns it."
      >
        <PointList
          points={[
            {
              term: "Deny by default",
              detail:
                "Firestore and Storage rules both begin with a global deny. Every allowance below it is a narrow predicate, not a wildcard.",
            },
            {
              term: "Scoped by field, checked on write",
              detail:
                "Collections are flat with an orgId field. Reads match the caller's membership for that orgId; updates assert orgId cannot change.",
            },
            {
              term: "Role sets, not scalar roles",
              detail:
                "Authorization intersects membership role ids with the required set (hasAnyRole). Custom roles participate through a custom.<slug> namespace.",
            },
            {
              term: "Server-only surfaces stay server-only",
              detail:
                "SSO configuration, SSO state, domain claims, collection batches and exports are writable only by the Admin SDK path.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="app-check"
        title="App Check"
        bordered
        description="Attestation is configuration, and the configuration refuses an unsafe production default."
      >
        <Prose>
          <p>
            The functions configuration validates <code className="font-mono text-caption">AURELITH_ENFORCE_APP_CHECK</code>{" "}
            with a production default of enabled and refuses to start in production when enforcement
            is disabled. A wildcard CORS origin is rejected when enforcement is on.
          </p>
          <p>
            46 callables additionally consume a single-use App Check token
            (<code className="font-mono text-caption">consumeAppCheckToken</code>), which makes token replay
            across calls ineffective. A missing or invalid token fails with{" "}
            <code className="font-mono text-caption">APP_CHECK_FAILED</code>.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="audit"
        title="Audit"
        description="Append-only in practice: each entry commits to its predecessor."
      >
        <Prose>
          <p>
            Audit events carry the actor, action, target, outcome, correlation id and an IP where
            applicable. The chain hash is{" "}
            <code className="font-mono text-caption">sha256(prevHash || canonical(fields))</code> per scope with a
            monotonic sequence, so reordering, truncation or edits are detectable. Snapshots before
            and after a change are stored as hashes only.
          </p>
          <p>
            Audit history is retained for 400 days under a global retention policy enforced by the
            daily purge job. Plans also declare <code className="font-mono text-caption">audit.retention.days</code>{" "}
            (7 to 1095); those per-plan values are display data today and are not yet enforced. Export
            is gated by <code className="font-mono text-caption">audit.export.enabled</code>.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="payments"
        title="Payments"
        description="A payment becomes an entitlement only after verification, inside one transaction."
      >
        <PointList
          points={[
            {
              term: "Server-side pricing",
              detail:
                "The client selects a plan and network. Price, recipient, token and policy are resolved server-side; the client echo is only used to detect a stale quote.",
            },
            {
              term: "Chain reads",
              detail:
                "EVM and Solana observations are validated for amount, asset, recipient, confirmations and network before settlement.",
            },
            {
              term: "Deterministic ledger ids",
              detail:
                "A ledger document id derived from org, entitlement and intent rejects replays at the database level.",
            },
            {
              term: "Atomic outcome",
              detail:
                "Ledger, intent state, entitlements, subscription period and audit entry succeed or fail together.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="abuse"
        title="Abuse limits"
        description="Budgets are charged in one transaction across a per-user and a per-organisation bucket; exhaustion returns RATE_LIMITED, never a fail-open."
      >
        <DataTable
          caption="Selected rate-limit tiers"
          columns={["Tier", "Per user", "Per org"]}
          rows={[
            ["callable.read", "60/min", "600/min"],
            ["callable.write", "20/min", "200/min"],
            ["inference.begin", "30/min, 300/hour", "300/min, 3000/hour"],
            ["workflow.start", "10/min", "100/min"],
            ["payment.intent", "5/min", "50/min"],
            ["integration.connect", "5/hour", "50/hour"],
            ["upload.sign", "20/min", "200/min"],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              An hourly sweep flags abuse signals (repeated rate-limit rejections, authentication
              failures, failed payments) for operators with{" "}
              <code className="font-mono text-caption">enforcement: none</code>. There is no automatic ban;
              changing a user&apos;s status remains the only enforcement path.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="not-claimed"
        title="Not claimed"
        description="If it is not on this page, treat it as absent."
      >
        <Prose>
          <p>
            No compliance certification, penetration-test attestation, uptime SLA or bug-bounty
            programme is claimed. Logical deletion is implemented with a 30-day window for account
            deletion requests; physical media destruction and backup retention are properties of the
            chosen cloud deployment, not of this codebase.
          </p>
          <p>
            Security reports: use the contact address and mark the message “security”. Please do not
            open a public issue for a vulnerability.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/product/security", label: "Product security" },
          { href: "/legal/privacy", label: "Privacy policy" },
          { href: "/contact", label: "Contact" },
        ]}
      />

      <ClosingCta
        title="See the gates in action"
        body="Open the workspace with no backend configured and observe that every protected surface states its requirement instead of rendering an empty success."
        secondary={{ href: "/architecture", label: "Architecture" }}
      />
    </main>
  );
}
