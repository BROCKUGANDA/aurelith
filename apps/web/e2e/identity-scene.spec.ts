import { expect, test } from "@playwright/test";

/**
 * The 3D identity panel on /app. No backend is configured in this suite, so the
 * scene must render the resting state and say so in words; WebGL absence must
 * fall back to the static emblem without breaking the workspace.
 */
test("the identity scene exposes its state in words and keeps the textual indicator", async ({ page }) => {
  await page.goto("/app");
  const scene = page.getByRole("img", { name: /^Identity scene/ }).first();
  await expect(scene).toBeVisible();
  await expect(scene).toHaveAttribute("aria-label", /at rest|No execution has run/i);
  await expect(page.getByLabel(/Execution mode:/).first()).toBeVisible();
});

test("WebGL absence renders the static emblem and a visible note", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  });
  await page.goto("/app");
  await expect(page.getByText(/WebGL is unavailable/i).first()).toBeVisible();
  await expect(page.getByRole("img", { name: /^Identity scene/ }).first()).toBeVisible();
});

test("reduced motion renders a static scene and says why", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app");
  await expect(page.getByText(/Reduced motion is on/i).first()).toBeVisible();
});

test("the visual QA preview mode is labelled as not live state", async ({ page }) => {
  await page.goto("/app?scene=preview");
  await expect(page.getByText(/Preview mode — visual QA only/i)).toBeVisible();
  await expect(page.getByRole("img", { name: /^Preview: Identity scene/ }).first()).toBeVisible();
});
