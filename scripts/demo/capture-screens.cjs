/* Captures real hosted AURELITH screens for the HyperFrames demo composition. */
const { chromium } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.env.DEMO_BASE_URL || "https://aurelith.aiazimara.com";
const OUT = path.join(process.env.DEMO_ROOT || path.join(__dirname, "..", "..", "artifacts", "demo"), "shots");
fs.mkdirSync(OUT, { recursive: true });

const targets = [
  { id: "landing", url: "/", scrolls: [0, 900, 1800] },
  { id: "product-intelligence", url: "/product/intelligence", scrolls: [0, 850] },
  { id: "workspace", url: "/app", scrolls: [0] },
  { id: "intelligence", url: "/app/intelligence", scrolls: [0] },
  { id: "knowledge", url: "/app/knowledge", scrolls: [0] },
  { id: "agents", url: "/app/agents", scrolls: [0] },
  { id: "workflows", url: "/app/workflows", scrolls: [0] },
  { id: "admin", url: "/app/admin", scrolls: [0] },
  { id: "themes", url: "/app/settings/themes", scrolls: [0] },
  { id: "security", url: "/security", scrolls: [0] },
];

(async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  for (const target of targets) {
    try {
      await page.goto(BASE + target.url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(2500);
      for (const [index, y] of target.scrolls.entries()) {
        if (y > 0) {
          await page.evaluate((offset) => window.scrollTo(0, offset), y);
          await page.waitForTimeout(900);
        }
        const name = `${target.id}${target.scrolls.length > 1 ? `-${index + 1}` : ""}.png`;
        await page.screenshot({ path: path.join(OUT, name), animations: "disabled" });
        console.log("captured", name);
      }
    } catch (error) {
      console.error("failed", target.id, error.message);
    }
  }
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
