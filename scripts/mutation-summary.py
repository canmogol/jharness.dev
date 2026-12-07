#!/usr/bin/env python3
"""Sums each module's PIT report (target/pit-reports/mutations.csv) into one Markdown table (spec 103).

A mutant is a small planted bug, such as a flipped condition. Killed means a test failed because of it; survived means
no test noticed; no coverage means no test ran that line.
"""
import csv
import glob
import os
import sys

KILLED = {"KILLED", "TIMED_OUT", "MEMORY_ERROR", "RUN_ERROR"}


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    paths = sorted(glob.glob(os.path.join(root, "*/target/pit-reports/mutations.csv")))
    if not paths:
        print("### Mutation testing\n\nNo report: the run stopped before PIT wrote one.")
        return
    print("### Mutation testing\n")
    print("| Module | Mutants | Killed | Survived | No coverage | Score |")
    print("| --- | --- | --- | --- | --- | --- |")
    for path in paths:
        module = os.path.relpath(path, root).split(os.sep)[0]
        counts = {"killed": 0, "survived": 0, "none": 0}
        with open(path, encoding="utf-8") as f:
            for row in csv.reader(f):
                if len(row) < 6:
                    continue
                status = row[5]
                if status in KILLED:
                    counts["killed"] += 1
                elif status == "NO_COVERAGE":
                    counts["none"] += 1
                else:
                    counts["survived"] += 1
        total = sum(counts.values())
        score = f"{100 * counts['killed'] / total:.0f}%" if total else "—"
        print(f"| {module} | {total} | {counts['killed']} | {counts['survived']} | {counts['none']} | {score} |")


if __name__ == "__main__":
    main()
