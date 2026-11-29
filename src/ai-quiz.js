const { passagesOf, validatedCall } = require("./ai-book.js");

function fragmentNumber(value) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value);
  return NaN;
}

// OCR 常混用全/半角、单双引号及题号分隔符；仅在定位比较中统一，原文不改写。
function referenceText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
}

function questionRange(question, context) {
  let start = fragmentNumber(question.start), end = fragmentNumber(question.end);
  const normalize = referenceText;
  const quote = normalize(question.sourceQuote);
  const anchor = quote || normalize(question.stem);
  const valid = () => start >= context[0].id && end >= start && end <= context.at(-1).id;
  if (valid() && anchor && normalize(context.filter(p => p.id >= start && p.id <= end).map(p => p.text).join("")).includes(anchor)) return { start, end };
  // 只在原文能唯一定位时修正编号；不猜测局部编号对应哪一个全局编号。
  const text = context.map(p => normalize(p.text)).join("");
  const at = anchor.length >= 4 ? text.indexOf(anchor) : -1;
  if (at >= 0 && text.indexOf(anchor, at + 1) < 0) {
    let offset = 0;
    for (const passage of context) {
      const next = offset + normalize(passage.text).length;
      if (at >= offset && at < next) start = passage.id;
      if (at + anchor.length - 1 >= offset && at + anchor.length - 1 < next) end = passage.id;
      offset = next;
    }
    return { start, end };
  }
  throw new Error(`题目无法关联原文：可用片段编号为 ${context[0].id}–${context.at(-1).id}，请使用实际编号并附上能唯一定位的 sourceQuote 原文短句`);
}

async function buildAiQuiz(extract, meta, invoke) {
  const passages = passagesOf(extract);
  if (!passages.length) throw new Error("没有可供 AI 阅读的题库文字");
  const ranges = []; let start = 0, size = 0;
  passages.forEach((p, i) => {
    const length = JSON.stringify(p).length;
    if (size && size + length > 10000) { ranges.push([start, i]); start = i; size = 0; }
    size += length;
  });
  ranges.push([start, passages.length]);
  const questions = [], keys = new Map();
  for (const [from, to] of ranges) {
    const context = passages.slice(Math.max(0, from - 20), Math.min(passages.length, to + 20));
    const first = passages[from].id, last = passages[to - 1].id;
    const data = await validatedCall(invoke,
      `【AI题库阅读】自主识别原文已有题目，不要求编号/排版标准，不要额外编题。
本批负责起点编号 ${first} 至 ${last} 的题目，前后片段仅用于理解跨边界题，不重复输出起点在责任范围外的题。
返回 {"questions":[{"start":${first},"end":${first},"number":1,"sourceQuote":"从题干逐字摘取的唯一定位短句","section":"单选题/多选题/判断题/填空题/简答题","stem":"题干，不含答案","options":["A. 选项","B. 选项"]}],"answerRanges":[]}。
start/end 必须使用下方原文实际 id，绝不是试卷题号、页码或本批从 1 开始的行号；sourceQuote 必须逐字来自原文。保留完整题干和选项；判断题选项为 A.正确、B.错误，非选择题 options 为空。number 才是原题号，允许重复。无需按题型或编号强行排序。
answerRanges 收集本批中的答案表/解析/题后答案所在范围，供全书核对，不能凭空生成。没有题或答案表可返回空数组。
【题库原文】${JSON.stringify(context)}`,
      result => {
        if (!Array.isArray(result.questions) || !Array.isArray(result.answerRanges)) throw new Error("缺少 questions 或 answerRanges 数组");
        const parsed = result.questions.map(q => {
          const range = questionRange(q, context);
          // AI 可能把上下文题目一并返回：只由其起点所属批次接收，避免重复。
          if (range.start < first || range.start > last) return null;
          if (typeof q.stem !== "string" || !q.stem.trim() || !Array.isArray(q.options) || !q.options.every(o => typeof o === "string" && o.trim())) throw new Error("题干/选项无效");
          const selected = passages.slice(range.start - 1, range.end);
          const section = ["单选题", "多选题", "判断题", "填空题", "简答题"].includes(q.section) ? q.section : "简答题";
          return { number: Number.isInteger(q.number) && q.number > 0 ? q.number : questions.length + 1,
            section, stem: q.stem.trim(), options: section === "判断题" ? ["A. 正确", "B. 错误"] : q.options,
            raw: selected.map(p => p.text).join("\n"), pageStart: selected[0].page, sourceStart: range.start, sourceEnd: range.end };
        }).filter(Boolean).sort((a, b) => a.sourceStart - b.sourceStart);
        const answers = result.answerRanges.map(r => {
          const start = fragmentNumber(r.start), end = fragmentNumber(r.end);
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < context[0].id || end < start || end > context.at(-1).id) throw new Error(`答案表原文范围无效，请使用 ${context[0].id}–${context.at(-1).id} 内的实际片段编号`);
          return { start, end };
        });
        return { parsed, answers };
      });
    const seen = new Set();
    questions.push(...data.parsed.filter(q => {
      const key = JSON.stringify([q.sourceStart, q.sourceEnd, q.stem, q.options]);
      if (seen.has(key)) return false;
      seen.add(key); return true;
    }));
    for (const r of data.answers) for (const p of passages.slice(r.start - 1, r.end)) keys.set(p.id, p);
  }
  if (!questions.length) throw new Error("AI 未在资料中识别出题目；没有生成空题库或额外编题");
  // 参考答案可能紧挨题后，但模型的 end 只标到选项末尾。
  // 使用 AI 识别的下一题起点补充题后原文，不靠固定题号/答案格式猜答案。
  questions.forEach((q, i) => {
    const nextStart = questions[i + 1]?.sourceStart || passages.length + 1;
    q.answerContext = passages.slice(q.sourceEnd, Math.min(nextStart - 1, q.sourceEnd + 12)).map(p => p.text).join("\n");
  });
  const source = referenceText(passages.map(p => p.text).join("\n"));
  // 汇总全书答案资料，支持答案表与题目分离，而不只读题目所在的一批。
  for (let from = 0; from < questions.length; from += 10) {
    const target = questions.slice(from, from + 10);
    const answers = await validatedCall(invoke,
      `【AI题库答案核对】为以下每题标注答案，不改题干与选项。优先匹配原文题后答案或全书答案表，注意题型分区内重复编号。
原文无答案时可以求解，但必须标为 inferred；无法可靠判断时 answer 为空且 origin=unknown，不乱猜。
返回 {"answers":[{"id":1,"answer":"A/AB/非选择题答案文字","origin":"source/inferred/unknown","evidence":"原文答案依据的逐字短句，inferred/unknown 留空","explanation":"简要解析或待核对原因"}]}。
判断题用 A 表示正确、B 表示错误；选择题只返回选项字母。id 是本次给出的唯一编号，必须完整按顺序返回所有题。
每题的 raw 和 answerContext 都是对应的原文；answerContext 可能含题后参考答案，请优先采用该题的明确参考答案并标为 source，不要在有原文答案时标成推断。
【全书答案资料】${JSON.stringify(Array.from(keys.values()))}
【待核对题目】${JSON.stringify(target.map((q, i) => ({ id: from + i + 1, ...q })))}`,
      result => {
        if (!Array.isArray(result.answers) || result.answers.length !== target.length) throw new Error("答案数量与题目不一致");
        return result.answers.map((a, i) => {
          if (a.id !== from + i + 1 || !["source", "inferred", "unknown"].includes(a.origin) || typeof a.answer !== "string") throw new Error("答案编号或来源无效");
          const evidence = String(a.evidence || "").replace(/\s+/g, " ").trim();
          if (a.origin === "source" && (referenceText(evidence).length < 2 || !source.includes(referenceText(evidence)))) throw new Error("原文答案缺少可核对的引用依据");
          let answer = a.origin === "unknown" ? "" : a.answer.trim();
          if (a.origin !== "unknown" && !answer) throw new Error("已确定答案不能为空");
          if (target[i].options.length && answer) {
            answer = answer.toUpperCase().replace(/[\s,，、]/g, "");
            if (target[i].section === "判断题") answer = answer === "T" ? "A" : answer === "F" ? "B" : answer;
            const labels = target[i].options.map(o => o.trim()[0].toUpperCase());
            if (!/^[A-H]+$/.test(answer) || !Array.from(answer).every(c => labels.includes(c))) throw new Error("答案不对应题目选项");
            answer = Array.from(new Set(answer)).sort().join("");
            if (["单选题", "判断题"].includes(target[i].section) && answer.length !== 1) throw new Error("单选题或判断题只能有一个答案");
          }
          return { answer, answerOrigin: a.origin, answerEvidence: evidence,
            explanation: String(a.explanation || "").trim(), warning: a.origin === "inferred" ? "AI 推断答案，请核对" : a.origin === "unknown" ? "答案待核对" : null };
        });
      });
    answers.forEach((answer, i) => Object.assign(target[i], answer));
  }
  questions.forEach((q, i) => { q.id = `${meta.id}-question-${i + 1}`; });
  const units = [];
  for (let i = 0; i < questions.length; i += 20) units.push({ id: `${meta.id}-unit-${units.length + 1}`, title: `第 ${units.length + 1} 组 · ${Math.min(20, questions.length - i)} 题`, pageStart: questions[i].pageStart, content: "", questions: questions.slice(i, i + 20) });
  return { ...meta, kind: "quiz", totalPages: extract.stats?.pages || 1, smartMode: true, aiQuiz: true,
    subtitle: `${questions.length} 题 · AI 拆题与答案核对`, groups: [{ id: `${meta.id}-group-1`, title: "AI 题库", units }], toc: {}, missingNumbers: [] };
}
module.exports = { buildAiQuiz };
