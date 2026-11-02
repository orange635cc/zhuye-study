"use strict";

const app = document.getElementById("app");
const aiRoot = document.getElementById("ai-root");
const toastEl = document.getElementById("toast");
const PROGRESS_KEY = "zhuye-v1-progress";
const WELCOME = "我在这一页旁边。可以让我用更简单的话重讲，也可以直接问这一节的重点。";

const KIND_LABEL = {
  agent: "技术精读 · IN DEPTH",
  handbook: "制度速查 · HANDBOOK",
  military: "考试冲刺 · 7 DAYS",
};
const BOOK_MARK = { agent: "A", handbook: "规", military: "军" };
const BOOK_NO = { agent: "01", handbook: "02", military: "03" };
const SUGGESTIONS = {
  agent: ["用大白话解释这一段", "这一节的核心论点是什么", "给我一个现实例子", "帮我梳理概念关系"],
  handbook: ["用一句话概括这段规定", "有哪些容易记混的地方", "给我一个记忆提纲", "这条规定在什么场景用"],
  military: ["这一天的重点是什么", "帮我编一个记忆口诀", "挑 3 道最容易错的题", "怎么快速排除选项"],
};

const state = {
  books: [],
  cache: new Map(),
  view: "home",
  bookId: null,
  unitId: null,
  stepIndex: 0,
  expanded: new Set(),
  aiOpen: false,
  aiBusy: false,
  chat: [],
  chatAbort: null,
  allAnswers: false,
  revealed: new Set(),
  mobileToc: false,
  loadError: "",
};

let progress = loadProgress();
let toastTimer = 0;

function emptyProgress() {
  return { completed: {}, steps: {}, lastBook: null, lastUnit: {} };
}

function loadProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROGRESS_KEY) || "{}");
    return {
      completed: saved.completed && typeof saved.completed === "object" ? saved.completed : {},
      steps: saved.steps && typeof saved.steps === "object" ? saved.steps : {},
      lastBook: typeof saved.lastBook === "string" ? saved.lastBook : null,
      lastUnit: saved.lastUnit && typeof saved.lastUnit === "object" ? saved.lastUnit : {},
    };
  } catch {
    return emptyProgress();
  }
}

function saveProgress() {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    // 本地存储被禁用时，本次阅读仍然可以继续。
  }
}

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad(value, length = 2) {
  return String(value).padStart(length, "0");
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function unitsOf(book) {
  return (book.groups || []).flatMap((group) => group.units || []);
}

function findUnit(book, unitId) {
  return unitsOf(book).find((unit) => unit.id === unitId) || null;
}

function findGroup(book, unitId) {
  return (book.groups || []).find((group) => (group.units || []).some((unit) => unit.id === unitId)) || null;
}

function metaOf(bookId) {
  return state.books.find((book) => book.id === bookId) || null;
}

function cachedBook(bookId) {
  return state.cache.get(bookId) || null;
}

function completedCount(bookId) {
  const map = progress.completed[bookId] || {};
  return Object.values(map).filter(Boolean).length;
}

function isCompleted(bookId, unitId) {
  return Boolean(progress.completed[bookId] && progress.completed[bookId][unitId]);
}

function totalCompleted() {
  return state.books.reduce((total, book) => total + completedCount(book.id), 0);
}

function totalUnits() {
  return state.books.reduce((total, book) => total + book.unitCount, 0);
}

function daysToExam(value) {
  if (!value) return null;
  const target = new Date(value + "T00:00:00");
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.ceil((target.getTime() - today.getTime()) / 86400000));
}

function formatExamDate(value) {
  if (!value) return "";
  const date = new Date(value + "T00:00:00");
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function examInfo() {
  const military = metaOf("military");
  if (!military || !military.examDate) return null;
  return { book: military, days: daysToExam(military.examDate), date: military.examDate };
}

async function apiJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("服务返回 " + response.status);
  return response.json();
}

async function ensureBook(bookId) {
  if (state.cache.has(bookId)) return state.cache.get(bookId);
  const data = await apiJson("/api/book/" + encodeURIComponent(bookId));
  state.cache.set(bookId, data);
  return data;
}

async function preloadBooks() {
  for (const meta of state.books) {
    if (state.cache.has(meta.id)) continue;
    try {
      const book = await apiJson("/api/book/" + encodeURIComponent(meta.id));
      state.cache.set(meta.id, book);
    } catch {
      // 单本预加载失败时，点开这本书会再试一次。
    }
  }
  if (state.view === "home") renderHome();
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("visible"), 2300);
}

function renderError(message) {
  app.innerHTML = `
    <div class="error-state">
      <div class="error-card">
        <h1>没有打开书架</h1>
        <p>${escapeHtml(message || "本地服务没有响应，请重新启动应用。")}</p>
      </div>
    </div>
  `;
  aiRoot.innerHTML = "";
}

/* ---------------- 首页 ---------------- */

function renderBrand() {
  return `
    <div class="brand">
      <span class="brand-seal">页</span>
      <span class="brand-word">逐页<small>READ SLOWLY</small></span>
    </div>
  `;
}

function renderExamChip() {
  const exam = examInfo();
  if (!exam) return "";
  const label = exam.days === 0 ? "今天考试" : `${pad(exam.days)} 天后考试`;
  return `
    <button class="exam-chip" type="button" data-action="open-book" data-book="military" title="打开军理课冲刺">
      <span>军理课</span><strong>${pad(exam.days)}</strong><em>${label}</em>
    </button>
  `;
}

function renderHomeBar() {
  return `
    <header class="home-bar">
      <div class="home-bar-inner">
        ${renderBrand()}
        <div class="bar-actions">
          <span class="local-note"><i></i>进度保存在本机</span>
          ${renderExamChip()}
        </div>
      </div>
    </header>
  `;
}

function continueTarget() {
  const lastMeta = progress.lastBook ? metaOf(progress.lastBook) : null;
  const meta = lastMeta || metaOf("agent") || state.books[0] || null;
  if (!meta) return null;
  return { meta, unitId: progress.lastUnit[meta.id] || null };
}

function lastReadDescription() {
  if (!progress.lastBook) return "";
  const meta = metaOf(progress.lastBook);
  if (!meta) return "";
  const book = cachedBook(meta.id);
  const unit = book ? findUnit(book, progress.lastUnit[meta.id]) : null;
  return `上次停在《${meta.title}》${unit ? " · " + unit.title : ""}`;
}

function renderBookCard(meta, index) {
  const completed = completedCount(meta.id);
  const percent = meta.unitCount ? Math.round((completed / meta.unitCount) * 100) : 0;
  const started = Boolean(progress.lastUnit[meta.id] || completed);
  const unitWord = meta.id === "military" ? "天" : "节";
  const days = meta.id === "military" ? daysToExam(meta.examDate) : null;
  const examTag = days === null ? "" : `<span class="exam-inline">${days === 0 ? "今天考试" : "距考试 " + pad(days) + " 天"}</span>`;
  const label = completed >= meta.unitCount && meta.unitCount > 0 ? "再翻一遍" : started ? "继续阅读" : "开始阅读";
  return `
    <article class="book-card" style="--accent:${escapeHtml(meta.accent)};--delay:${index * 75}ms">
      <div class="book-spine" aria-hidden="true">
        <span class="spine-no">VOL. ${BOOK_NO[meta.id] || pad(index + 1)}</span>
        <span class="spine-word">${escapeHtml(meta.title)}</span>
      </div>
      <div class="book-cover">
        <span class="book-mark" aria-hidden="true">${BOOK_MARK[meta.id] || "页"}</span>
        <div class="book-topline">
          <span class="book-kicker">${KIND_LABEL[meta.id] || "LOCAL BOOK"}</span>
          ${examTag}
        </div>
        <h2 class="book-title">${escapeHtml(meta.title)}</h2>
        <p class="book-subtitle">${escapeHtml(meta.subtitle)}</p>
        <div class="book-metrics">
          <span>${meta.groupCount} 章</span>
          <span>${meta.unitCount} ${unitWord}</span>
          ${meta.questionCount ? `<span>${meta.questionCount} 题</span>` : ""}
        </div>
        <div class="book-foot">
          <div class="book-progress-line"><span>已读 ${completed} / ${meta.unitCount} ${unitWord}</span><strong>${percent}%</strong></div>
          <div class="book-track"><i style="width:${percent}%"></i></div>
          <button class="book-action" type="button" data-action="open-book" data-book="${meta.id}" ${progress.lastUnit[meta.id] ? `data-unit="${escapeHtml(progress.lastUnit[meta.id])}"` : ""}>
            <span>${label}</span>${icon("arrow-right")}
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderHome() {
  state.view = "home";
  state.mobileToc = false;
  const done = totalCompleted();
  const units = totalUnits();
  const percent = units ? Math.round((done / units) * 100) : 0;
  const target = continueTarget();
  const lastLine = lastReadDescription();
  const continueLabel = progress.lastBook && target ? `继续读《${target.meta.title}》` : "从《Agent》开始";
  const exam = examInfo();
  app.innerHTML = `
    ${renderHomeBar()}
    <main class="home-main">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow"><span class="eyebrow-rule"></span>LOCAL READING DESK / 001</p>
          <h1>一次只读<br><span>一页。</span></h1>
          <p class="hero-deck">把厚书拆成章节，再把每一章拆成可以读完的小步。少翻一点，多记住一点。</p>
          <div class="hero-actions">
            ${target ? `<button class="button button-primary" type="button" data-action="open-book" data-book="${target.meta.id}" ${target.unitId ? `data-unit="${escapeHtml(target.unitId)}"` : ""}>${escapeHtml(continueLabel)} ${icon("arrow-right")}</button>` : ""}
            ${exam ? `<button class="button button-quiet" type="button" data-action="open-book" data-book="military">${exam.days === 0 ? "今天考试" : `军理冲刺 · 还剩 ${pad(exam.days)} 天`}</button>` : ""}
          </div>
          ${lastLine ? `<p class="hero-last">上次读到 · <strong>${escapeHtml(lastLine.replace(/^上次停在/, ""))}</strong></p>` : ""}
        </div>
        <aside class="hero-ledger" aria-label="阅读进度">
          <p class="ledger-eyebrow">READING LEDGER</p>
          <div class="ledger-big"><strong>${pad(done)}</strong><span>/ ${units} 节已读</span></div>
          <div class="ledger-meter"><i style="width:${percent}%"></i></div>
          <div class="ledger-rows">
            <div class="ledger-row"><span>书架</span><strong>${pad(state.books.length)} <em>卷</em></strong></div>
            <div class="ledger-row"><span>完成度</span><strong>${percent} <em>%</em></strong></div>
            <div class="ledger-row"><span>军理考试</span><strong>${exam ? (exam.days === 0 ? "今天" : pad(exam.days) + " <em>天</em>") : "—"}</strong></div>
          </div>
        </aside>
      </section>

      <section class="shelf-section">
        <div class="shelf-heading">
          <div><p class="section-kicker">BOOKS / 03</p><h2>今天，从哪一页继续？</h2></div>
          <p class="shelf-hint">点击书脊或按钮打开 · 每一步都会自动记住</p>
        </div>
        <div class="book-grid">${state.books.map(renderBookCard).join("")}</div>
      </section>

      <footer class="home-footer">
        <span>逐页 · 一次只读一页</span>
        <span>三本书 · ${units} 节 · AI 页面助教</span>
      </footer>
    </main>
  `;
  renderAi();
}
/* ---------------- 阅读器 ---------------- */

const stepCache = new Map();

async function openBook(bookId, unitId) {
  let book;
  try {
    book = await ensureBook(bookId);
  } catch {
    toast("这本书没有加载成功，请稍后再试");
    return;
  }
  const units = unitsOf(book);
  if (!units.length) return;
  const targetUnit = findUnit(book, unitId) || findUnit(book, progress.lastUnit[bookId]) || units[0];
  const group = findGroup(book, targetUnit.id) || book.groups[0];
  state.view = "reader";
  state.bookId = bookId;
  state.unitId = targetUnit.id;
  state.stepIndex = clamp(Number(progress.steps[targetUnit.id] || 0), 0, Math.max(0, getSteps(targetUnit).length - 1));
  state.expanded = new Set([group.id]);
  state.allAnswers = false;
  state.revealed = new Set();
  state.mobileToc = false;
  progress.lastBook = bookId;
  progress.lastUnit[bookId] = targetUnit.id;
  saveProgress();
  resetChat();
  renderReader();
  scrollReadingTop();
}

function openUnit(unitId) {
  const book = cachedBook(state.bookId);
  if (!book) return;
  const unit = findUnit(book, unitId);
  const group = findGroup(book, unitId);
  if (!unit || !group) return;
  state.unitId = unitId;
  state.stepIndex = clamp(Number(progress.steps[unit.id] || 0), 0, Math.max(0, getSteps(unit).length - 1));
  state.expanded.add(group.id);
  state.allAnswers = false;
  state.revealed = new Set();
  state.mobileToc = false;
  progress.lastUnit[state.bookId] = unit.id;
  progress.lastBook = state.bookId;
  saveProgress();
  resetChat();
  renderReader();
  scrollReadingTop();
}

function scrollReadingTop() {
  window.requestAnimationFrame(() => {
    const pane = document.getElementById("reading-pane");
    if (pane) pane.scrollTop = 0;
  });
}

function renderReader() {
  const book = cachedBook(state.bookId);
  if (!book) {
    renderHome();
    return;
  }
  const unit = findUnit(book, state.unitId);
  const group = findGroup(book, state.unitId);
  if (!unit || !group) {
    renderHome();
    return;
  }
  const allUnits = unitsOf(book);
  const completed = completedCount(book.id);
  app.innerHTML = `
    <div class="reader-shell ${state.mobileToc ? "toc-open" : ""}" style="--accent:${escapeHtml(book.accent)}">
      <header class="reader-bar">
        <div class="reader-bar-left">
          <button class="reader-back" type="button" data-action="home" aria-label="回到书架">${icon("arrow-left")}<span>书架</span></button>
          <button class="bar-toc" type="button" data-action="toggle-toc" aria-label="打开目录">${icon("list")}<span>目录</span></button>
          <div class="reader-bookmark"><i aria-hidden="true"></i><div><strong>${escapeHtml(book.title)}</strong><small>${escapeHtml(book.subtitle)}</small></div></div>
        </div>
        <div class="reader-bar-right">
          <span class="reader-count" id="reader-progress-count">已读 ${completed} / ${allUnits.length}</span>
          <button class="ai-trigger" type="button" data-action="open-ai">${icon("spark")}<span>AI 助教</span></button>
        </div>
      </header>
      <div class="reader-grid">
        <aside class="chapter-panel" aria-label="书籍目录">
          <div class="panel-head"><strong>目录</strong><small>${book.groups.length} 组 · ${allUnits.length} 节</small></div>
          <div class="chapter-list" id="chapter-list">${renderChapterList(book)}</div>
        </aside>
        <button class="mobile-scrim" type="button" data-action="toggle-toc" aria-label="关闭目录"></button>
        <main class="reading-pane" id="reading-pane">
          <div class="reading-wrap">
            ${renderArticleHead(book, group, unit)}
            <div id="step-stage">${renderStage(book, unit)}</div>
            <div class="reading-footnote">逐页 · 进度自动保存在这台电脑</div>
          </div>
        </main>
        <aside class="guide-panel" id="guide-panel">${renderGuide(book, unit)}</aside>
      </div>
    </div>
  `;
  renderAi();
  window.requestAnimationFrame(scrollActiveChapter);
}

function renderChapterList(book) {
  const flat = unitsOf(book);
  const indexOf = new Map(flat.map((unit, index) => [unit.id, index]));
  return (book.groups || []).map((group, groupIndex) => {
    const expanded = state.expanded.has(group.id);
    const unitLinks = (group.units || []).map((unit) => {
      const index = indexOf.get(unit.id) || 0;
      const active = unit.id === state.unitId;
      const completed = isCompleted(book.id, unit.id);
      const page = unit.printedPage ? `p.${unit.printedPage}` : unit.pageStart ? `p.${unit.pageStart}` : "";
      return `
        <button class="chapter-link ${active ? "active" : ""} ${completed ? "completed" : ""}" type="button" data-action="open-unit" data-unit="${escapeHtml(unit.id)}" title="${escapeHtml(unit.title)}">
          <span class="chapter-state">${completed ? icon("check") : pad(index + 1)}</span>
          <span class="chapter-name">${escapeHtml(unit.title)}</span>
          <span class="chapter-page">${page}</span>
        </button>
      `;
    }).join("");
    return `
      <section class="chapter-group ${expanded ? "" : "collapsed"}">
        <button class="group-toggle" type="button" data-action="toggle-group" data-group="${escapeHtml(group.id)}" aria-expanded="${expanded}">
          <span class="group-number">${pad(groupIndex + 1)}</span>
          <span class="group-title">${escapeHtml(group.title)}</span>
          <span class="group-count">${(group.units || []).length}${icon("chevron")}</span>
        </button>
        ${expanded ? `<div class="chapter-units">${unitLinks}</div>` : ""}
      </section>
    `;
  }).join("");
}

function renderArticleHead(book, group, unit) {
  const flat = unitsOf(book);
  const index = flat.findIndex((item) => item.id === unit.id);
  const page = unit.printedPage ? `手册 p.${unit.printedPage}` : unit.pageStart ? `原文 p.${unit.pageStart}` : "";
  if (unit.questions) {
    const sections = [...new Set((unit.questions || []).map((question) => question.section).filter(Boolean))];
    return `
      <header class="article-head">
        <div class="article-kicker"><span class="accent-bar"></span>${escapeHtml(book.title)}<span class="kicker-sep">/</span>${escapeHtml(group.title)}</div>
        <h1 class="article-title">${escapeHtml(unit.title)}</h1>
        <p class="article-subtitle">先自己作答，再展开答案。${isCompleted(book.id, unit.id) ? "这一天已经标为完成，可以再复习一遍。" : "不用急着做完，把每一道题看清楚。"}</p>
        <div class="article-meta"><span>第 ${index + 1} / ${flat.length} 节</span><span>${(unit.questions || []).length} 题</span><span>${sections.join(" / ") || "综合题"}</span></div>
      </header>
    `;
  }
  const steps = getSteps(unit);
  return `
    <header class="article-head">
      <div class="article-kicker"><span class="accent-bar"></span>${escapeHtml(book.title)}<span class="kicker-sep">/</span>${escapeHtml(group.title)}</div>
      <h1 class="article-title">${escapeHtml(unit.title)}</h1>
      <p class="article-subtitle">${isCompleted(book.id, unit.id) ? "这一节已读完，可以再翻一遍。" : "按顺序读，一次只处理一小步。"}</p>
      <div class="article-meta"><span>第 ${index + 1} / ${flat.length} 节</span><span>${steps.length} 个步骤</span>${page ? `<span>${page}</span>` : ""}</div>
    </header>
  `;
}

function splitLongLine(line, limit = 1100) {
  const sentences = String(line).match(/[^。！？；!?;]+[。！？；!?;]?/g) || [String(line)];
  const pieces = [];
  let buffer = "";
  for (const sentence of sentences) {
    if (buffer && buffer.length + sentence.length > limit) {
      pieces.push(buffer.trim());
      buffer = "";
    }
    buffer += sentence;
    while (buffer.length > limit + 260) {
      pieces.push(buffer.slice(0, limit).trim());
      buffer = buffer.slice(limit);
    }
  }
  if (buffer.trim()) pieces.push(buffer.trim());
  return pieces;
}

function isHeadingLine(line) {
  const text = String(line).trim();
  if (!text || text.length > 42) return false;
  if (/[。！？!?；;]$/.test(text)) return false;
  return /^(引[言子]|序[言章]?|后记|第[一二三四五六七八九十百0-9]+[章节篇]|[一二三四五六七八九十]+、|[（(][一二三四五六七八九十0-9]+[)）]|[0-9]+[.、]|[A-Z][.、])/.test(text) || (text.length <= 15 && !/[，,。]/.test(text));
}

function stepTitle(text) {
  const first = String(text).split(/\n/)[0].trim();
  if (first.length <= 36) return first;
  const match = first.match(/^(.{6,31}?)[，。；：,]/);
  if (match) return match[1].trim();
  return first.slice(0, 27).trim() + "…";
}

function splitIntoSteps(text) {
  const lines = String(text || "").replace(/\r/g, "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const steps = [];
  let buffer = [];
  let size = 0;
  const flush = () => {
    if (!buffer.length) return;
    const body = buffer.join("\n").trim();
    if (body) steps.push({ title: stepTitle(body), text: body });
    buffer = [];
    size = 0;
  };
  for (const line of lines) {
    const heading = isHeadingLine(line);
    if (heading && size >= 320) flush();
    const pieces = line.length > 1400 ? splitLongLine(line) : [line];
    for (const piece of pieces) {
      if (size + piece.length > 1350 && size >= 420) flush();
      buffer.push(piece);
      size += piece.length;
      if (size >= 980) flush();
    }
  }
  flush();
  if (!steps.length) steps.push({ title: "本节正文", text: String(text || "").trim() || "这一节暂时没有正文。" });
  return steps;
}

function getSteps(unit) {
  if (!unit || unit.questions) return [];
  if (!stepCache.has(unit.id)) stepCache.set(unit.id, splitIntoSteps(unit.content));
  return stepCache.get(unit.id);
}

function renderInlineProse(value) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function renderProse(text) {
  const html = [];
  let list = [];
  const flushList = () => {
    if (!list.length) return;
    html.push(`<ul>${list.join("")}</ul>`);
    list = [];
  };
  for (const rawLine of String(text || "").split(/\n+/)) {
    const value = rawLine.trim();
    if (!value) continue;
    const bullet = value.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      list.push(`<li>${renderInlineProse(bullet[1])}</li>`);
      continue;
    }
    flushList();
    const markdownHeading = value.match(/^#{2,6}\s+(.+)$/);
    if (markdownHeading) {
      html.push(`<h3>${renderInlineProse(markdownHeading[1])}</h3>`);
    } else if (isHeadingLine(value)) {
      html.push(`<h3>${renderInlineProse(value)}</h3>`);
    } else {
      html.push(`<p>${renderInlineProse(value)}</p>`);
    }
  }
  flushList();
  return html.join("");
}

function renderStage(book, unit) {
  if (unit.questions) return renderMilitaryStage(book, unit);
  return renderReadingStage(book, unit);
}

function renderReadingStage(book, unit) {
  const steps = getSteps(unit);
  const index = clamp(state.stepIndex, 0, Math.max(0, steps.length - 1));
  const step = steps[index];
  if (!step) return `<p class="article-subtitle">这一节暂时没有正文。</p>`;
  return `
    <section class="step-sheet">
      <div class="step-ribbon" aria-hidden="true"><span>STEP</span><strong>${pad(index + 1)}</strong><em>/ ${pad(steps.length)}</em></div>
      <div class="step-prose">${renderProse(step.text)}</div>
    </section>
    ${renderStepControls(book, unit, steps, index)}
  `;
}

function renderStepControls(book, unit, steps, index) {
  const last = index >= steps.length - 1;
  const complete = isCompleted(book.id, unit.id);
  const allUnits = unitsOf(book);
  const nextUnit = allUnits[allUnits.findIndex((item) => item.id === unit.id) + 1] || null;
  let primary = "";
  if (!last) {
    primary = `<button class="control-button primary" type="button" data-action="next-step">下一步 ${icon("arrow-right")}</button>`;
  } else if (!complete) {
    primary = `<button class="control-button primary" type="button" data-action="complete-unit">标记本节已读 ${icon("check")}</button>`;
  } else if (nextUnit) {
    primary = `<button class="control-button primary" type="button" data-action="next-unit">下一节 ${icon("arrow-right")}</button>`;
  } else {
    primary = `<button class="control-button primary" type="button" data-action="home">回到书架 ${icon("arrow-right")}</button>`;
  }
  return `
    <nav class="step-controls" aria-label="步骤导航">
      <button class="control-button" type="button" data-action="prev-step" ${index === 0 ? "disabled" : ""}>${icon("arrow-left")} 上一步</button>
      <span class="control-count">${pad(index + 1)} / ${pad(steps.length)}</span>
      ${primary}
    </nav>
  `;
}

function normalizeAnswer(answer) {
  const raw = String(answer || "").trim();
  if (/^(T|TRUE|正确)$/i.test(raw)) return "A";
  if (/^(F|FALSE|错误)$/i.test(raw)) return "B";
  const letters = raw.toUpperCase().match(/[A-D]/g);
  return letters ? [...new Set(letters)].join("") : raw;
}

function parseOption(option, index) {
  const text = String(option || "");
  const match = text.match(/^([A-D])\s*[.．、]\s*(.*)$/);
  return match ? { letter: match[1], text: match[2] } : { letter: String.fromCharCode(65 + index), text };
}

function optionsOf(question) {
  const options = (question.options || []).map(parseOption);
  if (!options.length && /^[TF]$/i.test(String(question.answer || "").trim())) {
    return [{ letter: "A", text: "正确" }, { letter: "B", text: "错误" }];
  }
  return options;
}

function answerCopy(question, answer) {
  const options = optionsOf(question);
  const parts = String(answer).split("").map((letter) => {
    const option = options.find((item) => item.letter === letter);
    return option ? `${letter}. ${option.text}` : letter;
  });
  return parts.join("；") || "这道题没有标注答案。";
}

function isRevealed(question) {
  return state.allAnswers || state.revealed.has(question.id);
}

function renderQuestion(question, index) {
  const options = optionsOf(question);
  const answer = normalizeAnswer(question.answer);
  const revealed = isRevealed(question);
  const answerLetters = answer.match(/[A-D]/g) || [];
  const optionList = options.map((option) => {
    const correct = revealed && answerLetters.includes(option.letter);
    return `
      <li class="question-option ${correct ? "correct" : ""}">
        <span class="option-letter">${option.letter}</span><span>${escapeHtml(option.text)}</span>
      </li>
    `;
  }).join("");
  return `
    <article class="question-card" id="${escapeHtml(question.id)}">
      <div class="question-number">${pad(index + 1)}</div>
      <div class="question-body">
        <p class="question-section">${escapeHtml(question.section || "题目")} · 第 ${escapeHtml(question.number || index + 1)} 题</p>
        <p class="question-stem">${escapeHtml(question.stem || "题目文字缺失")}</p>
        ${optionList ? `<ul class="question-options">${optionList}</ul>` : ""}
        <div class="question-actions">
          ${revealed
            ? `<div class="question-answer"><span class="answer-key">答案 ${escapeHtml(answer || "—")}</span><span class="answer-copy">${escapeHtml(answerCopy(question, answer))}</span></div>`
            : `<button class="answer-toggle" type="button" data-action="reveal-question" data-question="${escapeHtml(question.id)}">显示答案</button>`}
        </div>
      </div>
    </article>
  `;
}

function renderMilitaryStage(book, unit) {
  const questions = unit.questions || [];
  const days = daysToExam(book.examDate);
  const sections = [...new Set(questions.map((question) => question.section).filter(Boolean))];
  const revealedCount = questions.filter(isRevealed).length;
  const complete = isCompleted(book.id, unit.id);
  return `
    <div class="exam-band">
      <span class="band-label">EXAM IN</span>
      <strong>${days === null ? "—" : pad(days)}</strong>
      <span class="band-unit">天</span>
      <span class="band-date">${escapeHtml(formatExamDate(book.examDate))}</span>
    </div>
    <div class="question-toolbar">
      <span>${questions.length} 题 · 已看答案 ${revealedCount} / ${questions.length}</span>
      <button class="toolbar-button" type="button" data-action="toggle-all-answers">${state.allAnswers ? "收起全部答案" : "显示全部答案"}</button>
    </div>
    <div class="question-list">${questions.map(renderQuestion).join("")}</div>
    <div class="day-finish">
      <div class="day-finish-copy">
        <strong>${complete ? "这一天已完成" : "把这一天的题过一遍"}</strong>
        <span>${complete ? "下次回来可以从这里继续复习。" : "不用一次记住所有内容，先完成今天的范围。"}</span>
      </div>
      <button class="control-button ${complete ? "" : "primary"}" type="button" data-action="complete-unit" ${complete ? "disabled" : ""}>${complete ? icon("check") + " 已完成" : "完成本日 " + icon("check")}</button>
    </div>
  `;
}

function renderGuide(book, unit) {
  return unit.questions ? renderMilitaryGuide(book, unit) : renderReadingGuide(book, unit);
}

function renderReadingGuide(book, unit) {
  const steps = getSteps(unit);
  const index = clamp(state.stepIndex, 0, Math.max(0, steps.length - 1));
  const page = unit.printedPage ? `手册 p.${unit.printedPage}` : unit.pageStart ? `原文 p.${unit.pageStart}` : "";
  return `
    <div class="guide-head"><span class="guide-label">本节分步</span><strong>${pad(index + 1)} / ${pad(steps.length)}</strong></div>
    <ol class="step-rail">
      ${steps.map((step, itemIndex) => `
        <li class="rail-item">
          <button class="rail-step ${itemIndex === index ? "active" : ""} ${itemIndex < index ? "passed" : ""}" type="button" data-action="set-step" data-step="${itemIndex}" title="${escapeHtml(step.title)}">
            <span class="rail-index">${pad(itemIndex + 1)}</span>
            <span class="rail-title">${escapeHtml(step.title)}</span>
          </button>
        </li>
      `).join("")}
    </ol>
    <p class="guide-note"><kbd>←</kbd> <kbd>→</kbd> 翻步${page ? " · " + escapeHtml(page) : ""}<br>读完最后一步后，再标记本节已读。</p>
  `;
}

function renderMilitaryGuide(book, unit) {
  const days = daysToExam(book.examDate);
  const questions = unit.questions || [];
  const sections = [...new Set(questions.map((question) => question.section).filter(Boolean))];
  const revealedCount = questions.filter(isRevealed).length;
  const complete = isCompleted(book.id, unit.id);
  return `
    <div class="exam-guide-card">
      <p class="guide-label">EXAM COUNTDOWN</p>
      <div class="exam-days"><strong>${days === null ? "—" : pad(days)}</strong><span>天</span></div>
      <p class="exam-date">${escapeHtml(formatExamDate(book.examDate))} · 军理课</p>
    </div>
    <div class="guide-facts">
      <div class="guide-fact"><span>本日题目</span><strong>${questions.length} 题</strong></div>
      <div class="guide-fact"><span>题型</span><strong>${escapeHtml(sections.join(" / ") || "综合")}</strong></div>
      <div class="guide-fact"><span>已看答案</span><strong>${revealedCount} / ${questions.length}</strong></div>
    </div>
    <button class="guide-toggle" type="button" data-action="toggle-all-answers">${state.allAnswers ? "收起全部答案" : "显示全部答案"}</button>
    <button class="guide-complete" type="button" data-action="complete-unit" ${complete ? "disabled" : ""}>${complete ? icon("check") + " 本日已完成" : "完成本日"}</button>
    <p class="guide-note">先自己作答，再展开答案。完成后，这一天的进度会自动保存。</p>
  `;
}

function updateReaderChrome(book, unit) {
  const count = document.getElementById("reader-progress-count");
  if (count) count.textContent = `已读 ${completedCount(book.id)} / ${unitsOf(book).length}`;
  if (!isCompleted(book.id, unit.id)) return;
  const link = document.querySelector(`.chapter-link[data-unit="${unit.id}"]`);
  if (!link) return;
  link.classList.add("completed");
  const marker = link.querySelector(".chapter-state");
  if (marker) marker.innerHTML = icon("check");
}

function paintStage(scrollToTop = false) {
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit) return;
  const pane = document.getElementById("reading-pane");
  const previousScroll = pane ? pane.scrollTop : 0;
  const stage = document.getElementById("step-stage");
  const guide = document.getElementById("guide-panel");
  if (stage) stage.innerHTML = renderStage(book, unit);
  if (guide) guide.innerHTML = renderGuide(book, unit);
  updateReaderChrome(book, unit);
  if (pane) pane.scrollTop = scrollToTop ? 0 : previousScroll;
}

function setStep(index) {
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit || unit.questions) return;
  const steps = getSteps(unit);
  const next = clamp(index, 0, Math.max(0, steps.length - 1));
  state.stepIndex = next;
  progress.steps[unit.id] = next;
  saveProgress();
  paintStage(true);
}

function completeUnit() {
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit) return;
  progress.completed[book.id] = progress.completed[book.id] || {};
  progress.completed[book.id][unit.id] = true;
  saveProgress();
  paintStage(false);
  toast(unit.questions ? "本日已完成，进度已保存" : "本节已标记读完");
}

function goNextUnit() {
  const book = cachedBook(state.bookId);
  if (!book) return;
  const allUnits = unitsOf(book);
  const index = allUnits.findIndex((unit) => unit.id === state.unitId);
  const next = allUnits[index + 1];
  if (next) openUnit(next.id);
}

function scrollActiveChapter() {
  const list = document.getElementById("chapter-list");
  const active = list ? list.querySelector(".chapter-link.active") : null;
  if (!list || !active) return;
  const listRect = list.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (activeRect.top < listRect.top || activeRect.bottom > listRect.bottom) {
    list.scrollTop += activeRect.top - listRect.top - list.clientHeight / 2 + activeRect.height / 2;
  }
}
/* ---------------- AI 页面助教 ---------------- */

function resetChat() {
  if (state.chatAbort) state.chatAbort.abort();
  state.chatAbort = null;
  state.aiBusy = false;
  state.chat = [];
}

function renderAi() {
  if (state.view !== "reader") {
    aiRoot.innerHTML = "";
    return;
  }
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit) {
    aiRoot.innerHTML = "";
    return;
  }
  const suggestions = SUGGESTIONS[book.id] || SUGGESTIONS.agent;
  const messages = state.chat.map(renderChatMessage).join("");
  aiRoot.innerHTML = `
    <div class="ai-scrim ${state.aiOpen ? "open" : ""}" data-action="close-ai"></div>
    <aside class="ai-drawer ${state.aiOpen ? "open" : ""}" role="dialog" aria-modal="true" aria-label="AI 学习助教" aria-hidden="${state.aiOpen ? "false" : "true"}" ${state.aiOpen ? "" : "inert"}>
      <header class="ai-head">
        <div class="ai-heading">
          <span class="ai-spark">${icon("spark")}</span>
          <div><strong>页面助教</strong><small>${escapeHtml(book.title)} · ${escapeHtml(unit.title)}</small></div>
        </div>
        <div class="ai-head-actions">
          <button class="ai-head-button" type="button" data-action="clear-ai">清空</button>
          <button class="ai-head-button" type="button" data-action="close-ai" aria-label="关闭 AI 助教">${icon("close")}</button>
        </div>
      </header>
      <div class="ai-body" id="ai-messages">
        ${state.chat.length ? messages : `<div class="ai-welcome"><strong>这一页，哪里没读懂？</strong>${WELCOME}</div>`}
      </div>
      <div class="ai-suggestions">
        ${suggestions.map((suggestion) => `<button class="suggestion-chip" type="button" data-action="ai-suggest" data-text="${escapeHtml(suggestion)}" ${state.aiBusy ? "disabled" : ""}>${escapeHtml(suggestion)}</button>`).join("")}
      </div>
      <form class="ai-form" id="ai-form">
        <textarea class="ai-input" id="ai-input" rows="1" placeholder="问这一页的内容…" ${state.aiBusy ? "disabled" : ""}></textarea>
        <button class="ai-send" type="submit" aria-label="发送问题" ${state.aiBusy ? "disabled" : ""}>${state.aiBusy ? "…" : icon("send")}</button>
      </form>
      <div class="ai-foot">回答由 DeepSeek 提供 · 只带上当前章节作为上下文</div>
    </aside>
  `;
  if (state.aiOpen) {
    window.requestAnimationFrame(() => {
      scrollAiToBottom();
      if (!state.aiBusy) document.getElementById("ai-input")?.focus();
    });
  }
}

function renderChatMessage(message) {
  const isUser = message.role === "user";
  const content = isUser ? escapeHtml(message.content) : renderMarkdown(message.content);
  return `<div class="ai-msg ${isUser ? "user" : "assistant"} ${message.error ? "error" : ""}"><div class="ai-bubble">${content}${!isUser && !message.content && state.aiBusy ? '<span class="stream-cursor"></span>' : ""}</div></div>`;
}

function scrollAiToBottom() {
  const body = document.getElementById("ai-messages");
  if (body) body.scrollTop = body.scrollHeight;
}

function openAi() {
  state.aiOpen = true;
  renderAi();
}

function closeAi() {
  state.aiOpen = false;
  renderAi();
}

function clearAi() {
  if (state.chatAbort) state.chatAbort.abort();
  state.chatAbort = null;
  state.aiBusy = false;
  state.chat = [];
  renderAi();
}

function updateAiStream() {
  const bubbles = aiRoot.querySelectorAll(".ai-msg.assistant .ai-bubble");
  const bubble = bubbles[bubbles.length - 1];
  const last = state.chat[state.chat.length - 1];
  if (!bubble || !last) return;
  bubble.innerHTML = renderMarkdown(last.content) + '<span class="stream-cursor"></span>';
  scrollAiToBottom();
}

async function askAi(rawText) {
  const text = String(rawText || "").trim().slice(0, 4000);
  if (!text || state.aiBusy) return;
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit) return;

  state.aiOpen = true;
  if (!state.chat.length) state.chat.push({ role: "assistant", content: WELCOME });
  state.chat.push({ role: "user", content: text });
  const history = state.chat
    .filter((message) => message.content && message.content.trim())
    .slice(-20)
    .map((message) => ({ role: message.role, content: message.content }));
  state.chat.push({ role: "assistant", content: "" });
  state.aiBusy = true;
  renderAi();

  const controller = new AbortController();
  state.chatAbort = controller;
  try {
    const response = await fetch("/api/ask", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId: book.id, unitId: unit.id, messages: history }),
    });
    if (!response.ok) {
      const info = await response.json().catch(() => ({}));
      throw new Error(info.error || "AI 服务返回 " + response.status);
    }
    const reader = response.body ? response.body.getReader() : null;
    if (!reader) throw new Error("浏览器没有收到可读的回复");
    const decoder = new TextDecoder();
    const last = state.chat[state.chat.length - 1];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const piece = decoder.decode(value, { stream: true });
      if (piece) {
        last.content += piece;
        updateAiStream();
      }
    }
    const tail = decoder.decode();
    if (tail) {
      last.content += tail;
      updateAiStream();
    }
    if (!last.content.trim()) last.content = "没有收到回复，请再问一次。";
  } catch (error) {
    if (error.name === "AbortError") return;
    const last = state.chat[state.chat.length - 1];
    if (last) {
      last.content = "这次没有连上 AI。\n\n" + (error.message || "请检查网络后再试。");
      last.error = true;
    }
  } finally {
    if (state.chatAbort === controller) {
      state.chatAbort = null;
      state.aiBusy = false;
      if (state.aiOpen) renderAi();
    }
  }
}

function inlineMarkdown(value) {
  return value
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function renderMarkdown(text) {
  const source = escapeHtml(text || "");
  const lines = source.split(/\n/);
  const html = [];
  let listType = null;
  let inCode = false;
  let codeLines = [];
  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        html.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!trimmed) {
      closeList();
      continue;
    }
    let match;
    if ((match = trimmed.match(/^(#{1,4})\s+(.+)$/))) {
      closeList();
      html.push(`<h4>${inlineMarkdown(match[2])}</h4>`);
      continue;
    }
    if ((match = trimmed.match(/^[-*]\s+(.+)$/))) {
      if (listType !== "ul") {
        closeList();
        html.push("<ul>");
        listType = "ul";
      }
      html.push(`<li>${inlineMarkdown(match[1])}</li>`);
      continue;
    }
    if ((match = trimmed.match(/^\d+[.)]\s+(.+)$/))) {
      if (listType !== "ol") {
        closeList();
        html.push("<ol>");
        listType = "ol";
      }
      html.push(`<li>${inlineMarkdown(match[1])}</li>`);
      continue;
    }
    if (trimmed.startsWith("&gt; ")) {
      closeList();
      html.push(`<blockquote>${inlineMarkdown(trimmed.slice(5))}</blockquote>`);
      continue;
    }
    if (trimmed.startsWith("|")) {
      closeList();
      html.push(`<p>${inlineMarkdown(trimmed)}</p>`);
      continue;
    }
    closeList();
    html.push(`<p>${inlineMarkdown(trimmed)}</p>`);
  }
  closeList();
  if (inCode) html.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
  return html.join("");
}

/* ---------------- 交互 ---------------- */

function refreshChapterList() {
  const book = cachedBook(state.bookId);
  const list = document.getElementById("chapter-list");
  if (!book || !list) return;
  const previous = list.scrollTop;
  list.innerHTML = renderChapterList(book);
  list.scrollTop = previous;
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target || target.disabled) return;
  const action = target.dataset.action;

  if (action === "open-book") {
    await openBook(target.dataset.book, target.dataset.unit || null);
    return;
  }
  if (action === "home") {
    resetChat();
    state.aiOpen = false;
    renderHome();
    return;
  }
  if (action === "open-unit") {
    openUnit(target.dataset.unit);
    return;
  }
  if (action === "toggle-group") {
    const groupId = target.dataset.group;
    if (state.expanded.has(groupId)) state.expanded.delete(groupId);
    else state.expanded.add(groupId);
    refreshChapterList();
    return;
  }
  if (action === "set-step") {
    setStep(Number(target.dataset.step));
    return;
  }
  if (action === "next-step") {
    setStep(state.stepIndex + 1);
    return;
  }
  if (action === "prev-step") {
    setStep(state.stepIndex - 1);
    return;
  }
  if (action === "complete-unit") {
    completeUnit();
    return;
  }
  if (action === "next-unit") {
    goNextUnit();
    return;
  }
  if (action === "toggle-toc") {
    state.mobileToc = !state.mobileToc;
    document.querySelector(".reader-shell")?.classList.toggle("toc-open", state.mobileToc);
    return;
  }
  if (action === "toggle-all-answers") {
    state.allAnswers = !state.allAnswers;
    if (!state.allAnswers) state.revealed.clear();
    paintStage(false);
    return;
  }
  if (action === "reveal-question") {
    state.revealed.add(target.dataset.question);
    paintStage(false);
    return;
  }
  if (action === "open-ai") {
    openAi();
    return;
  }
  if (action === "close-ai") {
    closeAi();
    return;
  }
  if (action === "clear-ai") {
    clearAi();
    return;
  }
  if (action === "ai-suggest") {
    askAi(target.dataset.text);
  }
});

document.addEventListener("submit", (event) => {
  if (event.target.id !== "ai-form") return;
  event.preventDefault();
  const input = document.getElementById("ai-input");
  const text = input ? input.value : "";
  if (input) input.value = "";
  askAi(text);
});

document.addEventListener("input", (event) => {
  if (event.target.id !== "ai-input") return;
  const input = event.target;
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 118) + "px";
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (target && target.id === "ai-input") {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      document.getElementById("ai-form")?.requestSubmit();
    }
    return;
  }
  if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return;
  if (event.key === "Escape") {
    if (state.aiOpen) closeAi();
    else if (state.mobileToc) {
      state.mobileToc = false;
      document.querySelector(".reader-shell")?.classList.remove("toc-open");
    }
    return;
  }
  if (state.view !== "reader" || state.aiOpen) return;
  const book = cachedBook(state.bookId);
  const unit = book ? findUnit(book, state.unitId) : null;
  if (!book || !unit || unit.questions) return;
  if (event.key === "ArrowRight") {
    event.preventDefault();
    setStep(state.stepIndex + 1);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    setStep(state.stepIndex - 1);
  }
});

async function boot() {
  try {
    const data = await apiJson("/api/books");
    state.books = Array.isArray(data.books) ? data.books : [];
    renderHome();
    preloadBooks();
  } catch (error) {
    state.loadError = error.message;
    renderError("本地服务没有响应。请关闭应用后重新打开。");
  }
}

boot();