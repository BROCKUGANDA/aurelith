const { chromium } = require("@playwright/test");
const path = require("node:path");
const OUT = path.join(process.env.DEMO_ROOT || path.join(__dirname, "..", "..", "artifacts", "demo"), "shots");
const targets = [
  ["organization", "/app/organization"],
  ["analytics", "/app/analytics"],
  ["tasks", "/app/tasks"],
  ["activity", "/app/activity"],
  ["models", "/app/models"],
  ["security-settings", "/app/settings/security"],
];
(async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  for (const [id, url] of targets) {
    await page.goto("http://localhost:3000" + url, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(2200);
    await page.screenshot({ path: path.join(OUT, id + ".png"), animations: "disabled" });
    console.log("captured", id);
  }
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
