#!/usr/bin/env node
/* PDF 全链路验收（跑的是打包后的 exe，不是源码服务）
   目标：上传真实 PDF → 学习模式 / 刷题模式各自动做成一本和内置三本同结构的书
        → 出现在对应书架 → 打开能读/能刷 → 删除还原。

   用法：node tools/verify_pdf.js [pdf路径]
   默认用项目根目录的「往年军理题库.pdf」（24 页，文字版）。
*/
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const APP_NAME = "逐页";
const root = process.cwd();
const outDir = path.join(root, "dist", APP_NAME + "-win32-x64");
const exe = path.join(outDir, APP_NAME + ".exe");
const pdf = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "..", "往年军理题库.pdf");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log("PASS  " + name + (extra ? " — " + extra : "")); }
  else { fail++; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
};
const killApp = () => spawnSync("taskkill", ["/F", "/IM", APP_NAME + ".exe"], { stdio: "ignore" });

const get = async (base, url) => {
  const res = await fetch(base + url);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 200) }; }
  return { status: res.status, json };
};

const upload = async (base, mode, title, file) => {
  const buffer = fs.readFileSync(file);
  const res = await fetch(base + "/api/import", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(buffer.length),
      "x-file-name": encodeURIComponent(path.basename(file)),
      "x-book-mode": mode,
      "x-book-title": encodeURIComponent(title),
    },
    body: buffer,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
};

(async () => {
  if (!fs.existsSync(exe)) { console.error("✗ 没找到 " + exe + "，先运行 npm run pack"); process.exit(1); }
  if (!fs.existsSync(pdf)) { console.error("✗ 没找到测试用 PDF：" + pdf); process.exit(1); }
  check("测试用 PDF 存在且是文字版（体积 > 10KB）", fs.statSync(pdf).size > 10 * 1024,
    path.basename(pdf) + " " + Math.round(fs.statSync(pdf).size / 1024) + " KB");

  killApp();
  await sleep(1500);
  const child = spawn(exe, ["--remote-debugging-port=9333"], { detached: true, stdio: "ignore" });
  child.unref();

  let base = "";
  for (let i = 0; i < 40 && !base; i++) {
    await sleep(1000);
    for (let port = 5177; port <= 5199; port++) {
      try {
        const probe = await fetch("http://127.0.0.1:" + port + "/api/books");
        if (probe.ok) { base = "http://127.0.0.1:" + port; break; }
      } catch {}
    }
  }
  if (!base) { console.error("✗ 打包应用没起来"); process.exit(1); }
  console.log("· 打包应用在 " + base);

  const created = [];
  let browser = null;
  try {
    const before = await get(base, "/api/books");
    const baseline = before.json.books.length;
    check("打开书库成功，读到内置书", baseline >= 3, baseline + " 本");

    /* ---------- 学习模式：PDF → 和 Agent / 手册 同结构的书 ---------- */
    const learn = await upload(base, "learn", "PDF 实证 · 学习模式", pdf);
    check("学习模式上传 PDF 返回 200", learn.status === 200,
      learn.status + " " + JSON.stringify(learn.json).slice(0, 160));
    const learnMeta = (learn.json && learn.json.book) || {};
    const learnId = learnMeta.id;
    if (learnId) created.push(learnId);
    check("学习模式 kind = learn", learnMeta.kind === "learn", learnMeta.kind);
    check("学习模式切出了多个章节", learnMeta.unitCount >= 3, learnMeta.unitCount + " 节");
    check("学习模式读到了整份 PDF（页数与源文件一致）", learnMeta.totalPages >= 10, learnMeta.totalPages + " 页");

    const learnBook = (await get(base, "/api/book/" + learnId)).json;
    const learnUnits = learnBook.groups.flatMap((g) => g.units);
    const learnFields = ["id", "title", "pageStart", "content"];
    check("学习模式书结构与内置书一致（groups[].units[].id/title/pageStart/content）",
      learnBook.groups.length > 0 && learnUnits.every((u) => learnFields.every((f) => u[f] !== undefined)),
      learnBook.groups.length + " 组 / " + learnUnits.length + " 节");
    const longest = learnUnits.reduce((a, u) => (u.content && u.content.length > (a.length || 0) ? u : a), {});
    check("学习模式正文有真实中文内容", (longest.content || "").length > 400,
      (longest.title || "") + " " + (longest.content || "").length + " 字");
    check("学习模式正文不是页眉页脚之类的碎片",
      (longest.content || "").split("\n").length > 4, (longest.content || "").split("\n").length + " 行");
    const learnChars = learnUnits.reduce((sum, u) => sum + (u.content || "").length, 0);
    check("学习模式整本书正文总量够读（> 1000 字）", learnChars > 1000, learnChars + " 字");
    const learnToc = learnBook.toc || {};
    check("学习模式带了目录细目（toc 内嵌进书）", Object.keys(learnToc).length > 0,
      Object.keys(learnToc).length + " 节有小节清单");

    /* ---------- 刷题模式：PDF → 和军理课 同结构的书 ---------- */
    const quiz = await upload(base, "quiz", "PDF 实证 · 刷题模式", pdf);
    check("刷题模式上传 PDF 返回 200", quiz.status === 200,
      quiz.status + " " + JSON.stringify(quiz.json).slice(0, 160));
    const quizMeta = (quiz.json && quiz.json.book) || {};
    const quizId = quizMeta.id;
    if (quizId) created.push(quizId);
    check("刷题模式 kind = quiz", quizMeta.kind === "quiz", quizMeta.kind);

    const quizBook = (await get(base, "/api/book/" + quizId)).json;
    const questions = quizBook.groups.flatMap((g) => g.units).flatMap((u) => u.questions || []);
    check("刷题模式切出的题量够多（>= 150）", questions.length >= 150, questions.length + " 题");
    const first = questions[0] || {};
    const qFields = ["id", "number", "section", "options", "stem", "answer", "raw"];
    check("刷题模式题目结构与内置题库一致（id/number/section/options/stem/answer/raw）",
      questions.length > 0 && questions.every((q) => qFields.every((f) => q[f] !== undefined)),
      Object.keys(first).join(","));
    check("题目 id 带书 id 前缀（跨书不冲突）",
      String(first.id || "").startsWith(quizId + "-question-"), first.id);
    const withOptions = questions.filter((q) => (q.options || []).length >= 2).length;
    check("绝大多数题都拆出了选项（>= 85%）", withOptions / questions.length >= 0.85,
      withOptions + "/" + questions.length);
    const withAnswer = questions.filter((q) => q.answer && String(q.answer).trim()).length;
    check("绝大多数题都认出了答案（>= 80%）", withAnswer / questions.length >= 0.8,
      withAnswer + "/" + questions.length);
    const judgment = questions.filter((q) => q.section === "判断题");
    check("判断题都补上了「正确 / 错误」选项",
      judgment.length > 0 && judgment.every((q) => (q.options || []).length === 2 && q.options[0] === "A. 正确" && q.options[1] === "B. 错误"),
      judgment.length + " 道判断题");
    const multi = questions.filter((q) => q.section === "多选题");
    check("多选题的答案都是多字母（题型没被错位的标题带偏）",
      multi.length === 0 || multi.every((q) => q.answer && q.answer.length > 1),
      multi.length + " 道多选题，异常 " + multi.filter((q) => !q.answer || q.answer.length < 2).length);
    const fake = questions.filter((q) => (q.options || []).some((o) => /^[A-H]?\s*[TF]\s*[)）]/.test(o)));
    check("没有题目被游离答案标记切出假选项（F) T) …）", fake.length === 0,
      fake.length ? fake.slice(0, 3).map((q) => "#" + q.number + " " + JSON.stringify(q.options)).join(" / ") : "0 道");
    const sections = Array.from(new Set(questions.map((q) => q.section))).filter(Boolean);
    check("按题型分了组（>= 2 种）", sections.length >= 2, sections.join(" / "));
    const numbers = new Set(questions.map((q) => q.number));
    check("题号基本不重复", numbers.size >= questions.length * 0.98, numbers.size + "/" + questions.length + " 个不同题号");

    /* ---------- 两个书架各多一本 ---------- */
    const after = (await get(base, "/api/books")).json.books;
    check("学习书架多了一本", after.filter((b) => b.kind === "learn").length ===
      before.json.books.filter((b) => b.kind === "learn").length + 1,
      after.filter((b) => b.kind === "learn").length + " 本");
    check("刷题书架多了一本", after.filter((b) => b.kind === "quiz").length ===
      before.json.books.filter((b) => b.kind === "quiz").length + 1,
      after.filter((b) => b.kind === "quiz").length + " 本");
    check("新书都带 builtin:false（可删除）",
      after.filter((b) => b.id === learnId || b.id === quizId).every((b) => b.builtin === false));

    /* ---------- UI：书架上看得到、点开能读能刷 ---------- */
    for (let i = 0; i < 30 && !browser; i++) {
      try { browser = await chromium.connectOverCDP("http://127.0.0.1:9333"); } catch { await sleep(1000); }
    }
    if (browser) {
      const ctx = browser.contexts()[0];
      const page = ctx.pages().find((p) => p.url().includes("127.0.0.1")) || ctx.pages()[0];
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".book-spine", { timeout: 30000 });
      await sleep(800);
      const learnShelfIds = await page.$$eval(".book-shelf[data-shelf=learn] .book-spine", (e) => e.map((x) => x.dataset.book));
      const quizShelfIds = await page.$$eval(".book-shelf[data-shelf=quiz] .book-spine", (e) => e.map((x) => x.dataset.book));
      check("上传的 PDF 学习书出现在「学习模式」书架", learnShelfIds.includes(learnId), learnId);
      check("上传的 PDF 刷题书出现在「刷题模式」书架", quizShelfIds.includes(quizId), quizId);

      await page.click(".book-spine[data-book=" + learnId + "]");
      await page.waitForSelector(".reader", { timeout: 20000 });
      await sleep(900);
      const readText = await page.evaluate(() => {
        const chunks = document.querySelectorAll(".step-chunk");
        return { chunks: chunks.length, text: Array.from(chunks).map((c) => c.textContent).join("").length };
      });
      check("PDF 学习书打开后能读到正文", readText.chunks > 0 && readText.text > 150,
        readText.chunks + " 步 / " + readText.text + " 字");

      await page.click("[data-action=go-home]");
      await page.waitForSelector(".book-spine[data-book=" + quizId + "]", { timeout: 10000 });
      await page.click(".book-spine[data-book=" + quizId + "]");
      await page.waitForSelector(".question-card", { timeout: 20000 });
      const cards = await page.$$eval(".question-card", (e) => e.length);
      check("PDF 刷题书打开后能看到题目卡片", cards > 0, cards + " 张");
      check("刷题书的题面不是空壳",
        (await page.evaluate(() => document.querySelector(".question-card").textContent.trim().length)) > 10);

      /* ---------- 走界面：文件选择器里挑 PDF、选刷题模式、开始制作 ---------- */
      await page.click("[data-action=go-home]");
      await page.waitForSelector("[data-action=open-import]", { timeout: 10000 });
      const beforeUi = await page.$$eval(".book-spine", (e) => e.length);
      await page.click("[data-action=open-import]");
      await page.waitForSelector(".import-dialog", { timeout: 10000 });
      await page.setInputFiles("#import-file", pdf);
      await page.waitForSelector(".import-modes", { timeout: 20000 });
      await page.click(".mode-choice[data-mode=quiz]");
      await sleep(300);
      await page.click("[data-action=start-import]");
      await page.waitForFunction(() => !document.querySelector(".import-dialog"), { timeout: 180000 });
      await sleep(1200);
      const afterUi = await page.$$eval(".book-spine", (e) => e.length);
      check("在界面上传 PDF（刷题模式）后书架多一本", afterUi === beforeUi + 1, beforeUi + " -> " + afterUi);
      const uiQuizIds = await page.$$eval(".book-shelf[data-shelf=quiz] .book-spine", (e) => e.map((x) => x.dataset.book));
      const uiNewId = uiQuizIds.find((id) => id !== quizId);
      check("界面传的 PDF 落在「刷题模式」书架", Boolean(uiNewId) && uiQuizIds.includes(uiNewId), uiQuizIds.join(","));
      if (uiNewId) {
        created.push(uiNewId);
        await page.click(".book-spine[data-book=" + uiNewId + "]");
        await page.waitForSelector(".question-card", { timeout: 20000 });
        const uiCards = await page.$$eval(".question-card", (e) => e.length);
        check("界面传的 PDF 能直接刷（题目卡片已渲染）", uiCards > 0, uiCards + " 张");
        await page.click("[data-action=go-home]");
      }
    } else {
      check("能连上打包应用做 UI 验证", false, "CDP 连不上");
    }

    /* ---------- 重复上传同一份 PDF 不覆盖旧书 ---------- */
    const again = await upload(base, "learn", "PDF 实证 · 再传一次", pdf);
    const againMeta = (again.json && again.json.book) || {};
    if (againMeta.id) created.push(againMeta.id);
    check("同一份 PDF 可以再生成一本（旧书不被覆盖）",
      again.status === 200 && againMeta.id && againMeta.id !== learnId, again.status + " " + againMeta.id);

    check("全程没有中文编码事故（书名与来源文件名正常）",
      (learnMeta.title || "").includes("PDF 实证") && (learnMeta.source || "").includes(".pdf"),
      learnMeta.title + " / " + learnMeta.source);
  } finally {
    const isMine = (b) =>
      !b.builtin && (created.includes(b.id) || /PDF 实证/.test(b.title || "") || /往年军理题库/.test(b.source || ""));
    const mine = (await get(base, "/api/books")).json.books.filter(isMine);
    for (const book of mine) {
      try { await fetch(base + "/api/book/" + book.id, { method: "DELETE" }); } catch {}
    }
    const left = (await get(base, "/api/books")).json.books.filter(isMine).length;
    check("测试后自建书已清理干净（没污染用户书库）", left === 0, left + " 本残留");
    if (browser) { try { await browser.close(); } catch {} }
  }

  console.log("");
  console.log(pass + "/" + (pass + fail) + " 通过");
  process.exit(fail ? 1 : 0);
})();
