import { expect, test } from "@playwright/test";

/**
 * Onboarding wizard behaviour against the production server.
 *
 * Each test gets a fresh browser context, so localStorage starts empty — the
 * resume assertions below can only pass because the wizard wrote the step key.
 */

test("onboarding resumes at the persisted step after reload", async ({ page }) => {
  await page.goto("/onboarding");
  await expect(page.getByText(/Step 1 of 6/)).toBeVisible();

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(/Step 2 of 6/)).toBeVisible();

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(/Step 3 of 6/)).toBeVisible();
  await expect(page).toHaveURL(/\/onboarding\?step=privacy$/);

  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("aurelith.onboarding.step")))
    .toBe("privacy");

  // Reload without a query string: resumption must come from the stored step.
  await page.goto("/onboarding");
  await expect(page.getByText(/Step 3 of 6/)).toBeVisible();
  await expect(page.getByText(/Step 1 of 6/)).toHaveCount(0);
});

test("onboarding honours ?step= and the device step settles on a real probe", async ({ page }) => {
  await page.goto("/onboarding?step=device");
  await expect(page.getByText(/Step 4 of 6/)).toBeVisible();

  // The WebGPU line must reach a terminal value whether or not the browser
  // exposes a GPU; "probing…" forever is the failure mode this guards.
  await expect(page.getByText(/^WebGPU: (available|unavailable|unknown \(probe failed\))/)).toBeVisible();
  await expect(
    page.getByText(/^On-device model: (available|downloadable|downloading|unavailable|unknown)/),
  ).toBeVisible();
  await expect(page.getByText(/probing/)).toHaveCount(0);

  // Re-check is a real probe, not a decorative button: it returns to a terminal state.
  await page.getByRole("button", { name: "Re-check" }).click();
  await expect(page.getByText(/^WebGPU: (available|unavailable|unknown \(probe failed\))/)).toBeVisible();
  await expect(page.getByText(/probing/)).toHaveCount(0);

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(/Step 5 of 6/)).toBeVisible();
});

test("skip records the dismissal and lands on the workspace", async ({ page }) => {
  await page.goto("/onboarding?step=integrations");
  await expect(page.getByText(/Step 5 of 6/)).toBeVisible();

  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).toHaveURL(/\/app$/);

  const flags = await page.evaluate(() => ({
    dismissed: window.localStorage.getItem("aurelith.onboarding.dismissed"),
    completed: window.localStorage.getItem("aurelith.onboarding.completed"),
  }));
  expect(flags).toEqual({ dismissed: "1", completed: "1" });

  // The workspace really rendered after the redirect, not a blank shell.
  await expect(page.getByText(/Local demo mode/)).toBeVisible();
});

test("finishing marks completion locally and enters the workspace", async ({ page }) => {
  await page.goto("/onboarding?step=integrations");
  await page.getByRole("button", { name: "Finish setup" }).click();

  await expect(page.getByText(/Step 6 of 6/)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem("aurelith.onboarding.completed")))
    .toBe("1");

  await page.getByRole("button", { name: "Enter workspace" }).click();
  await expect(page).toHaveURL(/\/app$/);
});
