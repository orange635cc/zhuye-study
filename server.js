// 逐页 · 本地服务：静态前端 + AI 助教代理 + 动态书库
const fs = require("fs");
const http = require("http");
const path = require("path");
const { randomUUID } = require("crypto");
const { extractDocument, sniffKind } = require("./src/extract.js");
const { extractVisionPdf, visionOptions } = require("./src/vision.js");
const { withProviderRetry } = require("./src/ai-retry.js");
const { buildLearnBook } = require("./src/build-book.js");
const { buildAiBook } = require("./src/ai-book.js");
const { buildAiQuiz } = require("./src/ai-quiz.js");
const { buildQuizBook } = require("./src/build-quiz.js");
const { readZip, writeZip } = require("./src/zip.js");

const PORT = Number(process.env.PORT || 5177);
function readApiKeyFile(file) {
  try {
    const text = fs.readFileSync(file, "utf8").trim();
    if (!text) return "";
    const named = text.match(/^\s*(?:DEEPSEEK_API_KEY|API_KEY|APIKEY|API[ _-]?KEY)\s*[=:]\s*["']?([^"'\r\n]+)["']?\s*$/im);
    if (named) return named[1].trim();
    const raw = text.match(/sk-[A-Za-z0-9_-]{10,}/);
    return raw ? raw[0] : "";
  } catch {
    return "";
  }
}

const PUBLIC_DIR = path.join(__dirname, "public");
const BUILTIN_DIR = path.join(PUBLIC_DIR, "data");

/* 用户数据放系统用户目录（打包后装到 Program Files 时 public 是只读的） */
const DATA_DIR = process.env.ZHUYE_DATA_DIR || path.join(__dirname, "userdata");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const BOOKS_DIR = path.join(DATA_DIR, "books");
const FILES_DIR = path.join(DATA_DIR, "files");
const TMP_DIR = path.join(DATA_DIR, "tmp");
const CATALOG_FILE = path.join(DATA_DIR, "catalog.json");

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const DEFAULT_MODEL = "deepseek-chat";
const PROVIDER_LABELS = { main: "主 API", smart: "智能拆卡 API", diagram: "AI 图解 API" };

function cleanProvider(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    apiKey: String(source.apiKey || "").trim(),
    baseUrl: String(source.baseUrl || "").trim(),
    model: String(source.model || "").trim(),
  };
}

/* 兼容 V3 的 { apiKey } 结构：自动迁移成主 API，不丢老用户的配置。 */
function readSettings() {
  const data = readJson(SETTINGS_FILE, null);
  if (!data || typeof data !== "object") {
    return { main: cleanProvider(), smart: cleanProvider(), diagram: cleanProvider() };
  }
  if (data.main || data.smart || data.diagram) {
    return {
      main: cleanProvider(data.main),
      smart: cleanProvider(data.smart),
      diagram: cleanProvider(data.diagram),
    };
  }
  return {
    main: cleanProvider({ apiKey: data.apiKey }),
    smart: cleanProvider(),
    diagram: cleanProvider(),
  };
}

function envValue(names) {
  for (const name of names) {
    const value = String(process.env[name] || "").trim();
    if (value) return value;
  }
  return "";
}

function mainKeyFromFallback() {
  const fromEnv = envValue(["AI_API_KEY", "OPENAI_API_KEY", "DEEPSEEK_API_KEY", "API_KEY"]);
  if (fromEnv) return { key: fromEnv, source: "env" };
  const fromFile = readApiKeyFile(path.join(__dirname, ".env"));
  if (fromFile) return { key: fromFile, source: "env-file" };
  return { key: "", source: "" };
}

/* 每个用途独立取配置；没单独填的字段自动回落到主 API。 */
function resolveProvider(name) {
  const settings = readSettings();
  const main = settings.main;
  const envBase = envValue(["AI_BASE_URL", "OPENAI_BASE_URL", "DEEPSEEK_BASE_URL"]);
  const envModel = envValue(["AI_MODEL", "OPENAI_MODEL", "DEEPSEEK_MODEL"]);
  const mainFallbackKey = main.apiKey ? { key: main.apiKey, source: "settings" } : mainKeyFromFallback();
  if (name === "main") {
    return {
      name,
      key: mainFallbackKey.key,
      source: mainFallbackKey.source,
      baseUrl: main.baseUrl || envBase || DEFAULT_BASE_URL,
      model: main.model || envModel || DEFAULT_MODEL,
      custom: Boolean(main.apiKey || main.baseUrl || main.model),
    };
  }
  const override = settings[name] || cleanProvider();
  return {
    name,
    key: override.apiKey || mainFallbackKey.key,
    source: override.apiKey ? "settings" : (mainFallbackKey.key ? "main" : mainFallbackKey.source),
    baseUrl: override.baseUrl || main.baseUrl || envBase || DEFAULT_BASE_URL,
    model: override.model || main.model || envModel || DEFAULT_MODEL,
    custom: Boolean(override.apiKey || override.baseUrl || override.model),
  };
}

function chatEndpoint(baseUrl) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(base)) return base;
  return base + "/chat/completions";
}

function normalizeBaseUrl(value) {
  let raw = String(value || "").trim();
  if (!raw) return "";
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw.replace(/^\/+/, "");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("API Base URL 格式不对，请填写完整的 https:// 地址");
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("API Base URL 只支持 http 或 https");
  return raw.replace(/\/+$/, "");
}

function providerSummary(name, config) {
  const settings = readSettings();
  const own = name === "main" ? settings.main : settings[name];
  return {
    hasKey: Boolean(config.key),
    baseUrl: config.baseUrl,
    model: config.model,
    source: config.source,
    custom: Boolean(config.custom),
    ownKey: Boolean(own && own.apiKey),
  };
}

function settingsSummary() {
  const main = resolveProvider("main");
  const smart = resolveProvider("smart");
  const diagram = resolveProvider("diagram");
  return {
    main: providerSummary("main", main),
    smart: providerSummary("smart", smart),
    diagram: providerSummary("diagram", diagram),
    /* 兼容旧前端字段 */
    hasKey: Boolean(main.key),
    source: main.source,
  };
}

const MAX_UPLOAD = 120 * 1024 * 1024;
const ACCENTS = ["#1F5F7A", "#1B5E4A", "#B23A2F", "#7A4E8C", "#A8642A", "#2F6F6B"];
const BUILTIN_BOOKS = [
  { id: "agent", file: "agent.json", kind: "learn" },
  { id: "military-2026-verified", file: "military.json", kind: "quiz", sourceFile: "military-2026.pdf", sourceName: "2026军事理论题库.pdf" },
];
/* V5 默认 Agent 与校对版军理题库；旧版三书种子继续退役。 */
const RETIRED_BUILTIN_IDS = ["handbook", "military"];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

/* ---------------- 基础工具 ---------------- */

function ensureDirs() {
  for (const dir of [DATA_DIR, BOOKS_DIR, FILES_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

function readCatalog() {
  const data = readJson(CATALOG_FILE, null);
  if (data && Array.isArray(data.books)) return data;
  return { books: [] };
}

function writeCatalog(catalog) {
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(catalog, null, 2), "utf8");
}

function todayString(offsetDays = 0) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function bookPath(id) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id || ""))) throw new Error("非法的书籍编号");
  return path.join(BOOKS_DIR, id + ".json");
}

function readBook(id) {
  const book = readJson(bookPath(id), null);
  if (!book) throw new Error("找不到这本书，可能已被删除");
  return book;
}

function uniqueId(base) {
  const clean = String(base || "book").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "book";
  let id = clean;
  let index = 2;
  while (fs.existsSync(bookPath(id))) {
    id = clean + "-" + index;
    index += 1;
  }
  return id;
}

function metaOf(book, extra) {
  const units = book.groups ? book.groups.flatMap((group) => group.units || []) : [];
  const questionCount = units.reduce((total, unit) => total + ((unit.questions && unit.questions.length) || 0), 0);
  const meta = {
    id: book.id,
    kind: book.kind === "quiz" ? "quiz" : "learn",
    title: book.title || book.id,
    subtitle: book.subtitle || "",
    accent: book.accent || ACCENTS[0],
    source: book.source || "",
    totalPages: book.totalPages || 0,
    unitCount: units.length,
    groupCount: (book.groups || []).length,
    questionCount,
    examDate: book.examDate || null,
    missingNumbers: book.missingNumbers || null,
    builtin: Boolean(book.builtin),
  };
  return Object.assign(meta, extra || {});
}

/* 内置书第一次启动时落到用户目录，之后用户就能像自建书一样导出它们 */
function shiftExamDate(book) {
  if (!book.examDate) return;
  const exam = new Date(book.examDate + "T00:00:00");
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (Number.isNaN(exam.getTime()) || exam.getTime() < start.getTime()) {
    book.examDate = todayString(7);
  }
}

function seedBuiltins() {
  const builtinToc = readJson(path.join(BUILTIN_DIR, "toc.json"), {});
  const catalog = readCatalog();
  let changed = false;

  /* 只删除“内置种子”，用户自己上传的同名书不动。 */
  for (const id of RETIRED_BUILTIN_IDS) {
    const stored = readJson(bookPath(id), null);
    if (!stored || !stored.builtin) continue;
    fs.rmSync(bookPath(id), { force: true });
    catalog.books = catalog.books.filter((item) => item.id !== id);
    changed = true;
  }

  for (const entry of BUILTIN_BOOKS) {
    const target = path.join(BOOKS_DIR, entry.id + ".json");
    if (!fs.existsSync(target)) {
      const source = path.join(BUILTIN_DIR, entry.file);
      if (!fs.existsSync(source)) continue;
      const book = JSON.parse(fs.readFileSync(source, "utf8"));
      book.toc = builtinToc[entry.id] || {};
      book.builtin = true;
      book.kind = entry.kind;
      shiftExamDate(book);
      writeJson(target, book);
      changed = true;
    } else {
      /* 老版本播下的种子没有 kind 字段，这里补一次 */
      const book = readJson(target, null);
      if (book && book.kind !== entry.kind) {
        book.kind = entry.kind;
        writeJson(target, book);
        changed = true;
      }
    }
    const existing = catalog.books.find((item) => item.id === entry.id);
    const book = readJson(target, null);
    if (entry.sourceFile && !findSavedFile(entry.id)) {
      saveSourceFile(entry.id, entry.sourceName, fs.readFileSync(path.join(BUILTIN_DIR, entry.sourceFile)));
    }
    if (book && (!existing || existing.kind !== (book.kind === "quiz" ? "quiz" : "learn"))) {
      catalog.books = catalog.books.filter((item) => item.id !== entry.id);
      catalog.books.push(metaOf(book, { builtin: true, addedAt: existing ? existing.addedAt : Date.now() }));
      changed = true;
    }
  }
  if (changed) writeCatalog(catalog);
}

function findSavedFile(bookId) {
  const files = fs.existsSync(FILES_DIR) ? fs.readdirSync(FILES_DIR) : [];
  return files.find((name) => name.startsWith(bookId + "__")) || null;
}

function saveSourceFile(bookId, originalName, buffer) {
  const safe = String(originalName || "source.bin").replace(/[\\/:*?"<>|]/g, "_");
  const target = path.join(FILES_DIR, bookId + "__" + safe);
  fs.writeFileSync(target, buffer);
  return path.basename(target);
}

/* ---------------- HTTP 工具 ---------------- */

function sendFile(response, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(resolved, (error, data) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("404 Not Found");
      return;
    }
    const type = MIME_TYPES[path.extname(resolved).toLowerCase()] || "application/octet-stream";
    response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    response.end(data);
  });
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(body);
}

function readRequestBody(request, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error("Request body too large"));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function readBinaryBody(request, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("文件太大（上限 " + Math.round(limit / 1048576) + " MB）"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function header(request, name, fallback = "") {
  const value = request.headers[name];
  if (!value) return fallback;
  try {
    return decodeURIComponent(String(value));
  } catch {
    return String(value);
  }
}

/* ---------------- AI 助教 ---------------- */

/* 非流式调用：智能制作需要一次性拿到结构化 JSON */
async function callProvider(name, messages, options = {}) {
  return withProviderRetry(() => providerAttempt(name, messages, options));
}

async function providerAttempt(name, messages, options = {}) {
  const config = options.providerConfig || resolveProvider(name);
  const label = PROVIDER_LABELS[name] || "AI API";
  if (!config.key) {
    const error = new Error(`还没有配置${label}。请点右上角「设置」填写 API Key。`);
    error.status = 503;
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 90000);
  try {
    const response = await fetch(chatEndpoint(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify({
        model: options.model || config.model,
        stream: false,
        temperature: options.temperature == null ? 0.25 : options.temperature,
        max_tokens: options.maxTokens || 1800,
        messages,
        ...(options.thinking ? { thinking: options.thinking } : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      /* 上游可能回显 Authorization，不保存或透传原始错误正文。 */
      if (response.body) await response.body.cancel().catch(() => {});
      const error = new Error(response.status === 401 || response.status === 403
        ? "API Key 无效或没有权限，请到设置里检查"
        : response.status === 404
          ? "接口地址不正确，请检查 Base URL 是否包含 /v1"
          : `AI 服务返回错误：${response.status}`);
      error.status = response.status;
      const retryAfter = response.headers.get("retry-after");
      error.retryAfterMs = /^\d+(?:\.\d+)?$/.test(retryAfter || "")
        ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter || "") - Date.now()) || 0;
      throw error;
    }
    const data = await response.json();
    if (data.choices?.[0]?.finish_reason === "length") throw new Error("AI 返回内容被长度限制截断，请拆小文档或更换模型后重试");
    return String(data.choices?.[0]?.message?.content || "");
  } catch (error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      const timeout = new Error("AI 响应超时，请稍后重试");
      timeout.code = "AI_TIMEOUT";
      throw timeout;
    }
    if (error instanceof TypeError && /fetch failed|terminated|network/i.test(error.message)) {
      const network = new Error("连接 AI 服务失败（网络中断或连接被关闭），请检查网络后重试");
      network.code = "AI_NETWORK";
      throw network;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1].trim() : raw];
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* 继续试下一种 */
    }
  }
  return null;
}

function trimForPrompt(text, max = 6000) {
  const value = String(text || "").trim();
  if (value.length <= max) return value;
  let cut = value.slice(0, max);
  const boundary = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"), cut.lastIndexOf("\n"));
  if (boundary > max * 0.55) cut = cut.slice(0, boundary + 1);
  return cut + "\n（后文省略）";
}

function normalizeSmartCards(raw, unit) {
  if (!raw || typeof raw !== "object") return null;
  const source = Array.isArray(raw.cards)
    ? raw.cards
    : Array.isArray(raw.steps)
      ? raw.steps.map((step) => ({
          title: step.title,
          points: Array.isArray(step.cards) ? step.cards : step.points,
          quote: step.quote || "",
        }))
      : [];
  const seen = new Set();
  const cards = [];
  const sourceText = String(unit.content || "").replace(/\s+/g, " ").trim();
  for (const item of source) {
    if (!item || typeof item !== "object") continue;
    const title = String(item.title || "").replace(/\s+/g, " ").trim().slice(0, 42);
    if (!title || seen.has(title)) continue;
    const pointsRaw = Array.isArray(item.points) ? item.points : Array.isArray(item.cards) ? item.cards : [];
    const points = pointsRaw
      .map((point) => {
        if (typeof point === "string") return { key: "", text: point.trim().slice(0, 180) };
        return {
          key: String(point?.key || point?.label || "").trim().slice(0, 20),
          text: String(point?.text || point?.body || point?.value || "").trim().slice(0, 180),
        };
      })
      .filter((point) => point.text.length >= 4)
      .slice(0, 4);
    if (!points.length) continue;
    seen.add(title);
    const quote = String(item.quote || "").replace(/\s+/g, " ").trim().slice(0, 120);
    cards.push({
      title,
      points,
      quote: quote && sourceText.includes(quote) ? quote : "",
    });
    if (cards.length >= 10) break;
  }
  if (!cards.length) return null;
  return {
    summary: String(raw.summary || raw.overview || "").replace(/\s+/g, " ").trim().slice(0, 180),
    cards,
    generatedAt: new Date().toISOString(),
  };
}

async function smartEnrichBook(book, options = {}) {
  const warnings = [];
  const requested = Array.isArray(options.unitIds) ? new Set(options.unitIds.map(String)) : null;
  const allUnits = [];
  for (const group of book.groups || []) {
    for (const unit of group.units || []) allUnits.push(unit);
  }
  const units = [];
  const tooShort = [];
  for (const unit of allUnits) {
    if (requested && !requested.has(unit.id)) continue;
    const length = String(unit.content || "").trim().length;
    if (length < (requested ? 30 : 80)) {
      tooShort.push(unit);
      continue;
    }
    units.push(unit);
  }
  if (requested) {
    const known = new Set(allUnits.map((unit) => unit.id));
    const missing = Array.from(requested).filter((id) => !known.has(id));
    if (missing.length) warnings.push(`有 ${missing.length} 个章节编号不存在，已跳过。`);
    if (tooShort.length) warnings.push(`有 ${tooShort.length} 章正文太短，已跳过：${tooShort.slice(0, 3).map((unit) => unit.title).join("、")}`);
  }
  const limit = Math.max(1, Math.min(120, Number(options.limit) || 60));
  const targets = units.slice(0, limit);
  if (units.length > limit) warnings.push(`本次有 ${units.length} 节可处理，先处理前 ${limit} 节，其余保留原卡片。`);
  if (!targets.length) return { warnings: warnings.concat("没有找到可以拆卡的长正文。"), processed: 0, succeeded: 0, failed: 0 };

  let cursor = 0;
  let succeeded = 0;
  let failures = 0;
  let lastError = "";
  const systemPrompt = [
    "你是一位很会做学习卡片的教材编辑。",
    "你只输出一个 JSON 对象，不要 Markdown，不要解释。",
    "卡片必须忠实于原文，不要编造原文没有的事实。",
  ].join("\n");
  const worker = async () => {
    while (cursor < targets.length) {
      const index = cursor;
      cursor += 1;
      const unit = targets[index];
      const prompt = [
        "请把下面这一节拆成 3 到 8 张知识卡片，帮助学生复习。",
        "只输出 JSON，格式如下：",
        '{"summary":"这一节一句话概括","cards":[{"title":"卡片标题","points":[{"key":"关键词","text":"一句解释"}],"quote":"原文中能定位到的一个短句"}]}',
        "要求：",
        "1. 每张卡片只讲一个概念或一个易混点；",
        "2. 每张卡片 2 到 4 条 points，每条不超过 60 字；",
        "3. quote 必须逐字摘自原文，长度 8 到 60 字；找不到合适原句就留空字符串；",
        "4. 不要输出题目编号、页码、页眉页脚。",
        "",
        "【章节标题】" + unit.title,
        "【正文】",
        trimForPrompt(unit.content),
      ].join("\n");
      try {
        const content = await callProvider("smart", [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ], { maxTokens: 1800, temperature: 0.2 });
        const parsed = parseJsonLoose(content);
        const smart = normalizeSmartCards(parsed, unit);
        if (!smart) throw new Error("AI 返回的卡片格式不对");
        unit.smart = smart;
        succeeded += 1;
      } catch (error) {
        failures += 1;
        lastError = (error && error.message) || String(error);
        if (warnings.length < 8) warnings.push(`《${unit.title}》AI 拆卡失败：${lastError}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, targets.length) }, worker));
  if (succeeded === 0) warnings.push(`智能制作没有成功拆出卡片，已保留普通拆分。${lastError ? "原因：" + lastError : ""}`);
  return { warnings, processed: targets.length, succeeded, failed: failures };
}

async function handleAsk(request, response) {
  try {
    const body = JSON.parse(await readRequestBody(request));
    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (messages.length === 0) {
      response.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "messages cannot be empty" }));
      return;
    }
    const context = body.context || {};
    const contextParts = [];
    if (context.bookTitle) contextParts.push(`当前书籍：${context.bookTitle}`);
    if (context.unitTitle) contextParts.push(`当前章节：${context.unitTitle}`);
    if (context.content) {
      const excerpt = String(context.content).slice(0, 9000);
      contextParts.push(`章节内容摘录：\n${excerpt}`);
    }
    const task = body.task === "diagram" ? "diagram" : "main";
    const config = resolveProvider(task);
    const systemPrompt = task === "diagram"
      ? [
          "你是知识可视化编辑。你的任务不是把目录排成树，而是画一张能解释机制的教学图。",
          "只输出一个 ```mermaid 代码块，不要解释文字。",
          "图中必须体现：触发条件或输入、关键机制、中间结果、最终输出、反馈回路、失败边界或反例。",
          "至少包含 2 个条件判断和 1 条回到上游的反馈箭头；主要箭头必须写关系文字。",
          "节点要写原文中的具体概念、动作、条件或结果，不能只写“概述”“第一部分”“其他内容”。",
          "优先使用 flowchart；按输入 / 处理 / 输出 / 反馈或阶段拆 subgraph。中文节点用 A[\"文字\"]，判断用 B{\"条件\"}。",
          "如果材料不足以支持某个推断，就不要编造，保留原文的边界。",
          contextParts.length > 0 ? `\n【当前学习上下文】\n${contextParts.join("\n")}` : "",
        ].filter(Boolean).join("\n")
      : [
          "你是“逐页”的阅读学习助教，服务一位正在用分章节方式读教材、准备考试和做项目的人。",
          "回答必须使用简体中文，语气友好、直接，重点突出。",
          "如果提供了当前章节内容，请优先依据这些内容回答；材料不足时可以补充常识，但要说明。",
          "遇到考试类材料时，优先帮助学生记忆考点、辨析易错点，并给出简洁的口诀或对比表。",
          "回复使用 Markdown，但不要输出过长的废话。",
          contextParts.length > 0 ? `\n【当前学习上下文】\n${contextParts.join("\n")}` : "",
        ].filter(Boolean).join("\n");
    if (!config.key) {
      const label = PROVIDER_LABELS[task] || "AI API";
      response.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: `还没有配置${label}。请点右上角「设置」填写 API Key。` }));
      return;
    }
    const payload = {
      model: config.model,
      stream: true,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
    };
    const upstream = await fetch(chatEndpoint(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify(payload),
    });
    if (!upstream.ok) {
      if (upstream.body) await upstream.body.cancel().catch(() => {});
      const message = upstream.status === 401 || upstream.status === 403
        ? "API Key 无效或没有权限，请到设置里检查"
        : upstream.status === 404
          ? "接口地址不正确，请检查 Base URL 是否包含 /v1"
          : `AI 服务返回错误：${upstream.status}`;
      response.writeHead(upstream.status, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: message }));
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") {
          response.end();
          return;
        }
        try {
          const parsed = JSON.parse(data);
          const piece = parsed.choices?.[0]?.delta?.content || "";
          if (piece) response.write(piece);
        } catch {
          // Ignore malformed SSE fragments.
        }
      }
    }
    response.end();
  } catch (error) {
    if (!response.headersSent) {
      response.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: error.message }));
    } else {
      response.end();
    }
  }
}

async function handleSmartCards(request, response, id) {
  let body = {};
  try {
    const raw = await readRequestBody(request);
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return sendJson(response, 400, { error: "请求内容不是合法的 JSON" });
  }
  const unitIds = Array.from(new Set((Array.isArray(body.unitIds) ? body.unitIds : []).map(String).filter(Boolean))).slice(0, 120);
  if (!unitIds.length) return sendJson(response, 400, { error: "至少选择一章再重做卡片" });

  const book = readBook(id);
  if (book.kind === "quiz") return sendJson(response, 400, { error: "刷题书籍没有可拆分的知识卡片" });
  if (book.pdfMode) return sendJson(response, 400, { error: "扫描版 PDF 没有文字层，无法智能拆卡" });
  if (!resolveProvider("smart").key) {
    return sendJson(response, 503, { error: "还没有配置智能拆卡 API。请先在设置里填写主 API 或单独的拆卡 API。" });
  }

  const result = await smartEnrichBook(book, { unitIds, limit: 120 });
  if (!result.processed) {
    return sendJson(response, 400, { error: result.warnings[0] || "选中的章节没有足够正文，无法拆卡" });
  }
  if (result.succeeded > 0) {
    book.smartMode = true;
    writeJson(bookPath(id), book);
  }
  return sendJson(response, 200, {
    ok: true,
    processed: result.processed,
    succeeded: result.succeeded,
    failed: result.failed,
    warnings: result.warnings.slice(0, 8),
  });
}

/* ---------------- 书库 API ---------------- */

function nextAccent(catalog) {
  return ACCENTS[catalog.books.length % ACCENTS.length];
}

function registerBook(book, extra) {
  // 异步解析期间书架可能已变化；提交时读取最新索引，并同步完成写回。
  const catalog = readCatalog();
  const meta = metaOf(book, Object.assign({ addedAt: Date.now() }, extra || {}));
  catalog.books = catalog.books.filter((item) => item.id !== book.id);
  catalog.books.push(meta);
  writeCatalog(catalog);
  return meta;
}

/* 扫描版书籍要按页翻看，把原始文件流式回给阅读区 */
function handleSource(id, response) {
  const saved = findSavedFile(id);
  if (!saved) throw new Error("这本书没有可以翻看的原始文件");
  const filePath = path.join(FILES_DIR, saved);
  const ext = path.extname(saved).toLowerCase();
  response.writeHead(200, {
    "Content-Type": ext === ".pdf" ? "application/pdf" : (MIME_TYPES[ext] || "application/octet-stream"),
    "Content-Length": fs.statSync(filePath).size,
    "Content-Disposition": "inline",
    "Cache-Control": "no-store",
  });
  fs.createReadStream(filePath).pipe(response);
}

function handleSettingsGet(response) {
  return sendJson(response, 200, settingsSummary());
}

function mergeProviderInput(input, existing, options = {}) {
  const source = input && typeof input === "object" ? input : {};
  if (options.useMain) return cleanProvider();
  const apiKey = String(source.apiKey || "").trim() || existing.apiKey || "";
  const baseUrl = normalizeBaseUrl(source.baseUrl == null ? existing.baseUrl : source.baseUrl);
  const model = String(source.model == null ? existing.model : source.model).trim();
  if (options.main) {
    return {
      apiKey,
      baseUrl: baseUrl || DEFAULT_BASE_URL,
      model: model || DEFAULT_MODEL,
    };
  }
  return { apiKey, baseUrl, model };
}

async function handleSettingsSave(request, response) {
  const body = JSON.parse(await readRequestBody(request, 40000));
  const existing = readSettings();
  const incoming = body.apiKey && !body.main ? { apiKey: body.apiKey } : body.main;
  const main = mergeProviderInput(incoming, existing.main, { main: true });
  if (!main.apiKey && !mainKeyFromFallback().key) {
    throw new Error("请填写主 API 的 Key");
  }
  const smart = mergeProviderInput(body.smart, existing.smart, { useMain: Boolean(body.smart && body.smart.useMain) });
  const diagram = mergeProviderInput(body.diagram, existing.diagram, { useMain: Boolean(body.diagram && body.diagram.useMain) });

  const payload = {
    main,
    smart,
    diagram,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(payload, null, 2), "utf8");
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch { /* Windows 上忽略权限位 */ }
  return sendJson(response, 200, Object.assign({ ok: true }, settingsSummary()));
}

function handleSettingsClear(response) {
  try { fs.rmSync(SETTINGS_FILE, { force: true }); } catch { /* 没有文件也算清除成功 */ }
  return sendJson(response, 200, Object.assign({ ok: true }, settingsSummary()));
}

async function handleImport(request, response) {
  const kind = header(request, "x-book-mode", "learn") === "quiz" ? "quiz" : "learn";
  const smartRequested = header(request, "x-book-smart", kind === "quiz" ? "1" : "") === "1";
  const originalName = header(request, "x-file-name", "上传文件");
  const wantedTitle = header(request, "x-book-title", "");
  const buffer = await readBinaryBody(request);
  if (buffer.length === 0) throw new Error("没有收到文件内容");
  if (smartRequested && !resolveProvider("smart").key) {
    throw new Error("智能制作需要先配置主 API，或在设置里单独配置智能拆卡 API，再回来选「智能制作」。");
  }
  const catalog = readCatalog();
  const id = uniqueId("b" + randomUUID().replace(/-/g, ""));
  let extract;
  const useVision = smartRequested && sniffKind(originalName, buffer) === "pdf";
  const visionProvider = useVision ? resolveProvider("smart") : null;
  const visualOptions = useVision ? visionOptions(visionProvider) : null;
  try {
    extract = useVision
      ? await extractVisionPdf(buffer, (messages, options) => callProvider("smart", messages, { ...options, ...visualOptions, providerConfig: visionProvider }), {
        cacheDir: path.join(DATA_DIR, "vision-cache"),
        cacheIdentity: require("crypto").createHash("sha256").update(JSON.stringify([
          visionProvider.baseUrl, visualOptions.model, visionProvider.key,
        ])).digest("hex"),
      })
      : await extractDocument(buffer, originalName, { ocr: true });
  } catch (error) {
    throw new Error(`读不出这份文件的内容：${error.message}`);
  }
  const meta = {
    id,
    title: wantedTitle || extract.title || originalName.replace(/\.[^.]+$/, ""),
    accent: nextAccent(catalog),
    source: originalName,
    chunkSize: extract.stats && extract.stats.ocr ? 1800 : undefined,
  };
  const warnings = [];
  if (useVision) warnings.push(`已由视觉模型 ${visualOptions.model} 直接阅读 PDF 页面；未使用本机 OCR。识别内容仍请对照原文核查。`);
  if (extract.stats?.cacheHits) warnings.push(`已复用 ${extract.stats.cacheHits} 页已完成的视觉识别结果。`);
  if (extract.stats && extract.stats.ocr) {
    warnings.push("这是一份扫描版 PDF，已自动用本机 OCR 识别文字并重新排版。");
  }
  const smart = smartRequested;
  const book = smart
    ? await (kind === "quiz" ? buildAiQuiz : buildAiBook)(extract, meta, (messages, options) => callProvider("smart", messages, options))
    : kind === "quiz" ? buildQuizBook(extract, meta) : buildLearnBook(extract, meta);
  if (!book.groups || book.groups.length === 0) {
    throw new Error("没能从这份文件里读出章节内容。如果是扫描版，可能是图片太模糊，OCR 没有认出文字。");
  }
  book.id = id;
  book.kind = kind;
  book.builtin = false;
  if (useVision) book.recognition = { engine: "vision-model", model: visualOptions.model, pages: extract.stats.pages, reusedPages: extract.stats.cacheHits || 0 };
  const savedName = saveSourceFile(id, originalName, buffer);
  writeJson(bookPath(id), book);
  const result = registerBook(book, { builtin: false, fileName: savedName });
  return { meta: result, warnings: warnings.slice(0, 10), smart };
}

function handleExport(id, response) {
  const book = readBook(id);
  const name = (book.title || id).replace(/[\\/:*?"<>|]/g, "_");
  const entries = [
    { name: "meta.json", data: Buffer.from(JSON.stringify({
      format: "zhuye-book",
      version: 1,
      name,
      kind: book.kind === "quiz" ? "quiz" : "learn",
      title: book.title,
      subtitle: book.subtitle || "",
      accent: book.accent || ACCENTS[0],
      source: book.source || "",
      createdAt: new Date().toISOString(),
    }, null, 2), "utf8") },
    { name: "book.json", data: Buffer.from(JSON.stringify(Object.assign({}, book, { builtin: false })), "utf8") },
  ];
  const saved = findSavedFile(id);
  if (saved) {
    const original = saved.split("__").slice(1).join("__");
    entries.push({ name: "source/" + original, data: fs.readFileSync(path.join(FILES_DIR, saved)) });
  }
  const zip = writeZip(entries);
  response.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Length": zip.length,
    "Cache-Control": "no-store",
    "Content-Disposition":
      "attachment; filename=\"" + encodeURIComponent(name) + ".zhuye\"; filename*=UTF-8''" + encodeURIComponent(name + ".zhuye"),
  });
  response.end(zip);
}

function handleInstall(request, response) {
  return readBinaryBody(request).then((buffer) => {
    const files = readZip(buffer);
    const bookRaw = files.get("book.json");
    if (!bookRaw) throw new Error("这个分享包里没有 book.json，可能不是“逐页”的书籍包");
    let incoming;
    try {
      incoming = JSON.parse(bookRaw.toString("utf8"));
    } catch {
      throw new Error("分享包里的书数据损坏了");
    }
    if (!incoming.groups || !Array.isArray(incoming.groups)) throw new Error("分享包里的书结构不对");
    const catalog = readCatalog();
    const id = uniqueId(incoming.id || "book");
    const book = Object.assign({}, incoming, { id, builtin: false });
    /* 分享包不带进度；为导入书重新分配内部编号，避免副本共享题目/步骤/图解缓存。 */
    const importedToc = book.toc || {};
    const nextToc = {};
    let unitIndex = 0;
    let questionIndex = 0;
    book.groups.forEach((group, groupIndex) => {
      group.id = `${id}-group-${groupIndex + 1}`;
      for (const unit of group.units || []) {
        const previousId = unit.id;
        unit.id = `${id}-unit-${++unitIndex}`;
        if (Object.prototype.hasOwnProperty.call(importedToc, previousId)) nextToc[unit.id] = importedToc[previousId];
        for (const question of unit.questions || []) question.id = `${id}-question-${++questionIndex}`;
      }
    });
    book.toc = nextToc;
    writeJson(bookPath(id), book);
    let fileName = null;
    for (const [name, data] of files) {
      if (!name.startsWith("source/")) continue;
      fileName = saveSourceFile(id, name.slice(7), data);
      break;
    }
    return registerBook(book, { builtin: false, fileName });
  });
}

function handleDelete(id) {
  const book = readBook(id);
  if (book.builtin) throw new Error("内置书籍不能删除");
  fs.rmSync(bookPath(id), { force: true });
  const saved = findSavedFile(id);
  if (saved) fs.rmSync(path.join(FILES_DIR, saved), { force: true });
  const catalog = readCatalog();
  catalog.books = catalog.books.filter((item) => item.id !== id);
  writeCatalog(catalog);
}

/* ---------------- 路由 ---------------- */

async function route(request, response) {
  const url = new URL(request.url, "http://" + (request.headers.host || "127.0.0.1"));
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === "/api/ask" && request.method === "POST") return handleAsk(request, response);
  if (pathname === "/api/settings" && request.method === "GET") return handleSettingsGet(response);
  if (pathname === "/api/settings" && request.method === "POST") return handleSettingsSave(request, response);
  if (pathname === "/api/settings/key" && request.method === "DELETE") return handleSettingsClear(response);
  if (pathname === "/api/settings" && request.method === "DELETE") return handleSettingsClear(response);

  if (pathname === "/api/books" && request.method === "GET") {
    return sendJson(response, 200, { books: readCatalog().books });
  }
  if (pathname === "/api/import" && request.method === "POST") {
    const result = await handleImport(request, response);
    return sendJson(response, 200, { book: result.meta, warnings: result.warnings || [], smart: Boolean(result.smart) });
  }
  if (pathname === "/api/install" && request.method === "POST") {
    const meta = await handleInstall(request, response);
    return sendJson(response, 200, { book: meta });
  }
  const smartCardsMatch = pathname.match(/^\/api\/book\/([^/]+)\/smart-cards$/);
  if (smartCardsMatch && request.method === "POST") {
    return handleSmartCards(request, response, smartCardsMatch[1]);
  }
  const bookMatch = pathname.match(/^\/api\/book\/([^/]+)$/);
  if (bookMatch && request.method === "GET") {
    return sendJson(response, 200, readBook(bookMatch[1]));
  }
  if (bookMatch && request.method === "DELETE") {
    handleDelete(bookMatch[1]);
    return sendJson(response, 200, { ok: true });
  }
  const sourceMatch = pathname.match(/^\/api\/source\/([^/]+)$/);
  if (sourceMatch && request.method === "GET") return handleSource(sourceMatch[1], response);
  const exportMatch = pathname.match(/^\/api\/export\/([^/]+)$/);
  if (exportMatch && request.method === "GET") return handleExport(exportMatch[1], response);

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405);
    response.end("Method Not Allowed");
    return;
  }
  const staticPath = url.pathname === "/" ? "/index.html" : url.pathname;
  return sendFile(response, path.join(PUBLIC_DIR, staticPath));
}

const server = http.createServer((request, response) => {
  route(request, response).catch((error) => {
    if (response.headersSent) {
      response.end();
      return;
    }
    sendJson(response, 400, { error: (error && error.message) || String(error) });
  });
});

function start(port = PORT) {
  ensureDirs();
  seedBuiltins();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const actual = server.address().port;
      console.log(`逐页已启动：http://127.0.0.1:${actual}`);
      resolve(actual);
    });
  });
}

module.exports = { server, start };

if (require.main === module) {
  start().catch((error) => {
    console.error("启动失败：", error.message);
    process.exit(1);
  });
}
