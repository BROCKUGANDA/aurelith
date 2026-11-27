import { expect, test } from "@playwright/test";

/**
 * Settings and knowledge-index routes with no backend configured. Each route
 * must state the workspace requirement, and no page may claim a capability the
 * server does not have (cancel deletion, revoke-all sessions, similarity edges).
 */
const ROUTES = [
  { path: "/app/settings/profile", forbidden: ["Saved successfully"] },
  { path: "/app/settings/security", forbidden: ["Signed out everywhere"] },
  { path: "/app/settings/data", forbidden: ["Download ready", "Deletion cancelled"] },
  { path: "/app/settings/memory", forbidden: ["Memory cleared on the server"] },
  { path: "/app/knowledge/documents", forbidden: ["0 of 0 loaded"] },
  { path: "/app/knowledge/graph", forbidden: ["similar documents", "related documents"] },
] as const;

for (const route of ROUTES) {
  test(`${route.path} states the workspace requirement and invents nothing`, async ({ page }) => {
    await page.goto(route.path);
    await expect(page.getByText(/requires a workspace/i).first()).toBeVisible();
    for (const phrase of route.forbidden) {
      await expect(page.getByText(phrase, { exact: false })).toHaveCount(0);
    }
  });
}
