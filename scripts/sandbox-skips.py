#!/usr/bin/env python3
"""Fails when a test that needs the OS sandbox was skipped (spec 193, D-225).

The real-process tests skip with assumeTrue(sandbox.available(), "no OS sandbox here: ...") where no sandbox works.
Linux and macOS CI runners have one, so a skip there means the security checks didn't run. With no reports at all, or a
module that has tests but no reports, it fails too: a gate that reads nothing passes nothing. Run after the JVM tests:

    python3 -I scripts/sandbox-skips.py .

Spec 220: the native smoke's lines too, which are JSON objects with a check, a status and a detail:

    python3 -I scripts/sandbox-skips.py --smoke FILE
"""
import glob
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

# The reasons the sandbox tests give when no sandbox works; other skips (a missing tool, an old macOS) are not this.
NO_SANDBOX = re.compile(r"no OS sandbox|needs the OS sandbox$")


def skips(root):
    """Each skipped test case whose reason names the sandbox: (class, name, reason)."""
    found = []
    pattern = os.path.join(root, "**", "target", "surefire-reports", "TEST-*.xml")
    for path in sorted(glob.glob(pattern, recursive=True)):
        for case in ET.parse(path).getroot().iter("testcase"):
            s = case.find("skipped")
            if s is None:
                continue
            reason = (s.get("message") or s.text or "").strip()
            if NO_SANDBOX.search(reason):
                found.append((case.get("classname"), case.get("name"), reason[:300]))
    return found


def missing_reports(root):
    """Each module with test classes but no TEST-*.xml report, so its tests didn't run or the reports moved (review R5)."""
    missing = []
    for pom in sorted(glob.glob(os.path.join(root, "*", "pom.xml"))):
        module = os.path.dirname(pom)
        tests = glob.glob(os.path.join(module, "src", "test", "java", "**", "*Test.java"), recursive=True)
        reports = glob.glob(os.path.join(module, "target", "surefire-reports", "TEST-*.xml"))
        if tests and not reports:
            missing.append(os.path.basename(module))
    return missing


def smoke_skips(path):
    """Each skipped check of a smoke run whose detail names the sandbox, and how many security checks there were."""
    found = []
    checks = 0
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if not isinstance(r, dict) or not str(r.get("check", "")).startswith("security "):
                continue
            checks += 1
            if r.get("status") == "skip" and NO_SANDBOX.search(str(r.get("detail", ""))):
                found.append((r["check"], str(r["detail"])[:300]))
    return found, checks


def smoke(path):
    found, checks = smoke_skips(path)
    if not checks:
        sys.exit(f"{path} has no security check: the smoke didn't run them, or its output changed")
    for name, reason in found:
        print(f"::error::{name} skipped: {reason}")
    if found:
        sys.exit(f"{len(found)} check(s) that need the OS sandbox were skipped on a runner that has one")
    print("no sandbox check was skipped")


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--smoke":
        smoke(sys.argv[2])
        return
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    if not glob.glob(os.path.join(root, "**", "target", "surefire-reports", "TEST-*.xml"), recursive=True):
        sys.exit(f"no TEST-*.xml report under {root}: run the tests first, or the reports moved")
    missing = missing_reports(root)
    for m in missing:
        print(f"::error::{m} has tests but no TEST-*.xml report")
    if missing:
        sys.exit(f"{len(missing)} module(s) with tests have no reports, so no skip in them can be seen")
    found = skips(root)
    for cls, name, reason in found:
        print(f"::error::{cls}.{name} skipped: {reason}")
    if found:
        sys.exit(f"{len(found)} test(s) that need the OS sandbox were skipped on a runner that has one")
    print("no sandbox test was skipped")


if __name__ == "__main__":
    main()
