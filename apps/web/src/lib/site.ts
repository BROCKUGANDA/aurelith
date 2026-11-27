/**
 * Canonical public-site facts. One module so the sitemap, robots file and pages
 * cannot drift on the origin or the contact mailbox.
 */

/** Same resolved origin the root layout publishes as `metadataBase`. */
export const SITE_URL = process.env["NEXT_PUBLIC_APP_URL"] ?? "http://localhost:3000";

/**
 * Support mailbox. Deployments override the default by setting
 * `NEXT_PUBLIC_CONTACT_EMAIL`; the contact page tells the reader which one is shown.
 */
export const CONTACT_EMAIL = process.env["NEXT_PUBLIC_CONTACT_EMAIL"] ?? "hello@aiazimara.com";

export interface PublicRoute {
  readonly path: string;
  readonly priority: number;
  readonly changeFrequency: "weekly" | "monthly" | "yearly";
}

/** Every indexable public route. Workspace, admin, auth and onboarding stay out. */
export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { path: "/", priority: 1, changeFrequency: "weekly" },
  { path: "/product", priority: 0.9, changeFrequency: "monthly" },
  { path: "/product/intelligence", priority: 0.8, changeFrequency: "monthly" },
  { path: "/product/agents", priority: 0.8, changeFrequency: "monthly" },
  { path: "/product/knowledge", priority: 0.8, changeFrequency: "monthly" },
  { path: "/product/workflows", priority: 0.8, changeFrequency: "monthly" },
  { path: "/product/security", priority: 0.8, changeFrequency: "monthly" },
  { path: "/how-it-works", priority: 0.8, changeFrequency: "monthly" },
  { path: "/architecture", priority: 0.8, changeFrequency: "monthly" },
  { path: "/integrations", priority: 0.8, changeFrequency: "monthly" },
  { path: "/enterprise", priority: 0.8, changeFrequency: "monthly" },
  { path: "/security", priority: 0.8, changeFrequency: "monthly" },
  { path: "/privacy", priority: 0.6, changeFrequency: "yearly" },
  { path: "/pricing", priority: 0.9, changeFrequency: "monthly" },
  { path: "/docs", priority: 0.9, changeFrequency: "weekly" },
  { path: "/docs/getting-started", priority: 0.8, changeFrequency: "monthly" },
  { path: "/docs/api", priority: 0.8, changeFrequency: "monthly" },
  { path: "/docs/integrations", priority: 0.7, changeFrequency: "monthly" },
  { path: "/docs/agents", priority: 0.7, changeFrequency: "monthly" },
  { path: "/about", priority: 0.5, changeFrequency: "yearly" },
  { path: "/contact", priority: 0.5, changeFrequency: "yearly" },
  { path: "/terms", priority: 0.3, changeFrequency: "yearly" },
  { path: "/legal/privacy", priority: 0.3, changeFrequency: "yearly" },
  { path: "/legal/cookies", priority: 0.3, changeFrequency: "yearly" },
] as const;
