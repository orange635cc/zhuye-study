// 逐页 · 本地服务：静态前端 + AI 助教代理 + 动态书库
const fs = require("fs");
const http = require("http");
const path = require("path");
const { extractDocument } = require("./src/extract.js");
const { buildLearnBook } = require("./src/build-book.js");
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

function readSettingsKey() {
  try {
    const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    const key = String(data && data.apiKey ? data.apiKey : "").trim();
    return /^sk-[A-Za-z0-9_-]{10,}$/.test(key) ? key : "";
  } catch {
    return "";
  }
}

/* V3 的读取顺序：设置页保存的 Key → 环境变量 → 项目 .env。
   不再默认读桌面 API.txt，保证发出去的是一套干净、需要用户自己配置的程序。 */
function resolveApiKey() {
  const settings = readSettingsKey();
  if (settings) return { key: settings, source: "settings" };
  const fromEnv = String(process.env.DEEPSEEK_API_KEY || "").trim();
  if (fromEnv) return { key: fromEnv, source: "env" };
  const fromFile = readApiKeyFile(path.join(__dirname, ".env"));
  if (fromFile) return { key: fromFile, source: "env-file" };
  return { key: "", source: "" };
}

let API_KEY = "";
let API_KEY_SOURCE = "";
function reloadApiKey() {
  const resolved = resolveApiKey();
  API_KEY = resolved.key;
  API_KEY_SOURCE = resolved.source;
}
reloadApiKey();

function maskApiKey(key) {
  const value = String(key || "");
  if (!value) return "";
  if (value.length <= 12) return "sk-****";
  return value.slice(0, 5) + "****" + value.slice(-4);
}

const MAX_UPLOAD = 120 * 1024 * 1024;
const ACCENTS = ["#1F5F7A", "#1B5E4A", "#B23A2F", "#7A4E8C", "#A8642A", "#2F6F6B"];
const BUILTIN_BOOKS = [
  { id: "agent", file: "agent.json", kind: "learn" },
  { id: "handbook", file: "handbook.json", kind: "learn" },
  { id: "military", file: "military.json", kind: "quiz" },
];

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

/* 内置三本书第一次启动时落到用户目录，之后用户就能像自建书一样导出它们 */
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
async function callDeepSeek(messages, options = {}) {
  if (!API_KEY) {
    const error = new Error("还没有配置 API Key。请点右上角「设置」填写 DeepSeek API Key。");
    error.status = 503;
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 90000);
  try {
    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        stream: false,
        temperature: options.temperature == null ? 0.25 : options.temperature,
        max_tokens: options.maxTokens || 1800,
        messages,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const error = new Error(response.status === 401
        ? "API Key 无效或已过期，请到设置里重新填写"
        : `AI 服务返回错误：${response.status}`);
      error.status = response.status;
      error.detail = detail.slice(0, 300);
      throw error;
    }
    const data = await response.json();
    return String(data.choices?.[0]?.message?.content || "");
  } catch (error) {
    if (error.name === "AbortError") throw new Error("AI 响应超时，请稍后重试");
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
    cards.push({
      title,
      points,
      quote: String(item.quote || "").replace(/\s+/g, " ").trim().slice(0, 120),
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

async function smartEnrichBook(book) {
  const warnings = [];
  const units = [];
  for (const group of book.groups || []) {
    for (const unit of group.units || []) {
      if (String(unit.content || "").trim().length >= 80) units.push(unit);
    }
  }
  const limit = 60;
  const targets = units.slice(0, limit);
  if (units.length > limit) warnings.push(`这本书有 ${units.length} 节，智能制作先处理了前 ${limit} 节，其余保留普通拆分。`);
  if (!targets.length) return { warnings: ["没有找到可以拆卡的长正文，已按普通方式制作"], processed: 0, succeeded: 0 };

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
        const content = await callDeepSeek([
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
  return { warnings, processed: targets.length, succeeded };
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
    const systemPrompt = [
      "你是“逐页”的学习助教，服务一位正在准备军理课考试、同时研读 AI Agent 书籍和本科生手册的大学生。",
      "回答必须使用简体中文，语气友好、直接，重点突出。",
      "如果提供了当前章节内容，请优先依据这些内容回答；材料不足时可以补充常识，但要说明。",
      "涉及军理课时，优先帮助学生记忆考点、辨析易错点，并给出简洁的口诀或对比表。",
      "回复使用 Markdown，但不要输出过长的废话。",
      contextParts.length > 0 ? `\n【当前学习上下文】\n${contextParts.join("\n")}` : "",
    ].filter(Boolean).join("\n");
    if (!API_KEY) {
      response.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "还没有配置 DeepSeek API Key。请点右上角「设置」填写，AI 助教、AI 图解和智能制作都需要它。" }));
      return;
    }
    const payload = {
      model: "deepseek-chat",
      stream: true,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
    };
    const upstream = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify(payload),
    });
    if (!upstream.ok) {
      const errorText = await upstream.text();
      response.writeHead(upstream.status, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: `AI 服务返回错误：${upstream.status}`, detail: errorText.slice(0, 500) }));
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    let buffer = "";
    for await (const chunk of upstream.body) {
      buffer += Buffer.from(chunk).toString("utf8");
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

/* ---------------- 书库 API ---------------- */

function nextAccent(catalog) {
  return ACCENTS[catalog.books.length % ACCENTS.length];
}

function registerBook(book, catalog, extra) {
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
  return sendJson(response, 200, {
    hasKey: Boolean(API_KEY),
    keyMask: maskApiKey(API_KEY),
    source: API_KEY_SOURCE,
  });
}

async function handleSettingsSave(request, response) {
  const body = JSON.parse(await readRequestBody(request, 20000));
  const key = String(body.apiKey || "").trim();
  if (!/^sk-[A-Za-z0-9_-]{16,}$/.test(key)) {
    throw new Error("API Key 格式不对，DeepSeek 的 Key 通常以 sk- 开头，长度 30 位左右");
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ apiKey: key, updatedAt: new Date().toISOString() }, null, 2), "utf8");
  try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch { /* Windows 上忽略权限位 */ }
  reloadApiKey();
  return sendJson(response, 200, { ok: true, hasKey: true, keyMask: maskApiKey(API_KEY), source: API_KEY_SOURCE });
}

function handleSettingsClear(response) {
  try { fs.rmSync(SETTINGS_FILE, { force: true }); } catch { /* 没有文件也算清除成功 */ }
  reloadApiKey();
  return sendJson(response, 200, { ok: true, hasKey: Boolean(API_KEY), keyMask: maskApiKey(API_KEY), source: API_KEY_SOURCE });
}

async function handleImport(request, response) {
  const kind = header(request, "x-book-mode", "learn") === "quiz" ? "quiz" : "learn";
  const smartRequested = header(request, "x-book-smart", "") === "1";
  const originalName = header(request, "x-file-name", "上传文件");
  const wantedTitle = header(request, "x-book-title", "");
  const buffer = await readBinaryBody(request);
  if (buffer.length === 0) throw new Error("没有收到文件内容");
  if (smartRequested && !API_KEY) {
    throw new Error("智能制作需要先配置 API Key。请点右上角「设置」填写 DeepSeek API Key，再回来选「智能制作」。");
  }
  const catalog = readCatalog();
  const id = uniqueId("b" + Date.now().toString(36));
  let extract;
  try {
    /* 扫描/图片版 PDF 会在这里自动走 Windows OCR，识别成可排版的正文 */
    extract = await extractDocument(buffer, originalName, { ocr: true });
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
  if (extract.stats && extract.stats.ocr) {
    warnings.push("这是一份扫描版 PDF，已自动用本机 OCR 识别文字并重新排版。");
  }
  const book = kind === "quiz" ? buildQuizBook(extract, meta) : buildLearnBook(extract, meta);
  if (!book.groups || book.groups.length === 0) {
    throw new Error("没能从这份文件里读出章节内容。如果是扫描版，可能是图片太模糊，OCR 没有认出文字。");
  }
  const smart = smartRequested && kind === "learn";
  if (smartRequested && kind === "quiz") {
    warnings.push("刷题模式仍按题目本身切分；智能拆卡目前用于学习模式。");
  }
  if (smart) {
    const enriched = await smartEnrichBook(book);
    if (enriched.warnings.length) warnings.push(...enriched.warnings);
    book.smartMode = true;
  }
  book.id = id;
  book.kind = kind;
  book.builtin = false;
  const savedName = saveSourceFile(id, originalName, buffer);
  writeJson(bookPath(id), book);
  const result = registerBook(book, catalog, { builtin: false, fileName: savedName });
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
    writeJson(bookPath(id), book);
    let fileName = null;
    for (const [name, data] of files) {
      if (!name.startsWith("source/")) continue;
      fileName = saveSourceFile(id, name.slice(7), data);
      break;
    }
    return registerBook(book, catalog, { builtin: false, fileName });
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