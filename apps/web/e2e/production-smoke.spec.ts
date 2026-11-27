import { expect, test } from "@playwright/test";

const email = process.env.AURELITH_SMOKE_EMAIL;
const password = process.env.AURELITH_SMOKE_PASSWORD;

test("production authenticated inference smoke", async ({ page }) => {
  test.setTimeout(180_000);
  test.skip(!email || !password, "AURELITH_SMOKE_EMAIL and AURELITH_SMOKE_PASSWORD are required");

  await page.goto("/auth/sign-in");
  await page.getByLabel("Email").fill(email ?? "");
  await page.getByLabel("Password").fill(password ?? "");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app(?:\/|$)/, { timeout: 60_000 });
  await expect(page.getByText("Local-first mode", { exact: false })).toHaveCount(0);

  await page.goto("/app/intelligence");
  await page.getByRole("button", { name: /Execution mode:/ }).click();
  await page.getByRole("menuitemcheckbox", { name: /Cloud only/ }).click();
  await page.getByLabel("Message", { exact: true }).fill("Reply with the single word: operational");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const answer = page.locator('[aria-label="Assistant message"]').last();
  await expect(answer).toBeVisible({ timeout: 120_000 });
  await expect(answer).toContainText("operational", { timeout: 120_000 });
  await expect(page.getByRole("alert").filter({ hasText: /unavailable|failed|denied/i })).toHaveCount(0);
});
