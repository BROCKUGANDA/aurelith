import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Automated accessibility gate.
 *
 * Fails on any `serious` or `critical` axe violation and prints the rule id with
 * every target selector so a regression names its element. `moderate`/`minor`
 * findings are reported but do not fail: they are tracked, not silently ignored.
 */

/*
 * Every route that renders real UI. Knowledge/documents/agents are server-backed;
 * in this environment Firebase is unconfigured, so they render the explicit
 * WorkspaceRequired state. That is a real rendered state — not a fake page — and
 * it is what a signed-out visitor sees. Detail routes are audited with synthetic
 * ids because seeding Firestore requires a deployed backend.
 */
const ROUTES = [
  { path: "/", name: "marketing" },
  { path: "/pricing", name: "pricing" },
  { path: "/docs", name: "docs" },
  { path: "/app", name: "dashboard" },
  { path: "/app/intelligence", name: "intelligence" },
  { path: "/app/knowledge", name: "knowledge" },
  { path: "/app/knowledge/collection-demo", name: "knowledge-collection" },
  { path: "/app/documents/document-demo", name: "document" },
  { path: "/app/agents", name: "agents" },
  { path: "/app/agents/agent-demo", name: "agent-detail" },
  { path: "/app/workflows", name: "workflows" },
  { path: "/app/workflows/builder", name: "workflow-builder" },
  { path: "/app/workflows/workflow-demo", name: "workflow-detail" },
  { path: "/app/billing", name: "billing" },
  { path: "/app/billing/plans", name: "billing-plans" },
  { path: "/app/billing/payment-methods", name: "billing-payment-methods" },
  { path: "/app/billing/invoices", name: "billing-invoices" },
  { path: "/app/billing/crypto", name: "billing-crypto" },
  { path: "/app/subscription", name: "subscription" },
  { path: "/app/entitlements", name: "entitlements" },
  { path: "/app/usage", name: "usage" },
  { path: "/app/notifications", name: "notifications" },
  { path: "/app/voice", name: "voice" },
  { path: "/app/capture", name: "capture" },
  { path: "/app/activity", name: "activity" },
  { path: "/app/executions", name: "executions" },
  { path: "/app/executions/execution-demo", name: "execution-detail" },
  { path: "/app/executions/history", name: "execution-history" },
  { path: "/app/models", name: "models" },
  { path: "/app/models/registry", name: "model-registry" },
  { path: "/app/models/compare", name: "model-compare" },
  { path: "/app/tasks", name: "tasks" },
  { path: "/app/projects", name: "projects" },
  { path: "/app/projects/project-demo", name: "project-detail" },
  { path: "/app/organization", name: "organization" },
  { path: "/app/organization/members", name: "organization-members" },
  { path: "/app/organization/roles", name: "organization-roles" },
  { path: "/app/organization/teams", name: "organization-teams" },
  { path: "/app/organization/policies", name: "organization-policies" },
  { path: "/app/organization/audit", name: "organization-audit" },
  { path: "/app/organization/danger", name: "organization-danger" },
  { path: "/app/integrations", name: "integrations" },
  { path: "/app/integrations/catalog", name: "integrations-catalog" },
  { path: "/app/integrations/int_demo", name: "integration-detail" },
  { path: "/app/integrations/callback", name: "integration-callback" },
  { path: "/app/settings/notifications", name: "notification-prefs" },
  { path: "/app/settings/themes", name: "themes" },
  { path: "/app/settings/privacy", name: "privacy" },
  { path: "/app/settings/profile", name: "settings-profile" },
  { path: "/app/settings/security", name: "settings-security" },
  { path: "/app/settings/data", name: "settings-data" },
  { path: "/app/settings/memory", name: "settings-memory" },
  { path: "/app/knowledge/documents", name: "knowledge-documents" },
  { path: "/app/knowledge/graph", name: "knowledge-graph" },
  { path: "/app/search", name: "search" },
  { path: "/admin", name: "admin-overview" },
  { path: "/admin/tenants", name: "admin-tenants" },
  { path: "/admin/tenants/tenant-demo", name: "admin-tenant-detail" },
  { path: "/admin/users", name: "admin-users" },
  { path: "/admin/incidents", name: "admin-incidents" },
  { path: "/admin/configuration", name: "admin-configuration" },
  { path: "/onboarding", name: "onboarding-profile" },
  { path: "/onboarding?step=preferences", name: "onboarding-preferences" },
  { path: "/onboarding?step=privacy", name: "onboarding-privacy" },
  { path: "/onboarding?step=device", name: "onboarding-device" },
  { path: "/onboarding?step=integrations", name: "onboarding-integrations" },
  { path: "/onboarding?step=complete", name: "onboarding-complete" },
  { path: "/product", name: "product" },
  { path: "/product/intelligence", name: "product-intelligence" },
  { path: "/product/agents", name: "product-agents" },
  { path: "/product/knowledge", name: "product-knowledge" },
  { path: "/product/workflows", name: "product-workflows" },
  { path: "/product/security", name: "product-security" },
  { path: "/how-it-works", name: "how-it-works" },
  { path: "/architecture", name: "architecture" },
  { path: "/integrations", name: "public-integrations" },
  { path: "/enterprise", name: "enterprise" },
  { path: "/security", name: "public-security" },
  { path: "/privacy", name: "public-privacy" },
  { path: "/about", name: "about" },
  { path: "/contact", name: "contact" },
  { path: "/terms", name: "terms" },
  { path: "/legal/privacy", name: "legal-privacy" },
  { path: "/legal/cookies", name: "legal-cookies" },
  { path: "/docs/getting-started", name: "docs-getting-started" },
  { path: "/docs/api", name: "docs-api" },
  { path: "/docs/integrations", name: "docs-integrations" },
  { path: "/docs/agents", name: "docs-agents" },
  { path: "/auth/sso", name: "sso" },
  { path: "/auth/sign-in", name: "sign-in" },
  { path: "/auth/sign-up", name: "sign-up" },
  { path: "/auth/recover", name: "recover" },
  { path: "/auth/verify", name: "verify" },
  { path: "/not-found", name: "not-found" },
] as const;

/**
 * Disabled rules and why. Keep this list empty unless a rule cannot apply to the
 * page under test; "it was noisy" is not a reason.
 */
const DISABLED_RULES: readonly { id: string; reason: string }[] = [];

// Serial: axe is CPU-heavy and the pages share one server; parallel runs starved
// the heaviest route and produced 60s timeouts that looked like violations.
test.describe.configure({ mode: "serial", timeout: 90_000 });

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] as const;

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  // Fonts and the theme attribute settle after hydration; axe would otherwise
  // measure fallback metrics or the pre-boot palette.
  // Bounded: a stalled font request must not consume the whole test budget.
  await page.evaluate(
    () => Promise.race([document.fonts.ready.then(() => undefined), new Promise((resolve) => setTimeout(resolve, 3_000))]),
  );
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-theme"));
}

for (const route of ROUTES) {
  test(`axe: ${route.name} (${route.path})`, async ({ page }) => {
    await page.goto(route.path);
    await settle(page);

    let builder = new AxeBuilder({ page }).withTags([...WCAG_TAGS]);
    if (DISABLED_RULES.length > 0) {
      builder = builder.disableRules(DISABLED_RULES.map((rule) => rule.id));
    }

    const results = await builder.analyze();
    const blocking = results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );

    for (const violation of blocking) {
      for (const node of violation.nodes) {
        const data = node.any
          .map((check) => (check.data === undefined ? "" : JSON.stringify(check.data)))
          .filter((entry) => entry.length > 0)
          .join(" ");
        console.log(
          `[axe] ${route.path} ${violation.id} (${violation.impact}) :: ${node.target.join(" ")} :: ${data} :: ${node.html.slice(0, 160)}`,
        );
      }
    }

    const advisory = results.violations.filter(
      (violation) => violation.impact !== "serious" && violation.impact !== "critical",
    );
    for (const violation of advisory) {
      console.log(`[axe:advisory] ${route.path} ${violation.id} (${violation.impact ?? "n/a"})`);
    }

    expect(
      blocking.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.map((node) => node.target.join(" ")),
      })),
      `serious/critical axe violations on ${route.path}`,
    ).toEqual([]);
  });
}
