#!/usr/bin/env python3
"""What the parts of a CI run's tests did, from Bun's JUnit reports (spec 240).

CI runs the tests in parts (bun test --shard=I/N --timings=scripts/test-times-$RUNNER_OS.json): Bun shares out every file under
test/ by the time each took, and takes a file it has no time for as well, so a new file is never left out.

  test-files.py ran REPORTS [ROOT]    fails unless the reports under REPORTS, of all parts together, hold every
                                      *.test.ts under ROOT/test and at least one test of each
  test-files.py skipped REPORTS       names every test that was skipped, as Markdown: a check skipped for want of a tool is seen
  test-files.py contained INSIDE OUTSIDE FOLDER...
                                      fails unless every test under these folders that ran OUTSIDE also ran INSIDE, a
                                      container: one that is skipped or missing only there would leave a hole nobody sees
  test-files.py times REPORTS         prints a system's test-times file from the reports of a whole run, for a better share
"""
import glob
import json
import os
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def reports(folder):
    paths = sorted(glob.glob(os.path.join(folder, "**", "TEST-*.xml"), recursive=True))
    if not paths:
        raise SystemExit(f"test-files: no TEST-*.xml under {folder}")
    return [ET.parse(p).getroot() for p in paths]


def files(roots):
    """{file: (tests, milliseconds)} of the reports; the most of each where a file is in several."""
    out = {}
    for root in roots:
        for s in root.findall("testsuite"):
            tests, ms = out.get(s.get("file"), (0, 0))
            out[s.get("file")] = (max(tests, int(s.get("tests", "0"))), max(ms, round(float(s.get("time", "0")) * 1000)))
    return out


def ran(folder, root=ROOT):
    there = {os.path.relpath(p, root).replace(os.sep, "/") for p in glob.glob(os.path.join(root, "test", "**", "*.test.ts"), recursive=True)}
    if not there:
        raise SystemExit(f"test-files: no test files under {root}/test")
    done = {f for f, (tests, _) in files(reports(folder)).items() if tests > 0}
    missing = sorted(there - done)
    for f in missing:
        print(f"::error::{f} ran in no part of the tests")
    if not missing:
        print(f"test-files: all {len(there)} test files ran")
    return 1 if missing else 0


def skipped(folder):
    lines = []
    for root in reports(folder):
        for case in root.iter("testcase"):
            if case.find("skipped") is not None:
                lines.append(f"- {case.get('file')}: {case.get('classname') + ' > ' if case.get('classname') else ''}{case.get('name')}")
    print(f"### Skipped tests: {len(lines)}\n")
    print("\n".join(sorted(lines)))
    return 0


def ran_cases(folder, under):
    """The tests under some folders that ran, with those in both a skipped and a passed form (a part run twice) as run."""
    out = set()
    for root in reports(folder):
        for case in root.iter("testcase"):
            if case.find("skipped") is None and any(case.get("file").startswith(u.rstrip("/") + "/") for u in under):
                out.add((case.get("file"), case.get("classname") or "", case.get("name")))
    return out


def contained(inside, outside, *under):
    want, have = ran_cases(outside, under), ran_cases(inside, under)
    for u in under:
        if not any(f.startswith(u.rstrip("/") + "/") for f, _, _ in want):
            raise SystemExit(f"test-files: no test under {u} ran outside, so there is nothing to compare with")
    missing = sorted(want - have)
    for f, c, n in missing:
        print(f"::error::{f}: {c + ' > ' if c else ''}{n} ran outside the container and not in it")
    if not missing:
        print(f"test-files: all {len(want)} tests under {', '.join(under)} that ran outside ran in the container too")
    return 1 if missing else 0


def times(folder):
    print(json.dumps({"version": 1, "files": {f: ms for f, (_, ms) in sorted(files(reports(folder)).items())}}, indent=2))
    return 0


def main(argv):
    if len(argv) >= 4 and argv[0] == "contained":
        return contained(*argv[1:])
    if len(argv) in (2, 3) and argv[0] == "ran":
        return ran(*argv[1:])
    if len(argv) == 2 and argv[0] in ("skipped", "times"):
        return {"skipped": skipped, "times": times}[argv[0]](argv[1])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
