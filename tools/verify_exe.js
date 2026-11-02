#!/usr/bin/env node
/* 验证打包后的 exe：启动 -> CDP 连入 -> 断言核心功能 + 真实 AI 画图 -> 截图 -> 关闭
   运行前请确保 dist 已打包，且旧实例未在运行。
   用法：node tools/verify_exe.js
*/
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const APP_NAME = "逐页";
const exe = path.join(process.cwd(), "dist", APP_NAME + "-win32-x64", APP_NAME + ".exe");
if (!fs.existsSync(exe)) {
  console.error("✗ 没找到 " + exe + "，先运行 npm run pack");
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 现场造一本小书，验证打包后的应用也能自己「新增书籍」 */
const sampleMd = path.join(os.tmpdir(), "verify-exe-book.md");
fs.writeFileSync(
  sampleMd,
  [
    "# 打包验证小书",
    "",
    "## 第一章 用途说明",
    "",
    "这一章用来验证打包后的应用能不能自己造书。正文需要写得足够长，否则会被当成空章节丢掉。",
    "如果这一段看得见，说明上传、抽取、切章、落盘这一整条链路都是通的。",
    "",
    "### 第一节 更细一层",
    "",
    "细节内容也要够长一些，方便验证章节切分与要点卡片是否正常生成。",
    "",
  ].join("\n"),
  "utf8"
);

(async () => {
  /* 先清掉上一次残留的实例：单实例锁会让新进程直接退出，测试就跑到旧窗口上去了 */
  try {
    spawnSync("taskkill", ["/F", "/IM", APP_NAME + ".exe"], { stdio: "ignore" });
    await sleep(800);
  } catch {
    // ignore
  }
  const child = spawn(exe, ["--remote-debugging-port=9333"], { detached: true, stdio: "ignore" });
  child.unref();
  let browser = null;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try { browser = await chromium.connectOverCDP("http://127.0.0.1:9333"); break; } catch {}
  }
  if (!browser) { console.error("✗ 无法连接打包应用"); process.exit(1); }

  const out = { pass: 0, fail: 0 };
  const check = (name, ok, extra) => {
    if (ok) { out.pass++; console.log("PASS  " + name + (extra ? " — " + extra : "")); }
    else { out.fail++; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
  };

  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes("127.0.0.1")) || ctx.pages()[0];
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.waitForSelector(".book-spine", { timeout: 30000 });

  check("窗口标题正确", (await page.title()).includes("逐页"), await page.title());
  check("首页三本书卡", (await page.$$eval(".book-spine", (e) => e.length)) === 3);
  check("倒计时存在", (await page.$("#exam-pill")) !== null);

  await page.click(".book-spine[data-book=agent]");
  await page.waitForSelector(".toc-toggle:not(.placeholder)", { timeout: 15000 });
  const units = await page.$$eval(".toc-unit", (e) => e.length);
  check("细分目录已加载", units > 80, units + " 个单元");
  /* 上次运行可能把「当前单元」留成展开状态（localStorage 现在端口固定后会留存），只点收起的那个 */
  await page.click(".toc-toggle:not(.placeholder):not(.open)");
  await sleep(400);
  const subs = await page.$$eval(".toc-sub-link", (e) => e.length);
  check("小节条目可展开", subs > 0, subs + " 条");
  await page.click(".toc-sub-link");
  await sleep(800);
  check("点击小节可跳转定位", (await page.$$eval(".flash", (e) => e.length)) === 1);
  await page.fill("#toc-search", "工具");
  await sleep(400);
  const hits = await page.$$eval(".toc-sub-link", (e) => e.length);
  check("目录搜索可用", hits > 0, hits + " 条命中");
  await page.fill("#toc-search", "");
  await sleep(300);

  await page.click(".reader-tab[data-tab=visual]");
  await page.waitForSelector("#diagram-host", { timeout: 10000 });
  const mapNodes = await page.$$eval(".map-node", (e) => e.length);
  check("结构图渲染", mapNodes > 0, mapNodes + " 个节点");

  await page.click("[data-action=make-diagram][data-style=mindmap]");
  let diagram = "timeout";
  try {
    await page.waitForSelector(".diagram-box svg, .diagram-fail, .diagram-status.error", { timeout: 120000 });
    diagram = (await page.$(".diagram-box svg")) ? "svg" : (await page.$(".diagram-fail")) ? "mermaid-fail" : "api-error";
  } catch {}
  check("AI 画图端到端出图", diagram === "svg", diagram);
  if (diagram === "svg") {
    const box = await page.evaluate(() => {
      const svg = document.querySelector(".diagram-box svg");
      return { h: Math.round(svg.getBoundingClientRect().height), labels: document.querySelectorAll(".diagram-box foreignObject, .diagram-box text").length };
    });
    check("图解含中文节点", box.labels > 0, box.labels + " 个标签");
  }
  await page.screenshot({ path: path.join("_shots", "exe-diagram.png") });

  await page.click(".reader-tab[data-tab=cards]");
  await page.waitForSelector(".concept-card", { timeout: 10000 });
  const cards = await page.$$eval(".concept-card", (e) => e.length);
  check("要点卡片渲染", cards > 0, cards + " 张");

  await page.click("[data-action=go-home]");
  await page.waitForSelector(".book-spine[data-book=military]", { timeout: 10000 });
  await page.click(".book-spine[data-book=military]");
  await page.waitForSelector(".reader", { timeout: 10000 });
  await page.click(".reader-tab[data-tab=visual]");
  await sleep(600);
  const days = await page.$$eval(".day-card", (e) => e.length);
  check("军理课 7 天时间轴", days === 7, days + " 天");
  await page.screenshot({ path: path.join("_shots", "exe-military.png") });

  await page.click("[data-action=go-home]");
  await page.waitForSelector(".book-shelf", { timeout: 10000 });
  check("首页分成两个书架", (await page.$$eval(".book-shelf", (e) => e.length)) === 2);
  check("书架按学习/刷题分区", (await page.$$eval(".book-shelf", (e) => e.map((x) => x.dataset.shelf).join(","))) === "learn,quiz");
  const beforeBooks = await page.$$eval(".book-spine", (e) => e.length);
  const tools = await page.$$eval(".book-card .book-tools button", (e) => e.map((x) => x.textContent.trim()));
  check("每张书卡都有「导出书」入口", tools.filter((t) => t === "导出书").length === beforeBooks, tools.join(" / "));
  check("首页有「导入书籍包」入口", (await page.$$("[data-action=open-install]")).length > 0);

  const beforeImport = beforeBooks;
  await page.click("[data-action=open-import]");
  await page.waitForSelector(".import-dialog", { timeout: 10000 });
  check("新增书籍弹窗能打开", (await page.$(".drop-zone")) !== null);
  await page.setInputFiles("#import-file", sampleMd);
  await page.waitForSelector(".import-modes", { timeout: 10000 });
  check("模式可选（学习/刷题）", (await page.$$eval(".mode-choice", (e) => e.length)) === 2);
  await page.click("[data-action=start-import]");
  await page.waitForFunction(() => !document.querySelector(".import-dialog"), { timeout: 120000 });
  await page.waitForTimeout(900);
  await page.click("[data-action=go-home]");
  await page.waitForSelector(".book-shelf", { timeout: 10000 });
  const afterImport = await page.$$eval(".book-spine", (e) => e.length);
  check("上传后书架多一本", afterImport === beforeImport + 1, beforeImport + " -> " + afterImport);
  const importedTitle = await page.$$eval(".book-shelf[data-shelf=learn] .spine-title", (e) => e.map((x) => x.textContent.trim()).join("/"));
  /* 书名默认取文件名（用户可在弹窗里改），这里断言新书确实落到学习书架 */
  check("新书出现在学习书架", importedTitle.includes("verify-exe-book"), importedTitle);

  page.once("dialog", (d) => d.accept());
  await page.click(".book-card [data-action=delete-book]:not([disabled])");
  await page.waitForTimeout(1600);
  const afterDelete = await page.$$eval(".book-spine", (e) => e.length);
  check("删除后回到原来的本数", afterDelete === beforeImport, afterDelete + " 本");
  await page.screenshot({ path: path.join("_shots", "exe-library.png") });

  check("无运行时错误", errors.length === 0, errors.length ? errors[0] : "0");

  console.log("");
  console.log(out.pass + "/" + (out.pass + out.fail) + " 通过");
  await browser.close();
  spawn("taskkill", ["/F", "/IM", APP_NAME + ".exe"], { stdio: "ignore", detached: true }).unref();
  process.exit(out.fail ? 1 : 0);
})();
