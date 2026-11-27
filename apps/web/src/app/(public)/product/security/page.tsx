import type { Metadata } from "next";
import {
  ClosingCta,
  ContentSection,
  PageIntro,
  PointList,
  Prose,
  RelatedLinks,
} from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Product security",
  description:
    "How AURELITH scopes access inside the product: deny-by-default rules, tenant-scoped memberships, an audit hash chain, verified payments and secrets that never reach the client.",
};

export default function ProductSecurityPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Product · Security"
        title="Access is derived, never implied"
        lead="Every read and write passes two independent gates: the security rules attached to the store, and the callable that owns the operation. Both derive the caller's membership instead of trusting the request."
      />

      <ContentSection
        id="rules"
        title="Rules that start from deny"
        description="Both Firestore and Cloud Storage rules declare a global deny first and then add narrow exceptions."
      >
        <PointList
          points={[
            {
              term: "Tenant comes from the data",
              detail:
                "Firestore collections are flat and tenant-scoped by an orgId field. Every predicate reads the stored orgId, and updates assert it cannot change.",
            },
            {
              term: "Roles are sets",
              detail:
                "Memberships carry roleIds as an array. Gates are set intersections (hasAnyRole), never scalar equality.",
            },
            {
              term: "Platform admin is a claim",
              detail:
                "platformAdmin is read from a custom claim with a false default, so a missing claim denies rather than errors.",
            },
            {
              term: "Storage is path-scoped",
              detail:
                "Seven prefixes, each with an explicit writer, size limit and MIME allowance. Server-only prefixes cannot be written by a client.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="audit"
        title="Audit entries are chained"
        bordered
        description="Each event stores its predecessor's hash, so rewriting or deleting history is detectable rather than silent."
      >
        <Prose>
          <p>
            The hash is <code className="font-mono text-caption">sha256(prevHash || canonical(fields))</code> per
            scope (an organisation or the platform), with a monotonic sequence number. Before/after
            snapshots are persisted as hashes, not full documents.
          </p>
          <p>
            A chain verification that fails raises the platform event{" "}
            <code className="font-mono text-caption">AuditChainBroken.v1</code> and an operations alert — the
            failure is surfaced to operators, not hidden.
          </p>
        </Prose>
      </ContentSection>

      <ContentSection
        id="payments"
        title="Payments settle, then grant"
        description="The browser never supplies price, recipient, token or policy. It selects a plan and a network, and echoes a quote for staleness checks."
      >
        <PointList
          points={[
            {
              term: "Server-side quote",
              detail:
                "createPaymentIntent resolves the plan from the server catalog and always answers PENDING. No success shape exists on that path.",
            },
            {
              term: "Chain verification",
              detail:
                "verifyEvmPayment and verifySolanaPayment read the chain, then validate amount, asset, recipient, confirmations and network against the intent.",
            },
            {
              term: "Replay protection",
              detail:
                "Settlement derives a deterministic ledger document id per intent and transaction, so the same transfer cannot settle twice.",
            },
            {
              term: "Atomic grant",
              detail:
                "Settlement writes the ledger entry, marks the intent SETTLED, grants exactly the plan's entitlements and extends the period inside one transaction. Any failure aborts all of it.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="secrets"
        title="Secrets stay on the server"
        description="Integration credentials and provider keys are stored as Secret Manager versions; Firestore holds only resource references."
      >
        <Prose>
          <p>
            Disconnecting an integration destroys the stored secret version. Rotation is disconnect
            and reconnect, so an old credential cannot outlive the connection it belonged to.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/security", label: "Security posture" },
          { href: "/architecture", label: "Architecture" },
          { href: "/legal/privacy", label: "Privacy policy" },
        ]}
      />

      <ClosingCta
        title="Read the posture page"
        body="The security page lists the exact mechanisms, the controls that are opt-in per deployment, and what is deliberately not claimed."
        secondary={{ href: "/integrations", label: "Integrations" }}
      />
    </main>
  );
}
