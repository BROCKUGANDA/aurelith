import { expect, test, type Page } from "@playwright/test";

/**
 * Routing surface behaviour. Runs against the production server with no Firebase
 * configuration and no on-device model, so every assertion here is about the
 * honest unavailable path — not a mocked success.
 */
async function createThread(page: Page) {
  await page.getByRole("button", { name: "New conversation" }).first().click();
  await page
    .getByRole("dialog", { name: "New conversation" })
    .getByRole("button", { name: "Create" })
    .click();
}

test.describe("routing badge and honest local state", () => {
  test("badge reflects the selected execution policy", async ({ page }) => {
    await page.goto("/app/intelligence");

    await expect(page.getByText("Local demo mode", { exact: true })).toBeVisible();
    await expect(page.getByText("policy: Auto")).toBeVisible();

    // Mode controls live in the thread header, so a thread must exist first.
    await createThread(page);

    await page.getByRole("radio", { name: "Cloud" }).click();
    await expect(page.getByText("policy: Cloud only")).toBeVisible();

    await page.getByRole("radio", { name: "Local" }).click();
    await expect(page.getByText("policy: Local only")).toBeVisible();
  });

  test("local-only reports the on-device model as not ready instead of answering", async ({
    page,
  }) => {
    await page.goto("/app/intelligence");

    // Create a thread so the composer is enabled.
    await createThread(page);

    await page.getByRole("radio", { name: "Local" }).click();
    await page.getByRole("textbox", { name: "Message" }).fill("Summarise the workspace state.");
    await page.getByRole("button", { name: "Send" }).click();

    const errorState = page.getByRole("alert").filter({ hasText: "LOCAL_MODEL_NOT_READY" });
    await expect(errorState.first()).toBeVisible();
    await expect(errorState.first()).toContainText("Local model not ready");

    // Nothing was fabricated: no assistant bubble appears.
    await expect(page.getByRole("article", { name: "Assistant message" })).toHaveCount(0);
  });
});
