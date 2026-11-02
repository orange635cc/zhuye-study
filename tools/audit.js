const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:5177/";
const results = [];

function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground, background) {
  const first = luminance(foreground);
  const second = luminance(background);
  const ratio = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  return Math.round(ratio * 100) / 100;
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(BASE, { waitUntil: "networkidle" });

  const days = Number((await page.locator("#exam-days").innerText()).trim());
  const examDate = JSON.parse(require("fs").readFileSync("public/data/military.json", "utf8")).examDate;
  const today = new Date();
  const expectedDays = Math.round(
    (new Date(`${examDate}T00:00:00`).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000
  );
  check(`考试倒计时正确（应 ${expectedDays} 天）`, days === expectedDays, `显示 ${days} 天，考试日 ${examDate}`);

  // Home page overflow + contrast
  let overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("首页无横向溢出", overflow <= 1, `${overflow}px`);
  let homeContrast = await page.evaluate(() => {
    const el = document.querySelector(".home-subtitle");
    const style = getComputedStyle(el);
    return [style.color, style.backgroundColor];
  });
  const parseRgb = (value) => value.match(/\d+/g).slice(0, 3).map(Number);
  const paperRgb = parseRgb(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
  check(
    "副标题对比度达标",
    contrast(parseRgb(homeContrast[0]), paperRgb) >= 4.5,
    String(contrast(parseRgb(homeContrast[0]), paperRgb))
  );

  const examBubbles = await page.locator("#exam-sheet .exam-bubble").count();
  check("军理课答题卡 7 格", examBubbles === 7, String(examBubbles));

  const homeOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("首页无横向溢出复核", homeOverflow <= 1, `${homeOverflow}px`);

  // Book page checks
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("军理课页面无横向溢出", overflow <= 1, `${overflow}px`);

  const cardBox = await page.locator(".question-card").first().boundingBox();
  const toolbarBox = await page.locator(".unit-toolbar").boundingBox();
  check("题目卡片不与工具栏重叠", cardBox.y >= toolbarBox.y + toolbarBox.height, `card ${Math.round(cardBox.y)} vs toolbar end ${Math.round(toolbarBox.y + toolbarBox.height)}`);

  const sticky = await page.locator(".chapter-sidebar").evaluate((el) => getComputedStyle(el).position);
  check("章节栏吸顶", sticky === "sticky", sticky);

  const bodyFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  check("正文字体已设置", bodyFont.includes("Sans") || bodyFont.includes("YaHei"), bodyFont);

  const reducedMotion = await page.evaluate(() =>
    Array.from(document.styleSheets)
      .flatMap((sheet) => {
        try {
          return Array.from(sheet.cssRules);
        } catch {
          return [];
        }
      })
      .some((rule) => rule.conditionText && rule.conditionText.includes("prefers-reduced-motion"))
  );
  check("支持 reduced motion", reducedMotion);

  const focusRule = await page.evaluate(() =>
    Array.from(document.styleSheets)
      .flatMap((sheet) => {
        try {
          return Array.from(sheet.cssRules);
        } catch {
          return [];
        }
      })
      .some((rule) => rule.selectorText === ":focus-visible")
  );
  check("键盘焦点样式存在", focusRule);

  // Mobile tap targets
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE, { waitUntil: "networkidle" });
  const spiralBox = await page.locator(".book-spine").first().boundingBox();
  check("移动端书卡可点击区域充足", spiralBox.height > 120, `${Math.round(spiralBox.height)}px`);
  await page.click('[data-book="military"]');
  await page.waitForSelector(".question-card");
  const buttonBox = await page.locator('[data-action="reveal-answer"]').first().boundingBox();
  check("移动端按钮高度 >= 30px", buttonBox.height >= 30, `${Math.round(buttonBox.height)}px`);
  overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("移动端无横向溢出", overflow <= 1, `${overflow}px`);
  const navHeight = await page.locator(".chapter-nav").evaluate((el) => el.getBoundingClientRect().height);
  check("移动端章节列表可滚动", navHeight > 100 && navHeight < 900, `${Math.round(navHeight)}px`);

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
