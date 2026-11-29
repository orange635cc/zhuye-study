/* 学习模式：抽取出的 blocks  →  和「Agent / 本科生手册」同构的书籍 JSON
   结构：{ id, kind, title, subtitle, accent, source, totalPages, groups:[{ id, title, units:[{ id, title, pageStart, content }] }], toc }
   章节优先用 PDF 原生书签（最可靠），没有书签才退回字号 / 标题正则。
   只依赖 Node 内置模块，打包后离线可用。 */

function squeeze(text) {
  return String(text == null ? "" : text).replace(/[ \t\u3000]+/g, " ").trim();
}

/* 比较标题用：去空格、去点号、转小写 */
function keyOf(text) {
  return squeeze(text).replace(/[\s.·]/g, "").toLowerCase();
}

const SENTENCE_END = /[。！？；：…!?;:]["'”’）)\]】》」』]*$/;
const LIST_LINE = /^(?:[-–—•·*※▶▪]|[（(]?\s*[一二三四五六七八九十百]+\s*[）)、．.]|\d+(?:\.\d+)*\s*[、．.)）]|[①-⑳]|[A-Ha-h]\s*[.、．)）]\s|第\s*[一二三四五六七八九十百\d]+\s*[条款])/;
const HEADING_LINE = /^(?:第\s*[一二三四五六七八九十百零\d]+\s*[章节课节部分篇编讲]|[一二三四五六七八九十]+\s*[、．.]\s*[^\d]|[（(]\s*[一二三四五六七八九十\d]+\s*[)）]|\d+(?:\.\d+)*\s*[、．.]\s*\S|【[^】]{2,24}】|附录\s*[A-Za-z]?$|前言|引言|导言|序言|后记|结语|小结|本章小结|总结)/;

function isListLine(line) {
  return LIST_LINE.test(squeeze(line));
}

function isHeadingLine(line) {
  const text = squeeze(line);
  if (!text || text.length > 30) return false;
  if (SENTENCE_END.test(text) && text.length > 14) return false;
  return HEADING_LINE.test(text);
}

function joinLine(previous, current) {
  const latinA = /[A-Za-z0-9]/.test(previous.slice(-1));
  const latinB = /[A-Za-z0-9]/.test(current.slice(0, 1));
  if (latinA && latinB) return `${previous} ${current}`;
  return previous + current;
}

/* 把 PDF 的硬折行拼回自然段 */
function mergeWrappedLines(blocks) {
  const out = [];
  for (const block of blocks) {
    const text = squeeze(block.text);
    if (!text) continue;
    const previous = out[out.length - 1];
    const mergeable =
      previous &&
      previous.level === 0 &&
      (block.level || 0) === 0 &&
      !block.br &&
      !previous.br &&
      previous.text.length >= 12 &&
      text.length >= 4 &&
      !SENTENCE_END.test(previous.text) &&
      !isListLine(previous.text) &&
      !isListLine(text) &&
      !isHeadingLine(text);
    if (mergeable) {
      previous.text = joinLine(previous.text, text);
      continue;
    }
    out.push({ text, level: block.level || 0, page: block.page, br: !!block.br });
  }
  return out;
}

/* ---------------- 噪声清理：目录页、页眉页脚、页码 ---------------- */

const DOT_LEADER = /(?:\.\s?){4,}/;

function isTocLine(text) {
  const value = squeeze(text);
  if (value.length < 8 || !DOT_LEADER.test(value)) return false;
  return /\d/.test(value);
}

function dropTocBlocks(blocks) {
  const byPage = new Map();
  for (const block of blocks) {
    if (block.page == null) continue;
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
  }
  const tocPages = new Set();
  for (const [page, list] of byPage) {
    if (list.length < 6) continue;
    const hits = list.filter((block) => isTocLine(block.text)).length;
    if (hits / list.length >= 0.5) tocPages.add(page);
  }
  return blocks.filter((block) => {
    if (block.page != null && tocPages.has(block.page)) return false;
    return !isTocLine(block.text);
  });
}

function maskDigits(text) {
  return keyOf(text).replace(/\d+/g, "#");
}

/* 只认「页首页尾 + 去掉数字后仍然重复」的行，避免误删正文 */
function dropRunningHeads(blocks) {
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
    if (count >= threshold && key.length <= 50) dropped.add(key);
  }
  return blocks.filter((block) => {
    const key = keyOf(block.text);
    if (!key) return false;
    if (dropped.has(maskDigits(block.text))) return false;
    if (/^[ivxlcdm]{1,7}$/.test(key)) return false;
    if (/^[-—–]*\d{1,4}[-—–]*$/.test(key)) return false;
    return true;
  });
}

/* ---------------- 标题清洗 ---------------- */

/* 第X条 / 第X款 这类正文条目：即使字号略大也不该当章节标题 */
const INLINE_HEAD = /^第\s*[一二三四五六七八九十百零\d]+\s*[条款项]/;

const CHAPTER_STYLE = /^第\s*[一二三四五六七八九十百零\d]+\s*[章节]/;

function sanitizeLevels(blocks) {
  /* 「汇编」型文档：二级标题里绝大多数不是「第X章」，就把「第X章」降级成正文里的细目 */
  const level2 = blocks.filter((block) => block.level === 2);
  const chapterStyle = level2.filter((block) => CHAPTER_STYLE.test(block.text));
  const demoteChapters = level2.length >= 5 && chapterStyle.length / level2.length < 0.4;

  const out = [];
  for (const block of blocks) {
    let item = block;
    if (item.level > 0) {
      if (INLINE_HEAD.test(item.text) && item.text.length > 16) {
        item = { ...item, level: 0 };
      } else if (item.level === 2 && demoteChapters && CHAPTER_STYLE.test(item.text)) {
        item = { ...item, level: 0 };
      } else if (isListLine(item.text) && item.text.length > 12) {
        item = { ...item, level: 0 };
      } else if (item.text.length > 20 && /[，。；：、]/.test(item.text)) {
        item = { ...item, level: 0 };
      } else if (item.text.length <= 10 && !SENTENCE_END.test(item.text) && !/^[第（(【]/.test(item.text)) {
        const previous = out[out.length - 1];
        if (previous && previous.level > 0 && previous.text.length <= 40) {
          previous.text = previous.text + item.text;
          continue;
        }
      }
    }
    out.push(item);
  }
  return out;
}

/* ---------------- 书签 → 标题锚点 ---------------- */

function matchesTitle(text, title) {
  const a = keyOf(text);
  const b = keyOf(title);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length > 60 || b.length < 4) return false;
  if (a.startsWith(b) && a.length - b.length <= 8) return true;
  if (b.startsWith(a) && b.length - a.length <= 8) return true;
  return false;
}

function anchorsFromOutline(blocks, outline) {
  if (!Array.isArray(outline) || outline.length === 0) return [];
  const pageFirst = new Map();
  blocks.forEach((block, index) => {
    if (block.page != null && !pageFirst.has(block.page)) pageFirst.set(block.page, index);
  });
  const anchors = [];
  let cursor = 0;
  for (const item of outline) {
    const title = squeeze(item.title);
    if (!title) continue;
    const level = item.level <= 1 ? 1 : item.level === 2 ? 2 : 3;
    const start = item.page && pageFirst.has(item.page) ? Math.max(cursor, pageFirst.get(item.page)) : cursor;
    const limit = Math.min(blocks.length, start + 60);
    let found = -1;
    for (let i = start; i < limit && found < 0; i += 1) {
      if (blocks[i].level > 0 && matchesTitle(blocks[i].text, title)) found = i;
    }
    if (found < 0) {
      for (let i = start; i < limit && found < 0; i += 1) {
        if (matchesTitle(blocks[i].text, title)) found = i;
      }
    }
    if (found < 0) continue;
    anchors.push({ index: found, level, title: squeeze(blocks[found].text) });
    cursor = found + 1;
  }
  return anchors;
}

/* PDF 书签比字号猜测可靠：标题文字对得上就用书签层级 */
function applyOutlineLevels(blocks, outline) {
  if (!Array.isArray(outline) || outline.length === 0) return blocks;
  const table = new Map();
  for (const item of outline) {
    const level = item.level <= 1 ? 1 : item.level === 2 ? 2 : 3;
    const key = keyOf(item.title);
    if (!key) continue;
    table.set(key, Math.min(table.has(key) ? table.get(key) : 9, level));
  }
  for (const block of blocks) {
    const key = keyOf(block.text);
    if (!key || key.length > 40) continue;
    let level = table.get(key);
    if (level === undefined) {
      for (const [titleKey, titleLevel] of table) {
        if (titleKey.length >= 4 && (key.startsWith(titleKey) || titleKey.startsWith(key)) && Math.abs(titleKey.length - key.length) <= 6) {
          level = titleLevel;
          break;
        }
      }
    }
    if (level !== undefined) block.level = (block.level || 0) === 0 ? level : Math.min(block.level, level);
  }
  return blocks;
}

/* ---------------- 组装 ---------------- */

function firstSentence(text, max) {
  const head = squeeze(String(text || "").split(/[。！？\n]/)[0]);
  const value = head || squeeze(text);
  return value.length > max ? `${value.slice(0, max)}…` : value || "正文";
}

const UNIT_SOFT_MAX = 7000;

function pushUnits(target, body, title, splitLevels) {
  const chunks = [];
  if (body.reduce((sum, block) => sum + block.text.length, 0) <= UNIT_SOFT_MAX) {
    chunks.push(body);
  } else {
    let current = [];
    let size = 0;
    for (const block of body) {
      const boundary = splitLevels && current.length > 0 && block.level >= 3 && size >= 1200;
      if (boundary || size >= 5200) {
        chunks.push(current);
        current = [];
        size = 0;
      }
      current.push(block);
      size += block.text.length;
    }
    if (current.length) chunks.push(current);
  }
  const created = [];
  chunks.forEach((chunk, index) => {
    const head = chunk[0] ? squeeze(chunk[0].text) : "";
    const headIsHeading = Boolean(head) && (chunk[0].level > 0 || isHeadingLine(head)) && head.length <= 30;
    const chunkTitle = index === 0
      ? title
      : (headIsHeading ? head : firstSentence(head, 18) || `${title}（续 ${index}）`);
    const unit = makeUnit(chunk, chunkTitle.length > 40 ? `${title}（续 ${index}）` : chunkTitle, target.id, target.units.length + 1, index);
    created.push(unit);
    target.units.push(unit);
  });
  return created;
}

function makeUnit(blocks, title, groupId, order, seedId) {
  const content = blocks.map((block) => block.text).join("\n");
  const pageStart = blocks.find((block) => block.page != null)?.page || 1;
  return {
    id: `${groupId}-unit-${order}`,
    title: squeeze(title) || firstSentence(blocks[0] ? blocks[0].text : "", 18),
    pageStart,
    content,
    _seed: seedId,
  };
}

function finalize(groups, bookId, meta, extract, blocks) {
  const cleaned = groups
    .map((group) => ({ ...group, units: group.units.filter((unit) => unit.content.trim().length >= 40) }))
    .filter((group) => group.units.length > 0);
  const toc = {};
  for (const group of cleaned) {
    group.units.forEach((unit, index) => {
      unit.id = `${group.id}-unit-${index + 1}`;
      delete unit._seed;
      const headings = [];
      for (const line of unit.content.split("\n").slice(1)) {
        const text = squeeze(line);
        if (text.length > 2 && text.length <= 40 && isHeadingLine(text)) headings.push({ title: text, page: unit.pageStart, found: true });
      }
      if (headings.length) toc[unit.id] = headings.slice(0, 40);
    });
  }
  const unitCount = cleaned.reduce((sum, group) => sum + group.units.length, 0);
  const totalPages = extract.stats && extract.stats.pages
    ? extract.stats.pages
    : Math.max(1, ...blocks.map((block) => block.page || 1));
  return {
    id: bookId,
    kind: "learn",
    title: meta.title || firstSentence(blocks[0] ? blocks[0].text : "", 24) || "未命名文档",
    subtitle: meta.subtitle || `${cleaned.length} 章 · ${unitCount} 节`,
    accent: meta.accent || "#1F5F7A",
    source: meta.source || "",
    totalPages,
    groups: cleaned,
    toc,
  };
}

function structureFromAnchors(blocks, anchors, bookId, meta) {
  const groups = [];
  const tocAnchors = [];
  const leading = { id: `${bookId}-group-0`, title: "开篇", units: [] };
  let group = null;
  let unit = null;

  const closeUnit = (end) => {
    if (!unit) return;
    const target = group || leading;
    const body = blocks.slice(unit.start, end);
    if (body.length) {
      const created = pushUnits(target, body, unit.title, true);
      const headingAnchors = tocAnchors.filter((item) => item.index >= unit.start && item.index < end);
      if (headingAnchors.length && created.length) {
        created[0]._toc = headingAnchors.map((item) => ({ title: item.title, page: blocks[item.index].page || created[0].pageStart, found: true }));
      }
    }
    unit = null;
  };

  for (const anchor of anchors) {
    if (anchor.level === 1) {
      closeUnit(anchor.index);
      group = { id: `${bookId}-group-${groups.length + 1}`, title: anchor.title, units: [] };
      groups.push(group);
      unit = { start: anchor.index, title: anchor.title };
      continue;
    }
    if (anchor.level === 2) {
      closeUnit(anchor.index);
      unit = { start: anchor.index, title: anchor.title };
      continue;
    }
    tocAnchors.push(anchor);
  }
  closeUnit(blocks.length);

  const result = [];
  if (leading.units.length) result.push(leading);
  for (const item of groups) {
    if (!item.units.length) {
      /* 章级标题下面没有二级标题：整章就是一节 */
      const index = anchors.findIndex((anchor) => anchor.index >= 0 && anchor.title === item.title && anchor.level === 1);
      const start = index >= 0 ? anchors[index].index : 0;
      const next = anchors.slice(index + 1).find((anchor) => anchor.level === 1);
      const end = next ? next.index : blocks.length;
      const body = blocks.slice(start, end);
      if (body.length) pushUnits(item, body, item.title, true);
    }
    result.push(item);
  }
  return result;
}

function splitLongBlock(block, limit) {
  const parts = [];
  let text = String(block.text || "");
  while (text.length > limit) {
    const head = text.slice(0, limit);
    let end = limit;
    const boundaries = Array.from(head.matchAll(/[。！？!?；;]["'”’）)\]】]*|\.(?=\s)/g));
    const last = boundaries[boundaries.length - 1];
    if (last && last.index + last[0].length >= limit * 0.5) end = last.index + last[0].length;
    else {
      const space = head.lastIndexOf(" ");
      if (space >= limit * 0.5) end = space + 1;
    }
    // 无标点的超长内容也有上限，且不从 UTF-16 代理对中间截断。
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
    parts.push({ ...block, text: text.slice(0, end), br: true });
    text = text.slice(end);
  }
  // finalize 会过滤不足 40 字的单元；短尾巴并入前片，防止丢正文。
  if (text && text.trim().length < 40 && parts.length) parts[parts.length - 1].text += text;
  else if (text) parts.push({ ...block, text });
  return parts;
}

function structureFromLevels(blocks, bookId, meta, chunkSize) {
  const groups = [];
  const pushGroup = (title) => {
    const group = { id: `${bookId}-group-${groups.length + 1}`, title: squeeze(title) || `第 ${groups.length + 1} 部分`, units: [] };
    groups.push(group);
    return group;
  };
  const hasChapter = blocks.some((block) => block.level === 1);
  const hasSection = blocks.some((block) => block.level === 2);
  const fallbackTitle = meta.title || "全文";
  let group = null;
  let unit = null;
  const closeUnit = (end) => {
    if (!unit) return;
    const target = group || pushGroup(fallbackTitle);
    const body = blocks.slice(unit.start, end);
    if (body.length) pushUnits(target, body, unit.title, false);
    unit = null;
  };

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const isChapter = hasChapter ? block.level === 1 : block.level === 2 && group === null;
    if (block.level === 1 && hasChapter) {
      closeUnit(index);
      group = pushGroup(block.text);
      unit = { start: index, title: block.text };
      continue;
    }
    if (block.level === 2 && hasSection) {
      closeUnit(index);
      if (!group) group = pushGroup(fallbackTitle);
      unit = { start: index, title: block.text };
      continue;
    }
    /* 没有标题可依据时，用首句当节标题，别让整段正文变成标题 */
    if (unit && unit.title.length > 30) unit.title = firstSentence(unit.title, 20);
    if (!group) {
      group = pushGroup(fallbackTitle);
      unit = { start: index, title: block.level > 0 || isHeadingLine(block.text) ? block.text : firstSentence(block.text, 20) };
    }
  }
  closeUnit(blocks.length);

  /* 没有标题可用：按字数均匀切节 */
  const units = groups.reduce((sum, item) => sum + item.units.length, 0);
  if (units <= 3 && !hasSection) {
    const single = groups[0] || pushGroup(fallbackTitle);
    single.units = [];
    let buffer = [];
    let size = 0;
    let order = 0;
    const flush = () => {
      if (!buffer.length) return;
      order += 1;
      const first = buffer[0] ? buffer[0].text : "";
      single.units.push(makeUnit(buffer, firstSentence(first, 18) || `第 ${order} 部分`, single.id, order, order));
      buffer = [];
      size = 0;
    };
    for (const block of blocks.flatMap((item) => splitLongBlock(item, chunkSize))) {
      if (buffer.length && size + block.text.length > chunkSize * 1.35) flush();
      buffer.push(block);
      size += block.text.length;
      const text = String(block.text || "").trim();
      /* 没有目录时优先在自然段 / 句号处收口，避免把一句话从中间切断 */
      const naturalBoundary = Boolean(block.br) || block.level > 0 || /[。！？!?；;]$/.test(text);
      if ((size >= chunkSize && naturalBoundary) || size >= chunkSize * 1.35) flush();
    }
    flush();
  }
  return groups;
}

function buildLearnBook(extract, meta) {
  const raw = Array.isArray(extract.blocks) ? extract.blocks : [];
  const cleanedBlocks = dropRunningHeads(dropTocBlocks(raw));
  const blocks = sanitizeLevels(mergeWrappedLines(applyOutlineLevels(cleanedBlocks, extract.outline)));
  const bookId = meta.id || "book";
  const chunkSize = meta.chunkSize || 2600;
  const anchors = anchorsFromOutline(blocks, extract.outline);
  const groups = anchors.filter((anchor) => anchor.level === 1).length >= 2
    ? structureFromAnchors(blocks, anchors, bookId, meta)
    : structureFromLevels(blocks, bookId, meta, chunkSize);
  const book = finalize(groups, bookId, meta, extract, blocks);
  /* 锚点路径下把三级书签当细目 */
  for (const group of book.groups) {
    for (const unit of group.units) {
      if (unit._toc && unit._toc.length) book.toc[unit.id] = unit._toc;
      delete unit._toc;
    }
  }
  return book;
}

module.exports = { buildLearnBook, mergeWrappedLines, dropRunningHeads, dropTocBlocks, applyOutlineLevels, anchorsFromOutline, sanitizeLevels, matchesTitle, isTocLine };
