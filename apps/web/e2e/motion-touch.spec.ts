import { expect, test } from "@playwright/test";

/**
 * Motion and touch-target gates.
 *
 * - Reduced motion must remove the marketing WebGL orb entirely, not merely slow
 *   it down. `data-motion-mode` is the deterministic marker.
 * - Coarse pointers must reach 44px; fine pointers keep the 32/40px density.
 */
test.describe("reduced motion", () => {
  test("the marketing orb is replaced by a static block", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");

    const orb = page.locator("[data-motion-mode]").first();
    await expect(orb).toHaveAttribute("data-motion-mode", "static");
    await expect(page.locator("canvas")).toHaveCount(0);
  });

  test("the orb animates when motion is allowed", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");

    const orb = page.locator("[data-motion-mode]").first();
    await expect(orb).toHaveAttribute("data-motion-mode", "animated");
  });

  test("the user preference overrides the OS setting", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/app/settings/themes");

    await page.getByRole("radio", { name: "Reduced" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced");
  });
});

test.describe("touch targets", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("coarse pointers get 44px minimum controls", async ({ page }) => {
    await page.goto("/app");

    const search = page.getByRole("button", { name: /Open search/ });
    const box = await search.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    const navigation = page.getByRole("button", { name: /Open navigation/ });
    const navBox = await navigation.boundingBox();
    expect(navBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(navBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
