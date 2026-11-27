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
  title: "Getting started",
  description:
    "Run AURELITH locally in local-first mode, then add a Firebase project for cloud inference, sign-in and sync.",
};

const ENV_EXAMPLE = `# Copy to apps/web/.env.local — values from .env.example
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_FIREBASE_API_KEY=
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=
NEXT_PUBLIC_FIREBASE_PROJECT_ID=
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=
NEXT_PUBLIC_FIREBASE_APP_ID=

# Cloud inference (Firebase AI Logic)
NEXT_PUBLIC_FIREBASE_AI_MODEL=gemini-3.8-flash
NEXT_PUBLIC_FIREBASE_AI_LOCATION=us-central1

# App Check (optional at boot, required for production traffic)
NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY=`;

const COMMANDS = `# Install workspace dependencies (pnpm)
pnpm install

# Develop the web app
pnpm dev

# Gates, in the order CI runs them
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e   # builds first, then runs next start on port 3211`;

const FUNCTIONS_COMMANDS = `# Backend: compile, then run the emulators (auth, firestore, storage, functions)
cd functions
npm run build
npm run serve`;

export default function GettingStartedPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Documentation"
        title="Getting started"
        lead="AURELITH runs before it is configured. Start the web app with no environment file and you get a working local-first workspace; add a Firebase project when you want cloud inference, authentication and sync."
      >
        <p className="text-caption text-ink-muted">
          <Link href="/docs" className="text-accent-ink underline underline-offset-4">
            Documentation index
          </Link>
        </p>
      </PageIntro>

      <ContentSection
        id="local-first"
        title="1 · Run in local-first mode"
        description="No configuration is a supported state, not a broken one."
      >
        <CodeBlock language="bash" filename="terminal" code={COMMANDS} />
        <div className="mt-4">
          <Prose>
            <p>
              With empty <code className="font-mono text-caption">NEXT_PUBLIC_FIREBASE_*</code> values,{" "}
              <code className="font-mono text-caption">/app</code> renders a local demo banner that names
              the missing keys. Sign-in is disabled, records live in IndexedDB, and cloud inference
              fails with <code className="font-mono text-caption">CLOUD_MODEL_UNAVAILABLE</code> rather than
              inventing text.
            </p>
            <p>
              The end-to-end suite serves the production build on port{" "}
              <code className="font-mono text-caption">3211</code>. Run <code className="font-mono text-caption">pnpm build</code>{" "}
              before <code className="font-mono text-caption">pnpm test:e2e</code> if you invoke Playwright directly.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="configure"
        title="2 · Add Firebase"
        bordered
        description="Create a web app in a Firebase project, then fill these values."
      >
        <CodeBlock language="dotenv" filename="apps/web/.env.local" code={ENV_EXAMPLE} />
        <div className="mt-4">
          <Prose>
            <p>
              Firebase reads env files inside the application directory, so the file lives at{" "}
              <code className="font-mono text-caption">apps/web/.env.local</code>. Restart the dev server
              after changing it.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="backend"
        title="3 · Deploy the backend"
        description="Functions, rules and indexes deploy together; the callables validate their configuration at boot."
      >
        <CodeBlock language="bash" filename="terminal" code={FUNCTIONS_COMMANDS} />
        <div className="mt-4">
          <Prose>
            <p>
              The functions config requires <code className="font-mono text-caption">AURELITH_ENV</code> and a
              project id. In production it also refuses to boot with App Check enforcement disabled.
              See the <Link href="/security" className="text-accent-ink underline underline-offset-4">security posture</Link>{" "}
              for the full list of deployment controls.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection id="checks" title="4 · What to verify" bordered>
        <DataTable
          caption="First-run checks"
          columns={["Check", "Expected"]}
          rows={[
            ["Open /app with no Firebase", "Local demo banner; no sign-in form is rendered."],
            ["Send a cloud-mode prompt with no backend", "CLOUD_MODEL_UNAVAILABLE with a recovery step."],
            ["Open /onboarding", "Six-step wizard; step and answers persist locally."],
            ["Sign in with Firebase configured", "Session restored from Firebase Auth; workspace loads."],
            ["Call a protected route signed out", "A sign-in gate that states what was not loaded."],
          ]}
        />
      </ContentSection>

      <ContentSection id="orientation" title="Where things live">
        <PointList
          points={[
            {
              term: "apps/web/src/app",
              detail:
                "Routes. The (public) group carries marketing and documentation chrome; /app, /admin, /auth and /onboarding sit outside it.",
            },
            {
              term: "apps/web/src/lib/domain",
              detail: "Zod schemas, the error taxonomy, the entitlement engine and the plan catalog.",
            },
            {
              term: "apps/web/src/lib/inference",
              detail: "Capability probe, routing decision, local and cloud adapters.",
            },
            {
              term: "functions/src",
              detail:
                "Callables and triggers, grouped by module. functions/src/lib/callable.ts is the single wrapper.",
            },
            {
              term: "docs/",
              detail: "Engineering documentation: contracts, database shape, security model and performance notes.",
            },
            {
              term: "firestore.rules · storage.rules",
              detail: "Deny-by-default policies evaluated on every client read and write.",
            },
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/docs", label: "Documentation index" },
          { href: "/docs/api", label: "API reference" },
          { href: "/architecture", label: "Architecture" },
        ]}
      />

      <ClosingCta
        title="Open the workspace"
        body="It runs without configuration; the banner tells you exactly what is missing when it does."
        secondary={{ href: "/docs/api", label: "API reference" }}
      />
    </main>
  );
}
