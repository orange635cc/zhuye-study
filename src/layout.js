/* 版面切分：XY-cut 递归投影
   目标：把「页眉横跨中缝的双栏题库」「单栏正文」都还原成正确阅读顺序。
   思路：先找竖直空白带分栏；找不到就找水平空白带分带（页眉/正文/页脚）；
        分不动了就返回当前区域。深度有限，避免把每一行都切成一块。
   竖直切分要额外验证：空白带必须是「整段高度上都没有字横跨」的真中缝，
   否则一段两端对齐的正文里的词间距也会被误判成栏缝。 */
const BINS = 256;

function bounds(items, axis, size) {
  let min = Infinity;
  let max = -Infinity;
  for (const item of items) {
    const start = item[axis];
    const end = start + item[size];
    if (start < min) min = start;
    if (end > max) max = end;
  }
  return { min, max, span: max - min };
}

function medianHeight(items) {
  const heights = items.map((item) => item.height).sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)] || 10;
}

function inkProfile(items, axis, size) {
  const { min, span } = bounds(items, axis, size);
  if (!(span > 0)) return null;
  const binWidth = span / BINS;
  const ink = new Uint8Array(BINS);
  for (const item of items) {
    const from = Math.max(0, Math.floor((item[axis] - min) / binWidth));
    const to = Math.min(BINS - 1, Math.floor((item[axis] + item[size] - min) / binWidth));
    for (let i = from; i <= to; i += 1) ink[i] = 1;
  }
  return { ink, min, binWidth };
}

function bandOf(y, tolerance) {
  return Math.round(y / tolerance);
}

/** 真中缝校验：几乎没有字横跨它，而且它两侧在多数行上都同时有内容 */
function isRealGutter(items, from, to) {
  const tolerance = Math.max(2, medianHeight(items) * 0.6);
  const allBands = new Set();
  const leftBands = new Set();
  const rightBands = new Set();
  const crossBands = new Set();
  for (const item of items) {
    const band = bandOf(item.y, tolerance);
    allBands.add(band);
    const start = item.x;
    const end = item.x + item.width;
    if (end <= from) leftBands.add(band);
    else if (start >= to) rightBands.add(band);
    else crossBands.add(band);
  }
  const total = allBands.size;
  if (total < 4) return false;
  if (crossBands.size > Math.max(1, total * 0.06)) return false;
  let paired = 0;
  for (const band of allBands) {
    if (leftBands.has(band) && rightBands.has(band)) paired += 1;
  }
  return paired / total >= 0.5;
}

/** 在投影里找最宽的空白带 */
function widestGap(items, axis, size, options) {
  const profile = inkProfile(items, axis, size);
  if (!profile) return null;
  const { ink, min, binWidth } = profile;
  const lo = Math.max(1, Math.floor(BINS * options.lo));
  const hi = Math.min(BINS - 2, Math.ceil(BINS * options.hi));
  const candidates = [];
  let run = 0;
  let start = 0;
  for (let i = lo; i <= hi; i += 1) {
    if (ink[i] === 0) {
      if (run === 0) start = i;
      run += 1;
      continue;
    }
    if (run > 0) candidates.push({ start, end: i });
    run = 0;
  }
  if (run > 0) candidates.push({ start, end: hi + 1 });
  candidates.sort((a, b) => b.end - b.start - (a.end - a.start));
  for (const candidate of candidates) {
    const width = (candidate.end - candidate.start) * binWidth;
    if (width < options.minWidth) continue;
    const from = min + candidate.start * binWidth;
    const to = min + candidate.end * binWidth;
    if (options.requireGutter && !isRealGutter(items, from, to)) continue;
    return { cut: (from + to) / 2, width, span: profile.span };
  }
  return null;
}

function partition(items, axis, size, cut) {
  const before = [];
  const after = [];
  for (const item of items) {
    const start = item[axis];
    const end = start + item[size];
    if (end <= cut) before.push(item);
    else if (start >= cut) after.push(item);
    else if (start + item[size] / 2 < cut) before.push(item);
    else after.push(item);
  }
  return [before, after];
}

/** 返回按阅读顺序排好的区域数组 */
function xyCut(items, depth = 0) {
  if (items.length < 4 || depth > 8) return [items];

  const vertical = widestGap(items, "x", "width", {
    lo: 0.22,
    hi: 0.78,
    minWidth: Math.max(9, bounds(items, "x", "width").span * 0.025),
    requireGutter: true,
  });
  if (vertical) {
    const [left, right] = partition(items, "x", "width", vertical.cut);
    if (left.length >= 2 && right.length >= 2) {
      return [...xyCut(left, depth + 1), ...xyCut(right, depth + 1)];
    }
  }

  const horizontal = widestGap(items, "y", "height", {
    lo: 0.06,
    hi: 0.94,
    minWidth: Math.max(8, medianHeight(items) * 0.9),
    requireGutter: false,
  });
  if (horizontal) {
    const [bottom, top] = partition(items, "y", "height", horizontal.cut);
    if (bottom.length >= 2 && top.length >= 2) {
      return [...xyCut(top, depth + 1), ...xyCut(bottom, depth + 1)];
    }
  }

  return [items];
}

module.exports = { xyCut, isRealGutter, widestGap, bounds };