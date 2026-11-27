import Link from "next/link";
import { Logo } from "@/components/brand/Logo";

const GROUPS = [
  {
    title: "Product",
    links: [
      { href: "/product", label: "Product overview" },
      { href: "/product/intelligence", label: "Intelligence" },
      { href: "/product/agents", label: "Agents" },
      { href: "/product/knowledge", label: "Knowledge" },
      { href: "/product/workflows", label: "Workflows" },
      { href: "/product/security", label: "Product security" },
    ],
  },
  {
    title: "Platform",
    links: [
      { href: "/how-it-works", label: "How it works" },
      { href: "/architecture", label: "Architecture" },
      { href: "/integrations", label: "Integrations" },
      { href: "/enterprise", label: "Enterprise" },
      { href: "/security", label: "Security posture" },
      { href: "/privacy", label: "Privacy overview" },
    ],
  },
  {
    title: "Resources",
    links: [
      { href: "/docs", label: "Documentation" },
      { href: "/docs/getting-started", label: "Getting started" },
      { href: "/docs/api", label: "API reference" },
      { href: "/docs/integrations", label: "Integration guide" },
      { href: "/docs/agents", label: "Agent guide" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/contact", label: "Contact" },
      { href: "/pricing", label: "Pricing" },
      { href: "/app", label: "Open workspace" },
      { href: "/auth/sign-in", label: "Sign in" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/terms", label: "Terms" },
      { href: "/legal/privacy", label: "Privacy policy" },
      { href: "/legal/cookies", label: "Cookie notice" },
    ],
  },
] as const;

export function PublicFooter() {
  return (
    <footer className="border-t border-line-subtle">
      <div className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-10 sm:px-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Logo variant="symbol" height={24} />
              <span className="font-display text-[13px] font-semibold tracking-[0.16em] text-ink">
                AURELITH
              </span>
            </div>
            <p className="max-w-sm text-caption text-ink-muted">
              A hybrid intelligence operating environment by AI Azimara. Local inference where
              privacy is non-negotiable, cloud inference where scale is.
            </p>
          </div>
          <p className="text-[11px] text-ink-muted md:text-right">
            © {new Date().getFullYear()} AI Azimara. All rights reserved.
          </p>
        </div>

        <div className="mt-8 grid grid-cols-2 gap-6 border-t border-line-subtle pt-8 sm:grid-cols-3 lg:grid-cols-5">
          {GROUPS.map((group) => (
            <nav key={group.title} aria-label={group.title} className="flex flex-col gap-2">
              <h2 className="text-label font-medium text-ink-secondary">{group.title}</h2>
              <ul className="flex flex-col gap-1.5">
                {group.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="text-caption text-ink-muted underline-offset-4 transition-colors duration-fast hover:text-ink hover:underline"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
    </footer>
  );
}
