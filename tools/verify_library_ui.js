const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:5177";
const SHOTS = path.resolve(__dirname, "..", "_shots");
fs.mkdirSync(SHOTS, { recursive: true });

const SAMPLE = [
  "# 无人机飞行原理",
  "",
  "## 第一章 空气动力学基础",
  "",
  "无人机升力的产生依赖机翼上下表面的压力差。迎角增大时升力增大，但超过临界迎角会失速。",
  "伯努利定理说明流速越快压强越低，这是机翼产生升力的经典解释。",
  "",
  "### 第一节 升力与阻力",
  "",
  "升力与速度的平方成正比，与机翼面积成正比。阻力分为诱导阻力和废阻力两类。",
  "诱导阻力随升力增大而增大，废阻力与速度平方成正比。",
  "",
  "## 第二章 飞行控制系统",
  "",
  "飞控系统由传感器、控制器和执行机构三部分组成，每秒完成数百次姿态解算与控制输出。",
  "常见的传感器有陀螺仪、加速度计、磁力计和气压计，它们共同构成惯性测量单元。",
  "",
].join("\n");

const sampleFile = path.join(os.tmpdir(), "无人机飞行原理.md");
fs.writeFileSync(sampleFile, SAMPLE, "utf8");

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail: detail || "" });
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".book-spine", { timeout: 20000 });

  const shelves = await page.locator(".book-shelf").count();
  check("首页有两个书架", shelves === 2, shelves);
  const shelfNames = await page.locator(".shelf-title span").allTextContents();
  check("书架分别是学习/刷题", shelfNames.join(",") === "学习模式,刷题模式", shelfNames.join(","));
  const learnCards = await page.locator('.book-shelf[data-shelf="learn"] .book-spine').count();
  const quizCards = await page.locator('.book-shelf[data-shelf="quiz"] .book-spine').count();
  check("学习书架 2 本、刷题书架 1 本", learnCards === 2 && quizCards === 1, learnCards + "/" + quizCards);
  check("每张书卡都有导出按钮", (await page.locator('[data-action="export-book"]').count()) === 3);
  await page.screenshot({ path: path.join(SHOTS, "library-home.png"), fullPage: true });

  // 打开发书向导
  await page.click('[data-action="open-import"]');
  await page.waitForSelector(".import-dialog");
  check("新增书籍弹窗打开", await page.locator(".drop-zone").isVisible());
  await page.screenshot({ path: path.join(SHOTS, "library-import-1.png") });

  await page.setInputFiles("#import-file", sampleFile);
  await page.waitForSelector(".import-modes");
  check("选完文件进入第二步", (await page.locator(".mode-choice").count()) === 2);
  check("书名自动填好", (await page.inputValue("#import-title")) === "无人机飞行原理", await page.inputValue("#import-title"));
  await page.click('.mode-choice[data-mode="quiz"]');
  check("可以切到刷题模式", await page.locator('.mode-choice[data-mode="quiz"].active').count() === 1);
  await page.screenshot({ path: path.join(SHOTS, "library-import-2.png") });

  // 切回学习模式并生成
  await page.click('.mode-choice[data-mode="learn"]');
  await page.click('[data-action="start-import"]');
  await page.waitForFunction(() => !document.querySelector(".import-dialog"), { timeout: 60000 });
  await page.waitForTimeout(600);
  const afterImport = await page.locator(".book-shelf .book-spine").count();
  check("导入后书架上多了一本", afterImport === 4, afterImport);
  const newTitle = await page.locator('.book-shelf[data-shelf="learn"] .spine-title').allTextContents();
  check("新书进了学习书架", newTitle.some((t) => t.includes("无人机")), newTitle.join("/"));
  await page.screenshot({ path: path.join(SHOTS, "library-after-import.png"), fullPage: true });

  // 打开新书，确认能正常阅读
  const newId = await page.locator('.book-shelf[data-shelf="learn"] .book-spine').last().getAttribute("data-book");
  check("新书的 id 是自建的（不是内置书）", !["agent", "handbook", "military"].includes(newId), newId);
  await page.click(`.book-spine[data-book="${newId}"]`);
  await page.waitForSelector(".reader-title", { timeout: 20000 });
  const readerTitle = await page.locator(".reader-title").innerText();
  check("新书能正常打开", readerTitle.length > 0, readerTitle);
  const bodyText = await page.locator(".unit-content, .tab-panel").first().innerText();
  check("新书正文非空", bodyText.length > 40, bodyText.length);
  await page.screenshot({ path: path.join(SHOTS, "library-new-book.png") });

  // 收尾：把测试书删掉
  await page.click(".brand");
  await page.waitForSelector(".book-shelf");
  page.once("dialog", (d) => d.accept());
  await page.click(`.book-card:has(.book-spine[data-book="${newId}"]) [data-action="delete-book"]`);
  await page.waitForTimeout(1200);
  const afterDelete = await page.locator(".book-shelf .book-spine").count();
  check("删除后回到 3 本", afterDelete === 3, afterDelete);

  check("无运行时错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await browser.close();
  for (const item of results) console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail ? " — " + item.detail : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 通过`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => { console.error(error); process.exit(1); });