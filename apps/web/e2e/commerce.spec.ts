import { expect, test } from "@playwright/test";

/**
 * Commerce surfaces with no signed-in workspace: every route must render an
 * honest gate — "requires a workspace" in local-first mode, "Sign-in required"
 * when Firebase is configured — and no surface may render money-movement success.
 */
const ROUTES = [
  "/app/billing",
  "/app/billing/plans",
  "/app/billing/payment-methods",
  "/app/billing/invoices",
  "/app/billing/crypto",
  "/app/subscription",
  "/app/entitlements",
  "/app/usage",
  "/app/notifications",
  "/app/settings/notifications",
] as const;

for (const route of ROUTES) {
  test(`${route} renders an honest gate and claims no success`, async ({ page }) => {
    await page.goto(route);

    const workspaceGate = page.getByText(/requires a workspace/i).first();
    const signInGate = page.getByText(/sign-in required/i).first();
    await expect(workspaceGate.or(signInGate)).toBeVisible();
    // No fabricated money movement: these phrases must never appear unqualified.
    for (const forbidden of ["Payment successful", "Payment confirmed", "Subscription upgraded"]) {
      await expect(page.getByText(forbidden, { exact: true })).toHaveCount(0);
    }
  });
}
