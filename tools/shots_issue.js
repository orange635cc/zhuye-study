#!/usr/bin/env node
/* 投稿截图：起一个本地 Chrome，按投稿要求把图拍全
   用法：先 node server.js（端口见下），再 node tools/shots_issue.js
   输出：..\投稿截图\NN-*.png */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE || "http://127.0.0.1:5199";
const root = process.cwd();
const pdf = path.join(root, "..", "往年军理题库.pdf");
const outDir = path.join(root, "..", "投稿截图");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (t) => console.log("· " + t);

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1460, height: 900 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => console.log("  ! pageerror: " + e.message));
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForSelector(".book-spine", { timeout: 30000 });
  await sleep(900);

  let n = 0;
  const shot = async (label) => {
    n += 1;
    const name = String(n).padStart(2, "0") + "-" + label + ".png";
    await sleep(420);
    await page.screenshot({ path: path.join(outDir, name), animations: "disabled" });
    log("拍照 " + name);
    return name;
  };
  const tap = async (sel, after = 420) => { await page.click(sel); await sleep(after); };
  const home = async (after = 650) => { await tap("[data-action=go-home]", after); };
  const has = (sel) => page.$(sel).then(Boolean);

  await shot("书架首页");

  /* 学习模式 */
  await tap(".book-spine[data-book=agent]", 950);
  await page.waitForSelector(".chapter-link", { timeout: 20000 });
  if (await has(".toc-toggle:not(.placeholder):not(.open)")) await tap(".toc-toggle:not(.placeholder):not(.open)", 700);
  await shot("学习模式-分步骤阅读与细分目录");
  await page.click("#toc-search");
  await page.type("#toc-search", "工具", { delay: 50 });
  await sleep(900);
  await shot("目录搜索与定位");
  await page.fill("#toc-search", "");
  await sleep(500);
  if (await has(".toc-sub-link")) await tap(".toc-sub-link", 1100);
  if (await has("[data-action=step-next]")) await tap("[data-action=step-next]", 600);

  await tap(".reader-tab[data-tab=visual]", 1100);
  await page.waitForSelector("#diagram-host", { timeout: 20000 });
  await sleep(900);
  await shot("图解-本节结构图");

  log("等 AI 画流程图…");
  await page.click("[data-action=make-diagram][data-style=flowchart]");
  try { await page.waitForSelector(".diagram-box svg, .diagram-fail", { timeout: 180000 }); } catch {}
  await sleep(1600);
  await shot("AI图解-自动生成流程图");

  await tap(".reader-tab[data-tab=cards]", 1100);
  await shot("要点卡片-一步一张");

  try {
    if ((await has(".ai-panel.hidden-panel")) && (await has("#ai-toggle"))) await tap("#ai-toggle", 700);
    await page.waitForSelector(".ai-suggestions button", { state: "visible", timeout: 10000 });
    await page.click(".ai-suggestions button");
    await page.waitForFunction(() => document.querySelectorAll("#ai-messages .message").length >= 2, { timeout: 150000 });
    await sleep(2600);
    await shot("AI助教-结合当前章节问答");
  } catch (e) { log("AI 助教这步跳过：" + e.message.split("\n")[0]); }

  /* 刷题模式 */
  await home();
  await tap(".book-spine[data-book=military]", 950);
  await page.waitForSelector("[data-action=reveal-answer]", { timeout: 20000 });
  await page.click("[data-action=reveal-answer]");
  await sleep(900);
  await shot("刷题模式-显示答案");
  if (await has("[data-action=mark-unknown]")) await tap("[data-action=mark-unknown]", 900);
  await tap(".reader-tab[data-tab=visual]", 1300);
  await page.waitForSelector(".day-card", { timeout: 20000 });
  await sleep(1300);
  await shot("军理课-7天冲刺与掌握情况");
  if (await has("[data-action=open-wrong-review]")) {
    await tap("[data-action=open-wrong-review]", 1300);
    await shot("错题本");
  }
  await home();

  /* 新增书籍 */
  const before = await page.$$eval(".book-spine", (e) => e.map((x) => x.dataset.book));
  await tap("[data-action=open-import]", 700);
  await page.waitForSelector(".import-dialog", { timeout: 20000 });
  await page.setInputFiles("#import-file", pdf);
  await page.waitForSelector(".import-modes", { timeout: 40000 });
  await sleep(800);
  await page.click(".mode-choice[data-mode=quiz]");
  await sleep(700);
  await shot("新增书籍-上传自己的PDF");
  log("开始制作（解析 PDF）…");
  await page.click("[data-action=start-import]");
  await sleep(1600);
  await shot("新增书籍-自动解析中");
  await page.waitForFunction(() => !document.querySelector(".import-dialog"), { timeout: 300000 });
  await sleep(1000);
  await shot("新增书籍-生成完成的书架");

  const newId = (await page.$$eval(".book-shelf[data-shelf=quiz] .book-spine", (e) => e.map((x) => x.dataset.book)))
    .find((id) => !before.includes(id));

  if (newId) {
    await tap(".book-spine[data-book=" + newId + "]", 950);
    await page.waitForSelector("[data-action=reveal-answer]", { timeout: 30000 });
    await page.click("[data-action=reveal-answer]");
    await sleep(900);
    await shot("新书-立刻可刷题");
    await home();
    const r = await fetch(BASE + "/api/book/" + newId, { method: "DELETE" });
    log("清理演示新建的书 " + newId + " -> " + r.status);
  }

  console.log("\n共 " + n + " 张，输出：" + outDir);
  await browser.close();
})();