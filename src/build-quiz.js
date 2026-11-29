/* 刷题模式：抽取出的 blocks  →  和「军理题库」同构的书籍 JSON
   { id, kind:"quiz", title, subtitle, accent, source, totalPages, groups:[{ id, title, units:[{ id, title, pageStart, questions:[{id,number,section,options,stem,answer,raw,warning}] }] }] }
   只依赖 Node 内置模块，打包后离线可用。 */

function squeeze(text) {
  return String(text == null ? "" : text).replace(/[ \t\u3000]+/g, " ").trim();
}

const QUESTION_START = /^(\d{1,3})\s*[.、．)）]\s*/;
const OPTION_START = /(^|\s)([A-H])\s*[.、．)）]\s*/g;
const SECTION_LINE = /^[（(]?\s*[一二三四五六七八九十]+\s*[）)、．.]?\s*(单项选择|多项选择|单选|多选|判断|填空|简答|问答|选择题)/;
const SECTION_LINE2 = /^[（(]?\s*(单项选择题|多项选择题|单选题|多选题|判断题|填空题|简答题)\s*[）)）]?\s*$/;
const ANSWER_PATTERNS = [
  /[（(]\s*([A-Ha-h]{1,6})\s*[）)]/,
  /【\s*([A-Ha-h]{1,6})\s*】/,
  /答案\s*[:：]?\s*([A-Ha-h]{1,6})/,
  /正确答案\s*[:：]?\s*([A-Ha-h]{1,6})/,
];
const BOOL_ANSWER = /[（(]\s*(√|×|✓|✗|对|错|正确|错误|是|否|T|F)\s*[）)]/;
const JUDGMENT_OPTIONS = ["A. 正确", "B. 错误"];

function findOptionMarks(text) {
  const collect = (regex) => {
    const list = [];
    let match;
    while ((match = regex.exec(text)) !== null) {
      list.push({ index: match.index + match[1].length, letter: match[2].toUpperCase() });
    }
    return list;
  };
  /* 同一个字母只认第一次出现，并且字母必须严格递增（A、B、C…）。
     否则题干里散落的字母会被当成选项——判断题区常见的游离答案标记
     「F) T) T) F) T) T)」就会切出一堆假选项，把该补的「正确 / 错误」顶掉。 */
  const pick = (list) => {
    const first = new Map();
    for (const item of list) {
      if (!first.has(item.letter)) first.set(item.letter, item);
    }
    const marks = Array.from(first.values()).sort((a, b) => a.index - b.index);
    for (let i = 1; i < marks.length; i++) {
      if (marks[i].letter <= marks[i - 1].letter) return null;
    }
    return marks.length >= 2 ? marks : null;
  };
  const strict = /(^|[\s\u3000])([A-Ha-h])\s*[.、．)）]\s*/g;
  const relaxed = /(^|[\s\u3000])([A-Ha-h])\s+(?=\S)/g;
  /* 有些题库选项不带标点，只用「A 空格」，还常和「B.」「C、」混排 */
  return pick(collect(strict)) || pick(collect(relaxed)) || [];
}

function splitOptions(text) {
  const marks = findOptionMarks(text);
  if (marks.length < 2) return null;
  const stem = text.slice(0, marks[0].index).trim();
  const options = marks.map((mark, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
    return squeeze(text.slice(mark.index, end));
  });
  return { stem, options };
}

function detectSection(options, answer) {
  const joined = options.join(" ");
  if (/A\s*[.、．)）]\s*(正确|对|是)/.test(joined) && /B\s*[.、．)）]\s*(错误|错|否)/.test(joined)) return "判断题";
  if (answer && answer.length > 1) return "多选题";
  return "单选题";
}

function parseQuestion(lines, number, sectionHint) {
  const raw = lines.join(" ").replace(/\s+/g, " ").trim();
  let answer = "";
  let stem = raw;

  const boolMatch = raw.match(BOOL_ANSWER);
  if (boolMatch) {
    answer = /^(√|✓|对|正确|是|T)$/i.test(boolMatch[1]) ? "A" : "B";
    stem = squeeze(stem.replace(BOOL_ANSWER, " "));
  } else {
    for (const pattern of ANSWER_PATTERNS) {
      const match = stem.match(pattern);
      if (match) {
        answer = match[1].toUpperCase();
        stem = squeeze(stem.replace(match[0], " "));
        break;
      }
    }
  }

  const split = splitOptions(stem);
  let options = [];
  let stemText = stem;
  if (split) {
    options = split.options;
    stemText = split.stem;
  }
  stemText = squeeze(stemText).replace(/^\d{1,3}\s*[.、．)）]\s*/, "").replace(/[（(]\s*[）)]/g, "（　）");
  const guessed = detectSection(options, answer);
  /* 判断 / 多选以题目自身的证据为准：双栏 PDF 的题型小标题常错位好几题，
     答案写着 ABCD 的题不可能真是判断题 */
  const section =
    boolMatch || guessed === "判断题"
      ? "判断题"
      : guessed === "多选题"
        ? "多选题"
        : (sectionHint || guessed);
  /* 判断题在 PDF 里常写成「题干（T）」，答案被排到别处；补上标准对错选项，前端才好做按钮 */
  if (section === "判断题" && options.length < 2) options = JUDGMENT_OPTIONS.slice();
  const warning = [];
  if (!answer) warning.push("原文件里没有找到答案");
  if (options.length < 2) warning.push("选项识别不全");
  return {
    number,
    section,
    options,
    stem: stemText,
    answer,
    raw,
    warning: warning.length ? warning.join("；") : null,
  };
}

function normalizeMark(value) {
  const text = String(value).trim();
  if (/^(√|✓|对|正确|T|t)$/.test(text)) return "A";
  if (/^(×|✗|错|错误|F|f)$/.test(text)) return "B";
  return text.toUpperCase();
}

/* 判断题的答案常被 PDF 排到页面底部（一行一个「T)」「F)」），和题目本身脱节。
   做法：按页收集这些游离标记，只有当「缺答案的题数」正好等于「游离标记数」时，
   才按阅读顺序一一配对；数量对不上就整体放弃，宁缺毋滥，避免答案错位。 */
const BARE_MARK = /^[（(]?\s*([TFtf]|[√×✓✗]|对|错|正确|错误)\s*[）)]\.?$/;
const TAIL_MARK = /[（(]\s*([TFtf]|[√×✓✗]|对|错|正确|错误)\s*[）)]\.?$/;

function attachOrphanAnswers(questions, blocks) {
  if (!questions.length) return;
  const marks = [];
  blocks.forEach((block, index) => {
    const text = squeeze(block.text);
    if (!text || text.length > 40) return;
    const match = BARE_MARK.exec(text) || TAIL_MARK.exec(text);
    if (!match) return;
    marks.push({ index, page: block.page, answer: normalizeMark(match[1]) });
  });
  /* 一道题只会吃掉自己区间里的第一个答案标记（题干内联写法），其余才算游离标记 */
  const at = new Map(marks.map((mark) => [mark.index, mark]));
  const consumed = new Set();
  for (const question of questions) {
    if (!question.answer) continue;
    for (let i = question._start; i <= question._end; i += 1) {
      if (!at.has(i)) continue;
      consumed.add(i);
      break;
    }
  }
  const freeByPage = new Map();
  for (const mark of marks) {
    if (consumed.has(mark.index)) continue;
    if (!freeByPage.has(mark.page)) freeByPage.set(mark.page, []);
    freeByPage.get(mark.page).push(mark.answer);
  }
  const openByPage = new Map();
  for (const question of questions) {
    if (question.answer) continue;
    if (question.section !== "判断题" && question.options.length >= 2) continue;
    if (!openByPage.has(question._page)) openByPage.set(question._page, []);
    openByPage.get(question._page).push(question);
  }
  const leftover = new Map();
  const spent = new Set();
  const assign = (open, marks) => open.forEach((question, i) => {
    question.answer = marks[i];
    question.warning = null;
  });
  for (const [page, open] of openByPage) {
    const marks = freeByPage.get(page) || [];
    if (open.length > 0 && marks.length === open.length) {
      assign(open, marks);
      spent.add(page);
      continue;
    }
    leftover.set(page, open);
  }
  /* 有些页的答案整批排到了下一页底部，再按「本页缺答案数 == 下页游离标记数」补一次 */
  for (const [page, open] of leftover) {
    if (spent.has(page + 1)) continue;
    const marks = freeByPage.get(page + 1);
    if (!marks || marks.length !== open.length) continue;
    assign(open, marks);
    spent.add(page + 1);
  }
}

function parseQuestions(blocks) {
  const questions = [];
  let current = null;
  let sectionHint = "";
  let lastNumber = 0;
  let numberingGroup = 0;
  const flush = () => {
    if (!current) return;
    const parsed = parseQuestion(current.lines, current.number, current.sectionHint);
    parsed._start = current.start;
    parsed._end = current.end;
    parsed._page = current.page;
    parsed._numberingGroup = numberingGroup;
    questions.push(parsed);
    current = null;
    current = null;
  };
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const text = squeeze(block.text);
    if (!text) continue;
    const sectionMatch = text.match(SECTION_LINE) || text.match(SECTION_LINE2);
    if (sectionMatch && text.length <= 30) {
      flush();
      numberingGroup += 1;
      lastNumber = 0;
      sectionHint = /多项|多选/.test(sectionMatch[1] || sectionMatch[0]) ? "多选题" : /判断/.test(sectionMatch[1] || sectionMatch[0]) ? "判断题" : /单项|单选/.test(sectionMatch[1] || sectionMatch[0]) ? "单选题" : sectionHint;
      continue;
    }
    const match = text.match(QUESTION_START);
    if (match) {
      const number = Number(match[1]);
      if (!current || number > lastNumber) {
        flush();
        lastNumber = number;
        current = { number, lines: [text], sectionHint, start: index, end: index, page: block.page };
        continue;
      }
    }
    if (current) {
      current.lines.push(text);
      current.end = index;
    }
  }
  flush();
  attachOrphanAnswers(questions, blocks);
  return questions;
}

/* 页码 / 页脚 / 页眉：题库 PDF 每页都会重复，混进题干会污染答案识别 */
function maskDigits(text) {
  return squeeze(text).replace(/\s+/g, "").replace(/\d+/g, "#").toLowerCase();
}

function dropQuizNoise(blocks) {
  const byPage = new Map();
  for (const block of blocks) {
    if (block.page == null) continue;
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
  }
  const pages = byPage.size;
  const counter = new Map();
  for (const list of byPage.values()) {
    const total = list.length;
    const edges = new Set();
    list.forEach((block, index) => {
      if (index <= 1 || index >= total - 2) edges.add(maskDigits(block.text));
    });
    for (const key of edges) counter.set(key, (counter.get(key) || 0) + 1);
  }
  const threshold = Math.max(2, Math.round(pages * 0.25));
  const dropped = new Set();
  for (const [key, count] of counter) {
    if (count >= threshold && key.length <= 30) dropped.add(key);
  }
  return blocks.filter((block) => {
    const text = squeeze(block.text);
    if (!text) return false;
    if (/^\d{1,3}$/.test(text)) return false;
    if (dropped.has(maskDigits(text))) return false;
    return true;
  });
}

function isJacket(lines) {
  /* 全是题干没有选项、且长度很短的条目：多半是目录/页眉残留 */
  return lines.length === 0;
}

function pageStartOf(slice) {
  const found = slice.find((question) => question._page);
  return found ? found._page : 1;
}

function buildQuizBook(extract, meta) {
  const blocks = dropQuizNoise(Array.isArray(extract.blocks) ? extract.blocks : []);
  const questions = parseQuestions(blocks);
  const bookId = meta.id || "quiz";
  const perUnit = meta.perUnit || 30;
  const units = [];
  const missing = [];
  const questionIds = new Set();
  for (let i = 1; i < questions.length; i += 1) {
    if (questions[i]._numberingGroup === questions[i - 1]._numberingGroup && questions[i].number !== questions[i - 1].number + 1) {
      for (let n = questions[i - 1].number + 1; n < questions[i].number; n += 1) missing.push(n);
    }
  }
  for (let index = 0; index < questions.length; index += perUnit) {
    const slice = questions.slice(index, index + perUnit);
    const first = slice[0].number;
    const last = slice[slice.length - 1].number;
    const kinds = Array.from(new Set(slice.map((question) => question.section)));
    const order = units.length + 1;
    const pageStart = pageStartOf(slice);
    for (const question of slice) {
      delete question._start;
      delete question._end;
      delete question._page;
      delete question._numberingGroup;
    }
    units.push({
      id: `${bookId}-unit-${order}`,
      title: `第 ${order} 组：${kinds.join(" + ")} ${first}–${last} 题`,
      pageStart: pageStartOf(slice),
      content: "",
      questions: slice.map((question) => {
        const base = `${bookId}-question-${question.number}`;
        let id = base;
        let suffix = 2;
        while (questionIds.has(id)) id = `${base}-${suffix++}`;
        questionIds.add(id);
        return { ...question, id };
      }),
    });
  }
  const group = {
    id: `${bookId}-group-1`,
    title: meta.groupTitle || "刷题计划",
    units,
  };
  const totalQuestions = questions.length;
  return {
    id: bookId,
    kind: "quiz",
    title: meta.title || "题库",
    subtitle: meta.subtitle || `${totalQuestions} 题 · ${units.length} 组`,
    accent: meta.accent || "#B23A2F",
    source: meta.source || "",
    totalPages: extract.stats && extract.stats.pages ? extract.stats.pages : 1,
    missingNumbers: missing,
    groups: units.length ? [group] : [],
    toc: {},
  };
}

module.exports = { buildQuizBook, parseQuestions, parseQuestion, splitOptions, detectSection, dropQuizNoise, attachOrphanAnswers };
