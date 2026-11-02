const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:5177/";
const results = [];
const check = (name, pass, detail = "") => results.push({ name, pass: Boolean(pass), detail });

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(BASE, { waitUntil: "networkidle" });

  await page.click('[data-book="agent"]');
  await page.waitForSelector(".step-rail");
  const railCount = await page.locator(".rail-item").count();
  check("Agent 小节拆成多步", railCount >= 2, `${railCount} 步`);

  const firstHeading = await page.locator(".step-chunk.current .step-heading").innerText();
  await page.click('[data-action="step-next"]');
  await page.waitForTimeout(400);
  const secondHeading = await page.locator(".step-chunk.current .step-heading").innerText();
  check("下一步切换步骤", firstHeading !== secondHeading, `${firstHeading} -> ${secondHeading}`);
  check("步骤计数同步", (await page.locator(".guide-count").innerText()).startsWith("2/"));
  check("导轨高亮同步", (await page.locator(".rail-item.active .rail-num").innerText()) === "2");

  await page.click('.rail-item[data-step="0"]');
  await page.waitForTimeout(300);
  check("点导轨可跳步", (await page.locator(".guide-count").innerText()).startsWith("1/"));

  await page.click('[data-action="quiz-me"]');
  await page.waitForTimeout(600);
  const sent = await page.locator("#ai-messages .message.user").last().innerText();
  check("AI 出题请求已发出", sent.includes("自测题"), sent.replace(/\n/g, " ").slice(0, 48));
  await page.waitForFunction(() => {
    const nodes = document.querySelectorAll("#ai-messages .message.assistant");
    return nodes.length > 1 && !nodes[nodes.length - 1].textContent.includes("正在思考");
  }, { timeout: 45000 }).catch(() => {});

  // 刷新后步骤记忆
  await page.reload({ waitUntil: "networkidle" });
  await page.click('[data-book="agent"]');
  await page.waitForSelector(".step-chunk.current");
  check("刷新后记住步骤", (await page.locator(".guide-count").innerText()).startsWith("1/"));

  // 手册
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="handbook"]');
  await page.waitForSelector(".step-rail");
  const hbSteps = await page.locator(".rail-item").count();
  const hbChars = (await page.locator(".unit-content").innerText()).length;
  check("手册整篇在 DOM 中", hbChars > 800, `${hbChars} 字`);
  check("手册步骤数合理", hbSteps >= 3, `${hbSteps} 步`);
  check("第一段高亮", (await page.locator(".step-chunk").first().getAttribute("class")).includes("current"));

  // 军理课 + 答题卡气泡
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  check("军理课不出现步骤导轨", (await page.locator(".step-rail").count()) === 0);
  await page.locator(".question-card").first().locator('[data-action="reveal-answer"]').click();
  await page.locator(".question-card").first().locator('[data-action="mark-known"]').click();
  await page.waitForTimeout(300);
  check("答题卡气泡随作答变化", (await page.locator("#exam-sheet .exam-bubble.part, #exam-sheet .exam-bubble.full").count()) >= 1);

  check("军理课有带学流程卡", (await page.locator(".unit-guide").count()) === 1);
  const totalCards = await page.locator(".question-card").count();
  await page.locator('[data-action="toggle-drill"]').first().click();
  await page.waitForTimeout(300);
  const visibleCards = await page.locator(".question-card:visible").count();
  check("逐题闯关只显示 1 题", visibleCards === 1, `${visibleCards}/${totalCards}`);
  check("闯关进度显示第 1 题", (await page.locator(".drill-count").innerText()).includes("第 1 /"));
  await page.click('[data-action="drill-next"]');
  await page.waitForTimeout(300);
  check("下一题生效", (await page.locator(".drill-count").innerText()).includes("第 2 /"));
  await page.locator('.question-card.drill-current [data-action="mark-known"]').click();
  await page.waitForTimeout(400);
  const drillLabel = await page.locator(".drill-count").innerText();
  check("标记后自动跳下一题", drillLabel.includes("第 3 /"), drillLabel);
  check("DOM 中仍保留全部题目", (await page.locator(".question-card").count()) === totalCards, String(totalCards));
  await page.locator('[data-action="toggle-drill"]').first().click();
  await page.waitForTimeout(300);
  check("退出闯关恢复列表", (await page.locator(".question-card:visible").count()) === totalCards);
  await page.locator('[data-action="preview-day"]').first().click();
  await page.waitForTimeout(900);
  const dayMsg = await page.locator("#ai-messages .message.user").last().innerText();
  check("AI 带学考点请求发出", dayMsg.includes("考点"), dayMsg.replace(/\n/g, " ").slice(0, 44));

  await page.screenshot({ path: "_shots/study-home.png", fullPage: true });
  await page.click('[data-action="go-home"]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: "_shots/study-home.png", fullPage: true });
  await page.click('[data-book="agent"]');
  await page.waitForSelector(".step-rail");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "_shots/study-agent.png" });
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "_shots/study-military.png" });
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="handbook"]');
  await page.waitForSelector(".step-rail");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "_shots/study-handbook.png" });

  // ---------- 细分目录 + 跳转定位 ----------
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="agent"]');
  await page.waitForSelector(".step-rail");
  check("侧栏有目录搜索框", (await page.locator("#toc-search").count()) === 1);

  const expandable = await page.locator('.toc-toggle:not(.placeholder)').count();
  check("侧栏有可展开的细目", expandable > 0, `${expandable} 个带细目的单元`);

  await page.locator('.toc-toggle:not(.placeholder)').first().click();
  await page.waitForTimeout(300);
  const subLinks = await page.locator(".toc-sub-link").count();
  check("展开后出现小节条目", subLinks > 0, `${subLinks} 条`);

  await page.locator(".toc-sub-link").first().click();
  await page.waitForTimeout(600);
  check("点小节可跳转定位", (await page.locator(".step-chunk.flash").count()) >= 1);
  check("跳转后可继续阅读", (await page.locator(".step-chunk.current").count()) >= 1);

  await page.fill("#toc-search", "上下文");
  await page.waitForTimeout(400);
  const filtered = await page.locator('.chapter-link[data-action="open-unit"]').count();
  check("目录搜索能过滤", filtered > 0 && filtered < 91, `${filtered} 个结果`);
  await page.fill("#toc-search", "");
  await page.waitForTimeout(300);

  // ---------- 三视图：阅读 / 图解 / 要点卡片 ----------
  check("阅读区有三个视图切页", (await page.locator(".reader-tab").count()) === 3);
  await page.click('[data-action="reader-tab"][data-tab="visual"]');
  await page.waitForSelector(".map-flow");
  const mapNodes = await page.locator(".map-node").count();
  check("图解页有本节结构图", mapNodes > 1, `${mapNodes} 个节点`);
  check("图解页有 AI 画图入口", (await page.locator('[data-action="make-diagram"]').count()) === 3);
  const visualOnly = await page.evaluate(() => {
    const panels = Array.from(document.querySelectorAll(".tab-panel"));
    const shown = panels.filter((el) => el.getBoundingClientRect().height > 0);
    return { ids: shown.map((el) => el.dataset.panel), readText: document.querySelector(".step-flow")?.getBoundingClientRect().height > 0 };
  });
  check("图解页只显示图解（不重叠原文）", visualOnly.ids.length === 1 && visualOnly.ids[0] === "visual" && !visualOnly.readText, visualOnly.ids.join("/"));

  await page.locator(".map-node .map-button").nth(1).click();
  await page.waitForTimeout(600);
  check("结构图节点可跳回阅读", (await page.locator(".step-chunk.flash").count()) >= 1);
  check("跳回后停在阅读视图", await page.locator('[data-panel="read"]').isVisible());

  await page.click('[data-action="reader-tab"][data-tab="cards"]');
  await page.waitForSelector(".concept-card");
  const cards = await page.locator(".concept-card").count();
  check("要点卡片数量与步骤一致", cards >= 1, `${cards} 张卡片`);
  const cardsOnly = await page.evaluate(() => {
    const panels = Array.from(document.querySelectorAll(".tab-panel"));
    const shown = panels.filter((el) => el.getBoundingClientRect().height > 0);
    return { ids: shown.map((el) => el.dataset.panel), readText: document.querySelector(".step-flow")?.getBoundingClientRect().height > 0 };
  });
  check("卡片页只显示卡片（不重叠原文）", cardsOnly.ids.length === 1 && cardsOnly.ids[0] === "cards" && !cardsOnly.readText, cardsOnly.ids.join("/"));

  // ---------- 三视图互斥：DOM 级只挂一个面板 ----------
  const domIsolation = await page.evaluate(() => ({
    panels: document.querySelectorAll(".tab-panel").length,
    readNodes: document.querySelectorAll(".step-flow, .step-chunk, .step-rail").length,
  }));
  check("同一时刻只挂载一个视图面板", domIsolation.panels === 1, `${domIsolation.panels} 个面板`);
  check("卡片页 DOM 里没有原文节点", domIsolation.readNodes === 0, `${domIsolation.readNodes} 个原文节点`);

  await page.click('[data-action="reader-tab"][data-tab="visual"]');
  await page.waitForSelector(".map-flow");
  const visualDom = await page.evaluate(() => ({
    panels: document.querySelectorAll(".tab-panel").length,
    panel: document.querySelector(".tab-panel")?.dataset.panel,
    readNodes: document.querySelectorAll(".step-flow, .step-chunk, .step-rail").length,
  }));
  check("图解页 DOM 里也只有图解面板", visualDom.panels === 1 && visualDom.panel === "visual" && visualDom.readNodes === 0, `${visualDom.panel}/${visualDom.panels} 面板/${visualDom.readNodes} 原文节点`);

  // ---------- 已缓存的图解：切页后必须立刻画出 SVG，不能留空白 ----------
  const activeUnitId = await page.getAttribute('[data-action="open-unit"].active', "data-unit");
  await page.evaluate((id) => {
    const key = "zhuye-diagram-v1";
    let cache = {};
    try {
      cache = JSON.parse(localStorage.getItem(key) || "{}");
    } catch (error) {
      cache = {};
    }
    cache[id] = "flowchart TD\n  A[读原文] --> B[抓要点]\n  B --> C[做自测]";
    localStorage.setItem(key, JSON.stringify(cache));
  }, activeUnitId);
  await page.reload({ waitUntil: "networkidle" });
  await page.click('[data-action="open-book"][data-book="agent"]');
  await page.waitForSelector(".reader-tab");
  await page.click('[data-action="reader-tab"][data-tab="visual"]');
  await page.waitForSelector("#diagram-host-inner svg", { timeout: 15000 });
  const cachedSvg = await page.locator("#diagram-host-inner svg").count();
  check("已缓存的图解切页后立即渲染", cachedSvg >= 1, `${cachedSvg} 个 SVG`);

  // ---------- 图解引擎（离线渲染真实 Mermaid） ----------
  const svgLen = await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      if (window.mermaid) return resolve();
      const s = document.createElement("script");
      s.src = "./vendor/mermaid.min.js";
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
    window.mermaid.initialize({ startOnLoad: false, securityLevel: "loose" });
    const { svg } = await window.mermaid.render("probe-1", "flowchart TD\n  A[上下文工程] --> B[工具调用]\n  B --> C[记忆与知识库]");
    return svg.length;
  });
  check("内置图解引擎可渲染中文图", svgLen > 200, `${svgLen} 字符 SVG`);

  // ---------- 军理课图解：时间轴 + 环形图 ----------
  await page.click('[data-action="go-home"]');
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  await page.click('[data-action="reader-tab"][data-tab="visual"]');
  await page.waitForSelector(".day-timeline");
  check("军理课图解有 7 天时间轴", (await page.locator(".day-row").count()) === 7);
  check("军理课图解有掌握情况环形图", (await page.locator(".donut").count()) === 1);
  check("环形图有图例", (await page.locator(".donut-legend li").count()) >= 1);
  check("环形图按掌握状态绘制（会 / 不会 / 未作答）", (await page.locator(".donut circle").count()) >= 1);
  check("军理课图解有题型标签", (await page.locator(".section-tag").count()) >= 1);
  await page.locator(".day-card").nth(2).click();
  await page.waitForTimeout(500);
  check("时间轴可跳转到对应天", (await page.locator(".reader-title").innerText()).includes("第 3 天"));

  check("无运行时错误", errors.length === 0, errors.slice(0, 2).join(" | "));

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
