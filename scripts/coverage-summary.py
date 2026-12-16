#!/usr/bin/env python3
"""Sums each module's JaCoCo report (target/site/jacoco/jacoco.csv) into one Markdown table (spec 103).

CI appends it to the job summary; run it after `mvn -Pcoverage install`. Coverage per module is a report, not a gate.

Spec 193 (D-225): with `--floors FILE`, it also reads the aggregate report (jharness-testkit's, over every module's tests)
and fails when a package in FILE, with its subpackages, covers fewer lines than its floor. The floors are the measured
level minus a small margin: they catch drops, not set targets.
"""
import csv
import glob
import os
import sys

AGGREGATE = os.path.join("jharness-testkit", "target", "site", "jacoco-aggregate", "jacoco.csv")


def read_floors(path):
    """{package: percent} from lines of `package percent`; # starts a comment."""
    floors = {}
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            parts = line.split()
            if len(parts) != 2:
                sys.exit(f"{path}:{n}: expected `package percent`")
            floors[parts[0]] = float(parts[1])
    return floors


def package_lines(csv_path, package):
    """(covered, missed) lines of `package` and its subpackages in a JaCoCo CSV."""
    covered = missed = 0
    with open(csv_path, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            p = r["PACKAGE"]
            if p == package or p.startswith(package + "."):
                covered += int(r["LINE_COVERED"])
                missed += int(r["LINE_MISSED"])
    return covered, missed


def check_floors(root, floors_path):
    """Prints the floors table; returns the packages below their floor."""
    path = os.path.join(root, AGGREGATE)
    if not os.path.exists(path):
        sys.exit(f"no {AGGREGATE}; run mvn -Pcoverage verify (or install) on the whole build first")
    below = []
    print("\n### Coverage floors (all modules' tests)\n")
    print("| Package | Lines | Floor |")
    print("| --- | --- | --- |")
    for package, floor in sorted(read_floors(floors_path).items()):
        covered, missed = package_lines(path, package)
        if covered + missed == 0:
            below.append(f"{package}: no lines in the report")
            print(f"| {package} | — | {floor:.1f}% |")
            continue
        level = 100 * covered / (covered + missed)
        print(f"| {package} | {level:.1f}% | {floor:.1f}% |")
        if level < floor:
            below.append(f"{package}: {level:.1f}% of lines, below its floor of {floor:.1f}%")
    return below


def pct(covered, missed):
    total = covered + missed
    return "—" if total == 0 else f"{100 * covered / total:.1f}%"


def main():
    args = sys.argv[1:]
    floors = None
    if "--floors" in args:
        i = args.index("--floors")
        if i + 1 >= len(args):
            sys.exit("--floors needs a file")
        floors = args[i + 1]
        del args[i:i + 2]
    root = args[0] if args else "."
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
    if floors:
        below = check_floors(root, floors)
        for b in below:
            print(f"::error::coverage dropped: {b}", file=sys.stderr)
        if below:
            sys.exit(1)


if __name__ == "__main__":
    main()
