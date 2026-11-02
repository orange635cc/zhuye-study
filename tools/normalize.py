# -*- coding: utf-8 -*-
"""把 PDF 提取出来的正文归一化成可读段落（只处理 agent / handbook 两本散文书）。

PDF 抽出来的正文有两个毛病：
  1. 每行都是排版硬折行（Agent 74% 的行断在句子中间），直接渲染就是参差不齐的短行
  2. 页眉被混进正文流，同一个「3.3 标题」能出现十几次

这个脚本把硬折行合并回段落、剔掉重复页眉、清理中英文之间的多余空格。
不变式：去掉全部空白字符后的正文字数，只应减少「被删掉的重复页眉」那么多，其余零丢失。

用法：
    python tools/normalize.py            # 应用并写回 JSON
    python tools/normalize.py --dry      # 只报告，不写文件
"""
import io, json, os, re, sys
from collections import Counter

sys.stdout.reconfigure(encoding="utf-8")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "public", "data")
BOOKS = ["agent", "handbook"]

CODE_LINE = re.compile(
    r"^\s{2,}\S|^(def |class |import |from |for |while |if |elif |else:|return |print\(|\}|\{|#include|</?\w+>|@\w+)"
)
SECTION_NUM = re.compile(r"^\d+(?:\.\d+)*\s+\S")
HEADING = re.compile(
    r"^(第[一二三四五六七八九十百零〇\d]+\s*[章节条编]"
    r"|[一二三四五六七八九十]+、"
    r"|（[一二三四五六七八九十\d]+）"
    r"|\(\d+\)"
    r"|\d+(?:\.\d+)*[\s、.．]"
    r"|附录|序言|前言|后记|结语|导读|附表)"
)
SENT_END = tuple("。！？…”』」）】》!?")
TAIL_PUNCT = tuple("、，。；：！？）】》」”…")   # 以这些收尾的行更像真正的段末
TABLE_ROW = re.compile(r"^[^、，。；：？！]{6,}$")
CJK = r"\u3000-\u303f\u4e00-\u9fff\uff00-\uffef"


def is_code(line):
    return bool(CODE_LINE.match(line))


def is_table_row(line):
    """图表里被抽成一行行的单元格，别拿它们跟别的行粘在一起。"""
    if "·" in line:
        return True
    if not TABLE_ROW.match(line):
        return False
    return len([t for t in line.split(" ") if t]) >= 3


def short_block(line):
    """短行且不以标点收尾 —— 多半是小标题或段末断行，后面要另起一段。"""
    return len(line) <= 24 and not line.endswith(TAIL_PUNCT)


def collect_running_headers(units, min_count=3):
    """同一「x.y 标题」形式出现 >=3 次的，是页眉而不是真标题。"""
    counter = Counter()
    for unit in units:
        for line in unit["content"].split("\n"):
            s = line.strip()
            if s and len(s) <= 40 and SECTION_NUM.match(s):
                counter[s] += 1
    return {s for s, n in counter.items() if n >= min_count}


def count_dropped(content, title, headers):
    """按 reflow 的规则数一遍：这段正文里有多少字符会被当成页眉丢掉。"""
    raw_lines = content.split("\n")
    first_idx = next((i for i, l in enumerate(raw_lines) if l.strip()), -1)
    dropped = 0
    for idx, raw in enumerate(raw_lines):
        s = raw.strip()
        if s in headers and idx != first_idx:
            dropped += len(re.sub(r"\s+", "", s))
    return dropped


def reflow(content, title, headers):
    raw_lines = content.split("\n")
    first_idx = next((i for i, l in enumerate(raw_lines) if l.strip()), -1)
    out = []
    for idx, raw in enumerate(raw_lines):
        line = raw if is_code(raw) else raw.strip()
        if not line:
            out.append("")
            continue
        # 真正的节标题是正文第一行，其余同名行都是混进来的页眉
        if line in headers and idx != first_idx:
            continue
        prev = out[-1] if out else ""
        can_merge = (
            prev
            and not is_code(prev)
            and not is_code(line)
            and not HEADING.match(line)
            and not is_table_row(prev)
            and not is_table_row(line)
            and not short_block(prev)
            and prev != title
            and line != title
            and not prev.endswith(SENT_END)
        )
        if can_merge:
            # 英文单词被行尾断开时必须补回空格，否则 DeepSeek 会变成 eepSeek
            joiner = " " if (re.search(r"[A-Za-z0-9]$", prev) and re.match(r"[A-Za-z0-9]", line)) else ""
            out[-1] = prev + joiner + line
        else:
            out.append(line)

    text = "\n".join(out)
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"(?<=[%s])[ \t]+(?=[%s])" % (CJK, CJK), "", text)     # 中文之间的多余空格
    text = re.sub(r"(?<=[\u4e00-\u9fff])[ \t]*(?=[A-Za-z])", " ", text)   # 中文与英文之间补空格
    text = re.sub(r"(?<=[A-Za-z])[ \t]*(?=[\u4e00-\u9fff])", " ", text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


strip_ws = lambda t: re.sub(r"\s+", "", t)
count_lines = lambda t: len([x for x in t.split("\n") if x.strip()])


def main():
    dry = "--dry" in sys.argv
    for name in BOOKS:
        path = os.path.join(DATA, name + ".json")
        book = json.load(io.open(path, encoding="utf-8"))
        units = [u for g in book["groups"] for u in g["units"]]
        headers = collect_running_headers(units)

        before_chars = sum(len(strip_ws(u["content"])) for u in units)
        before_lines = sum(count_lines(u["content"]) for u in units)
        dropped = sum(count_dropped(u["content"], u["title"], headers) for u in units)

        for unit in units:
            unit["content"] = reflow(unit["content"], unit["title"], headers)

        after_chars = sum(len(strip_ws(u["content"])) for u in units)
        after_lines = sum(count_lines(u["content"]) for u in units)
        delta = before_chars - after_chars

        print("== %s ==" % name)
        print("  正文（去空白）字符: %d -> %d  (减少 %d)" % (before_chars, after_chars, delta))
        print("  非空行           : %d -> %d  (减少 %.0f%%)" % (before_lines, after_lines, 100.0 * (before_lines - after_lines) / before_lines))
        print("  剔除重复页眉     : %d 种 / %d 字符" % (len(headers), dropped))
        ok = delta == dropped
        print("  内容零丢失校验   : %s" % ("通过" if ok else "失败！预期减少 %d，实际 %d" % (dropped, delta)))
        if not ok:
            sys.exit(1)

        if not dry:
            with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
                json.dump(book, fh, ensure_ascii=False, separators=(",", ":"))
            print("  已写回 %s.json" % name)
    print("")
    print("（--dry 模式，未写文件）" if dry else "完成")


if __name__ == "__main__":
    main()
