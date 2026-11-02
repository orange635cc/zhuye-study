const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const DIR = path.join(process.cwd(), "_shots");
const shot = (page, name) => page.screenshot({ path: path.join(DIR, name + ".png") });

async function openAgent11(page) {
  await page.goto("http://127.0.0.1:5177/", { waitUntil: "networkidle" });
  await page.waitForSelector(".book-spine");
  await page.waitForTimeout(400);
  await shot(page, "new-home");
  await page.click(".book-spine[data-book=agent]");
  await page.waitForSelector(".chapter-link");
  const links = page.locator(".chapter-link");
  for (let i = 0; i < (await links.count()); i += 1) {
    if (((await links.nth(i).textContent()) || "").includes("1.1 ")) {
      await links.nth(i).click();
      break;
    }
  }
  await page.waitForSelector(".step-chunk");
  await page.waitForTimeout(500);
}

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });

  const page = await browser.newPage({ viewport: { width: 1500, height: 960 } });
  await openAgent11(page);
  await shot(page, "new-read");
  await page.click('[data-tab="visual"]');
  await page.waitForSelector(".map-node");
  await page.waitForTimeout(500);
  await shot(page, "new-visual");
  await page.click('[data-tab="cards"]');
  await page.waitForSelector(".concept-card");
  await page.waitForTimeout(500);
  await shot(page, "new-cards");

  const tall = await browser.newPage({ viewport: { width: 1500, height: 1500 } });
  await openAgent11(tall);
  await shot(tall, "new-read-tall");

  await browser.close();
  console.log("shots -> _shots/new-*.png");
})();
