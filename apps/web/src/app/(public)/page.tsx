import Link from "next/link";
import type { Metadata } from "next";
import {
  Boxes,
  Cloud,
  Cpu,
  Database,
  FileCheck2,
  Fingerprint,
  Gauge,
  KeyRound,
  Layers,
  Lock,
  Split,
  Workflow,
} from "lucide-react";
import { OrbMount } from "@/components/marketing/orb-mount";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Hybrid intelligence, under your control",
  description:
    "AURELITH runs local and cloud models behind one interface, with agentic workflows, durable knowledge collections, and an execution record for every request.",
};

const PILLARS = [
  {
    icon: Cpu,
    title: "Local when it must stay private",
    body: "A local runtime keeps prompts and documents on the device. If no runtime is present, AURELITH says so — it never pretends a local answer exists.",
    accent: "var(--color-intelligence-local)",
  },
  {
    icon: Cloud,
    title: "Cloud when it must scale",
    body: "Firebase AI Logic provides Gemini inference. App Check attestation is sent when the deployment configures a site key and enforced when the callable layer enables it; model and execution source are recorded per request.",
    accent: "var(--color-intelligence-cloud)",
  },
  {
    icon: Split,
    title: "Hybrid by design",
    body: "One routing layer decides per request: local first, cloud as the fallback, and an explicit reason whenever neither can serve.",
    accent: "var(--color-intelligence-hybrid)",
  },
] as const;

const FEATURES = [
  {
    icon: Layers,
    title: "One design system, six themes",
    body: "Semantic tokens for surfaces, text, borders, actions, states and intelligence. High Contrast is a first-class theme, not a filter.",
  },
  {
    icon: Database,
    title: "Knowledge that persists",
    body: "Collections and document metadata live in IndexedDB, so the workspace keeps working through network loss.",
  },
  {
    icon: Boxes,
    title: "Versioned agents",
    body: "An agent cannot exist without an executable version. Capabilities are declared and checked, not implied by a prompt.",
  },
  {
    icon: Workflow,
    title: "Workflows with structure",
    body: "Ordered steps with per-step timeout and error policy. Invalid graphs are rejected before they are stored.",
  },
  {
    icon: Gauge,
    title: "Entitlements as data",
    body: "Plans map to entitlement keys. The UI asks the policy engine instead of hardcoding a plan check.",
  },
  {
    icon: FileCheck2,
    title: "An execution record",
    body: "Every inference stores status, latency, token usage and a taxonomy error code when it fails.",
  },
] as const;

const SECURITY = [
  { icon: Fingerprint, label: "App Check attestation on cloud calls when deployment enforcement is enabled" },
  { icon: KeyRound, label: "Role and permission policy per workspace" },
  {
    icon: Lock,
    label:
      "The client refuses cloud routing for local-only content; the server records provenance but does not enforce egress",
  },
] as const;

export default function HomePage() {
  return (
    <main id="main" tabIndex={-1}>
        <section className="relative overflow-hidden">
          <div className="mx-auto grid w-full max-w-[var(--layout-content)] items-center gap-8 px-4 pt-14 pb-10 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:pt-20">
            <div className="flex flex-col gap-6">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="accent" size="sm">
                  Hybrid intelligence
                </Badge>
                <Badge tone="outline" size="sm">
                  Local-first
                </Badge>
                <Badge tone="outline" size="sm">
                  Enterprise governance
                </Badge>
              </div>

              <h1 className="text-display text-ink">
                Intelligence that <span className="text-gradient">stays yours</span>.
              </h1>

              <p className="max-w-xl text-body text-ink-secondary sm:text-[17px]">
                AURELITH is an operating environment for work that cannot be reduced to a chat box:
                local models when privacy is non-negotiable, cloud models when scale is, and a single
                auditable surface over both.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/app"
                  className="inline-flex h-11 items-center gap-2 rounded-md bg-accent px-5 text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
                >
                  Open the workspace
                </Link>
                <Link
                  href="/pricing"
                  className="inline-flex h-11 items-center gap-2 rounded-md border border-line bg-surface-secondary px-5 text-label font-medium text-ink transition-colors duration-fast hover:bg-surface-elevated"
                >
                  Compare plans
                </Link>
              </div>

              <dl className="grid max-w-lg grid-cols-3 gap-3 border-t border-line-subtle pt-5">
                {[
                  { term: "Themes", detail: "6 token-complete" },
                  { term: "Error codes", detail: "37 classified" },
                  { term: "Storage", detail: "On-device first" },
                ].map((item) => (
                  <div key={item.term} className="flex flex-col">
                    <dt className="text-[11px] tracking-wide text-ink-muted uppercase">
                      {item.term}
                    </dt>
                    <dd className="text-body text-ink">{item.detail}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="relative">
              <OrbMount />
              <div className="pointer-events-none absolute inset-x-6 bottom-0 h-px bg-gradient-to-r from-transparent via-line-strong to-transparent" />
            </div>
          </div>
        </section>

        <section aria-labelledby="pillars" className="border-y border-line-subtle bg-surface-secondary/30">
          <div className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-12 sm:px-6">
            <h2 id="pillars" className="sr-only">
              Execution model
            </h2>
            <div className="grid gap-3 md:grid-cols-3">
              {PILLARS.map((pillar) => {
                const Icon = pillar.icon;
                return (
                  <Card key={pillar.title} variant="elevated" className="flex flex-col">
                    <CardHeader>
                      <span
                        aria-hidden="true"
                        className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary"
                      >
                        <Icon className="size-4" style={{ color: pillar.accent }} />
                      </span>
                      <CardTitle>{pillar.title}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-body text-ink-muted">{pillar.body}</p>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>
        </section>

        <section aria-labelledby="features" className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-14 sm:px-6">
          <div className="flex flex-col gap-2">
            <h2 id="features" className="text-title text-ink">
              Built as a system, not a wrapper
            </h2>
            <p className="max-w-2xl text-body text-ink-muted">
              Every capability is a first-class part of the environment: tokens, schemas, policy and
              persistence. When something is not implemented, the interface says so.
            </p>
          </div>

          <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;
              return (
                <Card key={feature.title} variant="interactive">
                  <CardHeader>
                    <span
                      aria-hidden="true"
                      className="mb-1 flex size-8 items-center justify-center rounded-sm border border-line bg-surface-secondary text-ink-muted"
                    >
                      <Icon className="size-4" />
                    </span>
                    <CardTitle className="text-body">{feature.title}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-caption text-ink-muted">{feature.body}</p>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>

        <section aria-labelledby="security" className="border-y border-line-subtle">
          <div className="mx-auto grid w-full max-w-[var(--layout-content)] gap-6 px-4 py-12 sm:px-6 lg:grid-cols-[1fr_1fr] lg:items-center">
            <div className="flex flex-col gap-3">
              <h2 id="security" className="text-section text-ink">
                Governance is not an add-on
              </h2>
              <p className="text-body text-ink-muted">
                Roles resolve to explicit permissions. Payments unlock entitlements only after
                network, amount and verification checks agree. Audit events carry the actor, outcome
                and correlation id.
              </p>
              <ul className="mt-2 flex flex-col gap-2">
                {SECURITY.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.label} className="flex items-center gap-2 text-body text-ink-secondary">
                      <Icon aria-hidden="true" className="size-4 text-accent-ink" />
                      {item.label}
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="surface-panel rounded-lg p-5">
              <p className="font-mono text-caption text-ink-muted">
                {"// execution record — one row per inference"}
              </p>
              <pre className="mt-2 overflow-x-auto font-mono text-caption leading-relaxed text-ink-secondary">
{`{
  "requestedMode": "hybrid",
  "resolvedSource": "cloud",
  "status": "succeeded",
  "model": "gemini-3.8-flash",
  "latencyMs": 1840,
  "tokenUsage": { "totalTokens": 612 },
  "errorCode": null
}`}
              </pre>
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-16 sm:px-6">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-elevated p-8 text-center sm:p-12">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-[0.08]"
              style={{ backgroundImage: "var(--gradient-primary)" }}
            />
            <h2 className="relative text-title text-ink">Start with a workspace, not a signup form.</h2>
            <p className="relative mx-auto mt-3 max-w-xl text-body text-ink-muted">
              The workspace opens immediately in local-first mode. Connect Firebase when you want
              cloud inference, sign-in and sync.
            </p>
            <div className="relative mt-6 flex flex-wrap items-center justify-center gap-2">
              <Link
                href="/app"
                className="inline-flex h-11 items-center rounded-md bg-accent px-5 text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
              >
                Open workspace
              </Link>
              <Link
                href="/docs#configuration"
                className="inline-flex h-11 items-center rounded-md border border-line bg-surface-secondary px-5 text-label font-medium text-ink transition-colors duration-fast hover:bg-surface-elevated"
              >
                Configuration guide
              </Link>
            </div>
          </div>
        </section>
    </main>
  );
}
