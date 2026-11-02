# -*- coding: utf-8 -*-
"""生成 public/data/toc.json：每本书的细分目录（单元 -> 小节 -> 锚点）"""
import json, re, sys, os

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOC_SRC = os.path.join(os.path.dirname(ROOT), "_toc.json")

norm = lambda s: re.sub(r"\s+", "", s or "")

def load(name):
    with open(os.path.join(ROOT, "public", "data", name), encoding="utf-8") as fh:
        return json.load(fh)

def units_of(book):
    return [u for g in book["groups"] for u in g["units"]]

# ---------- Agent：用 PDF 自带书签 ----------
def build_agent():
    book = load("agent.json")
    units = units_of(book)
    starts = sorted((u["pageStart"], u["id"]) for u in units)
    bookmarks = {}
    if os.path.exists(TOC_SRC):
        raw = json.load(open(TOC_SRC, encoding="utf-8"))
        bookmarks = raw.get("AI-Agents-in-Depth-zh-CN.pdf", {}).get("toc", [])
    # 页 -> 单元
    def unit_at(page):
        found = starts[0][1]
        for ps, uid in starts:
            if ps <= page:
                found = uid
            else:
                break
        return found
    buckets = {}
    for e in bookmarks:
        if e.get("depth", 0) < 2:
            continue
        buckets.setdefault(unit_at(e["page"]), []).append(e)
    by_id = {u["id"]: u for u in units}
    out = {}
    for uid, u in by_id.items():
        items = []
        for e in sorted(buckets.get(uid, []), key=lambda x: x["page"]):
            items.append({"title": e["title"], "page": e["page"], "found": norm(e["title"]) in norm(u["content"])})
        # 去重（同名标题只留一个）
        seen, uniq = set(), []
        for it in items:
            if it["title"] in seen:
                continue
            seen.add(it["title"])
            uniq.append(it)
        if uniq:
            out[uid] = uniq
    return out

# ---------- 本科生手册：从正文抽 章/节 ----------
HB_HEAD = re.compile(r"^第[一二三四五六七八九十百零\d]+\s*[章节]")

def build_handbook():
    book = load("handbook.json")
    out = {}
    for u in units_of(book):
        items, seen = [], set()
        for line in (u["content"] or "").split("\n"):
            line = line.strip()
            if not line or len(line) > 40:
                continue
            if not HB_HEAD.match(line):
                continue
            if line in seen:
                continue
            seen.add(line)
            items.append({"title": line, "page": u.get("printedPage") or u.get("pageStart"), "found": True})
        if items:
            out[u["id"]] = items
    return out

# ---------- 军理课：按题型分段 ----------
def build_military():
    book = load("military.json")
    out = {}
    for u in units_of(book):
        order, seen = [], {}
        for q in u["questions"]:
            sec = q.get("section") or "题目"
            if sec not in seen:
                seen[sec] = {"title": sec, "first": q["number"], "last": q["number"], "count": 0}
                order.append(sec)
            seen[sec]["last"] = q["number"]
            seen[sec]["count"] += 1
        out[u["id"]] = [
            {"title": "%s %s–%s（%d 题）" % (s["title"], s["first"], s["last"], s["count"]), "page": None, "found": True, "section": s["title"], "first": s["first"]}
            for s in (seen[k] for k in order)
        ]
    return out

result = {"agent": build_agent(), "handbook": build_handbook(), "military": build_military()}
dest = os.path.join(ROOT, "public", "data", "toc.json")
with open(dest, "w", encoding="utf-8") as fh:
    json.dump(result, fh, ensure_ascii=False, separators=(",", ":"))
for key, val in result.items():
    print(key, "有细分目录的单元:", len(val), "总条目:", sum(len(v) for v in val.values()))
print("写出:", dest, os.path.getsize(dest), "bytes")