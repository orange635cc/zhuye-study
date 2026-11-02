const path = require("path");
const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:5177/";
const results = [];

function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.goto(BASE, { waitUntil: "networkidle" });
  check("首页加载三本书", (await page.locator(".book-spine").count()) === 3);
  check("军理课倒计时显示", /^\d+$/.test((await page.locator("#exam-days").textContent()).trim()));

  const bookTitles = await page.locator(".spine-title").allTextContents();
  check("三本书标题齐全", ["Agent", "军理课", "本科生手册"].every((t) => bookTitles.includes(t)), bookTitles.join("/"));

  // Agent book
  await page.click('[data-book="agent"]');
  await page.waitForSelector(".reader-title");
  const agentUnits = await page.locator('.chapter-link[data-action="open-unit"]').count();
  check("Agent 章节数 91", agentUnits === 91, String(agentUnits));
  const agentGroups = await page.locator(".chapter-group").count();
  check("Agent 分组数 12", agentGroups === 12, String(agentGroups));
  const agentText = await page.locator(".unit-content").innerText();
  check("Agent 正文非空", agentText.length > 500, `${agentText.length} 字`);
  const layout = await page.evaluate(() => {
    const el = document.querySelector(".book-layout");
    return getComputedStyle(el).gridTemplateColumns;
  });
  check("桌面三栏布局", layout.split(" ").length === 3, layout);
  const readerWidth = await page.locator(".reader").evaluate((el) => el.getBoundingClientRect().width);
  check("阅读区宽度合理", readerWidth > 420, `${Math.round(readerWidth)}px`);

  // Next/prev navigation
  const firstTitle = await page.locator(".reader-title").innerText();
  await page.click('[data-action="next-unit"]');
  await page.waitForTimeout(250);
  const secondTitle = await page.locator(".reader-title").innerText();
  check("下一节切换成功", firstTitle !== secondTitle, `${firstTitle} → ${secondTitle}`);

  // Completion + persistence
  await page.click('[data-action="complete-unit"]');
  await page.waitForTimeout(200);
  check("完成后进度条更新", (await page.locator(".progress-fill").first().getAttribute("style")).includes("width"));
  await page.click('[data-action="go-home"]');
  await page.waitForTimeout(250);
  const percent = await page.locator(".book-spine[data-book='agent'] .progress-ring span").innerText();
  check("返回书架显示进度", percent !== "0%", percent);

  // Military book
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  const militaryUnits = await page.locator('.chapter-link[data-action="open-unit"]').count();
  check("军理课 7 天分组", militaryUnits === 7, String(militaryUnits));
  const day1Cards = await page.locator(".question-card").count();
  check("第 1 天 30 题", day1Cards === 30, String(day1Cards));
  const optionsCount = await page.locator(".question-card").first().locator(".option-list li").count();
  check("选项解析成功", optionsCount === 4, String(optionsCount));
  await page.locator(".question-card").first().locator('[data-action="reveal-answer"]').click();
  const answerBox = page.locator(".question-card").first().locator(".answer-box");
  const answerVisible = await answerBox.isVisible();
  const answerText = await answerBox.innerText();
  check("显示答案可用", answerVisible, answerText.replace(/\n/g, " ").slice(0, 40));
  check("答案含正确选项内容", answerText.includes("解放思想、实事求是"), answerText.replace(/\n/g, " ").slice(0, 40));
  await page.click('[data-action="open-unit"][data-unit="military-day-6"]');
  await page.waitForSelector(".question-card");
  const judgeCard = page.locator('[data-question-card="military-question-151"]');
  check("第 6 天是判断题", (await judgeCard.count()) === 1);
  await judgeCard.locator('[data-action="reveal-answer"]').click();
  const judgeText = await judgeCard.locator(".answer-box").innerText();
  check("判断题显示正确/错误", judgeText.includes("正确") || judgeText.includes("错误"), judgeText.replace(/\n/g, " ").slice(0, 40));
  await page.click('[data-action="open-unit"][data-unit="military-day-1"]');
  await page.waitForTimeout(200);
  await page.locator(".question-card").first().locator('[data-action="mark-unknown"]').click();
  await page.waitForTimeout(200);
  check("标记不会后计数更新", (await page.locator(".unit-toolbar span").first().innerText()).includes("不会 1"));
  await page.click('[data-action="toggle-wrong"]');
  await page.waitForTimeout(200);
  check("只看错题过滤生效", (await page.locator(".question-card").count()) === 1);
  await page.click('[data-action="toggle-wrong"]');
  await page.waitForTimeout(200);

  // Wrong-question review
  await page.click('[data-action="open-wrong-review"]');
  await page.waitForTimeout(250);
  check("错题总览可打开", (await page.locator(".reader-title").innerText()).includes("错题总览"));
  check("错题总览收录 1 题", (await page.locator(".question-card").count()) === 1);
  await page.locator('.question-card [data-action="mark-known"]').click();
  await page.waitForTimeout(250);
  check("弄懂后错题移出", (await page.locator(".question-card").count()) === 0);
  await page.click('[data-action="open-unit"][data-unit="military-day-1"]');
  await page.waitForTimeout(250);

  // AI panel toggle relayouts
  await page.click('[data-action="toggle-ai"]');
  await page.waitForTimeout(200);
  const hiddenLayout = await page.locator(".book-layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  check("关闭 AI 后变两栏", hiddenLayout.split(" ").length === 2, hiddenLayout);
  await page.click("#ai-toggle");
  await page.waitForTimeout(200);
  const shownLayout = await page.locator(".book-layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  check("打开 AI 后回三栏", shownLayout.split(" ").length === 3, shownLayout);
  await page.click('[data-action="toggle-ai"]');
  await page.waitForTimeout(200);
  check("面板内关闭按钮可收起", (await page.locator("#ai-panel").getAttribute("class")).includes("hidden-panel"));
  await page.click("#ai-toggle");
  await page.waitForTimeout(200);

  // Ask AI with a question
  await page.locator(".question-card").first().locator('[data-action="ask-question"]').click();
  const prefilled = await page.locator("#ai-input").inputValue();
  check("问 AI 预填题目", prefilled.includes("讲解军理课第 1 题"), prefilled.slice(0, 40));
  await page.fill("#ai-input", "用一句话说明这道题的考点");
  await page.click("#ai-send");
  await page.waitForFunction(() => {
    const nodes = document.querySelectorAll("#ai-messages .message.assistant");
    const last = nodes[nodes.length - 1];
    return last && last.textContent.length > 8 && !last.textContent.includes("正在思考");
  }, { timeout: 60000 });
  const aiText = await page.locator("#ai-messages .message.assistant").last().innerText();
  check("AI 助教返回内容", aiText.length > 8, aiText.slice(0, 60));

  // Handbook book
  await page.click(".brand");
  await page.waitForTimeout(200);
  await page.click('[data-book="handbook"]');
  await page.waitForSelector(".reader-title");
  const handbookUnits = await page.locator('.chapter-link[data-action="open-unit"]').count();
  check("手册 50 部规章", handbookUnits === 50, String(handbookUnits));
  const handbookGroups = await page.locator(".chapter-group").allTextContents();
  check("手册三大部分", handbookGroups.length === 3, handbookGroups.join("/"));
  const handbookText = await page.locator(".unit-content").innerText();
  check("手册正文非空", handbookText.length > 800, `${handbookText.length} 字`);
  check("手册正文无页眉残留", !handbookText.includes("本科生手册☆2026"), handbookText.slice(0, 40));

  // Mobile layout
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click(".brand");
  await page.waitForTimeout(300);
  const mobileColumns = await page.locator(".book-shelf").first().evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  check("移动端单列书架", mobileColumns.split(" ").length === 1, mobileColumns);
  await page.click('[data-book="agent"]');
  await page.waitForSelector(".reader-title");
  const mobileLayout = await page.locator(".book-layout").evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  check("移动端单列阅读", mobileLayout.split(" ").length === 1, mobileLayout);

  check("无控制台报错", errors.length === 0, errors.slice(0, 3).join(" | "));

  await browser.close();
  const failed = results.filter((item) => !item.pass);
  for (const item of results) {
    console.log(`${item.pass ? "PASS" : "FAIL"}  ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
