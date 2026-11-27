import { expect, test } from "@playwright/test";

/**
 * Keyboard contract. These assertions target the behaviours docs/ACCESSIBILITY.md
 * §3 lists as "no test": skip link, dialog focus trap/restore, palette arrows.
 */
test.describe("keyboard and focus", () => {
  test("skip link is the first stop and moves focus to the main landmark", async ({ page }) => {
    await page.goto("/app");

    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    await expect(focused).toHaveText("Skip to content");

    await page.keyboard.press("Enter");
    await expect
      .poll(async () => page.evaluate(() => document.activeElement?.id ?? ""))
      .toBe("main");
  });

  test("dialog traps focus, closes on Escape and restores the trigger", async ({ page }) => {
    await page.goto("/app/intelligence");

    const trigger = page.getByRole("button", { name: "New conversation" }).first();
    await trigger.focus();
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "New conversation" });
    await expect(dialog).toBeVisible();

    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => {
        const active = document.activeElement;
        const panel = document.querySelector('[role="dialog"]');
        return active !== null && panel !== null && panel.contains(active);
      });
      expect(inside, "focus escaped the dialog").toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("command palette moves its active option with arrow keys and closes on Escape", async ({
    page,
  }) => {
    await page.goto("/app");
    await page.keyboard.press("ControlOrMeta+k");

    const list = page.getByRole("listbox", { name: "Search results" });
    await expect(list).toBeVisible();

    await page.keyboard.press("ArrowDown");
    await expect(list.getByRole("option", { selected: true })).not.toHaveCount(0);

    await page.keyboard.press("ArrowDown");

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Search AURELITH" })).toBeHidden();
  });

  test("palette mode toggle switches to workspace search and Escape restores trigger focus", async ({
    page,
  }) => {
    await page.goto("/app");
    const trigger = page.getByRole("button", { name: /open search/i });
    await trigger.focus();
    await page.keyboard.press("ControlOrMeta+k");

    const modes = page.getByRole("group", { name: "Palette mode" });
    await expect(modes).toBeVisible();
    await expect(modes.getByRole("button", { name: "Commands" })).toHaveAttribute("aria-pressed", "true");

    await modes.getByRole("button", { name: "Search" }).click();
    await expect(modes.getByRole("button", { name: "Search" })).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByText("Search runs when you press Enter; typing alone sends no query."),
    ).toBeVisible();
    await expect(page.getByLabel("Search workspace records")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Search AURELITH" })).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
