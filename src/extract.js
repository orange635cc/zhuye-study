/* 文档抽取：PDF / DOCX / EPUB / TXT / MD  →  统一的 blocks 结构
   blocks: [{ text, level }]   level 0 = 正文，1..3 = 由粗到细的标题
   只依赖 Node 内置模块 + 内置的 vendor/pdfjs（打包后离线可用）。 */
const path = require("path");
const { readZip } = require("./zip");
const { ocrPdf } = require("./ocr");

/* pdf.js 在 Node 下会尝试 polyfill 画布 API，这里用不到，先占位避免刷警告 */
if (typeof globalThis.DOMMatrix === "undefined") globalThis.DOMMatrix = class DOMMatrix {};
if (typeof globalThis.Path2D === "undefined") globalThis.Path2D = class Path2D {};
if (typeof globalThis.ImageData === "undefined") globalThis.ImageData = class ImageData {};

const VENDOR = path.join(__dirname, "..", "vendor", "pdfjs");
let pdfjs = null;
function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = require(path.join(VENDOR, "pdf.js"));
    pdfjs.GlobalWorkerOptions.workerSrc = path.join(VENDOR, "pdf.worker.js");
  }
  return pdfjs;
}

const CJK = "\u3000-\u303f\u4e00-\u9fff\uff00-\uffef";
const LATIN_WORD = /[A-Za-z0-9)\]]$/;
const LATIN_START = /^[A-Za-z0-9(\[]/;

/* ---------------- 通用文本清理 ---------------- */

function normalizeSpacing(text) {
  let out = String(text || "");
  out = out.replace(/[ \t]{2,}/g, " ");
  out = out.replace(new RegExp("(?<=[" + CJK + "])[ \\t]+(?=[" + CJK + "])", "g"), "");
  out = out.replace(new RegExp("(?<=[" + CJK + "])[ \\t]*(?=[A-Za-z0-9])", "g"), " ");
  out = out.replace(/(?<=[A-Za-z0-9])[ \t]*(?=[\u4e00-\u9fff])/g, " ");
  return out.trim();
}

function decodeText(buffer) {
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  const bad = (utf8.match(/\ufffd/g) || []).length;
  if (bad > utf8.length * 0.002) {
    let best = { text: utf8, encoding: "utf-8" };
    let bestErrors = bad;
    for (const encoding of ["gb18030", "big5", "shift_jis", "euc-kr"]) {
      try {
        const decoded = new TextDecoder(encoding).decode(buffer);
        const errors = (decoded.match(/\ufffd/g) || []).length;
        if (errors < bestErrors) {
          best = { text: decoded, encoding };
          bestErrors = errors;
        }
      } catch {
        /* Node 不支持这个编码，跳过 */
      }
    }
    return best;
  }
  return { text: utf8, encoding: "utf-8" };
}

/* ---------------- PDF ---------------- */

function collectItems(pageContent) {
  const items = [];
  for (const raw of pageContent.items || []) {
    if (!raw.str || !raw.str.trim()) continue;
    const height = Math.abs(raw.height) || Math.abs(raw.transform[3]) || 10;
    items.push({
      x: raw.transform[4],
      y: raw.transform[5],
      width: raw.width || 0,
      height,
      text: raw.str,
    });
  }
  return items;
}

/** 找出分栏中缝：中缝上不能有文字横跨，两侧都要有足够多的内容 */
function detectColumnSplit(items) {
  if (items.length < 24) return null;
  /* 标题 / 表单行常常横贯整页，会掩盖真正的中缝：只用页面下半部分判断分栏 */
  const ys = items.map((item) => item.y);
  const top = Math.max(...ys);
  const bottom = Math.min(...ys);
  const body = items.filter((item) => item.y <= top - (top - bottom) * 0.25);
  const source = body.length >= 24 ? body : items;

  const starts = Array.from(new Set(source.map((item) => Math.round(item.x)))).sort((a, b) => a - b);
  if (starts.length < 4) return null;
  const minX = Math.min(...items.map((item) => item.x));
  const maxX = Math.max(...items.map((item) => item.x + item.width));
  const lo = minX + (maxX - minX) * 0.22;
  const hi = minX + (maxX - minX) * 0.78;
  const wideLimit = (maxX - minX) * 0.55;
  let best = null;
  for (let i = 0; i < starts.length - 1; i += 1) {
    const gap = starts[i + 1] - starts[i];
    if (gap < 14) continue;
    const split = (starts[i] + starts[i + 1]) / 2;
    if (split < lo || split > hi) continue;
    let cross = 0;
    let left = 0;
    let right = 0;
    for (const item of source) {
      const end = item.x + item.width;
      if (item.x < split && end > split) {
        if (item.width <= wideLimit) cross += 1;
      } else if (end <= split) left += 1;
      else right += 1;
    }
    if (left < source.length * 0.12 || right < source.length * 0.12) continue;
    if (cross > Math.max(2, source.length * 0.05)) continue;
    const score = gap - cross * 60;
    if (!best || score > best.score) best = { split, score };
  }
  return best ? best.split : null;
}

/** 同一栏内按 y 聚成行，行内按 x 拼接 */
function groupRows(items) {
  const rows = [];
  for (const item of items) {
    const tolerance = Math.max(2, item.height * 0.45);
    let row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= Math.max(tolerance, candidate.height * 0.45));
    if (!row) {
      row = { y: item.y, height: item.height, cells: [] };
      rows.push(row);
    }
    row.height = Math.max(row.height, item.height);
    row.cells.push(item);
  }
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => {
      row.cells.sort((a, b) => a.x - b.x);
      let text = "";
      let previousEnd = null;
      for (const cell of row.cells) {
        const gap = previousEnd === null ? 0 : cell.x - previousEnd;
        if (previousEnd !== null && gap > row.height * 0.35 && LATIN_WORD.test(text) && LATIN_START.test(cell.text)) {
          text += " ";
        }
        text += cell.text;
        previousEnd = cell.x + cell.width;
      }
      return { text: normalizeSpacing(text), height: row.height, x: Math.min(...row.cells.map((cell) => cell.x)) };
    })
    .filter((line) => line.text);
}

function pageToLines(pageContent) {
  const items = collectItems(pageContent);
  if (items.length === 0) return [];
  const split = detectColumnSplit(items);
  if (split === null) return groupRows(items);
  const left = [];
  const right = [];
  for (const item of items) {
    if (item.x + item.width <= split) left.push(item);
    else if (item.x >= split) right.push(item);
    else if (item.x + item.width / 2 < split) left.push(item);
    else right.push(item);
  }
  return [...groupRows(left), ...groupRows(right)];
}

function modalHeight(lines) {
  const counter = new Map();
  for (const line of lines) {
    const key = Math.round(line.height * 2) / 2;
    counter.set(key, (counter.get(key) || 0) + 1);
  }
  let best = 10;
  let bestCount = -1;
  for (const [height, count] of counter) {
    if (count > bestCount) {
      best = height;
      bestCount = count;
    }
  }
  return best;
}

async function extractPdf(buffer) {
  const doc = await loadPdfjs().getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: path.join(VENDOR, "cmaps") + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(VENDOR, "standard_fonts") + path.sep,
    isEvalSupported: false,
    useSystemFonts: false,
  }).promise;

  const blocks = [];
  const pageStartBlock = {};
  const perPageBody = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    pageStartBlock[pageNumber] = blocks.length;
    const page = await doc.getPage(pageNumber);
    let content;
    try {
      content = await page.getTextContent();
    } finally {
      page.cleanup();
    }
    const lines = pageToLines(content);
    if (lines.length === 0) continue;
    const body = modalHeight(lines);
    perPageBody.push(body);
    lines.forEach((line, index) => {
      const ratio = line.height / (body || 10);
      let level = 0;
      if (line.text.length <= 60) {
        if (ratio >= 1.5) level = 1;
        else if (ratio >= 1.26) level = 2;
        else if (ratio >= 1.12) level = 3;
      }
      blocks.push({ text: line.text, level, page: pageNumber, pageIndex: index, pageCount: lines.length });
    });
  }

  /* 全书正文行高（取众数）——用来识别跨页重复的页眉 */
  const bodyHeight = perPageBody.length
    ? perPageBody.sort((a, b) => perPageBody.filter((x) => x === a).length - perPageBody.filter((x) => x === b).length).pop()
    : 10;

  const outline = [];
  try {
    const raw = await doc.getOutline();
    if (raw && raw.length) {
      const walk = async (items, depth) => {
        for (const item of items) {
          let pageNumber = 0;
          try {
            const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
            if (Array.isArray(dest) && dest[0]) pageNumber = (await doc.getPageIndex(dest[0])) + 1;
          } catch {
            /* 定位失败就只保留标题 */
          }
          const title = String(item.title || "").trim();
          if (title) outline.push({ title, level: depth, page: pageNumber });
          if (item.items && item.items.length) await walk(item.items, depth + 1);
        }
      };
      await walk(raw, 1);
    }
  } catch {
    /* 没有书签不算错误 */
  }

  let title = "";
  try {
    const info = await doc.getMetadata();
    if (info && info.info && info.info.Title) title = String(info.info.Title).trim();
  } catch {
    /* 元数据读不到就算了 */
  }
  const pages = doc.numPages;
  await doc.destroy();
  return { kind: "pdf", title, blocks, outline, pageStartBlock, stats: { pages, bodyHeight } };
}

/* ---------------- DOCX ---------------- */

function decodeXmlEntities(text) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

function docxParagraphText(paragraph) {
  return decodeXmlEntities(
    (paragraph.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g) || [])
      .map((node) => node.replace(/<[^>]+>/g, ""))
      .join("")
  )
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim();
}

function extractDocx(buffer) {
  const files = readZip(buffer);
  const documentXml = files.get("word/document.xml");
  if (!documentXml) throw new Error("这个 .docx 里找不到 word/document.xml，文件可能已损坏");
  const xml = documentXml.toString("utf8");
  const blocks = [];

  /* 按文档顺序扫段落与表格 */
  const chunks = xml.match(/<w:tbl[\s>][\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g) || [];
  for (const chunk of chunks) {
    if (chunk.startsWith("<w:tbl")) {
      for (const row of chunk.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) || []) {
        const cells = (row.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) || [])
          .map((cell) => (cell.match(/<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g) || []).map(docxParagraphText).filter(Boolean).join(" "))
          .filter(Boolean);
        const text = cells.join(" · ").trim();
        if (text) blocks.push({ text: normalizeSpacing(text), level: 0 });
      }
      continue;
    }
    const text = docxParagraphText(chunk);
    if (!text) continue;
    const style = (chunk.match(/<w:pStyle[^>]*w:val="([^"]+)"/) || [])[1] || "";
    const outlineLevel = (chunk.match(/<w:outlineLvl[^>]*w:val="(\d+)"/) || [])[1];
    let level = 0;
    const numbered = style.match(/^Heading\s*([1-6])$|^([1-6])$/i);
    if (numbered) level = Math.min(3, Number(numbered[1] || numbered[2]));
    else if (outlineLevel !== undefined) level = Math.min(3, Number(outlineLevel) + 1);
    else if (/^Title$/i.test(style)) level = 1;
    else if (/^Subtitle$/i.test(style)) level = 2;
    blocks.push({ text: normalizeSpacing(text), level: Number.isFinite(level) ? level : 0 });
  }

  let title = "";
  const core = files.get("docProps/core.xml");
  if (core) {
    const match = core.toString("utf8").match(/<dc:title>([\s\S]*?)<\/dc:title>/);
    if (match) title = decodeXmlEntities(match[1]).trim();
  }
  return { kind: "docx", title, blocks, outline: [], stats: { paragraphs: blocks.length } };
}

/* ---------------- EPUB ---------------- */

function htmlToBlocks(html, blocks) {
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
  const tokens = body.match(/<(h[1-6]|p|li|div|br|td)[^>]*>|<\/(p|li|div|h[1-6]|td)>|[^<]+/gi) || [];
  let level = 0;
  let current = "";
  const flush = () => {
    const text = normalizeSpacing(decodeXmlEntities(current).replace(/\s+/g, " "));
    if (text) blocks.push({ text, level });
    current = "";
    level = 0;
  };
  for (const token of tokens) {
    const heading = token.match(/^<h([1-6])\b/i);
    if (heading) {
      flush();
      level = Math.min(3, Number(heading[1]));
      continue;
    }
    if (/^<(p|li|div|br|td)\b/i.test(token) || /^<\/(p|li|div|h[1-6]|td)/i.test(token)) {
      flush();
      continue;
    }
    if (token.startsWith("<")) continue;
    current += token;
  }
  flush();
}

function extractEpub(buffer) {
  const files = readZip(buffer);
  const container = files.get("META-INF/container.xml");
  if (!container) throw new Error("这个 .epub 缺少 META-INF/container.xml");
  const rootMatch = container.toString("utf8").match(/full-path="([^"]+)"/);
  if (!rootMatch) throw new Error("这个 .epub 的 container.xml 里没有 rootfile");
  const opfPath = rootMatch[1];
  const opf = files.get(opfPath);
  if (!opf) throw new Error("这个 .epub 里找不到 " + opfPath);
  const opfText = opf.toString("utf8");
  const baseDir = path.posix.dirname(opfPath);

  const manifest = new Map();
  for (const item of opfText.match(/<item\b[^>]*>/g) || []) {
    const id = (item.match(/id="([^"]+)"/) || [])[1];
    const href = (item.match(/href="([^"]+)"/) || [])[1];
    if (id && href) manifest.set(id, href);
  }
  const order = [];
  for (const ref of opfText.match(/<itemref\b[^>]*>/g) || []) {
    const idref = (ref.match(/idref="([^"]+)"/) || [])[1];
    if (idref && manifest.has(idref)) order.push(manifest.get(idref));
  }

  const blocks = [];
  for (const href of order) {
    const full = baseDir === "." ? href : path.posix.join(baseDir, href);
    const file = files.get(full) || files.get(decodeURIComponent(full));
    if (!file) continue;
    htmlToBlocks(file.toString("utf8"), blocks);
  }

  let title = "";
  const titleMatch = opfText.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/);
  if (titleMatch) title = decodeXmlEntities(titleMatch[1]).trim();
  return { kind: "epub", title, blocks, outline: [], stats: { chapters: order.length } };
}

/* ---------------- 纯文本 / Markdown ---------------- */

function extractPlain(buffer, filename) {
  const { text, encoding } = decodeText(buffer);
  const isMarkdown = /\.(md|markdown)$/i.test(filename || "");
  const blocks = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) continue;
    if (isMarkdown) {
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        blocks.push({ text: normalizeSpacing(heading[2]), level: Math.min(3, heading[1].length) });
        continue;
      }
    }
    blocks.push({ text: normalizeSpacing(line), level: 0 });
  }
  return { kind: "text", title: "", blocks, outline: [], stats: { encoding } };
}

/* ---------------- 统一入口 ---------------- */

function sniffKind(filename, buffer) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".epub") return "epub";
  if (ext === ".txt" || ext === ".md" || ext === ".markdown" || ext === ".text") return "text";
  if (ext === ".doc") return "doc-legacy";
  if (buffer && buffer.length > 4) {
    if (buffer.subarray(0, 4).toString("latin1") === "%PDF") return "pdf";
    if (buffer.subarray(0, 2).toString("latin1") === "PK") {
      try {
        const files = readZip(buffer);
        if (files.has("word/document.xml")) return "docx";
        if (files.has("META-INF/container.xml")) return "epub";
      } catch {
        /* 继续往下判断 */
      }
    }
  }
  if (ext) return "unknown";
  return "text";
}

async function extractDocument(buffer, filename, options = {}) {
  const kind = sniffKind(filename, buffer);
  if (kind === "pdf") {
    const extracted = await extractPdf(buffer);
    const textLength = (extracted.blocks || []).reduce((sum, block) => sum + String(block.text || "").length, 0);
    /* 没有文字层的扫描件：自动走 Windows OCR，把图片转成可排版的正文 */
    if (textLength < 40 && options.ocr !== false) {
      if (process.platform !== "win32") {
        throw new Error("这份 PDF 没有文字层，当前系统不支持自动 OCR；请上传文字版 PDF 或 .docx");
      }
      const recognized = await ocrPdf(buffer, options);
      recognized.title = recognized.title || extracted.title || "";
      recognized.stats = { ...recognized.stats, pages: (extracted.stats && extracted.stats.pages) || recognized.stats.pages };
      return recognized;
    }
    return extracted;
  }
  if (kind === "docx") return extractDocx(buffer);
  if (kind === "epub") return extractEpub(buffer);
  if (kind === "text") return extractPlain(buffer, filename);
  if (kind === "doc-legacy") {
    throw new Error("旧版 .doc 格式（97-2003）不支持，请在 Word 里另存为 .docx 或导出 PDF 后再上传");
  }
  throw new Error("认不出这个文件格式，目前支持 PDF / DOCX / EPUB / TXT / MD");
}

module.exports = { extractDocument, sniffKind, normalizeSpacing, decodeText };