#!/usr/bin/env python3
"""Sums each module's SpotBugs report (target/spotbugsXml.xml), FindSecBugs included, into Markdown (spec 107).

CI's spotbugs job appends it to the job summary after `mvn ... com.github.spotbugs:spotbugs-maven-plugin:check`, which fails on any finding that
config/spotbugs-exclude.xml doesn't name (spec 160, D-196). The table lists the findings left after the filter.
"""
import collections
import glob
import os
import sys
import xml.etree.ElementTree as ET


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    modules = {}
    categories = collections.Counter()
    types = collections.Counter()
    for path in sorted(glob.glob(os.path.join(root, "*", "target", "spotbugsXml.xml"))):
        bugs = ET.parse(path).getroot().findall("BugInstance")
        modules[path.split(os.sep)[-3]] = len(bugs)
        for b in bugs:
            categories[b.get("category")] += 1
            types[b.get("type")] += 1
    if not modules:
        print("No SpotBugs reports found.")
        return 1
    total = sum(modules.values())
    print(f"## SpotBugs and FindSecBugs: {total} findings not in config/spotbugs-exclude.xml\n")
    if total == 0:
        print(f"None in {len(modules)} modules.")
        return 0
    print("| Category | Findings |\n| --- | --- |")
    for c, n in categories.most_common():
        print(f"| {c} | {n} |")
    print("\n| Module | Findings |\n| --- | --- |")
    for m, n in modules.items():
        print(f"| {m} | {n} |")
    print("\n| Most frequent | Findings |\n| --- | --- |")
    for t, n in types.most_common(15):
        print(f"| `{t}` | {n} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
