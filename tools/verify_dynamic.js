#!/usr/bin/env node
/* 动态书库验收：上传（学习 / 刷题）→ 生成 → 导出 .zhuye → 导入 → 删除
   全程用临时数据目录，不碰真实的 userdata。 */
const fs = require("fs");
const os = require("os");
const { spawnSync } = require("child_process");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "zhuye-dyn-"));
process.env.ZHUYE_DATA_DIR = DATA;
process.env.PORT = "0";

const { start } = require(path.join(ROOT, "server.js"));
const { writeZip, readZip } = require(path.join(ROOT, "src", "zip.js"));

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? "" : String(detail) });
}

/* ---------------- 造样本文件 ---------------- */

const MD_SAMPLE = [
  "# 桥梁结构入门",
  "",
  "## 第一章 桥梁的基本组成",
  "",
  "桥梁由上部结构、下部结构、支座和附属设施四部分组成。上部结构又称桥跨结构，直接承受车辆与人群荷载。",
  "下部结构包括桥墩、桥台和基础，负责把上部结构的荷载传给地基。",
  "支座设置在桥跨与桥墩之间，用来传递荷载并适应温度变形。",
  "",
  "### 第一节 上部结构",
  "",
  "上部结构是跨越障碍的主要承重部分。按受力体系可以分为梁式桥、拱式桥、刚构桥、斜拉桥和悬索桥。",
  "梁式桥以受弯为主，构造简单、施工方便，是中小跨径最常用的形式。",
  "拱式桥以受压为主，跨越能力大，但对地基要求高。",
  "",
  "### 第二节 下部结构",
  "",
  "桥墩是相邻两孔之间的支承结构，桥台是桥梁两端与路堤衔接的结构。",
  "基础分为浅基础和深基础，当地基承载力不足时需要采用桩基础。",
  "",
  "## 第二章 桥梁的荷载",
  "",
  "桥梁荷载分为永久荷载、可变荷载和偶然荷载三大类。",
  "永久荷载包括结构自重、预加力、土压力等，长期作用且数值变化很小。",
  "可变荷载包括汽车荷载、人群荷载、风荷载和温度作用。",
  "偶然荷载指地震、撞击等发生概率低但后果严重的作用。",
  "",
  "### 第一节 汽车荷载",
  "",
  "汽车荷载分为车道荷载和车辆荷载。车道荷载用于整体计算，车辆荷载用于局部验算。",
  "车道荷载由均布荷载和集中荷载组成，跨径越大均布荷载占比越高。",
  "",
].join("\n");

const QUIZ_LINES = [
  "一、单项选择题",
  "1. 桥梁上部结构的主要受力形式是（ A）。",
  "A.受弯",
  "B.受压",
  "C.受扭",
  "D.受剪",
  "2. 下列属于永久荷载的是（ B）。",
  "A.汽车荷载",
  "B.结构自重",
  "C.人群荷载",
  "D.风荷载",
  "3. 桥台位于桥梁的（ C）。",
  "A.跨中",
  "B.四分之一跨",
  "C.两端",
  "D.任意位置",
  "二、判断题",
  "4. 拱式桥以受压为主。（ T）",
  "5. 支座不需要适应温度变形。（ F）",
  "三、多项选择题",
  "6. 桥梁由以下哪些部分组成（ ABCD）。",
  "A.上部结构",
  "B.下部结构",
  "C.支座",
  "D.附属设施",
];

function docxParagraphs(lines) {
  const body = lines
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${String(line).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</w:t></w:r></w:p>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

function makeDocx(lines) {
  return writeZip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    { name: "word/document.xml", data: docxParagraphs(lines) },
  ]);
}

function makeEpub(title, chapters) {
  const items = chapters
    .map((chapter, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`)
    .join("");
  const spine = chapters.map((chapter, i) => `<itemref idref="c${i}"/>`).join("");
  const html = (chapter) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${chapter.title}</title></head><body>` +
    `<h1>${chapter.title}</h1>` +
    chapter.lines.map((line) => `<p>${line}</p>`).join("") +
    `</body></html>`;
  return writeZip([
    { name: "mimetype", data: "application/epub+zip" },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: "OEBPS/content.opf",
      data: `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata><manifest>${items}</manifest><spine>${spine}</spine></package>`,
    },
  ].concat(chapters.map((chapter, i) => ({ name: `OEBPS/c${i}.xhtml`, data: html(chapter) }))));
}

async function postBinary(url, buffer, headers) {
  const response = await fetch(url, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/octet-stream" }, headers),
    body: buffer,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: response.status, json, headers: response.headers };
}

(async () => {
  const port = await start(0);
  const base = `http://127.0.0.1:${port}`;

  /* 1. 内置书应该已经播种，且 military 被识别为刷题模式 */
  const seeded = await (await fetch(`${base}/api/books`)).json();
  check("内置三本书已进入书库", seeded.books.length === 3, `实际 ${seeded.books.length}`);
  check("内置书都带 builtin 标记", seeded.books.every((book) => book.builtin));
  const mil = seeded.books.find((book) => book.id === "military");
  check("军理课被识别为刷题模式", mil && mil.kind === "quiz", mil ? mil.kind : "缺失");
  check("军理课考试日期已顺延到未来", mil && mil.examDate >= new Date().toISOString().slice(0, 10), mil && mil.examDate);

  /* 2. 上传 Markdown → 学习模式 */
  const learn = await postBinary(`${base}/api/import`, Buffer.from(MD_SAMPLE, "utf8"), {
    "x-file-name": encodeURIComponent("桥梁结构入门.md"),
    "x-book-mode": "learn",
    "x-book-title": encodeURIComponent("桥梁结构入门"),
  });
  check("Markdown 上传返回 200", learn.status === 200, learn.status + " " + JSON.stringify(learn.json).slice(0, 160));
  const learnBook = learn.json.book;
  check("学习模式 kind 正确", learnBook && learnBook.kind === "learn", learnBook && learnBook.kind);
  check("学习模式生成了章节", learnBook && learnBook.unitCount >= 2, learnBook && learnBook.unitCount);

  const learnFull = await (await fetch(`${base}/api/book/${learnBook.id}`)).json();
  const learnText = learnBodyText(learnFull);
  check("学习模式正文含原文内容", learnText.includes("桥梁由上部结构"), learnText.slice(0, 60));
  check("学习模式带了目录细目", learnFull.toc && Object.keys(learnFull.toc).length > 0, Object.keys(learnFull.toc || {}).length);

  /* 3. 上传 Word → 刷题模式 */
  const quiz = await postBinary(`${base}/api/import`, makeDocx(QUIZ_LINES), {
    "x-file-name": encodeURIComponent("桥梁题库.docx"),
    "x-book-mode": "quiz",
  });
  check("Word 上传返回 200", quiz.status === 200, quiz.status + " " + JSON.stringify(quiz.json).slice(0, 160));
  const quizBook = quiz.json.book;
  check("刷题模式 kind 正确", quizBook && quizBook.kind === "quiz", quizBook && quizBook.kind);
  check("刷题模式切出了 6 道题", quizBook && quizBook.questionCount === 6, quizBook && quizBook.questionCount);

  const quizFull = await (await fetch(`${base}/api/book/${quizBook.id}`)).json();
  const questions = quizFull.groups.flatMap((group) => group.units).flatMap((unit) => unit.questions);
  check("单选题拆出了 4 个选项", (questions[0].options || []).length === 4, JSON.stringify(questions[0].options));
  check("单选题答案识别为 A", questions[0].answer === "A", questions[0].answer);
  check("判断题补上了正确/错误选项", (questions[3].options || []).length === 2 && questions[3].section === "判断题", JSON.stringify(questions[3].options));
  check("判断题答案识别为 A", questions[3].answer === "A", questions[3].answer);
  check("判断题答案识别为 B", questions[4].answer === "B", questions[4].answer);
  check("多选题答案识别为 ABCD", questions[5].answer === "ABCD", questions[5].answer);

  /* 3.5 上传 EPUB → 学习模式（界面宣称支持 EPUB，得真的能用） */
  const epub = await postBinary(
    `${base}/api/import`,
    makeEpub("无人机飞行原理", [
      { title: "第一章 空气动力学基础", lines: ["升力来自机翼上下表面的压力差。", "迎角过大时气流分离，升力骤降，这就是失速。"] },
      { title: "第二章 飞控与导航", lines: ["飞控用惯性测量单元估计姿态，再通过 PID 输出舵面指令。", "GPS 提供绝对位置，室内则依赖视觉或激光定位。"] },
    ]),
    { "x-file-name": encodeURIComponent("无人机飞行原理.epub"), "x-book-mode": "learn", "x-book-title": encodeURIComponent("无人机飞行原理") }
  );
  check("EPUB 上传返回 200", epub.status === 200, epub.status + " " + JSON.stringify(epub.json).slice(0, 160));
  const epubBook = epub.json.book;
  check("EPUB 学习模式 kind 正确", epubBook && epubBook.kind === "learn", epubBook && epubBook.kind);
  check("EPUB 切出了章节", epubBook && epubBook.unitCount >= 2, epubBook && epubBook.unitCount);
  const epubFull = await (await fetch(`${base}/api/book/${epubBook.id}`)).json();
  check("EPUB 正文含原文内容", learnBodyText(epubFull).includes("失速"), learnBodyText(epubFull).slice(0, 40));

  /* 3.6 同一份 Word 也能做成学习模式的书（格式 × 模式都得通） */
  /* .docx 没有 Markdown 标题语法，章节靠篇幅切分，所以喂一份够长的文档 */
  const longDocxLines = [];
  for (let i = 1; i <= 16; i += 1) {
    longDocxLines.push("模块" + i + " 运行原理");
    for (let j = 1; j <= 10; j += 1) {
      longDocxLines.push("模块" + i + "的第" + j + "条说明（编号 " + i + "-" + j + "）：这一段用来说明该模块在整机系统中的位置与作用，以及它与其他模块之间的数据往来关系。");
    }
  }
  const docxLearn = await postBinary(`${base}/api/import`, makeDocx(longDocxLines), {
    "x-file-name": encodeURIComponent("桥梁结构入门.docx"),
    "x-book-mode": "learn",
  });
  check("Word 上传学习模式返回 200", docxLearn.status === 200, docxLearn.status + " " + JSON.stringify(docxLearn.json).slice(0, 160));
  check("Word 学习模式 kind 正确且有章节",
    docxLearn.json.book && docxLearn.json.book.kind === "learn" && docxLearn.json.book.unitCount >= 2,
    docxLearn.json.book && docxLearn.json.book.kind + "/" + docxLearn.json.book.unitCount + " 节");

  /* 4. 导出 .zhuye */
  const exportResponse = await fetch(`${base}/api/export/${quizBook.id}`);
  check("导出返回 200", exportResponse.status === 200, exportResponse.status);
  const zipBuffer = Buffer.from(await exportResponse.arrayBuffer());
  const entries = readZip(zipBuffer);
  check("分享包里有 meta.json 和 book.json", entries.has("meta.json") && entries.has("book.json"));
  check("分享包里带了原始文件", Array.from(entries.keys()).some((name) => name.startsWith("source/")), Array.from(entries.keys()).join(","));
  const packMeta = JSON.parse(entries.get("meta.json").toString("utf8"));
  check("分享包 meta 记录了模式", packMeta.kind === "quiz", packMeta.kind);

  /* 5. 导入 .zhuye */
  const installed = await postBinary(`${base}/api/install`, zipBuffer, { "x-file-name": encodeURIComponent("桥梁题库.zhuye") });
  check("导入分享包返回 200", installed.status === 200, installed.status + " " + JSON.stringify(installed.json).slice(0, 160));
  check("导入后是新的一本书（id 不冲突）", installed.json.book && installed.json.book.id !== quizBook.id, installed.json.book && installed.json.book.id);
  check("导入后模式保持不变", installed.json.book && installed.json.book.kind === "quiz", installed.json.book && installed.json.book.kind);
  const installedQuestions = await (await fetch(`${base}/api/book/${installed.json.book.id}`)).json();
  check("导入后的书题目完好", installedQuestions.groups.flatMap((g) => g.units).flatMap((u) => u.questions).length === 6);

  /* 6. 换一台电脑（全新书库）导入这个包 —— 模拟「分享给别人，对方导入就能用」 */
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "zhuye-fresh-"));
  const childScript = [
    'const fs = require("fs");',
    'const path = require("path");',
    'const serverPath = process.argv.slice(1).find((a) => /server\.js$/.test(a));',
    'const { start } = require(serverPath);',
    '(async () => {',
    '  const zip = fs.readFileSync(0);',
    '  const port = await start(0);',
    '  const base = "http://127.0.0.1:" + port;',
    '  const before = (await (await fetch(base + "/api/books")).json()).books;',
    '  const res = await fetch(base + "/api/install", {',
    '    method: "POST",',
    '    headers: { "content-type": "application/octet-stream", "content-length": String(zip.length), "x-file-name": "share.zhuye" },',
    '    body: zip,',
    '  });',
    '  const installed = await res.json();',
    '  const id = (installed.book && installed.book.id) || "";',
    '  const book = id ? await (await fetch(base + "/api/book/" + id)).json() : null;',
    '  const questions = book ? book.groups.flatMap((g) => g.units).flatMap((u) => u.questions || []) : [];',
    '  const files = fs.readdirSync(path.join(process.env.ZHUYE_DATA_DIR, "files"));',
    '  console.log("FRESH" + JSON.stringify({ status: res.status, seeded: before.length, id: id, kind: book && book.kind, title: book && book.title, questions: questions.length, options: questions.length ? (questions[0].options || []).length : 0, files: files.length, toc: book ? Object.keys(book.toc || {}).length : 0 }));',
    '  process.exit(0);',
    '})();',
  ].join("\n");
  const fresh = spawnSync(process.execPath, ["-e", childScript, path.join(ROOT, "server.js")], {
    env: Object.assign({}, process.env, { ZHUYE_DATA_DIR: otherDir, PORT: "0" }),
    input: zipBuffer,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const freshLine = String(fresh.stdout || "").split("\n").find((line) => line.startsWith("FRESH"));
  const freshInfo = freshLine ? JSON.parse(freshLine.slice(5)) : null;
  check("全新书库能独立启动（模拟别人的电脑）", Boolean(freshInfo), freshInfo ? freshInfo.seeded + " 本内置书" : String(fresh.stderr || "").slice(0, 200));
  check("全新书库默认只有内置 3 本", freshInfo && freshInfo.seeded === 3, freshInfo && freshInfo.seeded);
  check("别人的电脑导入分享包返回 200", freshInfo && freshInfo.status === 200, freshInfo && freshInfo.status);
  check("导入后书真的进了他的书库（能按 id 读到）", freshInfo && freshInfo.id, freshInfo && freshInfo.id);
  check("导入的书模式保持刷题", freshInfo && freshInfo.kind === "quiz", freshInfo && freshInfo.kind);
  check("导入的书标题完整", freshInfo && /桥梁题库/.test(freshInfo.title || ""), freshInfo && freshInfo.title);
  check("导入的书 6 道题一道不少", freshInfo && freshInfo.questions === 6, freshInfo && freshInfo.questions);
  check("导入的书题目选项完好", freshInfo && freshInfo.options >= 2, freshInfo && freshInfo.options);
  check("导入的书带上了原始文件（还能再分享给别人）", freshInfo && freshInfo.files >= 1, freshInfo && freshInfo.files);
  fs.rmSync(otherDir, { recursive: true, force: true });

  /* 7. 书库清点 + 删除 */
  const after = await (await fetch(`${base}/api/books`)).json();
  check("书库现在有 8 本书（3 内置 + 4 自建 + 1 导入）", after.books.length === 8, after.books.length);
  check("刷题书架上有 3 本", after.books.filter((b) => b.kind === "quiz").length === 3, after.books.filter((b) => b.kind === "quiz").length);
  check("学习书架上有 5 本", after.books.filter((b) => b.kind === "learn").length === 5, after.books.filter((b) => b.kind === "learn").length);

  const removed = await fetch(`${base}/api/book/${installed.json.book.id}`, { method: "DELETE" });
  check("删除自建书返回 200", removed.status === 200, removed.status);
  const guarded = await fetch(`${base}/api/book/agent`, { method: "DELETE" });
  check("内置书拒绝删除", guarded.status === 400, guarded.status);

  /* 删书要连它存的原始文件一起清掉，不然用户磁盘里会攒垃圾 */
  const leftFiles = fs.readdirSync(path.join(DATA, "files"));
  check("删除书籍会一并清掉它的源文件",
    !leftFiles.some((name) => name.startsWith(installed.json.book.id + "__")),
    leftFiles.length ? leftFiles.join(",") : "files 目录已清空");

  /* 8. 坏文件要有友好报错 */
  const broken = await postBinary(`${base}/api/import`, Buffer.from("this is not a pdf", "utf8"), {
    "x-file-name": encodeURIComponent("坏文件.pdf"),
    "x-book-mode": "learn",
  });
  check("坏文件返回 4xx 且有中文提示", broken.status >= 400 && /[\u4e00-\u9fff]/.test(broken.json.error || ""), broken.status + " " + (broken.json.error || ""));

  /* 输出 */
  const failed = checks.filter((item) => !item.ok);
  for (const item of checks) {
    console.log(`${item.ok ? "  ✓" : "  ✗"} ${item.name}${item.detail && !item.ok ? "  → " + item.detail : ""}`);
  }
  console.log("");
  console.log(`动态书库验收：${checks.length - failed.length}/${checks.length} 通过`);
  fs.rmSync(DATA, { recursive: true, force: true });
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error("✗ 验收脚本崩溃：", error);
  try {
    fs.rmSync(DATA, { recursive: true, force: true });
  } catch {
    // ignore
  }
  process.exit(1);
});

function learnBodyText(book) {
  return book.groups.flatMap((group) => group.units).map((unit) => unit.content || "").join("\n");
}