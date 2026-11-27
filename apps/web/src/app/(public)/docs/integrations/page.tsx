import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock } from "@/components/ui/code-block";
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
  title: "Integration guide",
  description:
    "Configure the four AURELITH connectors: environment variables, the OAuth callback route, host allowlists, Secret Manager storage and webhook signature verification.",
};

const VERIFY_EXAMPLE = `// Verify an outbound-webhook delivery (Node)
import { createHmac, timingSafeEqual } from "node:crypto";

const header = req.headers["x-aurelith-signature"]; // "t=<seconds>,v1=<hex>"
const [tPart, vPart] = String(header).split(",");
const timestamp = Number(tPart.slice(2));

const expected = createHmac("sha256", signingSecret)
  .update(\`\${timestamp}.\`)
  .update(rawBody)
  .digest();                                    // Buffer
const received = Buffer.from(vPart.slice(3), "hex");

const valid =
  received.length === expected.length && timingSafeEqual(received, expected);`;

export default function IntegrationsDocsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Documentation"
        title="Integration guide"
        lead="Four connectors exist: Slack and GitHub over OAuth, an HTTP endpoint and an outbound webhook over stored secrets. This guide covers the configuration each one needs and the checks the server performs."
      >
        <p className="text-caption text-ink-muted">
          <Link href="/docs" className="text-accent-ink underline underline-offset-4">
            Documentation index
          </Link>
        </p>
      </PageIntro>

      <ContentSection
        id="environment"
        title="Environment"
        description="Provider client ids are public identifiers; secrets never enter the web app's environment."
      >
        <DataTable
          caption="Integration environment variables"
          columns={["Variable", "Used by", "Notes"]}
          rows={[
            ["AURELITH_SLACK_CLIENT_ID", "beginIntegrationConnect", "Required to start the Slack OAuth flow; absence raises a configuration error."],
            ["AURELITH_GITHUB_CLIENT_ID", "beginIntegrationConnect", "Required to start the GitHub OAuth flow."],
            ["AURELITH_SECRET_PROJECT", "Secret Manager access", "Project that holds connection secrets."],
            ["AURELITH_ALLOWED_ORIGINS", "Callable CORS", "Comma-separated; a wildcard is rejected when App Check enforcement is on."],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              Client secrets for OAuth providers are stored in Secret Manager and referenced from the
              integration record. The callback exchange happens server-side with the stored secret.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="flow"
        title="The connection flow"
        bordered
        description="Six steps, each with an explicit failure."
      >
        <PointList
          points={[
            {
              term: "1 · beginIntegrationConnect",
              detail:
                "Requires an admin role and the integrations-connect entitlement. Creates a single-use state bound to uid, org and provider with an expiry, and consumes an App Check token.",
            },
            {
              term: "2 · Authorize",
              detail:
                "For OAuth providers the response carries the provider's authorize URL. The browser redirects there; nothing else is trusted from the client.",
            },
            {
              term: "3 · Callback",
              detail:
                "The provider returns to /app/integrations/callback. completeIntegrationCallback verifies the state before exchanging the code.",
            },
            {
              term: "4 · Secret storage",
              detail:
                "Secret-mode providers skip steps 2–3: the pasted token is written to Secret Manager and only its version reference is stored in Firestore.",
            },
            {
              term: "5 · Host allowlist",
              detail:
                "The connection records an allowed-host list: provider defaults plus admin additions. An HTTP integration without at least one host is rejected.",
            },
            {
              term: "6 · Health",
              detail:
                "A scheduled sweep tests connections up to 200 per tick and drives each circuit breaker between closed, half-open and open.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="webhooks"
        title="Verifying outbound webhooks"
        description="Deliveries are signed with the connection's signing secret; retries run at 0, 1, 5 and 25 minutes."
      >
        <CodeBlock language="ts" filename="verify-webhook.ts" code={VERIFY_EXAMPLE} />
        <div className="mt-4">
          <Prose>
            <p>
              The signature header is <code className="font-mono text-caption">t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>{" "}
              over <code className="font-mono text-caption">&quot;&lt;t&gt;.&lt;raw body&gt;&quot;</code>. Compare
              with a constant-time equality check and reject timestamps outside your tolerance
              window.
            </p>
            <p>
              A delivery is claimed with a 60-second lease before it is sent, so overlapping worker
              runs cannot double-send. After four failed attempts the delivery is terminal, audited,
              and the organisation&apos;s admins are notified.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="troubleshoot"
        title="Failure codes you will see"
        bordered
      >
        <DataTable
          caption="Integration error codes"
          columns={["Code", "Meaning"]}
          rows={[
            ["INTEGRATION_AUTH_FAILED", "The provider rejected the credential. Reconnect."],
            ["INTEGRATION_RATE_LIMITED", "The provider rate-limited the call; retry later."],
            ["INTEGRATION_UNAVAILABLE", "The provider returned 5xx or could not be reached; the circuit may open."],
            ["ENTITLEMENT_DENIED", "The organisation lacks the integrations-connect entitlement."],
            ["DOCUMENT_INVALID", "The configuration or allowlist is invalid (reason: invalid_allowlist, allowlist_required)."],
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/integrations", label: "Integrations overview" },
          { href: "/docs/api", label: "API reference" },
          { href: "/docs/agents", label: "Agent guide" },
        ]}
      />

      <ClosingCta
        title="Connect one"
        body="The workspace catalog shows each provider's capabilities and what leaves the workspace before you authorise it."
        primary={{ href: "/app/integrations/catalog", label: "Open the catalog" }}
        secondary={{ href: "/integrations", label: "Read the overview" }}
      />
    </main>
  );
}
