const app = document.querySelector("#app");
const aiToggle = document.querySelector("#ai-toggle");

const books = {};
const bookUnits = {};
const progressKey = "zhuye-study-progress-v1";
const legacyProgressKey = "sanshu-study-progress-v1";

/* 旧版本（三书共读）把进度挂在别的键上，改名后搬一次，老用户的进度不丢 */
function readStore(key, legacyKey) {
  try {
    const value = localStorage.getItem(key);
    if (value !== null) return value;
    const legacy = legacyKey ? localStorage.getItem(legacyKey) : null;
    if (legacy !== null) {
      localStorage.setItem(key, legacy);
      return legacy;
    }
  } catch {
    /* 读不到就当没有 */
  }
  return null;
}

let currentBookId = null;
let currentUnitId = null;
let onlyWrong = false;
let drillMode = false;
let drillIndex = 0;
let readerTab = "read";
let toc = {};
const expandedUnits = new Set();
let sidebarQuery = "";
let sidebarScrollTop = 0;
let favoriteOnly = false;
let aiVisible = window.innerWidth > 1280;
let chatMessages = [];
let chatBusy = false;
let chatBookId = null;
let chatController = null;

function resetChatForBook(bookId) {
  if (chatBookId === bookId) return;
  if (chatController) chatController.abort();
  chatController = null;
  chatBusy = false;
  chatMessages = [];
  chatBookId = bookId;
}
let settingsState = null;
let appSettings = {
  main: { hasKey: false, baseUrl: "", model: "", source: "", custom: false, ownKey: false },
  smart: { hasKey: false, baseUrl: "", model: "", source: "", custom: false, ownKey: false },
  diagram: { hasKey: false, baseUrl: "", model: "", source: "", custom: false, ownKey: false },
  hasKey: false,
  source: "",
};
let progress = loadProgress();

const WRONG_REVIEW_ID = "__wrong-review__";

function loadProgress() {
  const empty = {
    completed: { agent: {} },
    lastUnit: { agent: null },
    questions: {},
    quizSelections: {},
    quizSubmitted: {},
    steps: {},
    favorites: {},
    bookmarks: {},
  };
  try {
    // V5 发布要求：升级首次使用清空旧学习进度，之后正常保存。
    if (localStorage.getItem("zhuye-progress-release") !== "5") {
      for (const key of [progressKey, legacyProgressKey, "zhuye-diagram-v1", "sanshu-diagram-v1"]) localStorage.removeItem(key);
      localStorage.setItem("zhuye-progress-release", "5");
      return empty;
    }
    const saved = JSON.parse(readStore(progressKey, legacyProgressKey) || "{}");
    return {
      completed: { ...empty.completed, ...(saved.completed || {}) },
      lastUnit: { ...empty.lastUnit, ...(saved.lastUnit || {}) },
      questions: saved.questions || {},
      quizSelections: saved.quizSelections || {},
      quizSubmitted: saved.quizSubmitted || {},
      steps: saved.steps || {},
      favorites: saved.favorites || {},
      bookmarks: saved.bookmarks || {},
    };
  } catch {
    return empty;
  }
}

function saveProgress() {
  localStorage.setItem(progressKey, JSON.stringify(progress));
}

/* ---------------- 收藏 / 书签 ---------------- */

function unitStorageKey(bookId, unitId) {
  return `${bookId}::${unitId}`;
}

function cardFavoriteKey(bookId, unitId, kind, ident) {
  return `${bookId}::${unitId}::${kind}::${ident}`;
}

function isCardFavorite(key) {
  return Boolean(progress.favorites && progress.favorites[key]);
}

function cardFavoriteCount(bookId, unitId) {
  const prefix = `${bookId}::${unitId}::`;
  return Object.keys(progress.favorites || {}).filter((key) => key.startsWith(prefix)).length;
}

function toggleCardFavorite(bookId, unitId, kind, ident, title) {
  const key = cardFavoriteKey(bookId, unitId, kind, ident);
  if (!progress.favorites) progress.favorites = {};
  if (progress.favorites[key]) {
    delete progress.favorites[key];
    saveProgress();
    return false;
  }
  progress.favorites[key] = {
    bookId,
    unitId,
    title: String(title || "知识卡片").slice(0, 80),
    createdAt: Date.now(),
  };
  saveProgress();
  return true;
}

function bookmarkKey(bookId, unitId) {
  return unitStorageKey(bookId, unitId);
}

function bookmarksForBook(bookId) {
  return Object.values(progress.bookmarks || {})
    .filter((mark) => mark && mark.bookId === bookId)
    .sort((a, b) => getUnitIndex(bookId, a.unitId) - getUnitIndex(bookId, b.unitId));
}

function toggleCurrentBookmark() {
  if (!currentBookId || !currentUnitId || currentUnitId === WRONG_REVIEW_ID) return;
  const book = books[currentBookId];
  const unit = getUnit(currentBookId, currentUnitId);
  if (!book || !unit) return;
  if (!progress.bookmarks) progress.bookmarks = {};
  const key = bookmarkKey(book.id, unit.id);
  const existing = progress.bookmarks[key];
  if (existing) {
    delete progress.bookmarks[key];
    saveProgress();
    toast("已移除本节书签");
  } else {
    progress.bookmarks[key] = {
      bookId: book.id,
      unitId: unit.id,
      title: unit.title,
      scrollY: Math.max(0, Math.round(window.scrollY)),
      tab: readerTab,
      createdAt: Date.now(),
    };
    saveProgress();
    toast("已给本节加书签");
  }
  refreshSidebar(book);
  updateBookmarkButton();
}

function updateBookmarkButton() {
  const button = document.querySelector('[data-action="toggle-bookmark"]');
  if (!button || !currentBookId || !currentUnitId) return;
  const active = Boolean(progress.bookmarks && progress.bookmarks[bookmarkKey(currentBookId, currentUnitId)]);
  button.classList.toggle("active", active);
  button.textContent = active ? "★ 已加书签" : "☆ 加书签";
  button.setAttribute("aria-pressed", String(active));
}

function openSavedBookmark(key) {
  const mark = progress.bookmarks && progress.bookmarks[key];
  if (!mark) return;
  renderBook(mark.bookId, mark.unitId, { tab: mark.tab || "read", scrollY: mark.scrollY || 0 });
}

function removeSavedBookmark(key) {
  if (!progress.bookmarks || !progress.bookmarks[key]) return;
  const mark = progress.bookmarks[key];
  delete progress.bookmarks[key];
  saveProgress();
  const book = books[mark.bookId];
  if (book && currentBookId === mark.bookId) refreshSidebar(book);
  updateBookmarkButton();
  toast("书签已移除");
}

function rerenderKeepingScroll(options = {}) {
  const top = window.scrollY;
  rerenderCurrentUnit(options);
  requestAnimationFrame(() => window.scrollTo({ top, behavior: "auto" }));
}


function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getUnits(bookId) {
  return bookUnits[bookId] || [];
}

function getUnit(bookId, unitId) {
  return getUnits(bookId).find((unit) => unit.id === unitId);
}

function getUnitIndex(bookId, unitId) {
  return getUnits(bookId).findIndex((unit) => unit.id === unitId);
}

function isCompleted(bookId, unitId) {
  return Boolean(progress.completed[bookId]?.[unitId]);
}

function completedCount(bookId) {
  const units = getUnits(bookId);
  return units.filter((unit) => isCompleted(bookId, unit.id)).length;
}

function progressPercent(bookId) {
  const units = getUnits(bookId);
  if (units.length === 0) return 0;
  return Math.round((completedCount(bookId) / units.length) * 100);
}

const BOOK_KIND = {
  agent: "IN DEPTH · 技术精读",
};

/* 书分两个书架：kind === "quiz" 走刷题模式，其余一律是学习模式 */
function isQuiz(book) {
  return Boolean(book) && book.kind === "quiz";
}


function kindLabel(book) {
  return BOOK_KIND[book.id] || (isQuiz(book) ? "PRACTICE · 刷题模式" : "STUDY · 学习模式");
}

const HEADING_PATTERN =
  /^(第[一二三四五六七八九十百千零\d]+\s*[章节课节部分篇编]|[一二三四五六七八九十]+\s*[、．.]\s*[^\d]|[（(]\s*[一二三四五六七八九十\d]+\s*[)）]|\d+\s*[、．.]\s*\S|附录\s*[A-Za-z]?|前言|引言|导言|序言|后记|结语|小结|本章小结)/;

const stepCache = {};

function firstClause(text) {
  const head = String(text).split(/[。！？\n]/)[0] || String(text);
  return head.length > 20 ? `${head.slice(0, 20)}…` : head || "正文";
}

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/* 从正文里挑出真要点：关键词：说明 / 列表项 / 首句 */
function stepKeyPoints(text, limit = 3, title = "") {
  const lines = String(text || "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 4 && !/^\d+$/.test(line));
  if (title && lines[0] === String(title).trim()) lines.shift();
  const points = [];
  const seen = new Set();
  const push = (label, body) => {
    const clean = clip(body, 58);
    if (!clean || clean.length < 5) return;
    const key = `${label}|${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ label, body: clean });
  };
  for (const line of lines) {
    if (points.length >= limit) break;
    const match = line.match(/^([^，。！？；、：:\s]{2,12})[:：]\s*(.+)$/);
    if (match) push(match[1], match[2]);
  }
  for (const line of lines) {
    if (points.length >= limit) break;
    const match = line.match(/^(?:[-•·*]|[（(]?[一二三四五六七八九十]+[）)、．.]|\d+[、．)]|[①-⑳])\s*(.+)$/);
    if (match) push("", match[1]);
  }
  if (points.length < limit) {
    /* 轮流取每一行的首句，避免全是同一段里的上下句 */
    const bags = lines.map((line) =>
      line
        .split(/(?<=[。！？])/)
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence.length >= 16)
    );
    for (let round = 0; round < 6 && points.length < limit; round += 1) {
      for (const bag of bags) {
        if (points.length >= limit) break;
        if (bag[round]) push("", bag[round]);
      }
    }
  }
  if (points.length === 0) push("", text);
  return points.slice(0, limit);
}

const SUB_HEADING = /^(第[一二三四五六七八九十百千零\d]+\s*[章节讲课部分篇编]|[一二三四五六七八九十]+\s*[、．.]\s*[^\d]|[（(]\s*[一二三四五六七八九十\d]+\s*[)）]|\d+(?:\.\d+)*\s*[、．.]?\s*\S|【[^】]{2,20}】|附录\s*[A-Za-z]?|前言|引言|导言|序言|后记|结语|小结|本章小结|总结|注意|提示|要点)/;

function isSubHeading(line) {
  if (line.length > 30) return false;
  if (/[。！？；，、：:]$/.test(line)) return false;
  if (SUB_HEADING.test(line)) return true;
  return line.length <= 12 && !/[：:]/.test(line);
}

function isListLine(line) {
  return /^(?:[-•·*]|[（(]?[一二三四五六七八九十]+[）)、．.]|\d+[、．)]|[①-⑳])/.test(line);
}

/* 表格 / 图示碎片：短、不以句号收尾、含分隔符 */
function isTableFragment(line) {
  if (line.length > 34) return false;
  if (/[。！？；，、：:]$/.test(line)) return false;
  return /[\s·、]/.test(line);
}

function renderStepText(text, title) {
  const lines = String(text || "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (title && lines[0] === String(title).trim()) lines.shift();
  const blocks = [];
  let run = [];
  const flushRun = () => {
    if (run.length >= 2) {
      blocks.push(`<div class="step-rows">${run.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}</div>`);
    } else if (run.length === 1) {
      blocks.push(`<p class="step-para">${escapeHtml(run[0])}</p>`);
    }
    run = [];
  };
  for (const line of lines) {
    const heading = isSubHeading(line);
    const list = !heading && isListLine(line);
    if (!heading && !list && isTableFragment(line)) {
      run.push(line);
      continue;
    }
    flushRun();
    if (heading) blocks.push(`<h4 class="step-sub">${escapeHtml(line)}</h4>`);
    else if (list) blocks.push(`<p class="step-li">${escapeHtml(line)}</p>`);
    else blocks.push(`<p class="step-para">${escapeHtml(line)}</p>`);
  }
  flushRun();
  return blocks.join("");
}

function splitIntoSteps(text) {
  const lines = String(text || "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const steps = [];
  let current = null;
  const flush = () => {
    if (current && current.text.trim()) {
      steps.push({ title: current.title || firstClause(current.text), text: current.text.trim() });
    }
    current = null;
  };
  for (const line of lines) {
    const isHeading = line.length <= 40 && HEADING_PATTERN.test(line);
    if (isHeading && current && current.text.length >= 220) flush();
    if (!current) current = { title: isHeading ? line : "", text: "" };
    if (!current.title && !current.text && isHeading) current.title = line;
    current.text += (current.text ? "\n" : "") + line;
    if (current.text.length >= 1100) flush();
  }
  flush();
  if (steps.length === 0) steps.push({ title: "本节正文", text: String(text || "").trim() });
  return steps;
}

function buildSteps(unit) {
  if (Array.isArray(unit.aiBlocks) && unit.aiBlocks.length) {
    return unit.aiBlocks.map((block) => ({ title: block.title, text: block.text }));
  }
  if (!stepCache[unit.id]) stepCache[unit.id] = splitIntoSteps(unit.content);
  return stepCache[unit.id];
}

function getStepIndex(unitId) {
  return progress.steps[unitId] || 0;
}

function setStep(index) {
  if (!currentBookId || !currentUnitId) return;
  const unit = getUnit(currentBookId, currentUnitId);
  if (!unit || !unit.content) return;
  const steps = buildSteps(unit);
  const next = Math.max(0, Math.min(index, steps.length - 1));
  progress.steps[unit.id] = next;
  saveProgress();
  document.querySelectorAll(".step-chunk").forEach((element, i) => {
    element.classList.toggle("current", i === next);
    element.classList.toggle("passed", i < next);
  });
  document.querySelectorAll(".rail-item").forEach((element, i) => {
    element.classList.toggle("active", i === next);
    element.classList.toggle("done", i < next);
  });
  const counter = document.querySelector(".guide-count");
  if (counter) counter.textContent = `${next + 1}/${steps.length}`;
  const prev = document.querySelector('[data-action="step-prev"]');
  const nextButton = document.querySelector('[data-action="step-next"]');
  if (prev) prev.disabled = next === 0;
  if (nextButton) nextButton.disabled = next === steps.length - 1;
  const rail = document.querySelector(`.rail-item[data-step="${next}"]`);
  if (rail) rail.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  const target = document.querySelector(`.step-chunk[data-step="${next}"]`);
  if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderSteps(unit) {
  const steps = buildSteps(unit);
  const active = Math.max(0, Math.min(getStepIndex(unit.id), steps.length - 1));
  return `
    <div class="guide-bar">
      <ol class="step-rail" aria-label="本节步骤">
        ${steps
          .map(
            (step, index) =>
              `<li><button class="rail-item ${index === active ? "active" : ""} ${index < active ? "done" : ""}" type="button" data-action="goto-step" data-step="${index}" title="${escapeHtml(step.title)}"><span class="rail-num">${index + 1}</span><span class="rail-title">${escapeHtml(step.title)}</span></button></li>`
          )
          .join("")}
      </ol>
      <div class="guide-nav">
        <button class="tiny-button" type="button" data-action="step-prev" ${active === 0 ? "disabled" : ""}>上一步</button>
        <span class="guide-count">${active + 1}/${steps.length}</span>
        <button class="tiny-button" type="button" data-action="step-next" ${active === steps.length - 1 ? "disabled" : ""}>下一步</button>
      </div>
    </div>
    <div class="step-flow">
      ${steps
        .map((step, index) => {
          const minutes = Math.max(1, Math.round(step.text.length / 380));
          return `<section class="step-chunk ${index === active ? "current" : ""} ${index < active ? "passed" : ""}" data-step="${index}">
            <p class="step-label">第 ${index + 1} 步 · 约 ${minutes} 分钟</p>
            <h3 class="step-heading">${escapeHtml(step.title)}</h3>
            <div class="step-text">${renderStepText(step.text, step.title)}</div>
          </section>`;
        })
        .join("")}
    </div>
    <div class="quiz-cta">
      <p>这一节读完了？用 3 道自测题确认自己真的记住了。</p>
      <button class="small-button primary" type="button" data-action="quiz-me">让 AI 考考我</button>
    </div>
  `;
}

/* ==================== 目录 · 跳转定位 ==================== */

const normalizeText = (value) => String(value || "").replace(/\s+/g, "");

function unitHeadings(bookId, unitId) {
  return toc[bookId]?.[unitId] || [];
}

function findStepForHeading(unit, title) {
  const steps = buildSteps(unit);
  const key = normalizeText(title);
  if (!key) return -1;
  const index = steps.findIndex(
    (step) => normalizeText(step.title).includes(key) || key.includes(normalizeText(step.title))
  );
  if (index >= 0) return index;
  return steps.findIndex((step) => normalizeText(step.text).includes(key));
}

function flashElement(element) {
  if (!element) return;
  element.classList.add("flash");
  setTimeout(() => element.classList.remove("flash"), 1800);
}

function activateTab(name) {
  readerTab = name;
  /* 目标视图不在 DOM 里就整体重绘一次，避免出现“切了页签但什么也没显示” */
  if (!document.querySelector(`.tab-panel[data-panel="${name}"]`)) {
    rerenderCurrentUnit({ sidebar: false });
    return;
  }
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });
  document.querySelectorAll(".reader-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.tab === name);
  });
}

function jumpToStep(index) {
  activateTab("read");
  setStep(index);
  flashElement(document.querySelector(`.step-chunk[data-step="${index}"]`));
}

function jumpToHeading(bookId, unitId, title, first) {
  const unit = getUnit(bookId, unitId);
  if (!unit) return;
  readerTab = "read";
  renderBook(bookId, unitId);
  if (isQuiz(books[bookId])) {
    const card = first ? document.querySelector(`[data-question-card="${bookId}-question-${first}"]`) : null;
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "start" });
      flashElement(card);
    }
    return;
  }
  const index = findStepForHeading(unit, title);
  if (index >= 0) {
    setStep(index);
    flashElement(document.querySelector(`.step-chunk[data-step="${index}"]`));
  } else {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

/* ==================== 滚动联动（本节目录跟随） ==================== */

let stepObserver = null;

function highlightStep(index) {
  const chunks = document.querySelectorAll(".step-chunk");
  if (!chunks.length || index < 0 || index >= chunks.length) return;
  chunks.forEach((element, i) => {
    element.classList.toggle("current", i === index);
    element.classList.toggle("passed", i < index);
  });
  document.querySelectorAll(".rail-item").forEach((element, i) => {
    element.classList.toggle("active", i === index);
    element.classList.toggle("done", i < index);
  });
  const counter = document.querySelector(".guide-count");
  if (counter) counter.textContent = `${index + 1}/${chunks.length}`;
  const rail = document.querySelector(`.rail-item[data-step="${index}"]`);
  if (rail) rail.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
}

function initScrollSpy() {
  if (stepObserver) {
    stepObserver.disconnect();
    stepObserver = null;
  }
  const chunks = document.querySelectorAll(".step-chunk");
  if (!chunks.length) return;
  stepObserver = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible.length) highlightStep(Number(visible[0].target.dataset.step));
    },
    { rootMargin: "-140px 0px -55% 0px", threshold: 0 }
  );
  chunks.forEach((chunk) => stepObserver.observe(chunk));
}

/* ==================== 形象教学：结构图 / 卡片 ==================== */

function stepMinutes(text) {
  return Math.max(1, Math.round(String(text).length / 380));
}

function renderStructureMap(unit) {
  const steps = buildSteps(unit);
  const active = getStepIndex(unit.id);
  return `
    <ol class="map-flow">
      ${steps
        .map(
          (step, index) => `
        <li class="map-node ${index === active ? "active" : ""}">
          <button class="map-button" type="button" data-action="map-jump" data-step="${index}">
            <span class="map-index">${index + 1}</span>
            <span class="map-body">
              <strong class="map-title">${escapeHtml(step.title)}</strong>
              <span class="map-points">${stepKeyPoints(step.text, 2, step.title)
                .map((point) => `<span class="map-point">${point.label ? `<em>${escapeHtml(point.label)}</em>` : ""}${escapeHtml(point.body)}</span>`)
                .join("")}</span>
              <span class="map-meta">约 ${stepMinutes(step.text)} 分钟 · ${step.text.length} 字</span>
            </span>
          </button>
        </li>`
        )
        .join("")}
    </ol>
  `;
}

function findStepForQuote(unit, quote) {
  const key = String(quote || "").replace(/\s+/g, "");
  if (key.length < 6) return -1;
  const needle = key.slice(0, Math.min(28, key.length));
  return buildSteps(unit).findIndex((step) => String(step.text || "").replace(/\s+/g, "").includes(needle));
}

function cardStarButton(bookId, unitId, kind, ident, title) {
  const key = cardFavoriteKey(bookId, unitId, kind, ident);
  const active = isCardFavorite(key);
  return `<button class="card-star-btn ${active ? "active" : ""}" type="button" data-action="toggle-card-star" data-book="${escapeHtml(bookId)}" data-unit="${escapeHtml(unitId)}" data-kind="${escapeHtml(kind)}" data-ident="${escapeHtml(ident)}" data-title="${escapeHtml(title)}" aria-label="${active ? "取消收藏" : "收藏这张卡片"}" aria-pressed="${active}">${active ? "★" : "☆"}</button>`;
}

function renderCardToolbar(book, unit) {
  const count = cardFavoriteCount(book.id, unit.id);
  const canSmart = !isQuiz(book) && !book.pdfMode;
  return `
    <div class="card-toolbar">
      <button class="card-filter ${favoriteOnly ? "active" : ""}" type="button" data-action="toggle-favorite-filter" aria-pressed="${favoriteOnly}">
        <span>${favoriteOnly ? "★" : "☆"} 只看收藏</span><em>${count}</em>
      </button>
      ${canSmart ? `<button class="small-button" type="button" data-action="open-smart-redo">AI 重做卡片</button>` : ""}
    </div>
  `;
}

function renderSmartCardPanel(book, unit, smart) {
  const cards = Array.isArray(smart.cards) ? smart.cards : [];
  const sourceText = String(unit.content || "").replace(/\s+/g, " ").trim();
  const rows = cards.map((card, index) => {
    const key = cardFavoriteKey(book.id, unit.id, "smart", card.title || String(index));
    return { card, index, key, favorite: isCardFavorite(key) };
  });
  const visible = favoriteOnly ? rows.filter((row) => row.favorite) : rows;
  const toolbar = renderCardToolbar(book, unit);
  if (!visible.length) {
    return `${toolbar}
      <div class="empty-state">这一节还没有收藏的卡片。点卡片右上角的「☆」就能收藏。</div>`;
  }
  return `
    ${toolbar}
    <div class="card-intro smart-intro">
      <span class="smart-badge">AI 拆卡</span>
      <strong>这一节被整理成 ${cards.length} 张知识卡片</strong>
      <span>${smart.summary ? escapeHtml(smart.summary) : "卡片由 AI 依据本节原文提炼，点带「原文定位」的卡片可以回到对应段落。"}</span>
    </div>
    <div class="card-grid smart-card-grid">
      ${visible
        .map(({ card, index, key, favorite }) => {
          const candidateQuote = String(card.quote || "").replace(/\s+/g, " ").trim();
          const quote = candidateQuote && sourceText.includes(candidateQuote) ? candidateQuote : "";
          const stepIndex = quote ? findStepForQuote(unit, quote) : -1;
          return `
        <div class="card-cell ${favorite ? "starred" : ""}">
          <button class="concept-card smart-card" type="button" data-action="smart-jump" data-step="${stepIndex}">
            <span class="concept-kind">知识卡片 ${String(index + 1).padStart(2, "0")}${stepIndex >= 0 ? '<em class="smart-anchor">原文定位</em>' : ""}</span>
            <strong class="concept-title">${escapeHtml(card.title || "知识要点")}</strong>
            <span class="concept-points">${(card.points || [])
              .map((point) => `<span class="concept-point">${point.key ? `<em class="concept-key">${escapeHtml(point.key)}</em>` : ""}${escapeHtml(point.text || "")}</span>`)
              .join("")}</span>
            ${quote ? `<span class="concept-quote">“${escapeHtml(quote)}”</span>` : ""}
            <span class="concept-foot">${stepIndex >= 0 ? "点卡片回到原文这一句 →" : "留在卡片视图复习"}</span>
          </button>
            ${cardStarButton(book.id, unit.id, "smart", card.title || String(index), card.title || "知识卡片")}
        </div>`;
        })
        .join("")}
    </div>
  `;
}

function renderCardPanel(book, unit) {
  if (isQuiz(book)) {
    const groups = new Map();
    unit.questions.forEach((question) => {
      const key = question.section || "题目";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(question);
    });
    return `
      <div class="card-grid">
        ${Array.from(groups.entries())
          .map(([section, list]) => {
            const known = list.filter((q) => progress.questions[q.id] === "known").length;
            const unknown = list.filter((q) => progress.questions[q.id] === "unknown").length;
            return `
          <button class="concept-card" type="button" data-action="jump-question" data-first="${list[0].number}">
            <span class="concept-kind">${escapeHtml(section)}</span>
            <strong class="concept-title">${list.length} 题 · 第 ${list[0].number}–${list[list.length - 1].number} 题</strong>
            <span class="concept-line">会 ${known} · 不会 ${unknown} · 未做 ${list.length - known - unknown}</span>
          </button>`;
          })
          .join("")}
      </div>
    `;
  }
  if (unit.smart && Array.isArray(unit.smart.cards) && unit.smart.cards.length) {
    return renderSmartCardPanel(book, unit, unit.smart);
  }
  const steps = buildSteps(unit);
  const toolbar = renderCardToolbar(book, unit);
  const rows = steps.map((step, index) => {
    const key = cardFavoriteKey(book.id, unit.id, "step", index);
    return { step, index, key, favorite: isCardFavorite(key) };
  });
  const visible = favoriteOnly ? rows.filter((row) => row.favorite) : rows;
  if (!visible.length) {
    return `${toolbar}<div class="empty-state">这一节还没有收藏的卡片。点卡片右上角的「☆」就能收藏。</div>`;
  }
  return `
    ${toolbar}
    <div class="card-intro">
      <strong>这一节的 ${steps.length} 张要点卡片</strong>
      <span>每张卡片就是一步，点卡片直接跳到那一段去读；右上角「☆」可以收藏。</span>
    </div>
    <div class="card-grid">
      ${visible
        .map(({ step, index, key, favorite }) => {
          const points = stepKeyPoints(step.text, 3, step.title);
          return `
        <div class="card-cell ${favorite ? "starred" : ""}">
          <button class="concept-card" type="button" data-action="map-jump" data-step="${index}">
            <span class="concept-kind">第 ${index + 1} 步 · 约 ${stepMinutes(step.text)} 分钟</span>
            <strong class="concept-title">${escapeHtml(step.title)}</strong>
            <span class="concept-points">${points
              .map((point) => `<span class="concept-point">${point.label ? `<em class="concept-key">${escapeHtml(point.label)}</em>` : ""}${escapeHtml(point.body)}</span>`)
              .join("")}</span>
            <span class="concept-foot">共 ${step.text.length} 字 · 点开读这一步 →</span>
          </button>
          ${cardStarButton(book.id, unit.id, "step", String(index), step.title)}
        </div>`;
        })
        .join("")}
    </div>
  `;
}

function renderVisualPanel(book, unit) {
  if (isQuiz(book)) return renderQuizVisual(book, unit);
  const steps = buildSteps(unit);
  return `
    <div class="visual-wrap">
      <section class="visual-block">
        <h3 class="visual-title">本节结构图</h3>
        <p class="visual-hint">这一节被拆成 ${steps.length} 步，点任意一步直接跳过去读。</p>
        ${renderStructureMap(unit)}
      </section>
      <section class="visual-block">
        <h3 class="visual-title">AI 图解</h3>
        <p class="visual-hint">让 AI 把这一节画成图，比读一大段文字更快看懂。图会存下来，下次打开还在。</p>
        <div class="diagram-actions">
          <button class="small-button primary" type="button" data-action="make-diagram" data-style="flowchart">画流程图</button>
          <button class="small-button" type="button" data-action="make-diagram" data-style="mindmap">画概念关系图</button>
          <button class="small-button" type="button" data-action="make-diagram" data-style="timeline">画阶段演进图</button>
        </div>
        <div class="diagram-host" id="diagram-host">${renderCachedDiagram(unit)}</div>
      </section>
    </div>
  `;
}

/* ==================== 形象教学：AI 图解（Mermaid） ==================== */

const diagramKey = "zhuye-diagram-v1";
const legacyDiagramKey = "sanshu-diagram-v1";
let diagramCache = loadDiagrams();

function loadDiagrams() {
  try {
    return JSON.parse(readStore(diagramKey, legacyDiagramKey) || "{}");
  } catch {
    return {};
  }
}

function saveDiagrams() {
  try {
    localStorage.setItem(diagramKey, JSON.stringify(diagramCache));
  } catch {
    /* 存不下就放弃缓存 */
  }
}

let mermaidReady = null;

function ensureMermaid() {
  if (!mermaidReady) {
    mermaidReady = new Promise((resolve, reject) => {
      if (window.mermaid) {
        resolve(window.mermaid);
        return;
      }
      const script = document.createElement("script");
      script.src = "./vendor/mermaid.min.js";
      script.onload = () => {
        window.mermaid.initialize({
          startOnLoad: false,
          securityLevel: "loose",
          theme: "base",
          fontFamily: '"PingFang SC","Microsoft YaHei",system-ui,sans-serif',
          themeVariables: {
            primaryColor: "#e2edf2",
            primaryTextColor: "#12171d",
            primaryBorderColor: "#1f5f7a",
            lineColor: "#a5adba",
            fontSize: "14px",
          },
        });
        resolve(window.mermaid);
      };
      script.onerror = () => reject(new Error("图解引擎加载失败"));
      document.head.appendChild(script);
    });
  }
  return mermaidReady;
}

function extractMermaid(text) {
  const fenced = String(text).match(/```(?:mermaid)?\s*([\s\S]*?)```/);
  if (fenced && fenced[1].trim()) return fenced[1].trim();
  const bare = String(text).trim();
  if (/^(flowchart|graph|mindmap|timeline|sequenceDiagram|classDiagram|stateDiagram)/.test(bare)) return bare;
  return "";
}

async function renderMermaidInto(host, code) {
  try {
    await ensureMermaid();
    const id = `mmd-${Math.random().toString(36).slice(2)}`;
    const { svg } = await window.mermaid.render(id, code);
    host.innerHTML = `
      <button class="diagram-zoom-trigger" type="button" data-action="open-diagram-zoom" aria-label="放大查看这张 AI 图解">
        <span class="diagram-box">${svg}</span>
        <span class="diagram-zoom-hint">点击放大查看</span>
      </button>
      <details class="diagram-src"><summary>查看图源</summary><pre>${escapeHtml(code)}</pre></details>`;
  } catch (error) {
    host.innerHTML = `
      <div class="diagram-fail">
        <p>这张图 AI 画得不合规范，换个类型或再点一次试试。</p>
        <pre>${escapeHtml(code)}</pre>
      </div>`;
  }
}

function openDiagramZoom() {
  const box = document.querySelector("#diagram-host .diagram-box");
  if (!box) {
    toast("还没有可以放大的图解", true);
    return;
  }
  closeDiagramZoom();
  const root = document.createElement("div");
  root.id = "diagram-lightbox";
  root.className = "diagram-lightbox";
  root.dataset.action = "close-diagram-zoom";
  root.innerHTML = `
    <div class="diagram-lightbox-inner" role="dialog" aria-modal="true" aria-label="放大查看 AI 图解">
      <header class="diagram-lightbox-head">
        <div>
          <p class="settings-kicker">AI DIAGRAM · 放大地图</p>
          <strong>拖动滚动条查看完整结构</strong>
        </div>
        <button class="modal-close" type="button" data-action="close-diagram-zoom" aria-label="关闭放大视图">×</button>
      </header>
      <div class="diagram-lightbox-canvas"><div class="diagram-box">${box.innerHTML}</div></div>
      <p class="diagram-lightbox-foot">按 Esc 或点击空白处关闭</p>
    </div>`;
  document.body.appendChild(root);
  document.body.classList.add("modal-open");
}

function closeDiagramZoom() {
  const root = document.querySelector("#diagram-lightbox");
  if (root) root.remove();
  if (!settingsState && !importState && !smartRedoState) document.body.classList.remove("modal-open");
}

function renderCachedDiagram(unit) {
  if (diagramCache[unit.id]) return `<div class="diagram-host-inner" id="diagram-host-inner"></div>`;
  const steps = buildSteps(unit);
  return `
    <div class="diagram-empty">
      <div class="diagram-sketch" aria-hidden="true">
        <span class="sketch-node">${escapeHtml(clip(unit.title, 12))}</span>
        <span class="sketch-stem"></span>
        <span class="sketch-row">
          ${steps
            .slice(0, 3)
            .map((step) => `<span class="sketch-leaf">${escapeHtml(clip(step.title, 10))}</span>`)
            .join("")}
        </span>
      </div>
      <strong class="diagram-empty-title">这一节还没有图解</strong>
      <p class="diagram-empty-text">上面三个按钮选一个，AI 会把「${escapeHtml(clip(unit.title, 22))}」画成图（约 10–30 秒），画好会存在本地，下次打开还在。</p>
    </div>`;
}

async function askOnce(prompt) {
  const book = books[currentBookId];
  const unit = getUnit(currentBookId, currentUnitId);
  const response = await fetch("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      task: "diagram",
      messages: [{ role: "user", content: prompt }],
      context: { bookTitle: book?.title, unitTitle: unit?.title },
    }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = new Error(data.error || `请求失败：${response.status}`);
    error.status = response.status;
    throw error;
  }
  return await response.text();
}

async function makeDiagram(style) {
  const unit = getUnit(currentBookId, currentUnitId);
  const host = document.querySelector("#diagram-host");
  if (!unit || !host) return;
  const labels = { flowchart: "因果流程图", mindmap: "概念关系图", timeline: "阶段演进图" };
  const hint = {
    flowchart: "用 flowchart TD，画出「条件/输入 → 机制 → 结果 → 反馈」的因果链，必须有判断分支和回退箭头",
    mindmap: "用 flowchart LR，画出概念之间的依赖、支持、冲突或转化关系，不要画成目录树",
    timeline: "用 flowchart TD，按阶段拆 subgraph，画出前一阶段如何导致后一阶段，以及失败会退回哪里",
  }[style] || "用 flowchart TD";
  host.innerHTML = `<p class="diagram-status">正在让 AI 画${labels[style] || "图"}…（大约 10–30 秒）</p>`;
  const prompt = [
    `请阅读下面这一节，把它画成一张有解释力的 Mermaid ${labels[style] || "图"}。`,
    "这不是目录，也不是把标题排成树。读者看完图，应该能回答：为什么会这样、在什么条件下会变、失败时退回哪里。",
    "硬性要求：",
    "1. 只输出一个 ```mermaid 代码块，不要任何解释文字。",
    `2. ${hint}。`,
    "3. 节点 10–18 个，节点文字 8–28 个汉字；节点必须写原文里的具体概念、动作、条件或结果，禁止“概述”“第一部分”“其他内容”这类空标题。",
    "4. 主干至少包含五层：触发条件/输入 → 关键机制 → 中间结果 → 最终输出 → 反馈或失败边界。",
    "5. 至少 2 个条件判断（菱形节点），至少 1 条回到上游的反馈箭头，至少 1 个边界条件或反例。",
    "6. 主要箭头必须写关系文字，格式如 A -->|触发| B、C -->|条件不满足| D；不要只画没有语义的连线。",
    "7. 用 subgraph 按「输入 / 处理 / 输出 / 反馈」或「阶段一 / 阶段二 / 阶段三」分层，让结构一眼能看懂。",
    "8. 只依据下面内容，不要编造原文没有的事实；可以合并同义信息，但不能只罗列章节标题。",
    "9. Mermaid 语法要稳：含空格或标点的中文节点写成 A[\"具体文字\"]，判断节点写成 B{\"条件\"}，不要在节点文字里使用未转义的双引号。",
    "",
    `章节标题：${unit.title}`,
    "章节内容：",
    String(unit.content).slice(0, 8000),
  ].join("\n");
  try {
    const raw = await askOnce(prompt);
    const code = extractMermaid(raw);
    if (!code) throw new Error("AI 没有返回可识别的图");
    diagramCache[unit.id] = code;
    saveDiagrams();
    await renderMermaidInto(host, code);
  } catch (error) {
    const needsKey = error.status === 503 || /API Key|还没有配置/.test(error.message);
    host.innerHTML = `<p class="diagram-status error">画图失败：${escapeHtml(error.message)}${needsKey ? '<br><button class="inline-settings-link" type="button" data-action="open-settings">去设置 API Key</button>' : "<br>可以再点一次试试。"}</p>`;
  }
}

/* ==================== 形象教学：题库可视化 ==================== */

function donutChart(segments, size = 158, thickness = 24) {
  const total = segments.reduce((sum, item) => sum + item.value, 0) || 1;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const rings = segments
    .map((item) => {
      const length = (item.value / total) * circumference;
      const circle = `<circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="${item.color}" stroke-width="${thickness}" stroke-dasharray="${length} ${circumference - length}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${size / 2} ${size / 2})"></circle>`;
      offset += length;
      return circle;
    })
    .join("");
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="donut" role="img" aria-label="题型分布">${rings}</svg>`;
}

function dayStats(unit) {
  const total = unit.questions.length;
  const known = unit.questions.filter((q) => progress.questions[q.id] === "known").length;
  const unknown = unit.questions.filter((q) => progress.questions[q.id] === "unknown").length;
  return { total, known, unknown, settled: known + unknown, percent: total ? Math.round(((known + unknown) / total) * 100) : 0 };
}

function renderQuizVisual(book, unit) {
  const units = getUnits(book.id);
  const sections = new Map();
  (unit.questions || []).forEach((question) => {
    const key = question.section || "题目";
    sections.set(key, (sections.get(key) || 0) + 1);
  });
  const sectionTags = Array.from(sections.entries())
    .map(([label, value]) => `<span class="section-tag">${escapeHtml(label)} <strong>${value}</strong> 题</span>`)
    .join("");
  /* 按题型配色画环没用：一组里往往只有一种题型，画出来就是一个纯色圆圈。
     改画「已掌握 / 待复习 / 未作答」，每一格都在告诉你要不要复习。 */
  const unitStats = dayStats(unit);
  const segments = [
    { label: "已掌握", value: unitStats.known, color: "#1b5e4a" },
    { label: "待复习", value: unitStats.unknown, color: "#b23a2f" },
    { label: "未作答", value: Math.max(0, unitStats.total - unitStats.settled), color: "#b9c0cc" },
  ].filter((item) => item.value > 0);
  if (!segments.length) segments.push({ label: "未作答", value: 1, color: "#b9c0cc" });
  const dated = Boolean(book.examDate);
  const exam = dated ? new Date(`${book.examDate}T00:00:00`) : null;
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return `
    <div class="visual-wrap">
      <section class="visual-block">
        <h3 class="visual-title">${dated ? "冲刺时间轴" : "练习组时间轴"}</h3>
        <p class="visual-hint">点任意一组直接跳过去。进度条会随你标记「会 / 不会」实时更新。</p>
        <ol class="day-timeline">
          ${units
            .map((day, index) => {
              const stats = dayStats(day);
              const date = dated ? new Date(exam.getTime() - (units.length - 1 - index) * 86400000) : null;
              const tag = !dated
                ? `共 ${units.length} 组`
                : date.getTime() < todayStart.getTime() ? "已过去" : date.getTime() === todayStart.getTime() ? "就是今天" : "计划中";
              return `
            <li class="day-row">
              <span class="day-rail-dot" aria-hidden="true"></span>
              <button class="day-card ${day.id === unit.id ? "current" : ""}" type="button" data-action="open-unit" data-book="${book.id}" data-unit="${day.id}">
                <span class="day-head">
                  <strong>第 ${index + 1} 组</strong>
                  <span class="day-date">${date ? `${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${tag}` : tag}</span>
                </span>
                <span class="day-title">${escapeHtml(day.title)}</span>
                <span class="day-progress">
                  <span class="day-track"><span class="day-fill" style="width:${stats.percent}%"></span></span>
                  <span class="day-num">已过 ${stats.settled}/${stats.total} 题 · 会 ${stats.known} · 不会 ${stats.unknown}</span>
                </span>
              </button>
            </li>`;
            })
            .join("")}
        </ol>
      </section>
      <section class="visual-block">
        <h3 class="visual-title">本组掌握情况</h3>
        <p class="visual-hint">标过「会了 / 不会」之后这个环会实时更新，复习先盯红色的那块。</p>
        <div class="donut-row">
          ${donutChart(segments)}
          <div class="donut-side">
            <ul class="donut-legend">
              ${segments
                .map(
                  (item) =>
                    `<li><span class="legend-dot" style="background:${item.color}"></span>${escapeHtml(item.label)} <strong>${item.value}</strong> 题</li>`
                )
                .join("")}
            </ul>
            <div class="section-tags">${sectionTags}</div>
          </div>
        </div>
      </section>
    </div>
  `;
}

function collectWrongQuestions(bookId = currentBookId) {
  const book = books[bookId];
  if (!isQuiz(book)) return [];
  return getUnits(bookId)
    .flatMap((unit) => (unit.questions || []).map((question) => ({ unit, question })))
    .filter(({ question }) => progress.questions[question.id] === "unknown");
}

function setAiVisible(visible) {
  aiVisible = visible;
  const layout = document.querySelector(".book-layout");
  if (layout) layout.classList.toggle("ai-hidden", !visible);
  const panel = document.querySelector("#ai-panel");
  if (panel) panel.classList.toggle("hidden-panel", !visible);
  aiToggle.setAttribute("aria-label", visible ? "隐藏 AI 助教" : "显示 AI 助教");
}

function progressRing(percent) {
  return `<div class="progress-ring" style="--progress:${percent}%" role="img" aria-label="完成度 ${percent}%"><span>${percent}%</span></div>`;
}

function bookCard(book) {
  const percent = progressPercent(book.id);
  const units = getUnits(book.id);
  const questionCount = isQuiz(book)
    ? units.reduce((total, unit) => total + ((unit.questions && unit.questions.length) || 0), 0)
    : 0;
  const note =
    isQuiz(book) && book.examDate
      ? `<div class="military-note">已排好 ${units.length} 组练习，考试日 ${escapeHtml(book.examDate)}。</div>`
      : "";
  const meta = isQuiz(book) ? `${units.length} 组 · ${questionCount} 题` : `${units.length} 节`;
  return `
    <div class="book-card" style="--accent:${book.accent};--accent-soft:${book.accent}1f">
      <button class="book-spine" type="button" data-action="open-book" data-book="${book.id}">
        <span class="spine-top">
          <span class="spine-kind">${kindLabel(book)}</span>
          <span class="spine-title">${escapeHtml(book.title)}</span>
          <span class="spine-subtitle">${escapeHtml(book.subtitle)}</span>
          ${note}
        </span>
        <span class="spine-meta">
          ${progressRing(percent)}
          <span class="spine-stats">
            <strong>${completedCount(book.id)} / ${units.length} 已完成</strong>
            <span>来源：${escapeHtml(book.source || "—")} · ${meta}</span>
            <span class="spine-cta">${isQuiz(book) ? "开始刷题" : "开始学习"} →</span>
          </span>
        </span>
      </button>
      <div class="book-tools">
        <button class="tiny-button" type="button" data-action="export-book" data-book="${book.id}">导出书</button>
        <button class="tiny-button${book.builtin ? " ghost" : " danger"}" type="button" data-action="delete-book" data-book="${book.id}" ${book.builtin ? "disabled title=\"内置书籍不可删除\"" : ""}>删除</button>
      </div>
    </div>
  `;
}

function renderHome() {
  resetChatForBook(null);
  currentBookId = null;
  currentUnitId = null;
  const all = Object.values(books);
  const learn = all.filter((book) => !isQuiz(book));
  const quiz = all.filter((book) => isQuiz(book));
  const shelf = (items, empty) =>
    items.length ? items.map(bookCard).join("") : `<p class="shelf-empty">${empty}</p>`;
  app.innerHTML = `
    <section class="home">
      <div class="home-hero">
        <p class="home-eyebrow">Step by step · 分章节带学</p>
        <h1 class="home-title">你的书架，<em>一步一步读完</em></h1>
        <p class="home-subtitle">每一节都拆成若干小步，跟着步骤导轨走完再做自测；进度自动保存，AI 助教随时解答。也可以把自己手上的 PDF / Word 传进来，应用会自动做成和现有书一样的分章节结构。</p>
        <div class="home-actions">
          <button class="home-button primary" type="button" data-action="open-import">＋ 新增书籍</button>
          <button class="home-button" type="button" data-action="open-install">导入书籍包</button>
        </div>
      </div>
      <h2 class="shelf-title"><span>学习模式</span><em>${learn.length} 本</em></h2>
      <div class="book-shelf" data-shelf="learn">${shelf(learn, "还没有学习模式的书。点「新增书籍」，上传 PDF / Word 就能自动做成一本。")}</div>
      <h2 class="shelf-title"><span>刷题模式</span><em>${quiz.length} 本</em></h2>
      <div class="book-shelf" data-shelf="quiz">${shelf(quiz, "还没有刷题模式的书。上传题库时选「刷题模式」，会自动切题、拆选项、认答案。")}</div>
    </section>
  `;
}

function renderSidebarBookmarks(book) {
  const list = bookmarksForBook(book.id);
  if (!list.length) return "";
  return `
    <div class="toc-bookmarks">
      <p class="chapter-group">书签 <em>${list.length}</em></p>
      ${list
        .map((mark) => {
          const key = bookmarkKey(mark.bookId, mark.unitId);
          return `<div class="toc-bookmark-row ${mark.unitId === currentUnitId ? "active" : ""}">
            <button class="toc-bookmark-link" type="button" data-action="open-bookmark" data-key="${escapeHtml(key)}" title="${escapeHtml(mark.title)}">
              <span class="toc-bookmark-star" aria-hidden="true">★</span>
              <span class="toc-bookmark-title">${escapeHtml(mark.title)}</span>
            </button>
            <button class="toc-bookmark-remove" type="button" data-action="remove-bookmark" data-key="${escapeHtml(key)}" aria-label="移除书签">×</button>
          </div>`;
        })
        .join("")}
    </div>
  `;
}

function captureSidebarScroll() {
  const nav = document.querySelector(".chapter-nav");
  if (nav) sidebarScrollTop = nav.scrollTop;
  return sidebarScrollTop;
}

function restoreSidebarScroll() {
  const nav = document.querySelector(".chapter-nav");
  if (nav) nav.scrollTop = sidebarScrollTop;
}

function bindSidebarScroll() {
  const nav = document.querySelector(".chapter-nav");
  if (!nav) return;
  nav.onscroll = () => {
    sidebarScrollTop = nav.scrollTop;
  };
}

function refreshSidebar(book) {
  if (!book) return;
  captureSidebarScroll();
  const sidebar = document.querySelector(".chapter-sidebar");
  if (!sidebar) return;
  sidebar.outerHTML = renderSidebar(book);
  restoreSidebarScroll();
  bindSidebarScroll();
  bindSidebarSearch(book);
}

function renderSidebar(book) {
  const percent = progressPercent(book.id);
  const wrongCount = collectWrongQuestions(book.id).length;
  const query = sidebarQuery.trim().toLowerCase();
  const reviewEntry =
    isQuiz(book)
      ? `
        <button class="chapter-link review-link ${currentUnitId === WRONG_REVIEW_ID ? "active" : ""}" type="button" data-action="open-wrong-review">
          <span class="chapter-dot" aria-hidden="true"></span>
          <span class="toc-unit-title">错题总览（${wrongCount} 题）</span>
        </button>
      `
      : "";
  const groups = book.groups
    .map((group) => {
      const blocks = group.units
        .map((unit) => {
          const headings = unitHeadings(book.id, unit.id);
          const titleHit = !query || unit.title.toLowerCase().includes(query);
          const hits = query ? headings.filter((item) => item.title.toLowerCase().includes(query)) : headings;
          if (query && !titleHit && hits.length === 0) return "";
          const expanded = query ? true : expandedUnits.has(unit.id);
          const completed = isCompleted(book.id, unit.id);
          const showHeadings = expanded || (query && hits.length > 0);
          const list = query ? hits : headings;
          return `
            <div class="toc-unit">
              <div class="toc-unit-row">
                ${
                  headings.length
                    ? `<button class="toc-toggle ${showHeadings ? "open" : ""}" type="button" data-action="toggle-unit" data-unit="${unit.id}" aria-expanded="${showHeadings}" aria-label="展开或收起小节">${showHeadings ? "▾" : "▸"}</button>`
                    : `<span class="toc-toggle placeholder" aria-hidden="true"></span>`
                }
                <button class="chapter-link ${unit.id === currentUnitId ? "active" : ""} ${completed ? "completed" : ""}" type="button" data-action="open-unit" data-book="${book.id}" data-unit="${unit.id}">
                  <span class="chapter-dot" aria-hidden="true"></span>
                  <span class="toc-unit-title">${escapeHtml(unit.title)}</span>
                  ${headings.length ? `<span class="toc-count">${headings.length}</span>` : ""}
                </button>
              </div>
              ${
                showHeadings && list.length
                  ? `<ul class="toc-sub">${list
                      .map(
                        (item) => `<li>
                    <button class="toc-sub-link" type="button" data-action="jump-heading" data-book="${book.id}" data-unit="${unit.id}" data-title="${escapeHtml(item.title)}" data-first="${item.first || ""}" title="${escapeHtml(item.title)}">
                      <span class="toc-sub-dash" aria-hidden="true"></span>${escapeHtml(item.title)}
                    </button>
                  </li>`
                      )
                      .join("")}</ul>`
                  : ""
              }
            </div>
          `;
        })
        .join("");
      if (!blocks.trim()) return "";
      return `<p class="chapter-group">${escapeHtml(group.title)}</p>${blocks}${isQuiz(book) ? reviewEntry : ""}`;
    })
    .join("");
  return `
    <aside class="chapter-sidebar" style="--accent:${book.accent};--accent-soft:${book.accent}22">
      <div class="sidebar-header">
        <button class="sidebar-back" type="button" data-action="go-home">← 返回书架</button>
        <h2 class="sidebar-title">${escapeHtml(book.title)}</h2>
        <div class="sidebar-progress">
          <div class="progress-track"><div class="progress-fill" style="width:${percent}%"></div></div>
          <span>${completedCount(book.id)}/${getUnits(book.id).length}</span>
        </div>
        <label class="sidebar-search">
          <input id="toc-search" type="search" placeholder="搜索章 / 节…" value="${escapeHtml(sidebarQuery)}" autocomplete="off" />
        </label>
      </div>
      <div class="toc-tools">
        <span class="toc-tools-label">目录跳转</span>
        <button type="button" data-action="toc-expand-all">全展开</button>
        <button type="button" data-action="toc-collapse-all">全收起</button>
      </div>
      <nav class="chapter-nav" aria-label="${escapeHtml(book.title)}目录">${renderSidebarBookmarks(book)}${groups || `<p class="toc-empty">没有匹配的章节。</p>`}</nav>
    </aside>
  `;
}
function quizVerdict(question) {
  if (!progress.quizSubmitted[question.id]) return null;
  const selected = progress.quizSelections[question.id] || [];
  if (!selected.length) return null;
  const unverified = { kind: "unverified", text: "参考答案待核对，暂不判分。" };
  if (question.answerOrigin && question.answerOrigin !== "source") return unverified;
  let answer = String(question.answer || "").normalize("NFKC").trim().toUpperCase();
  if (question.section === "判断题") {
    if (["T", "TRUE", "正确", "对", "√", "✓"].includes(answer)) answer = "A";
    if (["F", "FALSE", "错误", "错", "×", "✗"].includes(answer)) answer = "B";
  }
  answer = answer.replace(/[\s,，、;；]/g, "");
  const labels = (question.options || []).map(o => String(o).normalize("NFKC").trim().match(/^([A-H])(?=[^A-Za-z]|$)/i)?.[1].toUpperCase());
  const multi = /多选|多项/.test(question.section || "");
  if (!/^[A-H]+$/.test(answer) || labels.some(l => !l) || new Set(labels).size !== labels.length ||
      [...answer].some(l => !labels.includes(l)) || (!multi && answer.length !== 1) ||
      selected.some(i => !Number.isInteger(i) || !labels[i])) return unverified;
  const expected = [...new Set(answer)].sort().join("");
  const actual = [...new Set(selected.map(i => labels[i]))].sort().join("");
  return actual === expected ? { kind: "correct", text: "✓ 回答正确" }
    : { kind: "incorrect", text: `✕ 回答错误。正确答案：${expected.split("").join("、")}` };
}

function quizFeedback(question) {
  const verdict = quizVerdict(question);
  return verdict ? `<p class="quiz-verdict ${verdict.kind}">${escapeHtml(verdict.text)}</p>` : "";
}

function syncQuizFeedback(question, card) {
  const submitted = Boolean(progress.quizSubmitted[question.id]);
  card.querySelector(".quiz-feedback").innerHTML = quizFeedback(question);
  card.querySelector(".answer-box").hidden = !submitted;
  const reveal = card.querySelector('[data-action="reveal-answer"]');
  reveal.textContent = submitted ? "隐藏答案" : "显示答案";
  reveal.setAttribute("aria-expanded", String(submitted));
  const submit = card.querySelector('[data-action="submit-quiz-answer"]');
  if (submit) submit.disabled = !(progress.quizSelections[question.id] || []).length;
}

function questionCard(question, index) {
  const status = progress.questions[question.id];
  const selected = Array.isArray(progress.quizSelections[question.id]) ? progress.quizSelections[question.id] : [];
  const options = (question.options || [])
    .map((option, optionIndex) => `<li><button class="question-option${selected.includes(optionIndex) ? " selected" : ""}" type="button" data-action="select-option" data-question="${question.id}" data-option="${optionIndex}" aria-pressed="${selected.includes(optionIndex)}">${escapeHtml(option)}</button></li>`)
    .join("");
  const answerText = describeAnswer(question);
  const submitted = Boolean(progress.quizSubmitted[question.id]);
  return `
    <article class="question-card ${status || ""} ${drillMode && index === drillIndex ? "drill-current" : ""}" data-question-card="${question.id}">
      <div class="question-head">
        <span class="question-number">${question.number}</span>
        <span class="question-section">${escapeHtml(question.section)}</span>
        ${question.warning ? `<span class="question-warning">${escapeHtml(question.warning)}</span>` : ""}
      </div>
      <p class="question-stem">${escapeHtml(question.stem)}</p>
      ${options ? `<ul class="option-list">${options}</ul>` : ""}
      <div class="quiz-feedback" role="status" aria-live="polite">${quizFeedback(question)}</div>
      <div class="question-actions">
        ${options && /多选|多项/.test(question.section || "") ? `<button class="small-button primary" type="button" data-action="submit-quiz-answer" data-question="${question.id}" ${selected.length ? "" : "disabled"}>提交答案</button>` : ""}
        <button class="small-button primary" type="button" data-action="reveal-answer" data-question="${question.id}" aria-expanded="${submitted}">${submitted ? "隐藏答案" : "显示答案"}</button>
        <button class="small-button" type="button" data-action="mark-known" data-question="${question.id}">会了</button>
        <button class="small-button danger" type="button" data-action="mark-unknown" data-question="${question.id}">不会</button>
        <button class="small-button" type="button" data-action="ask-question" data-question="${question.id}">问 AI</button>
      </div>
      <div class="answer-box" ${submitted ? "" : "hidden"}>${answerText}</div>
      <details class="raw-text">
        <summary>查看原文</summary>
        <pre>${escapeHtml(question.raw)}</pre>
      </details>
    </article>
  `;
}

function describeAnswer(question) {
  const answer = String(question.answer || "");
  const origin = { source: "原文答案", inferred: "AI 推断 · 请核对", unknown: "答案待核对" }[question.answerOrigin];
  const details = `${origin ? `<br><small>${origin}</small>` : ""}${question.explanation ? `<br>${escapeHtml(question.explanation)}` : ""}`;
  if (!answer) return "未识别答案，请查看原文" + details;
  if (question.section === "判断题") {
    const result = ["A", "T", "正确", "对"].includes(answer) ? "正确" : ["B", "F", "错误", "错"].includes(answer) ? "错误" : "待核对";
    return `答案：${escapeHtml(answer)} · ${result}${details}`;
  }
  if (!(question.options || []).length) return `参考答案：${escapeHtml(answer)}${details}`;
  const picked = (question.options || []).filter((option) => answer.includes(option[0].toUpperCase()));
  if (picked.length === 0) return `答案：${escapeHtml(answer)}（原 PDF 缺少该选项内容）${details}`;
  return `答案：${escapeHtml(answer)}<br>${picked.map((option) => `· ${escapeHtml(option)}`).join("<br>")}${details}`;
}

function renderWrongReview(book) {
  const wrong = collectWrongQuestions(book.id);
  const cards = wrong
    .map(({ unit, question }) => {
      const card = questionCard(question);
      return card.replace(
        '<div class="question-head">',
        `<div class="question-head"><span class="question-section">${escapeHtml(unit.title)}</span>`
      );
    })
    .join("");
  return `
    <section class="reader" style="--accent:${book.accent};--accent-soft:${book.accent}22">
      <header class="reader-header">
        <p class="reader-eyebrow">
          <span class="tag">考前巩固</span>
          <span>${escapeHtml(book.title)}</span>
        </p>
        <h1 class="reader-title">错题总览</h1>
        <p class="reader-meta">这里汇总你标记为“不会”的题目，共 ${wrong.length} 题。弄懂后再点“会了”，它会自动从这里消失。</p>
      </header>
      <div class="reader-body">
        <div class="question-list">
          ${cards || `<div class="empty-state">还没有错题。做题时点“不会”，题目就会收进这里。</div>`}
        </div>
      </div>
      <div class="step-bar">
        <span class="step-counter">错题 ${wrong.length} 题</span>
        <div class="step-actions">
          <button class="step-button primary" type="button" data-action="go-home">返回书架</button>
        </div>
      </div>
    </section>
  `;
}

function renderUnitBody(book, unit) {
  if (book.pdfMode) {
    const page = unit.pdfPage || unit.pageStart || 1;
    const href = `/api/source/${encodeURIComponent(book.id)}#page=${page}`;
    return `<div class="unit-content pdf-page">
      <div class="pdf-frame-wrap"><iframe class="pdf-frame" src="${href}&view=FitH&navpanes=0" title="第 ${page} 页原文"></iframe></div>
      <p class="pdf-note">第 ${page} / ${book.totalPages} 页 · 扫描版原文，可在框内滚动翻页、缩放。<a href="${href}" target="_blank" rel="noopener">在新窗口打开</a></p>
    </div>`;
  }
  if (isQuiz(book)) {
    const questions = onlyWrong
      ? unit.questions.filter((question) => progress.questions[question.id] === "unknown")
      : unit.questions;
    const known = unit.questions.filter((question) => progress.questions[question.id] === "known").length;
    const unknown = unit.questions.filter((question) => progress.questions[question.id] === "unknown").length;
    drillIndex = Math.max(0, Math.min(drillIndex, questions.length - 1));
    const settledCount = unit.questions.filter((question) => progress.questions[question.id]).length;
    const drillPercent = questions.length === 0 ? 0 : Math.round(((drillIndex + 1) / questions.length) * 100);
    const missingNote =
      Array.isArray(book.missingNumbers) && book.missingNumbers.length > 0
        ? `<p class="source-note">原题库缺编号 ${book.missingNumbers.join("、")}，这三道题在 PDF 中不存在，其余 197 题已全部收录。</p>`
        : "";
    return `
      <div class="unit-toolbar">
        <span>共 ${unit.questions.length} 题 · 会 ${known} · 不会 ${unknown}</span>
        <div class="toolbar-switches">
          <label class="unit-filter">
            <span>逐题闯关</span>
            <button class="switch" type="button" role="switch" aria-checked="${drillMode}" aria-label="逐题闯关" data-action="toggle-drill"></button>
          </label>
          <label class="unit-filter">
            <span>只看错题</span>
            <button class="switch" type="button" role="switch" aria-checked="${onlyWrong}" aria-label="只看错题" data-action="toggle-wrong"></button>
          </label>
        </div>
      </div>
      <div class="unit-guide">
        <p><strong>今天这样学</strong>：① 让 AI 把考点讲一遍 → ② 逐题自测，先做再对答案 → ③ 只刷错题。本组已过 ${settledCount}/${unit.questions.length} 题。</p>
        <div class="unit-guide-actions">
          <button class="small-button primary" type="button" data-action="preview-day">让 AI 带学今天的考点</button>
          <button class="small-button" type="button" data-action="toggle-drill">${drillMode ? "退出逐题闯关" : "开始逐题闯关"}</button>
          <button class="small-button" type="button" data-action="open-wrong-review">看错题总览</button>
        </div>
      </div>
      ${
        drillMode
          ? `<div class="drill-bar">
              <span class="drill-count">第 ${questions.length === 0 ? 0 : drillIndex + 1} / ${questions.length} 题</span>
              <div class="progress-track"><div class="progress-fill" style="width:${drillPercent}%"></div></div>
              <button class="tiny-button" type="button" data-action="drill-prev" ${drillIndex === 0 ? "disabled" : ""}>上一题</button>
              <button class="tiny-button" type="button" data-action="drill-next" ${drillIndex >= questions.length - 1 ? "disabled" : ""}>下一题</button>
            </div>`
          : ""
      }
      ${missingNote}
      <div class="question-list ${drillMode ? "drill" : ""}">
        ${questions.map((question, index) => questionCard(question, index)).join("") || `<div class="empty-state">这一组暂时没有错题，继续保持。</div>`}
      </div>
    `;
  }
  return `<div class="unit-content">${renderSteps(unit)}</div>`;
}

/* 三视图互斥：DOM 里同一时刻只挂一个面板，切到图解 / 要点卡片时原文不再出现在页面上 */
function renderActivePanel(book, unit) {
  /* 扫描版没有文字，图解/卡片无从生成，这里固定显示原文 */
  if (book.pdfMode) return `<div class="tab-panel" data-panel="read">${renderUnitBody(book, unit)}</div>`;
  if (readerTab === "visual") return `<div class="tab-panel" data-panel="visual">${renderVisualPanel(book, unit)}</div>`;
  if (readerTab === "cards") return `<div class="tab-panel" data-panel="cards">${renderCardPanel(book, unit)}</div>`;
  return `<div class="tab-panel" data-panel="read">${renderUnitBody(book, unit)}</div>`;
}

function renderReader(book, unit) {
  const index = getUnitIndex(book.id, unit.id);
  const units = getUnits(book.id);
  const completed = isCompleted(book.id, unit.id);
  const groupName = book.groups.find((group) => group.units.some((item) => item.id === unit.id))?.title || "";
  const pdfMode = Boolean(book.pdfMode);
  const pageText = pdfMode ? `扫描版 · 共 ${book.totalPages} 页` : (isQuiz(book) ? "题库" : `PDF 第 ${unit.pageStart} 页起`);
  const headingCount = unitHeadings(book.id, unit.id).length;
  const tabs = pdfMode
    ? [{ id: "read", label: "原文" }]
    : [
        { id: "read", label: isQuiz(book) ? "练习" : "阅读" },
        { id: "visual", label: "图解" },
        { id: "cards", label: "要点卡片" },
      ];
  const activeTab = pdfMode ? "read" : readerTab;
  const bookmarked = Boolean(progress.bookmarks && progress.bookmarks[bookmarkKey(book.id, unit.id)]);
  return `
    <section class="reader" style="--accent:${book.accent};--accent-soft:${book.accent}22">
      <header class="reader-header">
        <p class="reader-eyebrow">
          <span class="tag">${escapeHtml(groupName)}</span>
          <span>${escapeHtml(book.title)}</span>
          <span>${escapeHtml(pageText)}</span>
        </p>
        <h1 class="reader-title">${escapeHtml(unit.title)}</h1>
        <p class="reader-meta">${
          pdfMode
            ? "这份 PDF 是扫描/图片版，没有文字层，所以按页翻看原文；AI 图解和要点卡片需要文字内容，这里用不了。"
            : isQuiz(book)
              ? "先自测，再显示答案；标记“不会”的题会进入错题本。"
              : `这一节拆成 ${buildSteps(unit).length} 步${headingCount ? `、${headingCount} 个目录锚点` : ""}，跟着步骤导轨一步步读完，最后再做自测。`
        }</p>
      </header>
      <div class="reader-tabbar">
        <div class="reader-tabs" role="tablist" aria-label="学习视图">
          ${tabs
            .map(
              (tab) => `<button class="reader-tab ${activeTab === tab.id ? "active" : ""}" type="button" role="tab" aria-selected="${activeTab === tab.id}" data-action="reader-tab" data-tab="${tab.id}">${tab.label}</button>`
            )
            .join("")}
        </div>
        <button class="bookmark-toggle ${bookmarked ? "active" : ""}" type="button" data-action="toggle-bookmark" aria-pressed="${bookmarked}">${bookmarked ? "★ 已加书签" : "☆ 加书签"}</button>
      </div>
      <div class="reader-body">
        ${renderActivePanel(book, unit)}
      </div>
      <div class="step-bar">
        <span class="step-counter">${pdfMode ? `第 ${index + 1} / ${units.length} 页` : `${index + 1} / ${units.length}`}</span>
        <div class="step-actions">
          <button class="step-button" type="button" data-action="prev-unit" ${index === 0 ? "disabled" : ""}>${pdfMode ? "上一页" : "上一节"}</button>
          <button class="step-button ${completed ? "done" : "primary"}" type="button" data-action="complete-unit">${completed ? "已完成 ✓" : (pdfMode ? "完成本页" : "完成本节")}</button>
          <button class="step-button primary" type="button" data-action="next-unit" ${index === units.length - 1 ? "disabled" : ""}>${pdfMode ? "下一页 →" : "下一节 →"}</button>
        </div>
      </div>
    </section>
  `;
}
function renderAiPanel(book, unit) {
  const suggestions = [
    "用大白话解释这一节",
    "这一节的重点是什么？",
    "给我出 3 道自测题",
    "帮我做一个记忆口诀",
  ];
  return `
    <aside class="ai-panel ${aiVisible ? "" : "hidden-panel"}" id="ai-panel">
      <header class="ai-header">
        <div class="ai-title">
          <strong>AI 学习助教</strong>
          <small>${escapeHtml(book.title)} · ${escapeHtml(unit.title)}</small>
        </div>
        <button class="icon-button" type="button" data-action="toggle-ai" aria-label="关闭 AI 助教">×</button>
      </header>
      <div class="ai-messages" id="ai-messages">
        <div class="message assistant">你好，我是学习助教。可以先读当前章节，遇到不懂的地方直接问我。</div>
      </div>
      <div class="ai-suggestions">
        ${suggestions.map((text) => `<button type="button" data-action="ai-suggest" data-text="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join("")}
      </div>
      <form class="ai-input-row" id="ai-form">
        <textarea class="ai-input" id="ai-input" rows="1" placeholder="输入你的问题…"></textarea>
        <button class="ai-send" id="ai-send" type="submit" ${chatBusy ? "disabled" : ""}>发送</button>
      </form>
    </aside>
  `;
}

function syncStickyHeights() {
  const root = document.documentElement;
  const topbar = document.querySelector(".topbar");
  const tabbar = document.querySelector(".reader-tabbar");
  if (topbar) root.style.setProperty("--topbar-h", `${topbar.offsetHeight}px`);
  if (tabbar) root.style.setProperty("--reader-tabbar-h", `${tabbar.offsetHeight}px`);
}

function renderBook(bookId, unitId, viewOptions = {}) {
  const book = books[bookId];
  if (!book) return;
  resetChatForBook(bookId);
  const previousBookId = currentBookId;
  const previousUnitId = currentUnitId;
  captureSidebarScroll();
  if (previousBookId && previousBookId !== bookId) sidebarScrollTop = 0;
  currentBookId = bookId;
  const units = getUnits(bookId);
  currentUnitId = unitId || progress.lastUnit[bookId] || units[0]?.id;
  if (currentUnitId !== previousUnitId) {
    drillIndex = 0;
    readerTab = "read";
  }
  if (viewOptions.tab) readerTab = viewOptions.tab;
  if (currentUnitId !== WRONG_REVIEW_ID && (!currentUnitId || !getUnit(bookId, currentUnitId))) {
    currentUnitId = units[0]?.id;
  }
  const isReview = currentUnitId === WRONG_REVIEW_ID;
  const unit = isReview
    ? { id: WRONG_REVIEW_ID, title: "错题总览", content: "", questions: [] }
    : getUnit(bookId, currentUnitId);
  if (!unit) return;
  if (!isReview) {
    progress.lastUnit[bookId] = currentUnitId;
    expandedUnits.add(currentUnitId);
    saveProgress();
  }
  app.innerHTML = `
    <div class="book-layout ${aiVisible ? "" : "ai-hidden"}">
      ${renderSidebar(book)}
      ${isReview ? renderWrongReview(book) : renderReader(book, unit)}
      ${renderAiPanel(book, unit)}
    </div>
  `;
  bindSidebarSearch(book);
  bindSidebarScroll();
  restoreSidebarScroll();
  initScrollSpy();
  hydrateCachedDiagram();
  const input = document.querySelector("#ai-input");
  if (input) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendAI(input.value);
      }
    });
  }
  const form = document.querySelector("#ai-form");
  if (form) form.addEventListener("submit", (event) => {
    event.preventDefault();
    sendAI(document.querySelector("#ai-input")?.value || "");
  });
  syncStickyHeights();
  updateBookmarkButton();
  if (viewOptions.scrollY != null) {
    setTimeout(() => window.scrollTo({ top: Math.max(0, Number(viewOptions.scrollY) || 0), behavior: "auto" }), 0);
  }
}

function bindSidebarSearch(book) {
  const box = document.querySelector("#toc-search");
  if (!box) return;
  /* 只换目录区，不换整个侧栏：
     否则输入框本身也被替换，监听器随之丢失，第二次输入就没反应了；
     而且中文输入法正在拼字时换掉输入框会直接打断输入。 */
  const apply = () => {
    sidebarQuery = box.value;
    const current = books[currentBookId] || book;
    const nav = document.querySelector(".chapter-nav");
    if (!current || !nav) return;
    const holder = document.createElement("div");
    const keepScroll = nav.scrollTop;
    holder.innerHTML = renderSidebar(current);
    const nextNav = holder.querySelector(".chapter-nav");
    if (nextNav) {
      nextNav.scrollTop = keepScroll;
      sidebarScrollTop = keepScroll;
      nav.replaceWith(nextNav);
      bindSidebarScroll();
    }
  };
  box.addEventListener("input", apply);
  box.addEventListener("compositionend", apply);
  box.addEventListener("search", apply);
}

function hydrateCachedDiagram() {
  const host = document.querySelector("#diagram-host-inner");
  const code = diagramCache[currentUnitId];
  if (host && code) renderMermaidInto(host, code);
}

function scrollToDrillCard() {
  const card = document.querySelector(".question-list.drill .drill-current");
  if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
}

function rerenderCurrentUnit(options = {}) {
  if (!currentBookId || !currentUnitId) return;
  captureSidebarScroll();
  const book = books[currentBookId];
  const isReview = currentUnitId === WRONG_REVIEW_ID;
  const unit = isReview
    ? { id: WRONG_REVIEW_ID, title: "错题总览", content: "", questions: [] }
    : getUnit(currentBookId, currentUnitId);
  if (!book || !unit) return;
  const reader = document.querySelector(".reader");
  if (reader) {
    reader.outerHTML = isReview ? renderWrongReview(book) : renderReader(book, unit);
  }
  if (options.sidebar !== false) {
    refreshSidebar(book);
  } else {
    restoreSidebarScroll();
    bindSidebarScroll();
  }
  initScrollSpy();
  hydrateCachedDiagram();
  syncStickyHeights();
  updateBookmarkButton();
}

function renderMarkdown(text) {
  const escaped = escapeHtml(text);
  return escaped
    .replace(/```([\s\S]*?)```/g, (_, code) => `<pre><code>${code.trim()}</code></pre>`)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}

function appendMessage(role, content) {
  const container = document.querySelector("#ai-messages");
  if (!container) return null;
  const element = document.createElement("div");
  element.className = `message ${role}`;
  element.innerHTML = content;
  container.appendChild(element);
  container.scrollTop = container.scrollHeight;
  return element;
}

function updateAiHeader() {
  if (!currentBookId || !currentUnitId) return;
  const book = books[currentBookId];
  const unit = getUnit(currentBookId, currentUnitId);
  const label = document.querySelector(".ai-title small");
  if (book && unit && label) label.textContent = `${book.title} · ${unit.title}`;
}

async function sendAI(rawText) {
  const text = rawText.trim();
  const input = document.querySelector("#ai-input");
  const sendButton = document.querySelector("#ai-send");
  if (!text || chatBusy || !currentBookId || !currentUnitId) return;
  const controller = new AbortController();
  chatController = controller;
  chatBusy = true;
  if (input) input.value = "";
  if (sendButton) sendButton.disabled = true;
  appendMessage("user", renderMarkdown(text));
  const assistantElement = appendMessage("assistant", "正在思考…");
  const book = books[currentBookId];
  const unit = getUnit(currentBookId, currentUnitId);
  const context = {
    bookTitle: book?.title,
    unitTitle: unit?.title,
    content: unit?.content?.slice(0, 9000),
  };
  const recentMessages = chatMessages.slice(-12);
  try {
    const response = await fetch("/api/ask", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [...recentMessages, { role: "user", content: text }],
        context,
      }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const requestError = new Error(error.error || `请求失败：${response.status}`);
      requestError.status = response.status;
      throw requestError;
    }
    let answer = "";
    assistantElement.textContent = "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (chatController !== controller) return;
      if (done) break;
      answer += decoder.decode(value, { stream: true });
      assistantElement.innerHTML = renderMarkdown(answer);
      const container = document.querySelector("#ai-messages");
      if (container) container.scrollTop = container.scrollHeight;
    }
    if (chatController === controller) chatMessages.push({ role: "user", content: text }, { role: "assistant", content: answer });
  } catch (error) {
    if (controller.signal.aborted || chatController !== controller) return;
    assistantElement.classList.add("error");
    const needsKey = error.status === 503 || /API Key|还没有配置/.test(error.message);
    assistantElement.innerHTML = needsKey
      ? `AI 还不能用：${escapeHtml(error.message)}<button class="message-settings-link" type="button" data-action="open-settings">去设置 API Key</button>`
      : `AI 暂时不可用：${escapeHtml(error.message)}`;
  } finally {
    if (chatController === controller) {
      chatController = null;
      chatBusy = false;
      const activeButton = document.querySelector("#ai-send");
      if (activeButton) activeButton.disabled = false;
      document.querySelector("#ai-input")?.focus();
    }
  }
}

function openUnit(bookId, unitId) {
  renderBook(bookId, unitId);
  requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" }));
}

function goAdjacentUnit(direction) {
  if (!currentBookId || !currentUnitId) return;
  const index = getUnitIndex(currentBookId, currentUnitId);
  const nextIndex = index + direction;
  const units = getUnits(currentBookId);
  if (nextIndex < 0 || nextIndex >= units.length) return;
  openUnit(currentBookId, units[nextIndex].id);
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "toggle-card-star") {
    const bookId = target.dataset.book;
    const unitId = target.dataset.unit;
    const kind = target.dataset.kind === "smart" ? "smart" : "step";
    const starred = toggleCardFavorite(bookId, unitId, kind, target.dataset.ident || "", target.dataset.title || "");
    rerenderKeepingScroll({ sidebar: false });
    toast(starred ? "已收藏这张卡片" : "已取消收藏");
    return;
  }
  if (action === "toggle-favorite-filter") {
    favoriteOnly = !favoriteOnly;
    rerenderKeepingScroll({ sidebar: false });
    return;
  }
  if (action === "toggle-bookmark") {
    toggleCurrentBookmark();
    return;
  }
  if (action === "open-bookmark") {
    openSavedBookmark(target.dataset.key || "");
    return;
  }
  if (action === "remove-bookmark") {
    removeSavedBookmark(target.dataset.key || "");
    return;
  }
  if (action === "open-smart-redo") {
    openSmartRedo();
    return;
  }
  if (action === "close-smart-redo") {
    const fromBackdrop = target.classList.contains("modal-backdrop");
    if (fromBackdrop && event.target.closest(".smart-redo-dialog")) return;
    closeSmartRedo();
    return;
  }
  if (action === "toggle-select-unit") {
    if (!smartRedoState || smartRedoState.busy) return;
    const unitId = target.dataset.unit || "";
    if (target.checked) smartRedoState.selected.add(unitId);
    else smartRedoState.selected.delete(unitId);
    target.closest(".smart-unit-row")?.classList.toggle("selected", target.checked);
    syncSmartRedoSelection();
    return;
  }
  if (action === "select-all-units") {
    if (!smartRedoState || smartRedoState.busy) return;
    smartRedoUnits(books[smartRedoState.bookId]).forEach((unit) => smartRedoState.selected.add(unit.id));
    renderSmartRedoModal();
    return;
  }
  if (action === "clear-selection") {
    if (!smartRedoState || smartRedoState.busy) return;
    smartRedoState.selected.clear();
    renderSmartRedoModal();
    return;
  }
  if (action === "run-smart-redo") {
    runSmartRedo();
    return;
  }
  if (action === "open-diagram-zoom") {
    openDiagramZoom();
    return;
  }
  if (action === "close-diagram-zoom") {
    const fromBackdrop = target.classList.contains("diagram-lightbox");
    if (fromBackdrop && event.target.closest(".diagram-lightbox-inner")) return;
    closeDiagramZoom();
    return;
  }
  if (action === "open-settings") {
    openSettings();
    return;
  }
  if (action === "close-settings") {
    const fromBackdrop = target.classList.contains("modal-backdrop");
    if (fromBackdrop && event.target.closest(".settings-dialog")) return;
    closeSettings();
    return;
  }
  if (action === "save-settings") {
    saveSettings();
    return;
  }
  if (action === "clear-settings") {
    clearSettings();
    return;
  }
  if (action === "open-import") {
    settingsState = null;
    openImport();
    return;
  }
  if (action === "close-import") {
    /* 遮罩、「×」「取消」都要能关；只有点在对话框内部的空白处才忽略 */
    const fromBackdrop = target.classList.contains("modal-backdrop");
    if (fromBackdrop && event.target.closest(".import-dialog")) return;
    closeImport();
    return;
  }
  if (action === "pick-file") {
    const input = document.querySelector("#import-file");
    if (input) input.click();
    return;
  }
  if (action === "set-mode") {
    if (importState) {
      importState.mode = target.dataset.mode === "quiz" ? "quiz" : "learn";
      if (importState.mode === "quiz") importState.smart = true;
      importState.error = "";
    }
    renderImportModal();
    return;
  }
  if (action === "set-smart") {
    if (!importState) return;
    const wantsSmart = target.dataset.smart === "1";
    if (wantsSmart && !appSettings.smart.hasKey) {
      importState.smart = importState.mode === "quiz";
      importState.error = "智能制作需要先在右上角「设置」里配置主 API，或单独配置智能拆卡 API。";
      renderImportModal();
      return;
    }
    importState.smart = wantsSmart;
    importState.error = "";
    renderImportModal();
    return;
  }
  if (action === "start-import") {
    submitImport();
    return;
  }
  if (action === "export-book") {
    exportBook(target.dataset.book);
    return;
  }
  if (action === "delete-book") {
    deleteBook(target.dataset.book);
    return;
  }
  if (action === "open-install") {
    openInstall();
    return;
  }
  if (action === "go-home") {
    if (importState) closeImport();
    renderHome();
  } else if (action === "open-book") {
    renderBook(target.dataset.book);
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" }));
  } else if (action === "toggle-unit") {
    const unitId = target.dataset.unit;
    if (expandedUnits.has(unitId)) expandedUnits.delete(unitId);
    else expandedUnits.add(unitId);
    refreshSidebar(books[currentBookId]);
  } else if (action === "toc-expand-all") {
    getUnits(currentBookId).forEach((unit) => expandedUnits.add(unit.id));
    refreshSidebar(books[currentBookId]);
  } else if (action === "toc-collapse-all") {
    expandedUnits.clear();
    refreshSidebar(books[currentBookId]);
  } else if (action === "jump-heading") {
    jumpToHeading(target.dataset.book, target.dataset.unit, target.dataset.title, target.dataset.first);
  } else if (action === "map-jump") {
    if (readerTab !== "read") {
      readerTab = "read";
      rerenderCurrentUnit({ sidebar: false });
    }
    jumpToStep(Number(target.dataset.step));
  } else if (action === "smart-jump") {
    const stepIndex = Number(target.dataset.step);
    if (Number.isInteger(stepIndex) && stepIndex >= 0) {
      jumpToStep(stepIndex);
    } else {
      toast("这张卡片没有匹配到原文位置，留在卡片视图继续看就好。");
    }
  } else if (action === "jump-question") {
    jumpToHeading(currentBookId, currentUnitId, "", target.dataset.first);
  } else if (action === "reader-tab") {
    const tab = target.dataset.tab;
    if (tab !== readerTab) {
      const bar = document.querySelector(".reader-tabbar");
      const topbarH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--topbar-h")) || 0;
      const wasStuck = bar ? bar.getBoundingClientRect().top <= topbarH + 1 : false;
      let tabsTop = 0;
      for (let node = bar; node; node = node.offsetParent) tabsTop += node.offsetTop;
      readerTab = tab;
      rerenderCurrentUnit({ sidebar: false });
      window.scrollTo({ top: wasStuck ? Math.max(0, tabsTop - topbarH) : window.scrollY, behavior: "auto" });
    }
  } else if (action === "make-diagram") {
    makeDiagram(target.dataset.style);
  } else if (action === "open-unit") {
    openUnit(target.dataset.book, target.dataset.unit);
  } else if (action === "prev-unit") {
    goAdjacentUnit(-1);
  } else if (action === "next-unit") {
    goAdjacentUnit(1);
  } else if (action === "complete-unit") {
    if (!currentBookId || !currentUnitId) return;
    progress.completed[currentBookId][currentUnitId] = !isCompleted(currentBookId, currentUnitId);
    saveProgress();
    rerenderCurrentUnit();
  } else if (action === "select-option") {
    const question = getUnits(currentBookId).flatMap(unit => unit.questions || []).find(q => q.id === target.dataset.question);
    const optionIndex = Number(target.dataset.option);
    if (!question || !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= (question.options || []).length) return;
    const previous = Array.isArray(progress.quizSelections[question.id]) ? progress.quizSelections[question.id] : [];
    const selected = /多选|多项/.test(question.section || "")
      ? previous.includes(optionIndex) ? previous.filter(i => i !== optionIndex) : [...previous, optionIndex]
      : [optionIndex];
    progress.quizSelections[question.id] = selected;
    if (/多选|多项/.test(question.section || "")) delete progress.quizSubmitted[question.id];
    else progress.quizSubmitted[question.id] = true;
    saveProgress();
    target.closest(".question-card").querySelectorAll(".question-option").forEach(button => {
      const active = selected.includes(Number(button.dataset.option));
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
    });
    syncQuizFeedback(question, target.closest(".question-card"));
  } else if (action === "submit-quiz-answer") {
    const question = getUnits(currentBookId).flatMap(unit => unit.questions || []).find(q => q.id === target.dataset.question);
    if (!question || !(progress.quizSelections[question.id] || []).length) return;
    progress.quizSubmitted[question.id] = true;
    saveProgress();
    syncQuizFeedback(question, target.closest(".question-card"));
  } else if (action === "reveal-answer") {
    const card = target.closest(".question-card");
    const box = card?.querySelector(".answer-box");
    if (box) box.hidden = !box.hidden;
    target.textContent = box?.hidden ? "显示答案" : "隐藏答案";
    target.setAttribute("aria-expanded", String(!box?.hidden));
  } else if (action === "mark-known" || action === "mark-unknown") {
    const questionId = target.dataset.question;
    progress.questions[questionId] = action === "mark-known" ? "known" : "unknown";
    saveProgress();
    if (drillMode && target.closest(".question-card")?.classList.contains("drill-current")) {
      drillIndex += 1;
    }
    rerenderCurrentUnit();
    scrollToDrillCard();
  } else if (action === "toggle-drill") {
    drillMode = !drillMode;
    drillIndex = 0;
    rerenderCurrentUnit();
    scrollToDrillCard();
  } else if (action === "drill-prev") {
    drillIndex = Math.max(0, drillIndex - 1);
    rerenderCurrentUnit();
    scrollToDrillCard();
  } else if (action === "drill-next") {
    drillIndex += 1;
    rerenderCurrentUnit();
    scrollToDrillCard();
  } else if (action === "preview-day") {
    const unit = getUnit(currentBookId, currentUnitId);
    if (!unit) return;
    setAiVisible(true);
    sendAI(
      `请当我的带学老师，用「考点清单 + 易错辨析 + 记忆口诀」的形式，把「${unit.title}」这一组题的考点快速讲一遍。不要逐题念答案，我要的是考点脉络。`
    );
  } else if (action === "goto-step") {
    setStep(Number(target.dataset.step));
  } else if (action === "step-prev") {
    setStep(getStepIndex(currentUnitId) - 1);
  } else if (action === "step-next") {
    setStep(getStepIndex(currentUnitId) + 1);
  } else if (action === "quiz-me") {
    const unit = getUnit(currentBookId, currentUnitId);
    if (!unit) return;
    setAiVisible(true);
    sendAI(
      `请就《${books[currentBookId].title}》的「${unit.title}」这一节内容出 3 道自测题。先只给题目，等我回答之后再给答案和解析。`
    );
  } else if (action === "toggle-wrong") {
    onlyWrong = !onlyWrong;
    drillIndex = 0;
    rerenderCurrentUnit();
  } else if (action === "ask-question") {
    const questionId = target.dataset.question;
    const book = books[currentBookId];
    const unit = getUnit(currentBookId, currentUnitId);
    const question = unit?.questions.find((item) => item.id === questionId);
    if (!question) return;
    aiVisible = true;
    const panel = document.querySelector("#ai-panel");
    if (panel) panel.classList.remove("hidden-panel");
    const input = document.querySelector("#ai-input");
    if (input) {
      input.value = `请讲解第 ${question.number} 题，并说明为什么其他选项容易混淆：\n${question.raw}`;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  } else if (action === "ai-suggest") {
    sendAI(target.dataset.text || "");
  } else if (action === "toggle-ai") {
    setAiVisible(!aiVisible);
  } else if (action === "open-wrong-review") {
    if (currentBookId) renderBook(currentBookId, WRONG_REVIEW_ID);
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" }));
  }
});

aiToggle.addEventListener("click", () => {
  setAiVisible(!aiVisible);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (document.querySelector("#diagram-lightbox")) {
      closeDiagramZoom();
      event.preventDefault();
      return;
    }
    if (smartRedoState) {
      closeSmartRedo();
      event.preventDefault();
      return;
    }
  }
  if (document.querySelector("#diagram-lightbox") || smartRedoState) return;
  if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
  if (!currentBookId || !currentUnitId || currentUnitId === WRONG_REVIEW_ID) return;
  if (event.key === "ArrowLeft") goAdjacentUnit(-1);
  if (event.key === "ArrowRight") goAdjacentUnit(1);
});

async function loadBook(id) {
  const response = await fetch(`/api/book/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error(`无法加载《${id}》`);
  const data = await response.json();
  books[id] = data;
  bookUnits[id] = (data.groups || []).flatMap((group) => group.units || []);
  if (data.toc) toc[id] = data.toc;
}

async function loadLibrary() {
  const response = await fetch("/api/books");
  if (!response.ok) throw new Error("读取书库失败");
  const data = await response.json();
  await Promise.all((data.books || []).map((meta) => loadBook(meta.id)));
}

async function main() {
  try {
    await loadSettings();
    await loadLibrary();
    updateSettingsButton();
    renderHome();
  } catch (error) {
    app.innerHTML = `<div class="empty-state">书库加载失败：${escapeHtml(error.message)}<br>请重新启动应用；如果一直失败，检查用户数据目录里的 catalog.json 是否损坏。</div>`;
  }
}

/* ---------------- 新增书籍 / 导出 / 导入 ---------------- */

let importState = null;
let smartRedoState = null;

function emptyProviderInfo() {
  return { hasKey: false, baseUrl: "", model: "", source: "", custom: false, ownKey: false };
}

function providerInfo(data) {
  const source = data && typeof data === "object" ? data : {};
  return {
    hasKey: Boolean(source.hasKey),
    baseUrl: String(source.baseUrl || ""),
    model: String(source.model || ""),
    source: String(source.source || ""),
    custom: Boolean(source.custom),
    ownKey: Boolean(source.ownKey),
  };
}

function applySettingsSummary(data) {
  const payload = data && typeof data === "object" ? data : {};
  const fallbackMain = { hasKey: payload.hasKey, source: payload.source };
  const main = providerInfo(payload.main || fallbackMain);
  const smart = providerInfo(payload.smart || fallbackMain);
  const diagram = providerInfo(payload.diagram || fallbackMain);
  appSettings = {
    main,
    smart,
    diagram,
    hasKey: main.hasKey,
    source: main.source,
  };
}

function updateSettingsButton() {
  const button = document.querySelector('[data-action="open-settings"]');
  if (!button) return;
  const ready = Boolean(appSettings.main.hasKey);
  button.classList.toggle("has-key", ready);
  button.title = ready
    ? `主 API：${appSettings.main.model} · ${appSettings.main.baseUrl}`
    : "配置 AI API";
}

async function loadSettings() {
  try {
    const response = await fetch("/api/settings");
    if (!response.ok) return;
    const data = await response.json();
    applySettingsSummary(data);
    updateSettingsButton();
  } catch {
    /* 设置读不到时保留未配置状态，具体错误等用户打开设置再处理 */
  }
}

function editStateFrom(info) {
  return { apiKey: "", baseUrl: info.baseUrl || "", model: info.model || "" };
}

function openSettings() {
  settingsState = {
    main: editStateFrom(appSettings.main),
    smart: Object.assign(editStateFrom(appSettings.smart), { custom: Boolean(appSettings.smart.custom) }),
    diagram: Object.assign(editStateFrom(appSettings.diagram), { custom: Boolean(appSettings.diagram.custom) }),
    busy: false,
    error: "",
  };
  renderSettingsModal();
}

function closeSettings() {
  settingsState = null;
  if (importState) {
    renderImportModal();
    return;
  }
  const root = document.querySelector("#modal-root");
  if (root) root.innerHTML = "";
  document.body.classList.remove("modal-open");
}

function apiProviderCard(name, title, subtitle) {
  const info = appSettings[name] || emptyProviderInfo();
  const state = settingsState[name];
  const custom = Boolean(state.custom);
  const keyHint = info.ownKey
    ? "已填写，留空保持不变"
    : "留空则使用主 API 的 Key";
  const effective = custom
    ? `单独调用：${escapeHtml(state.baseUrl || info.baseUrl || "主 API")} · ${escapeHtml(state.model || info.model || "主 API 模型")}`
    : `当前继承主 API：${escapeHtml(info.baseUrl || appSettings.main.baseUrl || "尚未配置")} · ${escapeHtml(info.model || appSettings.main.model || "尚未配置")}`;
  return `
    <section class="api-config-card ${custom ? "custom" : "inherited"}">
      <div class="api-config-head">
        <div>
          <p class="settings-kicker">OPTIONAL PROVIDER</p>
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(subtitle)}</p>
        </div>
        <label class="api-inherit">
          <input type="checkbox" data-provider-main="${name}" ${custom ? "" : "checked"} />
          <span>使用主 API</span>
        </label>
      </div>
      <div class="api-override" ${custom ? "" : "hidden"}>
        <div class="api-grid">
          <label class="import-field wide">
            <span>Base URL</span>
            <input type="text" data-setting="${name}.baseUrl" value="${escapeHtml(state.baseUrl)}" placeholder="留空则用主 API 的地址" spellcheck="false" />
          </label>
          <label class="import-field wide">
            <span>模型</span>
            <input type="text" data-setting="${name}.model" value="${escapeHtml(state.model)}" placeholder="留空则用主 API 的模型" spellcheck="false" />
          </label>
          <label class="import-field wide">
            <span>API Key</span>
            <input type="password" data-setting="${name}.apiKey" value="${escapeHtml(state.apiKey)}" placeholder="${escapeHtml(keyHint)}" autocomplete="off" spellcheck="false" />
          </label>
        </div>
      </div>
      <p class="api-effective">${effective}</p>
    </section>
  `;
}

function renderSettingsModal() {
  const root = document.querySelector("#modal-root");
  if (!root) return;
  if (!settingsState) {
    if (!importState) {
      root.innerHTML = "";
      document.body.classList.remove("modal-open");
    }
    return;
  }
  document.body.classList.add("modal-open");
  const state = settingsState;
  const mainInfo = appSettings.main;
  const mainKeyHint = mainInfo.hasKey ? "已填写，留空保持不变" : "填写你的 API Key";
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-settings">
      <div class="import-dialog settings-dialog" role="dialog" aria-modal="true" aria-label="设置">
        <header class="import-head">
          <div>
            <p class="settings-kicker">LOCAL ONLY · 只存本机</p>
            <h2>AI 与 API 设置</h2>
          </div>
          <button class="modal-close" type="button" data-action="close-settings" aria-label="关闭" ${state.busy ? "disabled" : ""}>×</button>
        </header>
        <div class="import-body settings-body">
          <section class="api-config-card primary">
            <div class="api-config-head">
              <div>
                <p class="settings-kicker">PRIMARY PROVIDER</p>
                <h3>主 API</h3>
                <p>AI 助教默认调用这组配置；其他用途没单独设置时也用它。</p>
              </div>
              <span class="api-status ${mainInfo.hasKey ? "ok" : "missing"}">${mainInfo.hasKey ? "已填写" : "未填写"}</span>
            </div>
            <div class="api-grid">
              <label class="import-field wide">
                <span>Base URL</span>
                <input type="text" data-setting="main.baseUrl" value="${escapeHtml(state.main.baseUrl)}" placeholder="https://api.deepseek.com" spellcheck="false" />
              </label>
              <label class="import-field wide">
                <span>模型</span>
                <input type="text" data-setting="main.model" value="${escapeHtml(state.main.model)}" placeholder="deepseek-chat" spellcheck="false" />
              </label>
              <label class="import-field wide">
                <span>API Key</span>
                <input type="password" data-setting="main.apiKey" value="${escapeHtml(state.main.apiKey)}" placeholder="${mainKeyHint}" autocomplete="off" spellcheck="false" />
              </label>
            </div>
            <p class="settings-note">兼容 DeepSeek、OpenAI 以及任何提供 <code>/chat/completions</code> 的服务。Base URL 可填 <code>https://api.deepseek.com</code> 或 <code>https://api.openai.com/v1</code>。</p>
          </section>

          ${apiProviderCard("smart", "智能制作 / 拆卡 API", "用于自主分章、阅读分块、题库拆题与答案核对；已有书的卡片重做也使用这组配置。不设置就跟随主 API。")}
          ${apiProviderCard("diagram", "AI 图解 API", "生成流程图、概念关系图和时间轴。不设置就跟随主 API。")}

          <div class="settings-actions">
            <button class="small-button" type="button" data-action="clear-settings" ${state.busy ? "disabled" : ""}>清除本机全部 API 配置</button>
            <span class="settings-source">Key 只保存在这台电脑，不写进书籍或导出包。</span>
          </div>
        </div>
        <footer class="import-foot">
          ${state.error ? `<p class="import-error">${escapeHtml(state.error)}</p>` : "<span></span>"}
          <div class="import-actions">
            <button class="small-button" type="button" data-action="close-settings" ${state.busy ? "disabled" : ""}>取消</button>
            <button class="small-button primary" type="button" data-action="save-settings" ${state.busy ? "disabled" : ""}>${state.busy ? "正在保存…" : "保存配置"}</button>
          </div>
        </footer>
      </div>
    </div>
  `;
  root.querySelectorAll("[data-setting]").forEach((input) => {
    input.addEventListener("input", () => {
      if (!settingsState) return;
      const [provider, field] = String(input.dataset.setting || "").split(".");
      if (settingsState[provider] && field) settingsState[provider][field] = input.value;
    });
  });
  root.querySelectorAll("[data-provider-main]").forEach((box) => {
    box.addEventListener("change", () => {
      if (!settingsState) return;
      const name = box.dataset.providerMain;
      const target = settingsState[name];
      if (!target) return;
      target.custom = !box.checked;
      if (target.custom) {
        if (!target.baseUrl) target.baseUrl = appSettings[name].baseUrl || appSettings.main.baseUrl || "";
        if (!target.model) target.model = appSettings[name].model || appSettings.main.model || "";
      }
      renderSettingsModal();
    });
  });
  const first = root.querySelector('[data-setting="main.baseUrl"]');
  if (first && !state.busy) first.focus();
}

async function saveSettings() {
  if (!settingsState || settingsState.busy) return;
  const main = settingsState.main;
  if (!String(main.baseUrl || "").trim()) {
    settingsState.error = "请填写主 API 的 Base URL。";
    renderSettingsModal();
    return;
  }
  if (!String(main.model || "").trim()) {
    settingsState.error = "请填写主 API 的模型名。";
    renderSettingsModal();
    return;
  }
  if (!String(main.apiKey || "").trim() && !appSettings.main.hasKey) {
    settingsState.error = "请填写主 API 的 Key。";
    renderSettingsModal();
    return;
  }
  const body = {
    main: { apiKey: main.apiKey, baseUrl: main.baseUrl, model: main.model },
    smart: settingsState.smart.custom
      ? { apiKey: settingsState.smart.apiKey, baseUrl: settingsState.smart.baseUrl, model: settingsState.smart.model }
      : { useMain: true },
    diagram: settingsState.diagram.custom
      ? { apiKey: settingsState.diagram.apiKey, baseUrl: settingsState.diagram.baseUrl, model: settingsState.diagram.model }
      : { useMain: true },
  };
  settingsState.busy = true;
  settingsState.error = "";
  renderSettingsModal();
  try {
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `保存失败（${response.status}）`);
    applySettingsSummary(data);
    updateSettingsButton();
    if (importState && /API|智能制作/.test(importState.error || "")) importState.error = "";
    closeSettings();
    toast("API 配置已保存");
  } catch (error) {
    if (!settingsState) settingsState = { main: editStateFrom(appSettings.main), smart: Object.assign(editStateFrom(appSettings.smart), { custom: Boolean(appSettings.smart.custom) }), diagram: Object.assign(editStateFrom(appSettings.diagram), { custom: Boolean(appSettings.diagram.custom) }), busy: false, error: "" };
    settingsState.busy = false;
    settingsState.error = error.message;
    renderSettingsModal();
  }
}

async function clearSettings() {
  if (!settingsState || settingsState.busy) return;
  if (!window.confirm("清除本机保存的全部 API 配置？如果还配置了环境变量，AI 仍会使用环境变量。")) return;
  settingsState.busy = true;
  settingsState.error = "";
  renderSettingsModal();
  try {
    const response = await fetch("/api/settings", { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `清除失败（${response.status}）`);
    applySettingsSummary(data);
    updateSettingsButton();
    closeSettings();
    toast(appSettings.main.hasKey ? "本机 Key 已清除，当前仍在使用环境变量" : "本机 API 配置已清除");
  } catch (error) {
    if (!settingsState) return;
    settingsState.busy = false;
    settingsState.error = error.message;
    renderSettingsModal();
  }
}
function toast(message, isError = false) {
  let box = document.querySelector("#toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast";
    document.body.appendChild(box);
  }
  box.className = `toast ${isError ? "error" : ""} show`;
  box.textContent = message;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    box.className = "toast";
  }, isError ? 5200 : 3200);
}

const IMPORT_ACCEPT = ".pdf,.docx,.epub,.txt,.md";
const MODE_TEXT = {
  learn: { name: "学习模式", hint: "按章节拆成「步骤导轨 + 要点卡片 + 图解」，适合教材、手册、长文档。智能制作 PDF 由视觉模型直接读页面；普通制作的扫描 PDF 使用本机 OCR。" },
  quiz: { name: "刷题模式", hint: "AI 阅读原文，逐题拆分、整理选项并核对答案；区分原文答案、AI 推断与待核对。需要 API。" },
};

function openImport() {
  importState = { file: null, mode: "learn", smart: false, title: "", busy: false, error: "" };
  renderImportModal();
}

function closeImport() {
  importState = null;
  renderImportModal();
}

function setImportFile(file) {
  if (!importState) return;
  importState.file = file;
  importState.error = "";
  if (!importState.title) importState.title = file.name.replace(/\.[^.]+$/, "");
  renderImportModal();
}

function renderImportModal() {
  const root = document.querySelector("#modal-root");
  if (!root) return;
  if (!importState) {
    root.innerHTML = "";
    document.body.classList.remove("modal-open");
    return;
  }
  document.body.classList.add("modal-open");
  const state = importState;
  const smartBlock = state.mode === "quiz"
    ? `<div class="import-quality">
        <div class="import-quality-head">
          <span>制作方式</span>
          <small>AI 逐题拆分并核对答案</small>
        </div>
        <div class="quality-choices">
          <button class="quality-choice active" type="button" data-action="set-smart" data-smart="1">
            <strong>AI 拆题与答案核对 <em class="smart-badge">AI</em></strong>
            <span>PDF 由视觉模型直接读页面，保留题目、选项和答案符号；不经过本机 OCR，需要支持图片输入的 API。官方 DeepSeek 的旧文本模型在识别时使用 deepseek-flash。原文无答案时标记 AI 推断或待核对；长题库会多次调用 API。</span>
          </button>
        </div>
      </div>`
    : `<div class="import-quality">
        <div class="import-quality-head">
          <span>制作方式</span>
          <small>AI 通读全文，自主组织章节与阅读块</small>
        </div>
        <div class="quality-choices">
          <button class="quality-choice ${state.smart ? "" : "active"}" type="button" data-action="set-smart" data-smart="0">
            <strong>普通制作</strong>
            <span>按文档结构快速拆分，几秒完成。</span>
          </button>
          <button class="quality-choice ${state.smart ? "active" : ""} ${appSettings.smart.hasKey ? "" : "needs-key"}" type="button" data-action="set-smart" data-smart="1">
            <strong>智能制作 · AI 自主分章 <em class="smart-badge">AI</em></strong>
            <span>AI 通读资料后自主组织内容。PDF 直接发送页面图像给视觉模型，其他格式读取正文；需要支持图片输入的 API。官方 DeepSeek 的旧文本模型会在识别时使用 deepseek-flash。长书会多次调用，耗时和费用更高。</span>
          </button>
        </div>
        ${appSettings.smart.hasKey ? "" : '<p class="smart-key-note">还没有可用的拆卡 API。智能制作需要先在右上角「设置」里配置主 API，或单独配置智能拆卡 API。</p>'}
      </div>`;
  let body;
  if (state.busy) {
    body = `<div class="import-busy">
        <span class="spinner" aria-hidden="true"></span>
        <strong>${state.smart ? (state.mode === "quiz" ? "AI 正在逐题拆分并核对答案…" : "AI 正在通读资料并规划章节、阅读块…") : "正在读这份文件…"}</strong>
        <p>${escapeHtml(state.file ? state.file.name : "")} · ${state.smart ? (state.mode === "quiz" ? "长题库会分批阅读，再结合全文答案资料逐题核对；可能需要较长时间，请保持窗口打开。" : "长文会分批完整阅读，再统筹全书结构；可能需要较长时间，请保持窗口打开。失败会明确提示，不会冒充普通拆分成功。") : `正在生成「${MODE_TEXT[state.mode].name}」的书，大文件可能要等十几秒。`}${state.smart && state.file && /\.pdf$/i.test(state.file.name) ? " PDF 每页识别完成会自动保存；网络中断后再次制作同一文件，可复用已完成页面。" : ""}</p>
      </div>`;
  } else if (!state.file) {
    body = `<div class="drop-zone" id="drop-zone">
        <span class="drop-icon" aria-hidden="true">＋</span>
        <strong>把文件拖到这里</strong>
        <span class="drop-hint">支持 PDF、Word（.docx）、EPUB、TXT、Markdown</span>
        <button class="small-button primary" type="button" data-action="pick-file">选择文件</button>
      </div>`;
  } else {
    body = `<div class="import-file-row">
        <span class="import-file-name">${escapeHtml(state.file.name)}</span>
        <span class="import-file-size">${(state.file.size / 1048576).toFixed(1)} MB</span>
        <button class="tiny-button" type="button" data-action="pick-file">换一个</button>
      </div>
      <label class="import-field">
        <span>书名</span>
        <input type="text" id="import-title" value="${escapeHtml(state.title)}" placeholder="给它起个名字" />
      </label>
      <div class="import-modes">
        ${Object.entries(MODE_TEXT)
          .map(
            ([key, value]) => `
        <button class="mode-choice ${state.mode === key ? "active" : ""}" type="button" data-action="set-mode" data-mode="${key}">
          <strong>${value.name}</strong>
          <span>${value.hint}</span>
        </button>`
          )
          .join("")}
      </div>
      ${smartBlock}`;
  }
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-import">
      <div class="import-dialog" role="dialog" aria-modal="true" aria-label="新增书籍">
        <header class="import-head">
          <h2>新增书籍</h2>
          <button class="modal-close" type="button" data-action="close-import" aria-label="关闭">×</button>
        </header>
        <div class="import-body">${body}</div>
        <footer class="import-foot">
          ${state.error ? `<p class="import-error">${escapeHtml(state.error)}${/API Key|智能制作需要/.test(state.error) ? ' <button class="inline-settings-link" type="button" data-action="open-settings">去设置</button>' : ""}</p>` : "<span></span>"}
          <div class="import-actions">
            <button class="small-button" type="button" data-action="close-import" ${state.busy ? "disabled" : ""}>取消</button>
            <button class="small-button primary" type="button" data-action="start-import" ${!state.file || state.busy ? "disabled" : ""}>${state.busy ? "正在制作…" : (state.smart ? "智能制作" : "开始制作")}</button>
          </div>
        </footer>
        <input type="file" id="import-file" accept="${IMPORT_ACCEPT}" hidden />
      </div>
    </div>
  `;
  const zone = root.querySelector("#drop-zone");
  if (zone) {
    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.classList.add("over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("over");
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) setImportFile(file);
    });
  }
  const fileInput = root.querySelector("#import-file");
  if (fileInput) fileInput.addEventListener("click", (event) => event.stopPropagation());
  const title = root.querySelector("#import-title");
  if (title) title.addEventListener("input", () => {
    if (importState) importState.title = title.value;
  });
}

async function submitImport() {
  const state = importState;
  if (!state || !state.file || state.busy) return;
  if (state.mode === "quiz") state.smart = true;
  if (state.smart && !appSettings.smart.hasKey) {
    state.error = "智能制作需要先在右上角「设置」里配置主 API，或单独配置智能拆卡 API。";
    renderImportModal();
    return;
  }
  state.busy = true;
  state.error = "";
  renderImportModal();
  try {
    const response = await fetch("/api/import", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-file-name": encodeURIComponent(state.file.name),
        "x-book-mode": state.mode,
        "x-book-title": encodeURIComponent(state.title || ""),
        "x-book-smart": state.smart ? "1" : "0",
      },
      body: state.file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `制作失败（${response.status}）`);
    const warnings = Array.isArray(data.warnings) ? data.warnings.filter(Boolean) : [];
    const smartRequested = state.smart;
    const smartCompleted = Boolean(data.smart);
    await loadBook(data.book.id);
    importState = null;
    renderImportModal();
    renderHome();
    let message = `《${data.book.title}》已加入书架`;
    if (smartRequested) message += smartCompleted ? (state.mode === "quiz" ? " · AI 拆题与答案核对完成" : " · AI 分章与内容分块完成") : " · 未完成 AI 制作";
    if (warnings.length) message += ` · ${warnings[0]}`;
    toast(message, smartRequested && !smartCompleted);
  } catch (error) {
    state.busy = false;
    state.error = error.message;
    renderImportModal();
  }
}

/* ---------------- 选章节，用 AI 重做卡片 ---------------- */

const SMART_REDO_MIN_CHARS = 60;

function smartRedoUnits(book) {
  return getUnits(book.id).filter((unit) => String(unit.content || "").trim().length >= SMART_REDO_MIN_CHARS);
}

function openSmartRedo() {
  const book = books[currentBookId];
  const unit = getUnit(currentBookId, currentUnitId);
  if (!book || !unit) return;
  if (isQuiz(book) || book.pdfMode) {
    toast("这本书没有可拆分的正文，无法重做知识卡片", true);
    return;
  }
  if (!appSettings.smart.hasKey && !appSettings.main.hasKey) {
    toast("先去设置里配置 API，才能让 AI 重做卡片");
    openSettings();
    return;
  }
  const units = smartRedoUnits(book);
  if (!units.length) {
    toast("没有找到足够长的正文，暂时无法重做卡片", true);
    return;
  }
  smartRedoState = {
    bookId: book.id,
    selected: new Set([unit.id]),
    busy: false,
    error: "",
  };
  renderSmartRedoModal();
}

function closeSmartRedo(force = false) {
  if (!smartRedoState || (smartRedoState.busy && !force)) return;
  smartRedoState = null;
  renderSmartRedoModal();
}

function syncSmartRedoSelection() {
  if (!smartRedoState) return;
  const count = smartRedoState.selected.size;
  document.querySelectorAll("[data-smart-count]").forEach((node) => { node.textContent = String(count); });
  const run = document.querySelector('[data-action="run-smart-redo"]');
  if (run) {
    run.disabled = smartRedoState.busy || count === 0;
    run.textContent = smartRedoState.busy ? "正在重做…" : `开始重做（${count} 章）`;
  }
}

function renderSmartRedoModal() {
  const root = document.querySelector("#modal-root");
  if (!root) return;
  if (!smartRedoState) {
    if (!settingsState && !importState && !document.querySelector("#diagram-lightbox")) {
      root.innerHTML = "";
      document.body.classList.remove("modal-open");
    }
    return;
  }
  const book = books[smartRedoState.bookId];
  const units = book ? smartRedoUnits(book) : [];
  const selectedCount = smartRedoState.selected.size;
  document.body.classList.add("modal-open");
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-smart-redo">
      <div class="import-dialog smart-redo-dialog" role="dialog" aria-modal="true" aria-label="AI 重做知识卡片">
        <header class="import-head">
          <div>
            <p class="settings-kicker">SMART REBUILD · 按章节重做</p>
            <h2>让 AI 重新拆卡片</h2>
            <p class="smart-redo-sub">《${escapeHtml(book?.title || "当前书籍")}》· 可多选章节，将调用设置中的智能拆卡 API 逐章处理。</p>
          </div>
          <button class="modal-close" type="button" data-action="close-smart-redo" aria-label="关闭" ${smartRedoState.busy ? "disabled" : ""}>×</button>
        </header>
        <div class="import-body smart-redo-body">
          <div class="smart-redo-toolbar">
            <span>已选 <strong data-smart-count>${selectedCount}</strong> / ${units.length} 章</span>
            <div>
              <button class="tiny-button" type="button" data-action="select-all-units" ${smartRedoState.busy ? "disabled" : ""}>全选</button>
              <button class="tiny-button" type="button" data-action="clear-selection" ${smartRedoState.busy ? "disabled" : ""}>清空</button>
            </div>
          </div>
          ${smartRedoState.busy ? `<div class="smart-redo-progress"><span></span><p>AI 正在逐章阅读并重做卡片，章节越多耗时越长，请保持窗口打开。</p></div>` : ""}
          ${smartRedoState.error ? `<p class="import-error">${escapeHtml(smartRedoState.error)}</p>` : ""}
          <div class="smart-unit-list">
            ${units.map((unit) => {
              const active = smartRedoState.selected.has(unit.id);
              const smartReady = Boolean(unit.smart && Array.isArray(unit.smart.cards) && unit.smart.cards.length);
              return `<label class="smart-unit-row ${active ? "selected" : ""}">
                <input type="checkbox" data-action="toggle-select-unit" data-unit="${escapeHtml(unit.id)}" ${active ? "checked" : ""} ${smartRedoState.busy ? "disabled" : ""} />
                <span class="smart-unit-copy">
                  <strong>${escapeHtml(unit.title)}</strong>
                  <small>${String(unit.content || "").length} 字${smartReady ? " · 已有 AI 卡片" : " · 目前是普通拆分"}</small>
                </span>
                ${smartReady ? '<em class="smart-ready-tag">AI</em>' : ""}
              </label>`;
            }).join("")}
          </div>
          <p class="smart-redo-note">重做失败不会覆盖原卡片；只有成功拆出的章节才会更新。</p>
        </div>
        <footer class="import-foot">
          <span></span>
          <div class="import-actions">
            <button class="small-button" type="button" data-action="close-smart-redo" ${smartRedoState.busy ? "disabled" : ""}>取消</button>
            <button class="small-button primary" type="button" data-action="run-smart-redo" ${smartRedoState.busy || selectedCount === 0 ? "disabled" : ""}>${smartRedoState.busy ? "正在重做…" : `开始重做（${selectedCount} 章）`}</button>
          </div>
        </footer>
      </div>
    </div>
  `;
}

async function runSmartRedo() {
  const state = smartRedoState;
  if (!state || state.busy) return;
  const unitIds = Array.from(state.selected);
  if (!unitIds.length) {
    state.error = "至少选择一章再开始。";
    renderSmartRedoModal();
    return;
  }
  const bookId = state.bookId;
  state.busy = true;
  state.error = "";
  renderSmartRedoModal();
  try {
    const response = await fetch(`/api/book/${encodeURIComponent(bookId)}/smart-cards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unitIds }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `重做失败（${response.status}）`);
    await loadBook(bookId);
    smartRedoState = null;
    renderSmartRedoModal();
    favoriteOnly = false;
    readerTab = "cards";
    renderBook(bookId, currentUnitId, { tab: "cards" });
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" }));
    const warnings = Array.isArray(data.warnings) ? data.warnings.filter(Boolean) : [];
    const summary = `AI 卡片已重做：成功 ${data.succeeded || 0} / ${data.processed || unitIds.length} 章`;
    toast(warnings.length ? `${summary} · ${warnings[0]}` : summary, Number(data.succeeded || 0) === 0);
  } catch (error) {
    state.busy = false;
    state.error = error.message;
    renderSmartRedoModal();
  }
}

function exportBook(id) {
  const book = books[id];
  if (!book) return;
  toast(`正在打包《${book.title}》…`);
  const link = document.createElement("a");
  link.href = `/api/export/${encodeURIComponent(id)}`;
  link.download = `${book.title}.zhuye`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function clearBookProgress(book) {
  const remainingUnits = Object.keys(books).filter((id) => id !== book.id).flatMap((id) => getUnits(id));
  const retainedUnits = new Set(remainingUnits.map((unit) => unit.id));
  const retainedQuestions = new Set(remainingUnits.flatMap((unit) => (unit.questions || []).map((question) => question.id)));
  for (const unit of getUnits(book.id)) {
    /* 兼容以前导入过的共享编号：别清掉另一本仍在使用的状态。 */
    if (!retainedUnits.has(unit.id)) {
      delete progress.steps[unit.id];
      delete diagramCache[unit.id];
    }
    for (const question of unit.questions || []) {
      if (!retainedQuestions.has(question.id)) {
        delete progress.questions[question.id];
        delete progress.quizSelections[question.id];
        delete progress.quizSubmitted[question.id];
      }
    }
  }
  delete progress.completed[book.id];
  delete progress.lastUnit[book.id];
  for (const collection of [progress.favorites, progress.bookmarks]) {
    for (const [key, value] of Object.entries(collection || {})) {
      if (value?.bookId === book.id || key.startsWith(`${book.id}::`)) delete collection[key];
    }
  }
  saveProgress();
  saveDiagrams();
}

async function deleteBook(id) {
  const book = books[id];
  if (!book || book.builtin) return;
  if (!window.confirm(`确定删除《${book.title}》吗？这本书的学习进度也会一起清掉。`)) return;
  try {
    const response = await fetch(`/api/book/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "删除失败");
    clearBookProgress(book);
    delete books[id];
    delete bookUnits[id];
    delete toc[id];
    renderHome();
    toast(`《${book.title}》已删除`);
  } catch (error) {
    toast(`删除失败：${error.message}`, true);
  }
}

function openInstall() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zhuye,.sanshu";
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    toast("正在导入书籍包…");
    try {
      const response = await fetch("/api/install", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-file-name": encodeURIComponent(file.name),
        },
        body: file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "导入失败");
      await loadBook(data.book.id);
        renderHome();
      toast(`《${data.book.title}》已导入书架`);
    } catch (error) {
      toast(`导入失败：${error.message}`, true);
    }
  });
  input.click();
}

document.addEventListener("change", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.id !== "import-file") return;
  const file = input.files && input.files[0];
  if (file) setImportFile(file);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (settingsState) {
    if (!settingsState.busy) closeSettings();
    return;
  }
  if (importState && !importState.busy) closeImport();
});

window.addEventListener("resize", syncStickyHeights);
main();
