import { expect, test } from "@playwright/test";

/** Public site navigation and crawl files. */

const FOOTER_DESTINATIONS = [
  { name: "Product overview", path: "/product", heading: /One environment for two kinds of intelligence/ },
  { name: "Architecture", path: "/architecture", heading: /Layers with one direction of dependency/ },
  { name: "Enterprise", path: "/enterprise", heading: /Governance you can read in the code/ },
  { name: "API reference", path: "/docs/api", heading: /API reference/ },
] as const;

test("public footer navigation reaches product, architecture, enterprise and the API reference", async ({
  page,
}) => {
  await page.goto("/");

  for (const destination of FOOTER_DESTINATIONS) {
    const footer = page.locator("footer");
    await footer.getByRole("link", { name: destination.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${destination.path}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(destination.heading);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  }
});

test("sitemap and robots describe the public surface", async ({ request }) => {
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  const xml = await sitemap.text();
  for (const path of ["/product", "/architecture", "/enterprise", "/docs/api", "/legal/privacy", "/legal/cookies"]) {
    expect(xml).toContain(`${path}</loc>`);
  }

  const robots = await request.get("/robots.txt");
  expect(robots.ok()).toBe(true);
  const text = await robots.text();
  expect(text).toContain("Sitemap:");
  expect(text).toContain("Disallow: /app");
  expect(text).toContain("Disallow: /admin");
});

test("unsubscribe route fails honestly without Firebase configuration", async ({ page }) => {
  await page.goto("/unsubscribe?token=invalid");
  await expect(page.getByText("Configuration required", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unsubscribe from digest email" })).toHaveCount(0);
});
