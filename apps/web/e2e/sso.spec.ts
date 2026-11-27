import { expect, test } from "@playwright/test";

/**
 * Password sign-in versus enforced SSO.
 *
 * The notice path needs a configured backend: with no Firebase configuration the
 * sign-in route renders the configuration-required state, so there is no form to
 * gate and no callable to answer. That test therefore skips in local demo mode
 * and runs in any deployment (or CI job) that supplies the web config, where the
 * callable response is stubbed at the network layer.
 */

const FIREBASE_ENV_KEYS = [
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET",
  "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
] as const;

const configured = FIREBASE_ENV_KEYS.every((key) => (process.env[key] ?? "").trim() !== "");

test("an enforced-domain address shows the SSO notice instead of the password form", async ({ page }) => {
  test.skip(
    !configured,
    "Requires a Firebase-configured build; local demo mode renders the configuration-required state instead of the form.",
  );

  await page.route("**/checkPasswordAuthAllowed", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ result: { allowed: false, orgSlug: "acme", reason: "sso_enforced" } }),
    });
  });

  await page.goto("/auth/sign-in");
  await page.getByLabel("Email").fill("person@enforced.example");
  await page.getByLabel("Password").fill("not-a-real-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByText("Single sign-on required")).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continue with SSO" })).toHaveAttribute(
    "href",
    "/auth/sso?email=person%40enforced.example",
  );
});

test("sign-in states the configuration requirement instead of rendering a form", async ({ page }) => {
  test.skip(configured, "Only meaningful in local demo mode, where Firebase is unconfigured.");
  await page.goto("/auth/sign-in");
  await expect(page.getByText("Firebase is not configured")).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveCount(0);
});
