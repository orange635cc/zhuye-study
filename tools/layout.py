import collections
import re

import pdfplumber


def find_column_split(page):
    width = page.width
    words = [w for w in page.extract_words() if (w["x1"] - w["x0"]) < 0.45 * width]
    if not words:
        return None
    width = int(width)
    cover = collections.Counter()
    for word in words:
        for x in range(int(word["x0"]), int(word["x1"]) + 1):
            cover[x] += 1
    runs = []
    start = None
    for x in range(20, width - 20):
        if cover[x] == 0:
            if start is None:
                start = x
        elif start is not None:
            runs.append((start, x - 1))
            start = None
    if start is not None:
        runs.append((start, width - 21))
    candidates = [
        run
        for run in runs
        if run[1] - run[0] >= 8 and 0.25 * width < (run[0] + run[1]) / 2 < 0.75 * width
    ]
    if not candidates:
        return None
    widest = max(candidates, key=lambda run: run[1] - run[0])
    return (widest[0] + widest[1]) / 2


def join_words(words):
    text = ""
    for word in words:
        token = word["text"]
        if not text:
            text = token
            continue
        previous = text[-1]
        following = token[0]
        if (previous.isascii() and previous.isalnum()) and (following.isascii() and following.isalnum()):
            text += " " + token
        else:
            text += token
    return text


def page_lines(page):
    words = page.extract_words()
    if not words:
        return []
    split = find_column_split(page)
    wide = [w for w in words if (w["x1"] - w["x0"]) >= 0.45 * page.width]
    narrow = [w for w in words if w not in wide]
    if split is None:
        columns = [narrow]
    else:
        left = [w for w in narrow if (w["x0"] + w["x1"]) / 2 < split]
        right = [w for w in narrow if (w["x0"] + w["x1"]) / 2 >= split]
        columns = [left, right]
    def build(column):
        if not column:
            return []
        ordered = sorted(column, key=lambda w: (w["top"], w["x0"]))
        built = []
        current = []
        current_top = None
        for word in ordered:
            if current_top is None or abs(word["top"] - current_top) <= 3:
                current.append(word)
                current_top = word["top"] if current_top is None else current_top
            else:
                built.append((current_top, join_words(current)))
                current = [word]
                current_top = word["top"]
        if current:
            built.append((current_top, join_words(current)))
        return built
    header = build(wide)
    blocks = [build(column) for column in columns]
    top_of = [block[0][0] for block in blocks if block]
    bottom_of = [block[-1][0] for block in blocks if block]
    body = []
    for block in blocks:
        body.extend(block)
    before = []
    after = []
    for item in header:
        if top_of and item[0] < min(top_of):
            before.append(item)
        elif bottom_of and item[0] > max(bottom_of):
            after.append(item)
        else:
            before.append(item)
    ordered_lines = [text for _, text in sorted(before, key=lambda i: i[0])]
    ordered_lines.extend(text for _, text in body)
    ordered_lines.extend(text for _, text in sorted(after, key=lambda i: i[0]))
    cleaned = []
    for line in ordered_lines:
        stripped = line.strip()
        if not stripped or stripped == "BIrdT学习社":
            continue
        if re.fullmatch(r"\d{1,3}", stripped):
            continue
        cleaned.append(stripped)
    return cleaned


def extract_page_lines(path, page_numbers=None):
    result = {}
    with pdfplumber.open(path) as pdf:
        for index, page in enumerate(pdf.pages, start=1):
            if page_numbers is not None and index not in page_numbers:
                continue
            result[index] = page_lines(page)
    return result
