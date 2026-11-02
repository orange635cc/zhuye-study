import io, json, re, os, sys
sys.stdout.reconfigure(encoding="utf-8")
END = tuple("\u3002\uff01\uff1f\u2026\u201d\u300d\u300f\uff09\u3011\u300b!?\uff1b")
def stats(folder, name):
    b = json.load(io.open(os.path.join(folder, name + ".json"), encoding="utf-8"))
    lines = []
    for g in b["groups"]:
        for u in g["units"]:
            lines += [l.strip() for l in u["content"].split("\n") if l.strip()]
    chars = sum(len(re.sub(r"\s+", "", l)) for l in lines)
    short = sum(1 for l in lines if len(l) <= 46)
    mid = sum(1 for l in lines if len(l) > 46 and not l.endswith(END))
    return chars, len(lines), short, mid
for name in ["agent", "handbook"]:
    print("==", name)
    for label, folder in [("\u6539\u524d", "_bak_data"), ("\u6539\u540e", os.path.join("public", "data"))]:
        c, n, short, mid = stats(folder, name)
        print("  %s  \u5b57\u7b26 %7d  \u884c %6d  \u77ed\u884c %.0f%%  \u65ad\u53e5\u4e2d %5d (%.0f%%)" % (label, c, n, 100.0 * short / n, mid, 100.0 * mid / n))
