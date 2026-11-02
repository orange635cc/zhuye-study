#!/usr/bin/env node
/* 功能演示（快节奏，给录屏用）：像自测那样把功能从头到尾点一遍
   用法：
     dist\逐页-win32-x64\逐页.exe --remote-debugging-port=9333
     node tools/demo.js
   不注入任何浮层，不改代码，就是「点、切、翻、传、导」。 */
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const APP_NAME = "逐页";
const root = process.cwd();
const outDir = path.join(root, "dist", APP_NAME + "-win32-x64");
const exe = path.join(outDir, APP_NAME + ".exe");
const pdf = path.join(root, "..", "往年军理题库.pdf");
const tmpPack = path.join(process.env.TEMP || root, "demo-share.zhuye");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (text) => console.log("· " + text);

(async () => {
  /* 优先接上「已经开着、带调试端口」的窗口，录屏时不会重启窗口；
     接不上才自己拉一个（启动约 5 秒）。 */
  let browser = await chromium.connectOverCDP("http://127.0.0.1:9333").catch(() => null);
  if (!browser) {
    spawnSync("taskkill", ["/F", "/IM", APP_NAME + ".exe"], { stdio: "ignore" });
    await sleep(1200);
    const child = spawn(exe, ["--remote-debugging-port=9333"], { detached: true, stdio: "ignore" });
    child.unref();
    for (let i = 0; i < 30 && !browser; i++) {
      await sleep(800);
      try { browser = await chromium.connectOverCDP("http://127.0.0.1:9333"); } catch {}
    }
  }
  if (!browser) { console.error("✗ 连不上应用"); process.exit(1); }

  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("127.0.0.1")) || ctx.pages()[0];
  await page.bringToFront();
  await page.waitForSelector(".book-spine", { timeout: 30000 });
  if (await page.$(".reader")) await page.click("[data-action=go-home]");

  const tap = async (selector, after = 280) => { await page.click(selector); await sleep(after); };
  const home = async (after = 420) => { await tap("[data-action=go-home]", after); };
  const has = (selector) => page.$(selector).then(Boolean);

  log("演示开始");
  await sleep(900);

  /* ---------- 1. Agent：目录 / 搜索 / 跳转 / 阅读 ---------- */
  await tap(".book-spine[data-book=agent]", 700);
  await page.waitForSelector(".chapter-link", { timeout: 15000 });
  await tap(".toc-toggle:not(.placeholder):not(.open)", 600);
  await page.click("#toc-search");
  await page.type("#toc-search", "工具", { delay: 60 });
  await sleep(700);
  await page.fill("#toc-search", "");
  await sleep(400);
  await tap(".toc-sub-link", 900);
  if (await has("[data-action=step-next]")) await tap("[data-action=step-next]");
  if (await has("[data-action=step-next]")) await tap("[data-action=step-next]");
  if (await has("[data-action=toc-expand-all]")) await tap("[data-action=toc-expand-all]", 600);

  /* ---------- 2. 图解 + AI 画图 ---------- */
  await tap(".reader-tab[data-tab=visual]", 900);
  await page.waitForSelector("#diagram-host", { timeout: 15000 });
  log("AI 画流程图");
  await page.click("[data-action=make-diagram][data-style=flowchart]");
  try {
    await page.waitForSelector(".diagram-box svg, .diagram-fail, .diagram-status.error", { timeout: 180000 });
  } catch {}
  await sleep(1200);

  /* ---------- 3. 要点卡片 ---------- */
  await tap(".reader-tab[data-tab=cards]", 900);

  /* ---------- 4. AI 助教提问 ---------- */
  try {
    if ((await has(".ai-panel.hidden-panel")) && (await has("#ai-toggle"))) await tap("#ai-toggle", 700);
    await page.waitForSelector(".ai-suggestions button", { state: "visible", timeout: 8000 });
    await sleep(500);
    await page.click(".ai-suggestions button");
    await sleep(1200);
    await page.waitForFunction(() => document.querySelectorAll("#ai-messages .message").length >= 2, { timeout: 120000 });
    await sleep(1600);
  } catch (error) {
    console.log("· AI 助教这一步跳过：" + error.message.split("\n")[0]);
  }

  /* ---------- 5. 军理课：时间轴 / 环形图 / 刷题 / 错题本 ---------- */
  await home();
  await tap(".book-spine[data-book=military]", 700);
  await page.waitForSelector(".reader", { timeout: 15000 });
  await tap(".reader-tab[data-tab=visual]", 700);
  await page.waitForSelector(".day-card", { timeout: 15000 });
  await sleep(1500);
  if (await has(".day-card")) { await page.locator(".day-card").nth(3).click(); await sleep(900); }
  await tap(".reader-tab[data-tab=read]", 700);
  await page.waitForSelector("[data-action=reveal-answer]", { timeout: 15000 });
  await page.click("[data-action=reveal-answer]");
  await sleep(900);
  if (await has("[data-action=mark-unknown]")) await tap("[data-action=mark-unknown]", 700);
  await tap(".reader-tab[data-tab=visual]", 1200);
  await tap("[data-action=open-wrong-review]", 900);
  await home();

  /* ---------- 6. 新增书籍：上传 PDF → 刷题模式 ---------- */
  const known = await page.$$eval(".book-spine", (e) => e.map((x) => x.dataset.book));
  await tap("[data-action=open-import]", 500);
  await page.waitForSelector(".import-dialog", { timeout: 15000 });
  await page.setInputFiles("#import-file", pdf);
  await page.waitForSelector(".import-modes", { timeout: 30000 });
  await sleep(700);
  await page.click(".mode-choice[data-mode=quiz]");
  await sleep(500);
  log("开始制作（解析 PDF，稍等）");
  await page.click("[data-action=start-import]");
  await page.waitForFunction(() => !document.querySelector(".import-dialog"), { timeout: 240000 });
  await sleep(700);
  await home();
  const newId = (await page.$$eval(".book-shelf[data-shelf=quiz] .book-spine", (e) => e.map((x) => x.dataset.book)))
    .find((id) => !known.includes(id));

  /* ---------- 7. 打开新书刷一题 ---------- */
  if (newId) {
    await tap(".book-spine[data-book=" + newId + "]", 700);
    await page.waitForSelector("[data-action=reveal-answer]", { timeout: 20000 });
    await page.click("[data-action=reveal-answer]");
    await sleep(900);
    if (await has("[data-action=mark-known]")) await tap("[data-action=mark-known]", 600);
    await home();
  }

  /* ---------- 8. 导出成分享包 + 导入书籍包 ---------- */
  log("导出成 .zhuye 分享包");
  const exported = await fetch("http://127.0.0.1:5177/api/export/" + newId);
  fs.writeFileSync(tmpPack, Buffer.from(await exported.arrayBuffer()));
  await sleep(400);
  log("导入书籍包");
  try {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 20000 }),
      page.click("[data-action=open-install]"),
    ]);
    await chooser.setFiles(tmpPack);
  } catch (error) {
    console.log("· 导入没弹文件选择器：" + error.message);
  }
  await sleep(2500);
  await home();
  const copyId = (await page.$$eval(".book-spine", (e) => e.map((x) => x.dataset.book)))
    .filter((id) => !known.includes(id) && id !== newId)[0];
  if (copyId) {
    await tap(".book-spine[data-book=" + copyId + "]", 700);
    await page.waitForSelector(".reader", { timeout: 15000 });
    await sleep(500);
    await home();
  }

  /* ---------- 9. 删除导入的副本 ---------- */
  if (copyId) {
    log("删除导入的副本");
    page.once("dialog", (d) => d.accept());
    await page.click(".book-tools button[data-action=delete-book][data-book=" + copyId + "]");
    await sleep(1000);
  }

  /* ---------- 10. 收尾：点「导出书」弹出另存为 ---------- */
  log("点「导出书」→ 另存为对话框");
  await sleep(300);
  await page.click(".book-tools button[data-action=export-book][data-book=" + newId + "]");
  await sleep(1500);

  console.log("");
  console.log("演示结束。最后那个「另存为」窗口点保存，就是个 .zhuye 分享包。");
  process.exit(0);
})();
