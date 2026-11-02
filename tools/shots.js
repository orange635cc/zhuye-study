const { chromium } = require("playwright");
const shot = (page, name) => page.screenshot({ path: `_shots/${name}.png` });

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1500, height: 960 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const out = {};

  await page.goto("http://127.0.0.1:5177/", { waitUntil: "networkidle" });
  await page.waitForSelector(".book-spine", { timeout: 20000 });
  out.cards = await page.$$eval(".book-spine", (els) => els.length);

  /* 1. 首页 */
  await page.waitForTimeout(500);
  await shot(page, "study-home");

  /* 2. Agent：展开细分目录 */
  await page.click(".book-spine[data-book=agent]");
  await page.waitForSelector(".toc-toggle:not(.placeholder)", { timeout: 10000 });
  out.tocUnits = await page.$$eval(".toc-unit", (e) => e.length);
  await page.click(".toc-toggle:not(.placeholder)");
  await page.waitForTimeout(400);
  out.tocSubVisible = await page.$$eval(".toc-sub-link", (e) => e.length);
  await shot(page, "study-toc");

  /* 3. 目录搜索 */
  await page.fill("#toc-search", "工具");
  await page.waitForTimeout(400);
  out.searchHits = await page.$$eval(".toc-sub-link", (e) => e.length);
  await page.fill("#toc-search", "");
  await page.waitForTimeout(300);

  /* 4. 跳转定位 */
  await page.click(".toc-sub-link");
  await page.waitForTimeout(900);
  out.flashed = await page.$$eval(".flash", (e) => e.length);
  out.scrolled = await page.evaluate(() => window.scrollY > 0);

  /* 5. 图解页（含 AI 画图） */
  await page.click(".reader-tab[data-tab=visual]");
  await page.waitForSelector("#diagram-host", { timeout: 10000 });
  out.mapNodes = await page.$$eval(".map-node", (e) => e.length);
  await page.click("[data-action=make-diagram][data-style=mindmap]");
  await page.waitForSelector(".diagram-box svg, .diagram-fail, .diagram-status.error", { timeout: 120000 });
  await page.waitForTimeout(1200);
  const dg = await page.evaluate(() => {
    const svg = document.querySelector(".diagram-box svg");
    if (!svg) return { fail: (document.querySelector(".diagram-fail") || document.querySelector(".diagram-status") || {}).textContent };
    const r = svg.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), labels: document.querySelectorAll("foreignObject, text").length };
  });
  out.mindmap = dg;
  await shot(page, "study-diagram");

  /* 6. 要点卡片 */
  await page.click(".reader-tab[data-tab=cards]");
  await page.waitForSelector(".concept-card", { timeout: 10000 });
  out.cards2 = await page.$$eval(".concept-card", (e) => e.length);
  await page.waitForTimeout(300);
  await shot(page, "study-cards");

  /* 7. 军理课：时间轴 + 环形图 */
  await page.click("[data-action=go-home]");
  await page.waitForSelector(".book-spine[data-book=military]", { timeout: 10000 });
  await page.click(".book-spine[data-book=military]");
  await page.waitForSelector(".reader", { timeout: 10000 });
  await page.click(".reader-tab[data-tab=visual]");
  await page.waitForSelector(".day-card, .donut", { timeout: 10000 }).catch(() => {});
  out.days = await page.$$eval(".day-card", (e) => e.length);
  out.donut = await page.$$eval(".donut path, .donut circle", (e) => e.length).catch(() => 0);
  out.examPill = await page.$eval(".exam-pill, .countdown", (e) => e.textContent.trim()).catch(() => "n/a");
  await page.waitForTimeout(400);
  await shot(page, "study-military");

  /* 8. 本科生手册 */
  await page.click("[data-action=go-home]");
  await page.waitForSelector(".book-spine[data-book=handbook]", { timeout: 10000 });
  await page.click(".book-spine[data-book=handbook]");
  await page.waitForSelector(".reader", { timeout: 10000 });
  await page.waitForTimeout(500);
  await shot(page, "study-handbook");

  out.errors = errors.length;
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})();
