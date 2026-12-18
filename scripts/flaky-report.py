#!/usr/bin/env python3
"""Lists the tests that failed and then passed in the same CI run (spec 202).

Tests are never retried (no Surefire rerunFailingTestsCount), so a test that fails and then passes in one run did so
across the run's attempts: a job that was run again. The JVM tests job uploads its Surefire reports for each attempt;
on a later attempt this script compares them with the earlier attempts' and names every test that failed or erred
there and passed now. The job doesn't fail on it: the run is green, and the report says which test to fix at its cause.

    python3 -I scripts/flaky-report.py report --earlier DIR --now ROOT [--target T] [--attempt N]
    python3 -I scripts/flaky-report.py no-retries [ROOT]

report: DIR holds one folder per earlier attempt (test-reports-TARGET-attempt-N, as download-artifact writes them);
ROOT is where this attempt's */target/surefire-reports/TEST-*.xml are. Prints Markdown for the job summary and a
::warning:: line for each test; reports Surefire's own flakyFailure and flakyError entries too, should reruns ever be
turned on. no-retries fails when a pom, .mvn/ or .github/ names Surefire's reruns at all, since a rerun hides a flaky test.
"""
import argparse
import glob
import os
import re
import sys
import xml.etree.ElementTree as ET

ATTEMPT_DIR = re.compile(r"-attempt-(\d+)$")
RERUN = re.compile(r"rerunFailingTestsCount", re.IGNORECASE)
SKIP_DIRS = {".git", "target", "node_modules"}


def outcomes(root):
    """{(class, name): outcome} for every test case in the TEST-*.xml reports under root: passed, failed, error or skipped.
    Also [(class, name, kind)] for Surefire's flakyFailure and flakyError entries."""
    found, flaky = {}, []
    for path in sorted(glob.glob(os.path.join(root, "**", "TEST-*.xml"), recursive=True)):
        try:
            suite = ET.parse(path).getroot()
        except ET.ParseError:
            continue
        for case in suite.iter("testcase"):
            key = (case.get("classname") or "", case.get("name") or "")
            if case.find("failure") is not None:
                outcome = "failed"
            elif case.find("error") is not None:
                outcome = "error"
            elif case.find("skipped") is not None:
                outcome = "skipped"
            else:
                outcome = "passed"
            # The same case in two reports (a module's tests run twice, as the pnpm and npm 9 cases are): a failure wins.
            if found.get(key) not in ("failed", "error"):
                found[key] = outcome
            for kind in ("flakyFailure", "flakyError"):
                if case.find(kind) is not None:
                    flaky.append((key[0], key[1], kind))
    return found, flaky


def earlier_attempts(earlier, attempt):
    """[(n, folder)] of the earlier attempts' report folders, oldest first; this attempt's own folder is left out."""
    out = []
    if not earlier or not os.path.isdir(earlier):
        return out
    for name in sorted(os.listdir(earlier)):
        m = ATTEMPT_DIR.search(name)
        path = os.path.join(earlier, name)
        if m and os.path.isdir(path) and (attempt is None or int(m.group(1)) < attempt):
            out.append((int(m.group(1)), path))
    return sorted(out)


def flakes(earlier, now, attempt=None):
    """[(class, name, attempt, outcome then)]: each test that failed or erred in an earlier attempt and passed now."""
    current, _ = outcomes(now)
    out = {}
    for n, folder in earlier_attempts(earlier, attempt):
        before, _ = outcomes(folder)
        for key, outcome in before.items():
            if outcome in ("failed", "error") and current.get(key) == "passed":
                out[key] = (key[0], key[1], n, outcome)
    return [out[k] for k in sorted(out)]


def short(cls):
    return cls.rsplit(".", 1)[-1]


def report(args):
    found = flakes(args.earlier, args.now, args.attempt)
    _, surefire = outcomes(args.now)
    where = f" ({args.target})" if args.target else ""
    lines = [f"## Tests that failed, then passed{where}", ""]
    attempts = earlier_attempts(args.earlier, args.attempt)
    if not attempts:
        lines.append("No earlier attempt's test reports in this run, so nothing to compare.")
    elif not found and not surefire:
        lines.append(f"None: no test that failed in attempt {', '.join(str(n) for n, _ in attempts)} passed in this one.")
    if found:
        lines += ["Each failed in an earlier attempt of this run and passed when the job ran again. A pass on a rerun is not a "
                  "fix: find the cause (spec 202).", "", "| Test | Failed in attempt | As | Now |", "| --- | --- | --- | --- |"]
        lines += [f"| `{short(c)}.{n}` | {a} | {o} | passed |" for c, n, a, o in found]
    if surefire:
        lines += ["", "Surefire reran these, which spec 202 forbids (`no-retries`):", ""]
        lines += [f"- `{short(c)}.{n}`: {k}" for c, n, k in surefire]
    print("\n".join(lines))
    for c, n, a, o in found:
        print(f"::warning title=Flaky test{where}::{c}.{n} {o} in attempt {a} and passed in this one; fix its cause (spec 202)",
              file=sys.stderr)
    return 0


def no_retries(args):
    """Fails on any mention of Surefire's rerunFailingTestsCount, whatever its value or form: in every pom.xml at any
    depth, in .mvn/ and in every file under .github/ (workflows, actions, the Maven settings CI installs). Nothing needs
    to name it, since reruns are off by default, so the lint doesn't try to read values."""
    root = args.root
    paths = []
    for top, only_poms in ((root, True), (os.path.join(root, ".mvn"), False), (os.path.join(root, ".github"), False)):
        for folder, dirs, files in os.walk(top):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            paths += [os.path.join(folder, f) for f in files if f == "pom.xml" or not only_poms]
    bad = []
    for path in sorted(set(paths)):
        with open(path, encoding="utf-8", errors="replace") as f:
            for i, line in enumerate(f, 1):
                if RERUN.search(line):
                    bad.append(f"{os.path.relpath(path, root)}:{i}: {line.strip()}")
    for b in bad:
        print(f"{b}\n  names Surefire's reruns; a rerun hides a flaky test instead of fixing it (spec 202)", file=sys.stderr)
    return 1 if bad else 0


def main(argv):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("report")
    r.add_argument("--earlier", required=True)
    r.add_argument("--now", required=True)
    r.add_argument("--target")
    r.add_argument("--attempt", type=int)
    n = sub.add_parser("no-retries")
    n.add_argument("root", nargs="?", default=".")
    args = p.parse_args(argv)
    return report(args) if args.cmd == "report" else no_retries(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
