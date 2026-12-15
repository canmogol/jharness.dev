#!/usr/bin/env python3
"""Fails when a test that needs the OS sandbox was skipped (spec 193, D-225).

The real-process tests skip with assumeTrue(sandbox.available(), "no OS sandbox here: ...") where no sandbox works.
Linux and macOS CI runners have one, so a skip there means the security checks didn't run. Run after the JVM tests:

    python3 -I scripts/sandbox-skips.py .
"""
import glob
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


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    found = skips(root)
    for cls, name, reason in found:
        print(f"::error::{cls}.{name} skipped: {reason}")
    if found:
        sys.exit(f"{len(found)} test(s) that need the OS sandbox were skipped on a runner that has one")
    print("no sandbox test was skipped")


if __name__ == "__main__":
    main()
