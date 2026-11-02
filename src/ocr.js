/* 扫描版 PDF：渲染成图片 → Windows 自带 OCR → 清洗成可排版的文本块
   只服务本机（Windows），不联网，也不需要额外安装 OCR 软件。 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { createCanvas } = require("@napi-rs/canvas");

const VENDOR = path.join(__dirname, "..", "vendor", "pdfjs");
const OCR_SCRIPT = path.join(__dirname, "..", "tools", "win-ocr.ps1");
const MAX_PAGES = 300;

if (typeof globalThis.DOMMatrix === "undefined") globalThis.DOMMatrix = class DOMMatrix {};
if (typeof globalThis.Path2D === "undefined") globalThis.Path2D = class Path2D {};
if (typeof globalThis.ImageData === "undefined") globalThis.ImageData = class ImageData {};

let pdfjs = null;
function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = require(path.join(VENDOR, "pdf.js"));
    pdfjs.GlobalWorkerOptions.workerSrc = path.join(VENDOR, "pdf.worker.js");
  }
  return pdfjs;
}

function makeCanvasFactory() {
  const reused = [];
  return {
    create(width, height) {
      const canvas = createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const slot = { canvas, context };
      reused.push(slot);
      return slot;
    },
    reset(slot, width, height) {
      const canvas = slot.canvas;
      canvas.width = Math.max(1, Math.ceil(width));
      canvas.height = Math.max(1, Math.ceil(height));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      slot.context = context;
    },
    destroy(slot) {
      if (!slot) return;
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    },
  };
}

/* ---------- 文本清洗 ---------- */

function cleanOcrText(input) {
  let text = String(input || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (!text) return "";

  /* OCR 经常把「2026」拆成「2 0 2 6」，数字之间的空格直接并掉 */
  text = text.replace(/(?<=\d)[ \t]+(?=\d)/g, "");
  /* 汉字之间、汉字与数字之间不需要空格 */
  text = text.replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, "");
  text = text.replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[0-9A-Za-z])/g, "");
  text = text.replace(/(?<=[0-9])[ \t]+(?=[\u4e00-\u9fff])/g, "");
  /* 中英文之间、中文标点两侧都不留 OCR 插入的空格 */
  text = text.replace(/(?<=[A-Za-z])[ \t]+(?=[\u4e00-\u9fff])/g, "");
  text = text.replace(/[ \t]+(?=[，。！？；：、）〕〉》」』”’])/g, "");
  text = text.replace(/(?<=[（〔〈《「『“‘，。！？；：、）〕〉》」』”’])[ \t]+/g, "");
  text = text.replace(/[ \t]+(?=[（〔〈《「『“‘])/g, "");
  /* 年份区间常被识成「2026一2027」 */
  text = text.replace(/(\d{4})\s*一\s*(\d{4})/g, "$1—$2");
  /* 被逐字母拆开的英文单词：A g e n t → Agent */
  text = text.replace(/\b(?:[A-Za-z][ \t]+){2,}[A-Za-z]\b/g, (value) => value.replace(/[ \t]+/g, ""));
  /* 常见 OCR 噪声：孤立的符号、竖线 */
  text = text.replace(/^[|｜¦·•\-—–_=~`^]+|[|｜¦·•\-—–_=~`^]+$/g, "").trim();
  return text;
}

function isNoiseLine(text, pageWidth, pageHeight) {
  const value = cleanOcrText(text);
  if (!value) return true;
  if (value.length < 2) return true;
  if (/^[-—–\s]*\d{1,4}[-—–\s]*$/.test(value)) return true;
  if (/^第\s*\d{1,4}\s*页\s*(\/\s*共?\s*\d+\s*页)?$/.test(value)) return true;
  if (/^共\s*\d+\s*页$/.test(value)) return true;
  if (/^[|｜¦·•\-—–_=~`^]+$/.test(value)) return true;
  /* 大面积乱码：既没有汉字也没有字母数字 */
  if (!/[\u4e00-\u9fffA-Za-z0-9]/.test(value)) return true;
  return false;
}

/* OCR 的一行通常就是一个视觉行；交给 build-book 的 mergeWrappedLines 拼回段落 */
function linesToBlocks(pages) {
  const allLines = [];
  for (const page of pages) {
    const lines = Array.isArray(page.lines) ? page.lines : [];
    for (const line of lines) {
      const text = cleanOcrText(line.text);
      if (isNoiseLine(text, page.width, page.height)) continue;
      allLines.push({
        text,
        page: Number(page.page) || 1,
        top: Number(line.top) || 0,
        left: Number(line.left) || 0,
        width: Number(line.width) || 0,
        height: Math.max(1, Number(line.height) || 10),
      });
    }
  }
  if (!allLines.length) return [];

  /* 用全书出现最多的行高当正文高度，再按相对高度判断标题层级 */
  const heightCount = new Map();
  for (const line of allLines) {
    const key = Math.round(line.height * 2) / 2;
    heightCount.set(key, (heightCount.get(key) || 0) + 1);
  }
  let bodyHeight = 10;
  let best = -1;
  for (const [height, count] of heightCount) {
    if (count > best) {
      best = count;
      bodyHeight = height;
    }
  }

  const byPage = new Map();
  for (const line of allLines) {
    if (!byPage.has(line.page)) byPage.set(line.page, []);
    byPage.get(line.page).push(line);
  }

  const blocks = [];
  for (const pageNumber of Array.from(byPage.keys()).sort((a, b) => a - b)) {
    const rows = byPage.get(pageNumber).sort((a, b) => (a.top - b.top) || (a.left - b.left));
    rows.forEach((line, index) => {
      const ratio = line.height / (bodyHeight || 10);
      let level = 0;
      const looksLikeHeading =
        line.text.length <= 42 &&
        !/[，。；：、,;:]$/.test(line.text) &&
        !/[a-z]{4,}/i.test(line.text.slice(0, 1));
      if (looksLikeHeading) {
        if (ratio >= 1.24) level = 1;
        else if (/^第\s*[一二三四五六七八九十百千零\d]+\s*[节讲]/.test(line.text)) level = 2;
        else if (/^[一二三四五六七八九十]+\s*[、．.]/.test(line.text)) level = 2;
        else if (/^[（(]\s*[一二三四五六七八九十\d]+\s*[)）]/.test(line.text)) level = 3;
      } else if (line.text.length <= 40 && !/[。！？；]$/.test(line.text)) {
        if (/^第\s*[一二三四五六七八九十百千零\d]+\s*[章篇编]/.test(line.text)) level = 1;
        else if (/^第\s*[一二三四五六七八九十百千零\d]+\s*[节讲]/.test(line.text)) level = 2;
      }
      /* 标题和短行强制断段，避免 mergeWrappedLines 把下一段并到标题后面 */
      const shortStandalone = line.text.length <= 30 && !/[。！？；：，、]$/.test(line.text) && level > 0;
      blocks.push({
        text: line.text,
        level,
        page: pageNumber,
        pageIndex: index,
        pageCount: rows.length,
        br: Boolean(shortStandalone),
      });
    });
  }
  return blocks;
}

/* ---------- 调用 Windows OCR ---------- */

function runWinOcr(dir) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", OCR_SCRIPT, "-Dir", dir],
      { windowsHide: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60 * 1000 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message || "").trim().slice(0, 300);
          reject(new Error(detail ? `Windows OCR 调用失败：${detail}` : "Windows OCR 调用失败，请确认系统已安装中文 OCR 语言包"));
          return;
        }
        const raw = String(stdout || "").replace(/^\uFEFF/, "").trim();
        if (!raw) {
          reject(new Error("Windows OCR 没有返回识别结果"));
          return;
        }
        try {
          const parsed = JSON.parse(raw);
          resolve(Array.isArray(parsed) ? parsed : [parsed]);
        } catch {
          reject(new Error("Windows OCR 返回的结果无法解析，可能是页面太多或识别超时"));
        }
      }
    );
  });
}

/* ---------- 主入口 ---------- */

async function ocrPdf(buffer, options = {}) {
  const maxPages = Number(options.maxPages) || MAX_PAGES;
  const tmpRoot = options.tmpDir || path.join(os.tmpdir());
  const workDir = fs.mkdtempSync(path.join(tmpRoot, "zhuye-ocr-"));
  let doc = null;
  try {
    doc = await loadPdfjs().getDocument({
      data: new Uint8Array(buffer),
      cMapUrl: path.join(VENDOR, "cmaps") + path.sep,
      cMapPacked: true,
      standardFontDataUrl: path.join(VENDOR, "standard_fonts") + path.sep,
      isEvalSupported: false,
      useSystemFonts: false,
      canvasFactory: makeCanvasFactory(),
    }).promise;

    const totalPages = doc.numPages;
    const pages = Math.min(totalPages, maxPages);
    if (totalPages > maxPages) {
      throw new Error(`这份 PDF 有 ${totalPages} 页，超过自动 OCR 的 ${maxPages} 页上限，请先拆分后再上传`);
    }

    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      if (typeof options.onProgress === "function") options.onProgress(pageNumber, pages);
      const page = await doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      let scale = Math.min(2.5, Math.max(1.6, 1600 / Math.max(1, base.width)));
      scale = Math.min(scale, 3200 / Math.max(1, base.width), 3200 / Math.max(1, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      const file = path.join(workDir, `page-${String(pageNumber).padStart(3, "0")}.png`);
      fs.writeFileSync(file, canvas.toBuffer("image/png"));
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
    }

    let title = "";
    try {
      const info = await doc.getMetadata();
      if (info && info.info && info.info.Title) title = String(info.info.Title).trim();
    } catch {
      /* 元数据读不到没关系 */
    }
    await doc.destroy();
    doc = null;

    const recognized = await runWinOcr(workDir);
    const blocks = linesToBlocks(recognized);
    const textLength = blocks.reduce((sum, block) => sum + block.text.length, 0);
    if (!blocks.length || textLength < 40) {
      throw new Error("OCR 没有从这份 PDF 里认出足够的文字（可能是空白页、纯图片或语言包不匹配）");
    }
    return {
      kind: "pdf",
      title,
      blocks,
      outline: [],
      stats: { pages: totalPages, ocr: true, engine: "windows-ocr", textLength },
      ocr: true,
    };
  } finally {
    if (doc) {
      try {
        await doc.destroy();
      } catch {
        /* 异常退出时销毁失败也不覆盖原始错误 */
      }
    }
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* 临时目录清不掉不影响结果 */
    }
  }
}

module.exports = { ocrPdf, cleanOcrText, linesToBlocks };
