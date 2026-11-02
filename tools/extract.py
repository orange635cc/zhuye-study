import json
import re
from pathlib import Path

from pypdf import PdfReader


ROOT = Path(__file__).resolve().parent.parent.parent
DATA_DIR = Path(__file__).resolve().parent.parent / "public" / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)


def normalize(text):
    return re.sub(r"\s+", "", text or "")


def find_heading(page_text, title):
    if not page_text or not title:
        return None
    chars = [re.escape(char) for char in title if not char.isspace()]
    if not chars:
        return None
    match = re.search(r"\s*".join(chars), page_text)
    return match.start() if match else None


def clean_agent_page(text):
    lines = [line.strip() for line in (text or "").splitlines()]
    return "\n".join(line for line in lines if line and line != "目录")


def flatten_outline(reader):
    entries = []

    def walk(items, depth=0):
        for item in items:
            if isinstance(item, list):
                walk(item, depth + 1)
            else:
                try:
                    page = reader.get_destination_page_number(item) + 1
                except Exception:
                    continue
                entries.append({"depth": depth, "title": str(item.title).strip(), "page": page})

    walk(reader.outline)
    return entries


def split_pages_into_units(pages, units):
    if not units:
        return
    for unit in units:
        unit["content"] = ""
    starts = {}
    for index, unit in enumerate(units):
        starts.setdefault(unit["pageStart"], []).append(index)
    for page_number, indices in starts.items():
        indices.sort(key=lambda idx: (find_heading(pages[page_number - 1], units[idx]["title"]) or 0, idx))
    current = None
    for page_index, page_text in enumerate(pages, start=1):
        page_units = starts.get(page_index, [])
        if page_units:
            first_pos = find_heading(page_text, units[page_units[0]]["title"])
            if current is not None and first_pos:
                units[current]["content"] += page_text[:first_pos] + "\n"
            elif current is not None and first_pos is None:
                units[current]["content"] += page_text + "\n"
            for position, unit_index in enumerate(page_units):
                unit = units[unit_index]
                start_pos = find_heading(page_text, unit["title"]) or 0
                if position + 1 < len(page_units):
                    next_unit = units[page_units[position + 1]]
                    end_pos = find_heading(page_text, next_unit["title"])
                    if not end_pos or end_pos <= start_pos:
                        end_pos = len(page_text)
                    unit["content"] += page_text[start_pos:end_pos] + "\n"
                else:
                    unit["content"] += page_text[start_pos:] + "\n"
                current = unit_index
        elif current is not None:
            units[current]["content"] += page_text + "\n"
    for unit in units:
        unit["content"] = unit["content"].strip()


def adjust_unit_pages(pages, units):
    for unit in units:
        start = unit["pageStart"]
        for page_number in range(start, min(start + 4, len(pages) + 1)):
            if find_heading(pages[page_number - 1], unit["title"]) is not None:
                unit["pageStart"] = page_number
                break


def extract_agent():
    reader = PdfReader(ROOT / "AI-Agents-in-Depth-zh-CN.pdf")
    pages = [clean_agent_page(page.extract_text() or "") for page in reader.pages]
    outline = flatten_outline(reader)
    units = []
    groups = []
    for entry in outline:
        if entry["depth"] == 0:
            group = {"id": f"agent-group-{len(groups) + 1}", "title": entry["title"], "unitIds": []}
            groups.append(group)
            children = [e for e in outline if e["depth"] == 1 and e["page"] >= entry["page"]]
            if not children or children[0]["page"] > entry["page"]:
                unit = {
                    "id": f"agent-unit-{len(units) + 1}",
                    "title": entry["title"] + "（章节导读）",
                    "pageStart": entry["page"],
                }
                units.append(unit)
                group["unitIds"].append(unit["id"])
        elif entry["depth"] == 1:
            unit = {
                "id": f"agent-unit-{len(units) + 1}",
                "title": entry["title"],
                "pageStart": entry["page"],
            }
            units.append(unit)
            groups[-1]["unitIds"].append(unit["id"])
    adjust_unit_pages(pages, units)
    split_pages_into_units(pages, units)
    unit_map = {unit["id"]: unit for unit in units}
    for group in groups:
        group["units"] = [unit_map[unit_id] for unit_id in group["unitIds"]]
        group.pop("unitIds", None)
    data = {
        "id": "agent",
        "title": "Agent",
        "subtitle": "AI Agents in Depth（中文版）",
        "accent": "#1F5F7A",
        "source": "AI-Agents-in-Depth-zh-CN.pdf",
        "totalPages": len(pages),
        "groups": groups,
    }
    (DATA_DIR / "agent.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("agent units:", len(units), "groups:", len(groups))


def parse_handbook_toc(reader):
    toc_text = "\n".join(reader.pages[index].extract_text() or "" for index in (9, 10))
    groups = []
    units = []
    current_group = None
    for line in toc_text.splitlines():
        line = line.strip()
        if not line or line == "目录":
            continue
        match = re.match(r"^(.+?)\.{3,}\s*(\d+)$", line)
        if match:
            title = re.sub(r"\.{3,}\s*\d+$", "", line).strip()
            units.append({"title": title, "printedPage": int(match.group(2))})
            if current_group is not None:
                current_group["unitIndices"].append(len(units) - 1)
        elif not re.search(r"\d+$", line):
            current_group = {"title": line, "unitIndices": []}
            groups.append(current_group)
    return groups, units


def printed_page_map(reader):
    mapping = {}
    for index, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        match = re.search(r"本科生手册☆2026\s*年\s*-\s*(\d+)\s*-", text)
        if match:
            mapping.setdefault(int(match.group(1)), index)
    return mapping


def clean_handbook_page(text, group_titles):
    lines = [line.strip() for line in (text or "").splitlines()]
    cleaned = []
    for line in lines:
        if re.fullmatch(r"本科生手册☆2026\s*年\s*-\s*\d+\s*-", line):
            continue
        if line in group_titles:
            continue
        if line:
            cleaned.append(line)
    return "\n".join(cleaned)


def extract_handbook():
    reader = PdfReader(ROOT / "2026本科生手册.pdf")
    toc_groups, toc_units = parse_handbook_toc(reader)
    mapping = printed_page_map(reader)
    group_titles = {group["title"] for group in toc_groups}
    pages = [clean_handbook_page(page.extract_text() or "", group_titles) for page in reader.pages]
    units = []
    groups = []
    for group_index, group in enumerate(toc_groups, start=1):
        new_group = {"id": f"handbook-group-{group_index}", "title": group["title"], "units": []}
        groups.append(new_group)
        for unit_index in group["unitIndices"]:
            info = toc_units[unit_index]
            printed = info["printedPage"]
            page_start = mapping.get(printed)
            if page_start is None:
                candidates = [p for p in mapping if abs(p - printed) <= 2]
                page_start = mapping.get(min(candidates)) if candidates else min(len(pages), printed + 13)
            unit = {
                "id": f"handbook-unit-{len(units) + 1}",
                "title": info["title"],
                "pageStart": page_start,
                "printedPage": printed,
            }
            units.append(unit)
            new_group["units"].append(unit)
    split_pages_into_units(pages, units)
    data = {
        "id": "handbook",
        "title": "本科生手册",
        "subtitle": "北京理工大学 2026 年版",
        "accent": "#1B5E4A",
        "source": "2026本科生手册.pdf",
        "totalPages": len(pages),
        "groups": groups,
    }
    (DATA_DIR / "handbook.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("handbook units:", len(units), "groups:", len(groups))


ANSWER_PATTERNS = [
    re.compile(r"[（(]\s*([A-Ea-e]{1,5}|[TFtf])\s*[)）]"),
    re.compile(r"[（(]\s*([A-Ea-e]{1,5}|[TFtf])\s*(?=$|\d{1,3}\s*\.)"),
]
OPTION_PATTERN = re.compile(
    r'(?<![A-Za-z0-9])([A-Ea-e])(?=[.、]?\s*["“”‘’「」『』]?\s*[\u4e00-\u9fff《（(\d])'
)


def clean_military_pages(reader):
    lines = []
    for page in reader.pages:
        for line in (page.extract_text() or "").splitlines():
            stripped = line.strip()
            if not stripped or stripped == "BIrdT 学习社":
                continue
            if re.fullmatch(r"\d{1,3}", stripped):
                continue
            lines.append(stripped)
    return " ".join(lines)


def find_answer(raw):
    for pattern in ANSWER_PATTERNS:
        match = pattern.search(raw)
        if match:
            return match.group(1).upper(), match
    return None, None


def option_runs(text):
    matches = list(OPTION_PATTERN.finditer(text))
    runs = []
    current = []
    seen = set()
    for index, match in enumerate(matches):
        letter = match.group(1).upper()
        if letter in seen:
            if current:
                runs.append(current)
            current = []
            seen = set()
        seen.add(letter)
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        raw_option = text[match.start() : end].strip()
        body = re.sub(r"^[A-Ea-e]\s*[.、]?\s*", "", raw_option).strip()
        current.append((letter, f"{letter}. {body}" if body else letter))
    if current:
        runs.append(current)
    return runs


# The PDF text layer misplaces a few option blocks. Each entry below was checked by hand
# against the page images: the block after question 122 actually belongs to question 99.
DISPLACED_OPTIONS = {
    99: {
        "after": 122,
        "options": [
            "B. 现代化是革命和正规化建设的物质基础",
            "C. 正规化是现代化的重要保证和必要条件",
            "D. “三化”建设相互联系，相互促进，是一个整体",
        ],
    },
}


def repair_displaced_options(questions):
    by_number = {question["number"]: question for question in questions}
    for number, repair in DISPLACED_OPTIONS.items():
        question = by_number.get(number)
        source = by_number.get(repair["after"])
        if question is None or source is None:
            continue
        letters = [option[0].upper() for option in repair["options"]]
        missing = [letter for letter in question["answer"] if letter not in {o[0].upper() for o in question["options"]}]
        if letters != missing:
            continue
        fragment = source["raw"]
        if not all(option.split(". ", 1)[1][:12] in fragment for option in repair["options"]):
            continue
        question["options"].extend(repair["options"])
        question["recoveredFrom"] = repair["after"]


def parse_military_questions(text):
    section_marks = [(m.start(), m.group(1)) for m in re.finditer(r"(一、单选题|二、多选题|三、判断题)", text)]
    candidates = [(m.start(), int(m.group(1))) for m in re.finditer(r"(?<!\d)(\d{1,3})\.", text)]
    accepted = []
    expected = 1
    for position, number in candidates:
        if number < expected or number > 200:
            continue
        accepted.append((position, number))
        expected = number + 1
    questions = []
    for index, (position, number) in enumerate(accepted):
        end = accepted[index + 1][0] if index + 1 < len(accepted) else len(text)
        raw = text[position:end].strip()
        section = "单选题"
        for mark_position, mark_title in section_marks:
            if position > mark_position:
                section = mark_title[2:]
        answer, answer_match = find_answer(raw)
        display = raw
        if answer_match:
            display = display[: answer_match.start(1)] + "　" + display[answer_match.end(1) :]
        display = re.sub(r"^\d+\.\s*", "", display).strip()
        stem = display
        options = []
        leftover = ""
        if section != "判断题":
            runs = option_runs(display)
            if runs:
                first_text = runs[0][0][1]
                stem = display[: display.find(first_text)].strip()
                options = [option_text for _, option_text in runs[0]]
                last_text = runs[0][-1][1]
                leftover = display[display.find(last_text) + len(last_text) :].strip()
        warning = None
        if answer is None:
            warning = "未识别答案，请查看原文"
        questions.append(
            {
                "id": f"military-question-{number}",
                "number": number,
                "section": section,
                "stem": stem,
                "options": options,
                "answer": answer,
                "raw": raw,
                "warning": warning,
                "leftover": leftover,
            }
        )
    repair_displaced_options(questions)
    for question in questions:
        question.pop("leftover", None)
        if question["section"] == "判断题" or not question["answer"]:
            continue
        required = set(question["answer"])
        have = {option[0].upper() for option in question["options"]}
        if not required <= have:
            missing = "".join(sorted(required - have))
            question["warning"] = f"原 PDF 缺少选项 {missing}，请对照原书核对"
    return questions


def extract_military():
    reader = PdfReader(ROOT / "往年军理题库.pdf")
    text = clean_military_pages(reader)
    questions = parse_military_questions(text)
    numbers = [question["number"] for question in questions]
    missing = sorted(set(range(1, 201)) - set(numbers))
    plan = [
        ("第 1 天：单选题 1–30", 1, 30),
        ("第 2 天：单选题 31–60", 31, 60),
        ("第 3 天：单选题 61–80 + 多选题 81–90", 61, 90),
        ("第 4 天：多选题 91–120", 91, 120),
        ("第 5 天：多选题 121–150", 121, 150),
        ("第 6 天：判断题 151–180", 151, 180),
        ("第 7 天：判断题 181–200 + 总复习", 181, 200),
    ]
    group = {"id": "military-group-plan", "title": "7 天冲刺计划", "units": []}
    for day_index, (title, start, end) in enumerate(plan, start=1):
        day_questions = [q for q in questions if start <= q["number"] <= end]
        group["units"].append(
            {
                "id": f"military-day-{day_index}",
                "title": title,
                "pageStart": 1,
                "questions": day_questions,
                "content": "\n\n".join(question["raw"] for question in day_questions),
            }
        )
    data = {
        "id": "military",
        "title": "军理课",
        "subtitle": "军事理论题库（7 天后考试）",
        "accent": "#23384A",
        "source": "往年军理题库.pdf",
        "totalPages": len(reader.pages),
        "examDate": "2026-09-19",
        "missingNumbers": missing,
        "groups": [group],
    }
    (DATA_DIR / "military.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("military questions:", len(questions), "missing:", missing)


def main():
    extract_agent()
    extract_handbook()
    extract_military()


if __name__ == "__main__":
    main()
