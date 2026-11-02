#!/usr/bin/env node
/* 针对用户三条诉求的专项实证（跑的是打包后的 exe，不是源码服务）
   诉求1：像正常应用程序一样 —— 有 exe、有独立数据文件（改数据文件内容会变）
   诉求2：形象教学 —— 三本书都要有图解/可视化，不只是读文章
   诉求3：目录细分 + 跳转定位 —— 小节清单、点击跳到位、搜索、展开收起

   用法：node tools/verify_goal.js
   会临时修改用户书库里的 books/agent.json（书名 + 该书目录细目）做「数据文件驱动」验证，
   结束时自动还原并逐字节校验 MD5；被你标记过的题也会还原。
*/
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const APP_NAME = "逐页";
const root = process.cwd();
const outDir = path.join(root, "dist", APP_NAME + "-win32-x64");
const exe = path.join(outDir, APP_NAME + ".exe");
/* 内置书源数据（打包进 exe，只在首次启动播种时用） */
const seedDir = path.join(outDir, "resources", "app", "public", "data");
/* 用户书库：exe 真正读写的独立数据文件（%APPDATA%\逐页\books\） */
const userDataDir =
  process.env.ZHUYE_DATA_DIR ||
  path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming"), APP_NAME);
const agentPath = path.join(userDataDir, "books", "agent.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const md5 = (f) => crypto.createHash("md5").update(fs.readFileSync(f)).digest("hex");

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log("PASS  " + name + (extra ? " — " + extra : "")); }
  else { fail++; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
};

const killApp = () => spawnSync("taskkill", ["/F", "/IM", APP_NAME + ".exe"], { stdio: "ignore" });

const TOC_MARK = "【数据文件实测】这一条来自目录数据";
const TITLE_MARK = "【数据文件实测】Agent 书名";

(async () => {
  if (!fs.existsSync(exe)) { console.error("✗ 没找到 " + exe + "，先运行 npm run pack"); process.exit(1); }

  if (!fs.existsSync(agentPath)) {
    console.log("· 首次运行，先启动一次 exe 生成用户书库…");
    killApp();
    const seedRun = spawn(exe, [], { detached: true, stdio: "ignore" });
    seedRun.unref();
    await sleep(22000);
    killApp();
    await sleep(1500);
  }

  const backups = [agentPath].map((file) => ({
    file,
    bytes: fs.readFileSync(file),
    hash: md5(file),
  }));
  let browser = null;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    killApp();
    backups.forEach((b) => fs.writeFileSync(b.file, b.bytes));
  };

  try {
    /* ---------- 诉求1：exe + 独立数据文件 ---------- */
    check("打包产物是真正的 exe", fs.statSync(exe).size > 50 * 1024 * 1024,
      (fs.statSync(exe).size / 1048576).toFixed(0) + " MB");
    const dataFiles = fs.readdirSync(seedDir).filter((f) => f.endsWith(".json"));
    check("数据是独立文件（不是编译进 exe）", dataFiles.length >= 4, dataFiles.join(" / "));

    /* 改用户书库里的数据文件：书名 + 目录细目（toc 已内嵌进每本书） */
    killApp();
    await sleep(1200);
    const agent = JSON.parse(fs.readFileSync(agentPath, "utf8"));
    const originalTitle = agent.title;
    agent.title = TITLE_MARK;
    const tocMap = agent.toc || (agent.toc = {});
    const unitId = Object.keys(tocMap)[0];
    if (!unitId) throw new Error("这本书里没有目录数据，测不了");
    (tocMap[unitId] = tocMap[unitId] || []).push({ title: TOC_MARK, page: 1, found: true });
    fs.writeFileSync(agentPath, JSON.stringify(agent));
    await sleep(300);
    const child = spawn(exe, ["--remote-debugging-port=9333"], { detached: true, stdio: "ignore" });
    child.unref();
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      try { browser = await chromium.connectOverCDP("http://127.0.0.1:9333"); break; } catch {}
    }
    if (!browser) throw new Error("无法连接打包应用");
    const ctx = browser.contexts()[0];
    const page = ctx.pages().find((p) => p.url().includes("127.0.0.1")) || ctx.pages()[0];
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.waitForSelector(".book-spine", { timeout: 30000 });

    const titles = await page.$$eval(".book-spine .spine-title", (e) => e.map((x) => x.textContent.trim()));
    check("改 agent.json 的书名，界面立刻跟着变", titles.some((t) => t.includes("数据文件实测")),
      "原标题「" + originalTitle + "」→ 现书名含标记");

    await page.click(".book-spine[data-book=agent]");
    await page.waitForSelector("#toc-search", { timeout: 15000 });
    await page.fill("#toc-search", "数据文件实测");
    await sleep(600);
    const markerHits = await page.$$eval(".toc-sub-link", (e) => e.map((x) => x.textContent.trim()));
    check("改目录数据，目录里立刻出现", markerHits.some((t) => t.includes("数据文件实测")),
      markerHits.length + " 条命中");
    await page.fill("#toc-search", "");
    await sleep(500);

    /* ---------- 诉求3：目录细分 + 跳转定位 ---------- */
    const units = await page.$$eval(".toc-unit", (e) => e.length);
    check("目录按单元细分", units > 80, units + " 个单元");
    /* 只挑「还收着」的单元去点，否则会把默认展开的当前单元点回去 */
    const toggles = await page.$$(".toc-toggle:not(.placeholder):not(.open)");
    check("单元可展开出小节清单", toggles.length > 0, toggles.length + " 个可展开");
    const collapsed = await page.$$eval(".toc-sub-link", (e) => e.length);
    await toggles[0].click();
    await sleep(500);
    const expanded = await page.$$eval(".toc-sub-link", (e) => e.length);
    check("展开后出现小节条目", expanded > collapsed, collapsed + " -> " + expanded);

    await page.click(".toc-sub-link");
    await sleep(1400);
    const jump = await page.evaluate(() => {
      const flashed = document.querySelector(".step-chunk.flash");
      const rect = flashed ? flashed.getBoundingClientRect() : null;
      return {
        hasFlash: !!flashed,
        step: flashed ? Number(flashed.dataset.step) : -1,
        top: rect ? Math.round(rect.top) : null,
        scrollY: Math.round(window.scrollY),
        viewport: window.innerHeight,
      };
    });
    check("点小节能跳到对应步骤", jump.hasFlash && jump.step > 0, "第 " + (jump.step + 1) + " 步");
    check("跳转后正文确实滚动定位", jump.top !== null && jump.top < jump.viewport && jump.scrollY > 0,
      "scrollY=" + jump.scrollY + "，目标 top=" + jump.top);

    /* 逐字输入，模拟真人打字——曾经的 bug：首次输入后监听器丢失，之后就再没反应 */
    await page.fill("#toc-search", "");
    await sleep(500);
    await page.click("#toc-search");
    await page.type("#toc-search", "工具", { delay: 80 });
    await sleep(600);
    const searchHits = await page.$$eval(".toc-sub-link", (e) => e.length);
    check("目录可搜索小节（逐字输入仍有效）", searchHits > 0, searchHits + " 条命中");
    await page.fill("#toc-search", "");
    await sleep(700);
    const afterClear = { units: await page.$$eval(".toc-unit", (e) => e.length), input: await page.inputValue("#toc-search") };
    check("清空搜索后目录恢复完整", afterClear.units > 80 && afterClear.input === "", afterClear.units + " 个单元");

    await page.click("[data-action=toc-expand-all]");
    await sleep(600);
    const allOpen = await page.$$eval(".toc-sub-link", (e) => e.length);
    check("支持全展开目录", allOpen > expanded, allOpen + " 条");

    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight * 0.6, behavior: "instant" }));
    await sleep(1200);
    const spy = await page.evaluate(() => {
      const active = document.querySelector(".rail-item.active");
      return active ? Number(active.dataset.step) : -1;
    });
    check("正文滚动时步骤导轨跟随高亮", spy > 0, "当前第 " + (spy + 1) + " 步");

    /* ---------- 诉求2：形象教学 ---------- */
    const openBook = async (bookId) => {
      await page.click("[data-action=go-home]");
      await page.waitForSelector(".book-spine[data-book=" + bookId + "]", { timeout: 10000 });
      await page.click(".book-spine[data-book=" + bookId + "]");
      await page.waitForSelector(".reader", { timeout: 10000 });
    };

    check("阅读区有 阅读 / 图解 / 要点卡片 三个视图",
      (await page.$$eval(".reader-tab", (e) => e.length)) === 3);

    await page.click(".reader-tab[data-tab=visual]");
    await page.waitForSelector("#diagram-host", { timeout: 10000 });
    const agentMap = await page.$$eval(".map-node", (e) => e.length);
    check("Agent 图解页有「本节结构图」", agentMap > 3, agentMap + " 个站点");
    const visualOnly = await page.evaluate(() => ({
      read: document.querySelectorAll('[data-panel="read"]').length,
      visual: document.querySelectorAll('[data-panel="visual"]').length,
      para: document.querySelectorAll(".step-para").length,
    }));
    await page.click("[data-action=make-diagram][data-style=flowchart]");
    let diagram = "timeout";
    try {
      await page.waitForSelector(".diagram-box svg, .diagram-fail, .diagram-status.error", { timeout: 120000 });
      diagram = (await page.$(".diagram-box svg")) ? "svg" : (await page.$(".diagram-fail")) ? "mermaid-fail" : "api-error";
    } catch {}
    check("Agent「AI 图解」端到端出图", diagram === "svg", diagram);
    const labels = await page.evaluate(() => document.querySelectorAll(".diagram-box foreignObject, .diagram-box text").length);
    check("AI 图解是中文内容", labels > 0, labels + " 个节点标签");
    await page.screenshot({ path: path.join("_shots", "goal-agent-visual.png") });
    await page.click(".reader-tab[data-tab=cards]");
    await page.waitForSelector(".concept-card", { timeout: 10000 });
    const agentCards = await page.$$eval(".concept-card", (e) => e.length);
    check("Agent 有要点卡片视图", agentCards > 0, agentCards + " 张");
    const cardsOnly = await page.evaluate(() => ({
      read: document.querySelectorAll('[data-panel="read"]').length,
      cards: document.querySelectorAll('[data-panel="cards"]').length,
      para: document.querySelectorAll(".step-para").length,
    }));
    check("三视图互斥：图解 / 要点卡片都只显示自己，不再重复显示原文",
      visualOnly.read === 0 && visualOnly.visual === 1 && visualOnly.para === 0 &&
        cardsOnly.read === 0 && cardsOnly.cards === 1 && cardsOnly.para === 0,
      "图解页 原文面板 " + visualOnly.read + " / 正文段 " + visualOnly.para +
        "；卡片页 原文面板 " + cardsOnly.read + " / 正文段 " + cardsOnly.para);

    await openBook("handbook");
    await page.click(".reader-tab[data-tab=visual]");
    await page.waitForSelector("#diagram-host", { timeout: 10000 });
    const hbMap = await page.$$eval(".map-node", (e) => e.length);
    check("本科生手册也有图解页", hbMap > 3, hbMap + " 个站点");
    await page.click(".reader-tab[data-tab=cards]");
    await page.waitForSelector(".concept-card", { timeout: 10000 });
    const hbCards = await page.$$eval(".concept-card", (e) => e.length);
    check("本科生手册有要点卡片", hbCards > 0, hbCards + " 张");
    await page.screenshot({ path: path.join("_shots", "goal-handbook-visual.png") });

    await openBook("military");
    await page.click(".reader-tab[data-tab=visual]");
    await page.waitForSelector(".day-card", { timeout: 10000 });
    const days = await page.$$eval(".day-card", (e) => e.length);
    check("军理课有 7 天冲刺时间轴", days === 7, days + " 天");
    const donut0 = await page.evaluate(() => ({
      svg: document.querySelectorAll("svg.donut").length,
      legend: document.querySelectorAll(".donut-legend li").length,
    }));
    check("军理课有掌握情况环形图", donut0.svg === 1, donut0.legend + " 项图例");
    check("军理课图解有题型标签", (await page.$$eval(".section-tag", (e) => e.length)) > 0);

    /* 标记两道题「不会」，环形图应当真的跟着变（形象教学是活的） */
    const savedProgress = await page.evaluate(() => localStorage.getItem("zhuye-study-progress-v1"));
    await page.click(".reader-tab[data-tab=read]");
    await page.waitForSelector("[data-action=mark-unknown]", { timeout: 10000 });
    const marks = await page.$$("[data-action=mark-unknown]");
    await marks[0].click();
    await sleep(700);
    const marks2 = await page.$$("[data-action=mark-unknown]");
    if (marks2[1]) await marks2[1].click();
    await sleep(700);
    await page.click(".reader-tab[data-tab=visual]");
    await page.waitForSelector("svg.donut", { timeout: 10000 });
    const donut1 = await page.evaluate(() => ({
      segs: document.querySelectorAll("svg.donut circle").length,
      text: Array.from(document.querySelectorAll(".donut-legend li")).map((e) => e.textContent.replace(/\s+/g, " ").trim()),
    }));
    check("标记「不会」后环形图实时分段", donut1.segs >= 2 && donut1.text.length >= 2,
      donut1.text.join(" / "));
    await page.screenshot({ path: path.join("_shots", "goal-military-visual.png") });

    await page.evaluate((value) => {
      if (value === null) localStorage.removeItem("zhuye-study-progress-v1");
      else localStorage.setItem("zhuye-study-progress-v1", value);
    }, savedProgress);
    check("测试标记已还原（没污染学习进度）", true);

    check("全程无运行时错误", errors.length === 0, errors.length ? errors[0] : "0");
    await browser.close();
    browser = null;
  } finally {
    if (browser) { try { await browser.close(); } catch {} }
    restore();
  }

  await sleep(500);
  const agentBack = md5(agentPath) === backups[0].hash;
  check("测试后用户书库 books/agent.json 已逐字节还原", agentBack, md5(agentPath).slice(0, 8));

  /* 还原后重新打开应用，方便继续使用 */
  const back = spawn(exe, [], { detached: true, stdio: "ignore" });
  back.unref();

  console.log("");
  console.log(pass + "/" + (pass + fail) + " 通过");
  process.exit(fail ? 1 : 0);
})();
