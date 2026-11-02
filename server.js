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

function resolveApiKey() {
  const fromEnv = String(process.env.DEEPSEEK_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  const desktop = process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "Desktop") : "";
  const candidates = [path.join(__dirname, ".env")];
  if (desktop) candidates.push(path.join(desktop, "API.txt"), path.join(desktop, "api.txt"));
  for (const file of candidates) {
    const key = readApiKeyFile(file);
    if (key) return key;
  }
  return "";
}

const API_KEY = resolveApiKey();
const PUBLIC_DIR = path.join(__dirname, "public");
const BUILTIN_DIR = path.join(PUBLIC_DIR, "data");

/* 用户数据放系统用户目录（打包后装到 Program Files 时 public 是只读的） */
const DATA_DIR = process.env.ZHUYE_DATA_DIR || path.join(__dirname, "userdata");
const BOOKS_DIR = path.join(DATA_DIR, "books");
const FILES_DIR = path.join(DATA_DIR, "files");
const TMP_DIR = path.join(DATA_DIR, "tmp");
const CATALOG_FILE = path.join(DATA_DIR, "catalog.json");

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
      response.end(JSON.stringify({ error: "未配置 DeepSeek API Key。请设置 DEEPSEEK_API_KEY 环境变量，或在项目根目录 .env、桌面 API.txt 中填写。" }));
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

/* 扫描/图片版 PDF：没有文字层，拆不出章节，改成「按页翻阅原文」 */
function buildPageBook(extract, meta) {
  const pages = Math.max(1, Number(extract.stats && extract.stats.pages) || 1);
  const groupId = `${meta.id}-group-1`;
  const units = [];
  for (let page = 1; page <= pages; page += 1) {
    units.push({ id: `${groupId}-unit-${page}`, title: `第 ${page} 页`, pageStart: page, pdfPage: page, content: "" });
  }
  return {
    id: meta.id,
    kind: "learn",
    title: meta.title,
    subtitle: `${pages} 页 · 扫描版原文（没有文字层）`,
    accent: meta.accent,
    source: meta.source,
    totalPages: pages,
    pdfMode: true,
    builtin: false,
    groups: [{ id: groupId, title: "全文", units }],
    toc: {},
  };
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

async function handleImport(request, response) {
  const kind = header(request, "x-book-mode", "learn") === "quiz" ? "quiz" : "learn";
  const originalName = header(request, "x-file-name", "上传文件");
  const wantedTitle = header(request, "x-book-title", "");
  const buffer = await readBinaryBody(request);
  if (buffer.length === 0) throw new Error("没有收到文件内容");
  const catalog = readCatalog();
  const id = uniqueId("b" + Date.now().toString(36));
  let extract;
  try {
    extract = await extractDocument(buffer, originalName);
  } catch (error) {
    throw new Error(`读不出这份文件的内容：${error.message}。如果它是扫描版 PDF、加密文档或旧版 .doc，请先转成文字版 PDF 或 .docx 再上传。`);
  }
  const meta = {
    id,
    title: wantedTitle || extract.title || originalName.replace(/\.[^.]+$/, ""),
    accent: nextAccent(catalog),
    source: originalName,
  };
  /* 扫描版 PDF 抽不出文字：学习模式改成按页翻原文，刷题模式直接讲清楚原因 */
  const textLength = (extract.blocks || []).reduce((sum, block) => sum + String(block.text || "").length, 0);
  const scannedPdf = extract.kind === "pdf" && textLength < 40;
  if (scannedPdf && kind === "quiz") {
    throw new Error("这份 PDF 是扫描/图片版，读不出题目文字，做不了题库。可以先用 OCR 转成文字版 PDF，或者切到「学习模式」按页翻看原文。")
  }
  const book = scannedPdf ? buildPageBook(extract, meta) : (kind === "quiz" ? buildQuizBook(extract, meta) : buildLearnBook(extract, meta));
  if (!book.groups || book.groups.length === 0) throw new Error("没能从这份文件里读出章节内容，换个文件再试试");
  book.id = id;
  book.kind = kind;
  book.builtin = false;
  const savedName = saveSourceFile(id, originalName, buffer);
  writeJson(bookPath(id), book);
  const result = registerBook(book, catalog, { builtin: false, fileName: savedName });
  return result;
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

  if (pathname === "/api/books" && request.method === "GET") {
    return sendJson(response, 200, { books: readCatalog().books });
  }
  if (pathname === "/api/import" && request.method === "POST") {
    const meta = await handleImport(request, response);
    return sendJson(response, 200, { book: meta });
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