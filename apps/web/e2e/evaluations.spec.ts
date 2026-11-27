import { expect, test } from "@playwright/test";

test("evaluation dashboard reports measured data, denominators and uncertainty", async ({
  page,
}) => {
  await page.goto("/app/evaluations");
  await expect(page.getByRole("heading", { name: "Scientific evaluation" })).toBeVisible();
  await expect(page.getByText("40 total / 35 answerable")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Query-level distributions" })).toBeVisible();
  await expect(page.getByText("Mean 95% CI:").first()).toBeVisible();
  await expect(page.getByText(/Corpus SHA-256:/)).toBeVisible();
  await expect(page.getByText(/sampling variability—not product guarantees/)).toBeVisible();
});

test("metadata exposes icons and the social image", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute(
    "href",
    /symbol-64\.png|favicon\.ico/,
  );
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    "http://localhost:3000/og-card.png",
  );
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );
});

test("static component catalogue is reachable without a new dependency", async ({ page }) => {
  await page.goto("/app/evaluations/catalogue");
  await expect(page.getByRole("heading", { name: "Component catalogue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Primary action" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Scene palette contract" })).toBeVisible();
});
