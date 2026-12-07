#!/usr/bin/env python3
"""Sums each module's JaCoCo report (target/site/jacoco/jacoco.csv) into one Markdown table (spec 103).

CI appends it to the job summary; run it after `mvn -Pcoverage install`. Coverage is a report, not a gate.
"""
import csv
import glob
import os
import sys


def pct(covered, missed):
    total = covered + missed
    return "—" if total == 0 else f"{100 * covered / total:.1f}%"


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    rows = []
    totals = [0, 0, 0, 0]
    for path in sorted(glob.glob(os.path.join(root, "*/target/site/jacoco/jacoco.csv"))):
        module = os.path.relpath(path, root).split(os.sep)[0]
        lm = lc = bm = bc = 0
        with open(path, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                lm += int(r["LINE_MISSED"])
                lc += int(r["LINE_COVERED"])
                bm += int(r["BRANCH_MISSED"])
                bc += int(r["BRANCH_COVERED"])
        rows.append((module, pct(lc, lm), pct(bc, bm)))
        for i, v in enumerate((lc, lm, bc, bm)):
            totals[i] += v
    if not rows:
        sys.exit("no jacoco.csv found; run mvn -Pcoverage install first")
    print("### Test coverage\n")
    print("| Module | Lines | Branches |")
    print("| --- | --- | --- |")
    for m, lines, branches in rows:
        print(f"| {m} | {lines} | {branches} |")
    print(f"| **All** | **{pct(totals[0], totals[1])}** | **{pct(totals[2], totals[3])}** |")


if __name__ == "__main__":
    main()
