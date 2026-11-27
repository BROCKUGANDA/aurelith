import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CodeBlock } from "@/components/ui/code-block";
import { Kbd } from "@/components/ui/breadcrumbs";

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "AURELITH architecture, configuration, design tokens, error taxonomy and a code-derived status of every capability.",
};

const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "architecture", label: "Architecture" },
  { id: "configuration", label: "Configuration" },
  { id: "design-system", label: "Design system" },
  { id: "errors", label: "Error taxonomy" },
  { id: "security", label: "Security" },
  { id: "billing", label: "Billing" },
  { id: "status", label: "Implementation status" },
] as const;

const ENV_EXAMPLE = `# apps/web/.env.local — copy from the repository root .env.example
NEXT_PUBLIC_FIREBASE_API_KEY=...
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=your-project
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=your-project.appspot.com
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
NEXT_PUBLIC_FIREBASE_APP_ID=...

# Firebase AI Logic (Gemini)
NEXT_PUBLIC_FIREBASE_AI_MODEL=gemini-3.8-flash

# App Check (optional at boot; required before production traffic)
NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY=`;

const EXECUTION_EXAMPLE = `// Execution mode is a request-time decision, not a claim.
const decision = await hybridInferenceClient.route("hybrid");

if ("error" in decision) {
  // Both backends reported unavailable — surface the taxonomy code and reason.
  return decision.error;          // e.g. MODEL_UNAVAILABLE
}

// decision.source === "local" | "cloud"
const result = await hybridInferenceClient.generate({
  prompt,
  model: "gemini-3.8-flash",
  mode: "hybrid",
});`;

const ERROR_EXAMPLE = `import { AurelithError, toAurelithError } from "@/lib/domain/errors";

try {
  await saveExecution(record);
} catch (cause) {
  const error = toAurelithError(cause, { context: { operation: "execution.save" } });
  // error.code, error.definition.recovery, error.retryable
  throw error;
}`;

export default function DocsPage() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-10 sm:px-6">
        <div className="flex flex-col gap-2">
          <Badge tone="outline" size="sm" className="w-fit">
            Documentation · v0.1.0
          </Badge>
          <h1 className="text-title text-ink">Operating AURELITH</h1>
          <p className="max-w-2xl text-body text-ink-muted">
            This is the reference for the foundation phase: architecture, environment, tokens, error
            handling, and a status table that names the module behind each capability.
          </p>
        </div>

        <nav aria-labelledby="guides" className="mt-6">
          <h2 id="guides" className="text-label font-medium text-ink-secondary">
            Guides
          </h2>
          <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                href: "/docs/getting-started",
                label: "Getting started",
                body: "Local-first mode, then a Firebase project and the backend deploy.",
              },
              {
                href: "/docs/api",
                label: "API reference",
                body: "Callable transport, authorization, errors and rate limits.",
              },
              {
                href: "/docs/integrations",
                label: "Integration guide",
                body: "Connector setup, OAuth callback, allowlists and webhook verification.",
              },
              {
                href: "/docs/agents",
                label: "Agent guide",
                body: "Run contracts, registered tools, budgets and approvals.",
              },
            ].map((guide) => (
              <li key={guide.href}>
                <Link
                  href={guide.href}
                  className="flex h-full flex-col gap-1 rounded-md border border-line bg-surface p-3 transition-colors duration-fast hover:border-line-strong hover:bg-surface-secondary"
                >
                  <span className="text-label font-medium text-ink">{guide.label}</span>
                  <span className="text-caption text-ink-muted">{guide.body}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-8 grid gap-8 lg:grid-cols-[220px_1fr]">
          <nav aria-label="Documentation sections" className="lg:sticky lg:top-24 lg:self-start">
            <ul className="flex flex-wrap gap-1 lg:flex-col">
              {SECTIONS.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    className="block rounded-sm px-2 py-1.5 text-caption text-ink-muted transition-colors duration-fast hover:bg-surface-secondary hover:text-ink"
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="flex min-w-0 flex-col gap-10">
            <section id="overview" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Overview</h2>
              <p className="text-body text-ink-secondary">
                AURELITH is a hybrid intelligence operating environment: a Next.js App Router
                application with a local-first data layer (IndexedDB via Dexie), a cloud inference
                path over Firebase AI Logic, and a domain layer where every record, error and
                entitlement is schema-defined.
              </p>
              <p className="text-body text-ink-muted">
                The product is deliberately honest about capability. Cloud inference without
                configuration reports <code className="font-mono text-caption">CLOUD_MODEL_UNAVAILABLE</code>;
                local inference without a runtime reports{" "}
                <code className="font-mono text-caption">LOCAL_MODEL_NOT_READY</code>. No placeholder
                answer is ever generated.
              </p>
            </section>

            <section id="architecture" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Architecture</h2>
              <ul className="flex flex-col gap-2 text-body text-ink-secondary">
                <li>
                  <span className="font-mono text-caption text-ink">apps/web/src/app</span> — App
                  Router routes. Public surfaces are server components; the workspace shell and
                  domain surfaces are client components over IndexedDB.
                </li>
                <li>
                  <span className="font-mono text-caption text-ink">src/lib/domain</span> — Zod
                  schemas, the error taxonomy and the entitlement engine. No React, no browser APIs.
                </li>
                <li>
                  <span className="font-mono text-caption text-ink">src/lib/inference</span> — the
                  <code className="mx-1 font-mono text-caption">HybridInferenceClient</code> and its
                  two adapters. UI never calls a provider SDK directly.
                </li>
                <li>
                  <span className="font-mono text-caption text-ink">src/lib/db</span> — Dexie schema
                  and repositories. Every write is schema-parsed before persistence.
                </li>
                <li>
                  <span className="font-mono text-caption text-ink">src/styles</span> — the token
                  layers: primitives, semantic themes, Tailwind aliases.
                </li>
              </ul>
              <CodeBlock code={EXECUTION_EXAMPLE} language="ts" filename="inference.ts" />
            </section>

            <section id="configuration" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Configuration</h2>
              <p className="text-body text-ink-secondary">
                Copy the repository&apos;s <code className="font-mono text-caption">.env.example</code>{" "}
                to <code className="font-mono text-caption">apps/web/.env.local</code>. Next.js only
                reads env files inside the application directory. Empty Firebase values are a
                supported state: the workspace runs local-first and the header states it.
              </p>
              <CodeBlock code={ENV_EXAMPLE} language="bash" filename=".env.local" />
              <p className="text-body text-ink-muted">
                App Check uses reCAPTCHA Enterprise with the site key above. In development, register
                a debug token in the Firebase console before testing protected endpoints.
              </p>
            </section>

            <section id="design-system" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Design system</h2>
              <p className="text-body text-ink-secondary">
                Three layers. Primitives (
                <code className="font-mono text-caption">--palette-*</code>) never appear in
                components. Semantic tokens (
                <code className="font-mono text-caption">--color-background-*</code>,{" "}
                <code className="font-mono text-caption">--color-text-*</code>,{" "}
                <code className="font-mono text-caption">--color-action-*</code>,{" "}
                <code className="font-mono text-caption">--color-intelligence-*</code>) are rewritten
                per theme. Tailwind aliases expose them as{" "}
                <code className="font-mono text-caption">bg-surface</code>,{" "}
                <code className="font-mono text-caption">text-ink</code>,{" "}
                <code className="font-mono text-caption">border-line</code>.
              </p>
              <p className="text-body text-ink-muted">
                Themes: Obsidian Intelligence, Arctic Clarity, Midnight Graphite, Solar Meridian, Deep
                Aurora, High Contrast. Motion durations are tokens (
                <code className="font-mono text-caption">80 / 140 / 220 / 360 / 520ms</code>) and
                collapse to 1ms under the reduced-motion preference.
              </p>
              <p className="text-body text-ink-muted">
                Switch themes in the workspace header or at{" "}
                <Link href="/app/settings/themes" className="text-accent-ink underline-offset-4 hover:underline">
                  Settings → Themes
                </Link>
                . Press <Kbd>⌘</Kbd> <Kbd>K</Kbd> for search.
              </p>
            </section>

            <section id="errors" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Error taxonomy</h2>
              <p className="text-body text-ink-secondary">
                Thirty-seven stable codes, each with a title, plain-language explanation, recovery
                action and retryability. Codes are persisted in execution records and audit events,
                so they are treated as API surface.
              </p>
              <CodeBlock code={ERROR_EXAMPLE} language="ts" filename="error-handling.ts" />
            </section>

            <section id="security" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Security</h2>
              <ul className="flex flex-col gap-2 text-body text-ink-secondary">
                <li>Roles resolve to explicit permissions in a data-driven map; the UI never hardcodes a check.</li>
                <li>
                  Cloud requests carry App Check attestation when a site key is configured; the
                  server enforces it only when <code className="font-mono">AURELITH_ENFORCE_APP_CHECK</code>{" "}
                  is on, which production configuration requires.
                </li>
                <li>
                  A local-only policy refuses cloud and hybrid requests in the client router; the
                  server records provenance but does not enforce an egress policy.
                </li>
                <li>Payments unlock entitlements only when network, amount and verification agree.</li>
                <li>Security headers (nosniff, frame-deny, referrer policy, permissions policy) are set in next.config.ts.</li>
              </ul>
              <p className="text-body text-ink-muted">
                Server-side enforcement (Firestore rules, Cloud Functions authorisation) is not part
                of this phase; client checks are advisory until it lands.
              </p>
            </section>

            <section id="billing" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Billing</h2>
              <p className="text-body text-ink-secondary">
                Plan definitions, entitlement keys and payment schemas (fiat and on-chain) exist and
                are validated. No payment provider is connected in this phase: the pricing page says
                so, and no success state is fabricated.
              </p>
              <p className="text-body text-ink-muted">
                When connecting a provider, the settlement invariant is:{" "}
                <span className="font-mono text-caption">
                  intent.network === tx.network ∧ intent.amountMinor === tx.amountMinor ∧
                  tx.verification === &quot;verified&quot;
                </span>
                .
              </p>
            </section>

            <section id="status" className="flex scroll-mt-24 flex-col gap-3">
              <h2 className="text-section text-ink">Implementation status</h2>
              <p className="text-body text-ink-muted">
                Each row below names the module that implements it. Where a capability is absent, the
                product reports it as unavailable rather than rendering an empty success.
              </p>
              <div className="w-full overflow-x-auto rounded-md border border-line">
                <table className="w-full min-w-[40rem] border-collapse text-left text-body">
                  <caption className="sr-only">Implementation status by area</caption>
                  <thead className="border-b border-line bg-surface-secondary/60">
                    <tr>
                      <th scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                        Area
                      </th>
                      <th scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                        State
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {[
                      ["Local generation (with streaming)", "Implemented — src/lib/inference/local-adapter.ts via the browser Prompt API"],
                      ["Cloud generation", "Implemented — src/lib/inference/firebase-adapter.ts over Firebase AI Logic"],
                      ["Routing and fallback", "Implemented — src/lib/inference/router.ts, fallback.ts"],
                      ["Execution record", "Implemented — beginInferenceExecution / completeInferenceExecution"],
                      ["Knowledge ingestion", "Implemented — functions/src/knowledge (parse, chunk, embed)"],
                      ["Retrieval", "Implemented — lexical BM25 with semantic when embeddings exist; degraded mode reported"],
                      ["Agent runs", "Implemented — functions/src/modules/agent-runs.ts"],
                      ["Workflow runs", "Implemented — functions/src/workflows/runtime.ts"],
                      ["Server authorization and org administration", "Implemented — functions/src/lib/authz.ts, modules/organizations.ts, modules/roles.ts"],
                      ["Payment verification and settlement", "Implemented — functions/src/payments (EVM, Solana, fiat webhook)"],
                      ["Enterprise SSO", "Implemented for OIDC — functions/src/sso; SAML is out of scope for v1"],
                      ["REST /api/v1 façade", "Not deployed — docs/API_CONTRACTS.md is the target contract; the live wire surface is callables"],
                      ["Billing checkout", "Card checkout is not connected in this deployment — plan changes and crypto settlement are implemented server-side"],
                    ].map((row) => (
                      <tr key={row[0]}>
                        <th scope="row" className="px-3 py-2.5 text-label font-normal text-ink-secondary">
                          {row[0]}
                        </th>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">{row[1]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-body text-ink-muted">
                Continue to the{" "}
                <Link href="/app" className="inline-flex items-center gap-1 text-accent-ink underline-offset-4 hover:underline">
                  workspace <ArrowRight aria-hidden="true" className="size-3" />
                </Link>
                .
              </p>
            </section>
          </div>
        </div>
    </main>
  );
}
