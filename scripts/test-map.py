#!/usr/bin/env python3
"""Which of the original's tests have a counterpart here: scripts/test-map.py [MODULE...] [--missing]

A counterpart has the Java method's name inside describe("JavaTestClass"), or is listed in test/not-ported.md.
"""
import glob, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
names = {}
for f in glob.glob(ROOT + "/test/**/*.test.ts", recursive=True):
    text = open(f).read()
    parts = re.split(r'describe(?:\.\w+(?:\((?:[^()]|\([^()]*\))*\))?)?\("([A-Z]\w*Test)\b', text)
    for cls, body in zip(parts[1::2], parts[2::2]):
        names.setdefault(cls, set()).update(re.findall(r'\btest(?:\.\w+(?:\([^)]*\))?)*\(\s*"(\w+)', body))
        # A table of cases, whose first has the Java test's name.
        names[cls].update(re.findall(r'\btest\.each\(\[\["(\w+)"', body))
skipped = set(re.findall(r"`(\w+\.\w+)`", open(ROOT + "/test/not-ported.md").read()))
total = done = 0
for pom in sorted(glob.glob(ROOT + "/third_party/jharness/jharness-*/pom.xml")):
    module = os.path.basename(os.path.dirname(pom))[9:]
    if args and module not in args: continue
    n = d = 0; missing = []
    for f in sorted(glob.glob(os.path.dirname(pom) + "/src/test/java/**/*.java", recursive=True)):
        cls = os.path.basename(f)[:-5]
        for t in re.findall(r"@(?:Test|ParameterizedTest|RepeatedTest|TestFactory|FuzzTest)\b(?:[^;{}]|\{[^}]*\})*?\bvoid\s+(\w+)\s*\(", open(f).read()):
            n += 1
            if t in names.get(cls, ()) or f"{cls}.{t}" in skipped or f"{cls}.all" in skipped: d += 1
            else: missing.append(f"{cls}.{t}")
    total += n; done += d
    print(f"{module:14} {d:5} of {n:5}")
    if "--missing" in sys.argv: print("".join(f"    {m}\n" for m in missing), end="")
print(f"{'all':14} {done:5} of {total:5}")
