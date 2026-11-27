import { expect, test } from "@playwright/test";

test.describe("workspace smoke", () => {
  test("dashboard renders with real content and an honest empty state", async ({ page }) => {
    await page.goto("/app");

    await expect(page.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent conversations" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Primary" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Workspace" })).toBeVisible();

    // Metrics load from IndexedDB; the cards must settle to numbers, not errors.
    await expect(page.getByText("Stored in this browser")).toBeVisible();
    await expect(page.getByText("No conversations yet")).toBeVisible();
  });

  test("theme switching changes the html data-theme attribute", async ({ page }) => {
    await page.goto("/app");

    await expect(page.locator("html")).toHaveAttribute("data-theme", "obsidian-intelligence");

    await page.getByRole("button", { name: /Change theme/ }).click();
    await page.getByRole("menuitemcheckbox", { name: /Arctic Clarity/ }).click();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "arctic-clarity");

    // Persisted preference survives a reload with no flash of the default theme.
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "arctic-clarity");
  });

  test("command palette opens from the keyboard and lists navigation", async ({ page }) => {
    await page.goto("/app");
    await page.keyboard.press("ControlOrMeta+k");

    await expect(page.getByRole("dialog", { name: "Search AURELITH" })).toBeVisible();
    await expect(page.getByRole("option", { name: /Intelligence/ }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Search AURELITH" })).toBeHidden();
  });
});
