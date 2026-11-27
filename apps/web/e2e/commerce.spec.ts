import { expect, test } from "@playwright/test";

/**
 * Commerce surfaces with no backend configured: every route must state that a
 * workspace is required, and no surface may render money-movement success.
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
  test(`${route} states the workspace requirement and claims no success`, async ({ page }) => {
    await page.goto(route);

    await expect(page.getByText(/requires a workspace/i).first()).toBeVisible();
    // No fabricated money movement: these phrases must never appear unqualified.
    for (const forbidden of ["Payment successful", "Payment confirmed", "Subscription upgraded"]) {
      await expect(page.getByText(forbidden, { exact: true })).toHaveCount(0);
    }
  });
}
