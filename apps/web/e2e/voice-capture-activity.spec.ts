import { expect, test } from "@playwright/test";

/**
 * Voice, capture and activity with no backend configured. Every surface must
 * state the workspace requirement and must not fabricate a transcript,
 * notification or audio player.
 */
const ROUTES = [
  { path: "/app/voice", forbidden: ["Transcript", "Recording saved"] },
  { path: "/app/capture", forbidden: ["Indexed", "Uploaded"] },
  { path: "/app/activity", forbidden: ["No notifications", "No audit events yet"] },
] as const;

for (const route of ROUTES) {
  test(`${route.path} states the workspace requirement and fabricates nothing`, async ({ page }) => {
    await page.goto(route.path);
    await expect(page.getByText(/requires a workspace/i).first()).toBeVisible();
    for (const phrase of route.forbidden) {
      await expect(page.getByText(phrase, { exact: false })).toHaveCount(0);
    }
  });
}
