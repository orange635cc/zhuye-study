// 逐页 v1 · 本地服务：静态页面 + 固定三本书 + AI 助教流式代理
const fs = require("fs");
const http = require("http");
const path = require("path");

const DEFAULT_PORT = Number(process.env.PORT || 5301);
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(PUBLIC_DIR, "data");
const BOOK_IDS = ["agent", "handbook", "military"];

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

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const books = new Map();
for (const id of BOOK_IDS) {
  books.set(id, JSON.parse(fs.readFileSync(path.join(DATA_DIR, id + ".json"), "utf8")));
}

function dateString(offsetDays = 0) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function liveExamDate(value) {
  const exam = new Date(String(value || "") + "T00:00:00");
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (Number.isNaN(exam.getTime()) || exam < start) return dateString(7);
  return value;
}

function unitsOf(book) {
  return (book.groups || []).flatMap((group) => group.units || []);
}

function summaryOf(book) {
  const units = unitsOf(book);
  return {
    id: book.id,
    title: book.title,
    subtitle: book.subtitle || "",
    accent: book.accent || "#1f5f7a",
    source: book.source || "",
    totalPages: book.totalPages || 0,
    groupCount: (book.groups || []).length,
    unitCount: units.length,
    questionCount: units.reduce((total, unit) => total + ((unit.questions || []).length), 0),
    examDate: book.examDate ? liveExamDate(book.examDate) : null,
  };
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(data));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("请求内容过大"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("请求内容不是有效的 JSON"));
      }
    });
    request.on("error", reject);
  });
}

function serveStatic(request, response, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = path.resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(PUBLIC_DIR + path.sep)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.stat(target, (error, stat) => {
    if (error || !stat.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("页面不存在");
      return;
    }
    response.writeHead(200, {
      "Content-Type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream",
      "Cache-Control": target.endsWith(".html") ? "no-store" : "public, max-age=300",
    });
    fs.createReadStream(target).pipe(response);
  });
}

function buildSystemPrompt(book, unit) {
  const parts = [
    "你是“逐页”的 AI 学习助教。用户正在一台本地电脑上阅读三本书：Agent、军理课、本科生手册。",
    "始终使用简体中文，先给结论，再解释。语气清楚、克制，不说空话。",
    "优先依据提供的当前章节内容回答；材料不足时可以补充常识，但要明确说明。",
    "军理课内容要帮助用户抓考点、辨易错项、记口诀；其他书要帮助用户理解概念之间的关系。",
    "回答使用简洁的 Markdown，适合在窄侧栏里阅读，不要写成长篇报告。",
  ];
  if (book) parts.push(`当前书籍：${book.title}${book.subtitle ? "（" + book.subtitle + "）" : ""}`);
  if (unit) {
    parts.push(`当前章节：${unit.title}`);
    if (unit.content) parts.push(`章节内容摘录：\n${String(unit.content).slice(0, 9000)}`);
  }
  return parts.join("\n");
}

async function handleAsk(request, response) {
  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  const incoming = Array.isArray(body.messages) ? body.messages : [];
  const messages = incoming
    .filter((item) => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
    .slice(-24)
    .map((item) => ({ role: item.role, content: item.content.slice(0, 12000) }));
  if (!messages.length) {
    sendJson(response, 400, { error: "请先输入问题" });
    return;
  }
  if (!API_KEY) {
    sendJson(response, 503, { error: "未配置 DeepSeek API Key。请设置 DEEPSEEK_API_KEY，或在桌面 API.txt 中填写。" });
    return;
  }

  const book = books.get(String(body.bookId || ""));
  const unit = book ? unitsOf(book).find((item) => item.id === body.unitId) : null;
  const systemPrompt = buildSystemPrompt(book, unit);
  const controller = new AbortController();
  response.on("close", () => controller.abort());

  let upstream;
  try {
    upstream = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        stream: true,
        messages: [{ role: "system", content: systemPrompt }, ...messages],
      }),
    });
  } catch (error) {
    if (!response.headersSent) sendJson(response, 502, { error: "AI 服务连接失败，请检查网络后重试" });
    return;
  }

  if (!upstream.ok) {
    const detail = await upstream.text();
    sendJson(response, upstream.status, { error: "AI 服务返回错误", detail: detail.slice(0, 400) });
    return;
  }

  response.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });

  let buffer = "";
  try {
    for await (const chunk of upstream.body) {
      buffer += Buffer.from(chunk).toString("utf8");
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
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
          // SSE 片段可能被拆开，等下一轮再解析。
        }
      }
    }
    response.end();
  } catch (error) {
    if (!response.headersSent) sendJson(response, 500, { error: "AI 回复中断" });
    else response.end();
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const pathname = decodeURIComponent(url.pathname);

  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, { ok: true, books: BOOK_IDS.length });
    return;
  }
  if (request.method === "GET" && pathname === "/api/books") {
    sendJson(response, 200, { books: BOOK_IDS.map((id) => summaryOf(books.get(id))) });
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/book/")) {
    const id = pathname.slice("/api/book/".length);
    const book = books.get(id);
    if (!book) {
      sendJson(response, 404, { error: "没有这本书" });
      return;
    }
    sendJson(response, 200, { ...book, examDate: book.examDate ? liveExamDate(book.examDate) : null });
    return;
  }
  if (request.method === "POST" && pathname === "/api/ask") {
    await handleAsk(request, response);
    return;
  }
  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "接口不存在" });
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405);
    response.end("Method Not Allowed");
    return;
  }
  serveStatic(request, response, pathname);
});

function start(port = DEFAULT_PORT) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server.address().port);
    });
  });
}

if (require.main === module) {
  start().then((port) => console.log(`逐页 v1 已启动：http://127.0.0.1:${port}`)).catch((error) => {
    console.error("启动失败：", error.message);
    process.exit(1);
  });
}

module.exports = { start };