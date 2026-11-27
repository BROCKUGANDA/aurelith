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
  title: "Architecture",
  description:
    "The AURELITH architecture: a Next.js web app, typed domain contracts, a routing layer, on-device storage and Firebase services behind a single callable envelope.",
};

export default function ArchitecturePage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Architecture"
        title="Layers with one direction of dependency"
        lead="The web app depends on domain contracts; domain contracts depend on nothing but Zod and TypeScript. Firebase and the inference adapters sit behind interfaces, which is why the product runs in local demo mode with no backend at all."
      />

      <ContentSection
        id="layers"
        title="The layers"
        description="Responsibilities as they are implemented in the repository, not as a future diagram."
      >
        <DataTable
          caption="Application layers"
          columns={["Layer", "Responsibility"]}
          rows={[
            [
              "apps/web · routes",
              "Next.js App Router with strict TypeScript. Public pages are static; workspace pages are client components behind auth and onboarding gates.",
            ],
            [
              "apps/web · design system",
              "CSS custom properties for six themes, plus UI primitives (button, card, field, dialog, table) that every surface reuses.",
            ],
            [
              "apps/web · domain",
              "Zod schemas for every stored shape, a typed error taxonomy with recovery text, the entitlement engine and the plan catalog.",
            ],
            [
              "apps/web · inference",
              "The capability probe, the routing decision and the local/cloud adapters. Every decision carries a reason code.",
            ],
            [
              "apps/web · persistence",
              "IndexedDB repositories for local records; Firestore and Storage clients only when Firebase is configured.",
            ],
            [
              "functions · callables",
              "One wrapper for authentication, App Check, input parsing, correlation ids, rate limits and error translation.",
            ],
            [
              "functions · modules",
              "Identity, organizations, roles, entitlements, usage, inference, agents, workflows, knowledge, integrations, payments, SSO, notifications and admin.",
            ],
            [
              "Firebase services",
              "Auth, Firestore, Cloud Storage, AI Logic (Gemini) and App Check, each with rules or configuration as code.",
            ],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="contracts"
        title="Contracts do the heavy lifting"
        bordered
        description="A callable cannot return an untyped failure, and a stored document cannot bypass its schema."
      >
        <PointList
          points={[
            {
              term: "One callable envelope",
              detail:
                "Authentication, App Check, input parsing, correlation id and error translation happen once, above every handler. Handlers fail only through the taxonomy.",
            },
            {
              term: "Errors travel intact",
              detail:
                "The backend ships a WireError {code, message, recovery, retryable, correlationId}. The client preserves the server's code so the UI shows the same explanation the server decided on.",
            },
            {
              term: "Schemas at the edges",
              detail:
                "Inputs are parsed with Zod before a handler runs; stored shapes are parsed on read. A malformed document surfaces as DOCUMENT_INVALID rather than a half-filled screen.",
            },
            {
              term: "Events, not side effects",
              detail:
                "Cross-module effects use named events (PaymentSettled.v1, EntitlementGranted.v1, …) delivered at least once and consumed idempotently, deduplicated by event id.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="runtime"
        title="Runtime shape"
        description="One region per deployment, set by configuration. Nothing here assumes a specific cloud region."
      >
        <Prose>
          <p>
            Functions run on the Node 22 runtime with a configured region (default{" "}
            <code className="font-mono text-caption">us-central1</code> in the repository configuration). Global
            settings cap instances and allow concurrent requests per instance; scheduled jobs cover
            renewals, expiry sweeps, abuse detection, webhook delivery and data purge.
          </p>
          <p>
            The browser never holds a server credential. Provider secrets live in Secret Manager;
            the web client reads only public identifiers from its environment.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/how-it-works", label: "How it works" },
          { href: "/docs/api", label: "Callable reference" },
          { href: "/security", label: "Security posture" },
        ]}
      />

      <ClosingCta
        title="Read the contracts themselves"
        body="The API reference maps every callable to its authorization rule, idempotency behaviour and error codes."
        secondary={{ href: "/integrations", label: "Integrations" }}
      />
    </main>
  );
}
