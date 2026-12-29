#!/usr/bin/env python3
"""What the parts of a CI run's tests did, from Bun's JUnit reports (spec 240).

CI runs the tests in parts (bun test --shard=I/N --timings=scripts/test-times-$RUNNER_OS.json): Bun shares out every file under
test/ by the time each took, and takes a file it has no time for as well, so a new file is never left out.

  test-files.py ran REPORTS [ROOT]    fails unless the reports under REPORTS, of all parts together, hold every
                                      *.test.ts under ROOT/test and at least one test of each
  test-files.py skipped REPORTS       names every test that was skipped, as Markdown: a check skipped for want of a tool is seen
  test-files.py skips REPORTS TARGET [LIST]
                                      fails on a test that was skipped on this target (linux-amd64) and isn't in the list
                                      (scripts/test-skips.json), and on an entry there whose test ran here or isn't there any more
  test-files.py nightly REPORTS [LIST]
                                      fails unless every test ran that the list says the nightly run has ("nightly": true)
  test-files.py contained INSIDE OUTSIDE FOLDER...
                                      fails unless every test under these folders that ran OUTSIDE also ran INSIDE, a
                                      container: one that is skipped or missing only there would leave a hole nobody sees
  test-files.py times REPORTS         prints a system's test-times file from the reports of a whole run, for a better share
"""
import glob
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIPS = os.path.join(ROOT, "scripts", "test-skips.json")
SYSTEMS = ("linux", "linux-amd64", "linux-aarch64", "macos", "macos-aarch64")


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


def named(case):
    return f"{case.get('file')}: {case.get('classname') + ' > ' if case.get('classname') else ''}{case.get('name')}"


def skipped(folder):
    lines = []
    for root in reports(folder):
        for case in root.iter("testcase"):
            if case.find("skipped") is not None:
                lines.append("- " + named(case))
    print(f"### Skipped tests: {len(lines)}\n")
    print("\n".join(sorted(lines)))
    return 0


def last_attempts(folder):
    """The reports of each part's last attempt: what an earlier one skipped for want of a tool says nothing about this one."""
    last, attempt = {}, re.compile(r"-attempt-(\d+)(?=/)")
    for p in sorted(glob.glob(os.path.join(folder, "**", "TEST-*.xml"), recursive=True)):
        m = attempt.search(p)
        n, part = (int(m.group(1)), attempt.sub("", p)) if m else (0, p)
        if n >= last.get(part, (-1, ""))[0]:
            last[part] = (n, p)
    if not last:
        raise SystemExit(f"test-files: no TEST-*.xml under {folder}")
    return [ET.parse(p).getroot() for _, p in last.values()]


def covers(entry, test):
    """Whether an entry names this test: itself, a describe block around it, or its file."""
    return test == entry or test.startswith(entry + (" > " if ": " in entry else ": "))


def skip_list(path):
    """[(systems, tests, nightly)], after a look at whether the list keeps to its own rules."""
    with open(path, encoding="utf-8") as f:
        entries = [(e.get("systems") or [], (e.get("reason") or "").strip(), e.get("tests") or [], e.get("nightly") is True) for e in json.load(f)]
    wrong, where = [], {}
    for systems, reason, tests, _ in entries:
        if not reason:
            wrong.append(f"no reason is given for {', '.join(tests)}")
        if not systems or not set(systems) <= set(SYSTEMS) or not tests:
            wrong.append(f"an entry needs tests, and systems out of {', '.join(SYSTEMS)}: {reason}")
        for t in tests:
            where.setdefault(t, set()).update(s.split("-")[0] for s in systems)
    for t in where:
        # An attack that no system tries is a hole that a reason doesn't close.
        if t.startswith("test/security/") and len(set().union(*(where[o] for o in where if covers(o, t) or covers(t, o)))) > 1:
            wrong.append(f"{t} is a security test, and may not be skipped on both Linux and macOS")
    if wrong:
        raise SystemExit("\n".join(f"::error::{path}: {w}" for w in wrong))
    return [(systems, tests, nightly) for systems, _, tests, nightly in entries]


def skips(folder, target, path=SKIPS):
    here = [t for systems, tests, _ in skip_list(path) if any(target == s or target.startswith(s + "-") for s in systems) for t in tests]
    left, went, bad = set(), set(), []
    for root in last_attempts(folder):
        for case in root.iter("testcase"):
            (went if case.find("skipped") is None else left).add(named(case))
    for t in sorted(left):
        if not any(covers(e, t) for e in here):
            bad.append(f"{t} was skipped on {target}, and {os.path.basename(path)} has no reason for that")
    for e in here:
        ran_here = sorted(t for t in went if covers(e, t))
        if ran_here:
            bad.append(f"{ran_here[0]} ran on {target}, and {os.path.basename(path)} says that it is skipped there")
        elif not any(covers(e, t) for t in left):
            bad.append(f"{e} is in {os.path.basename(path)}, and no test on {target} has that name")
    for b in bad:
        print("::error::" + b)
    if not bad:
        print(f"test-files: all {len(left)} tests skipped on {target} have their reason in {os.path.basename(path)}")
    return 1 if bad else 0


def nightly(folder, path=SKIPS):
    wanted = [t for _, tests, at_night in skip_list(path) if at_night for t in tests]
    if not wanted:
        raise SystemExit(f"test-files: {path} has no test for the nightly run")
    cases, bad = [(named(c), c.find("skipped") is None) for root in reports(folder) for c in root.iter("testcase")], []
    for e in wanted:
        mine = [(t, ok) for t, ok in cases if covers(e, t)]
        if not mine:
            bad.append(f"{e} isn't in the reports")
        bad += [f"{t} was skipped, and the nightly run is there for it" for t, ok in mine if not ok]
    for b in sorted(set(bad)):
        print("::error::" + b)
    if not bad:
        print(f"test-files: all of the {len(wanted)} entries for the nightly run ran")
    return 1 if bad else 0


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
    if len(argv) in (3, 4) and argv[0] == "skips":
        return skips(*argv[1:])
    if len(argv) in (2, 3) and argv[0] == "nightly":
        return nightly(*argv[1:])
    if len(argv) in (2, 3) and argv[0] == "ran":
        return ran(*argv[1:])
    if len(argv) == 2 and argv[0] in ("skipped", "times"):
        return {"skipped": skipped, "times": times}[argv[0]](argv[1])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
