#!/usr/bin/env python3
"""Lists the tests that failed and then passed in the same CI run (spec 202).

Tests are never retried (no --retry, no --rerun-each, no retry: on a test), so a test that fails and then passes in one
run did so across the run's attempts: a job that was run again. Each tests job uploads its JUnit report for each attempt;
on a later attempt this script compares it with the earlier attempts' and names every test that failed there and passed
now. The job doesn't fail on it: the run is green, and the report says which test to fix at its cause.

    python3 -I scripts/flaky-report.py report --earlier DIR --now ROOT [--target T] [--attempt N]
    python3 -I scripts/flaky-report.py no-retries [ROOT]

report: DIR holds one folder per earlier attempt (test-reports-TARGET-PART-attempt-N, as download-artifact writes them);
ROOT is where this attempt's TEST-*.xml are. Prints Markdown for the job summary and a ::warning:: line for each test.
no-retries fails when a workflow, a script, package.json, bunfig.toml or a test asks Bun to run a test again, since a
rerun hides a flaky test.
"""
import argparse
import glob
import os
import re
import sys
import xml.etree.ElementTree as ET

ATTEMPT_DIR = re.compile(r"-attempt-(\d+)$")
# Bun's flags, and in bunfig.toml or on a test its settings, whatever their value: nothing needs to name one.
FLAG = re.compile(r"^(?!.*\bcurl\b).*--(retry|rerun-each)\b")  # curl has a --retry of its own
SETTING = re.compile(r"^\s*(retry|rerunEach)\s*=", re.M)
OPTION = re.compile(r"\b(retry|repeats)\s*:\s*\d")
SELF = {"flaky-report.py", "flaky-report-test.py"}


def outcomes(root):
    """{(file, describe, name): outcome} for every test in the TEST-*.xml reports under root: passed, failed or skipped."""
    found = {}
    for path in sorted(glob.glob(os.path.join(root, "**", "TEST-*.xml"), recursive=True)):
        try:
            suite = ET.parse(path).getroot()
        except ET.ParseError:
            continue
        for case in suite.iter("testcase"):
            key = (case.get("file") or "", case.get("classname") or "", case.get("name") or "")
            if case.find("failure") is not None or case.find("error") is not None:
                outcome = "failed"
            elif case.find("skipped") is not None:
                outcome = "skipped"
            else:
                outcome = "passed"
            # The same test in two reports (the pnpm and npm cases run again with another version): a failure wins.
            if found.get(key) != "failed":
                found[key] = outcome
    return found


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
    """[(test, attempt)]: each test that failed in an earlier attempt and passed now."""
    current, out = outcomes(now), {}
    for n, folder in earlier_attempts(earlier, attempt):
        for key, outcome in outcomes(folder).items():
            if outcome == "failed" and current.get(key) == "passed":
                out[key] = n
    return sorted(out.items())


def title(key):
    file, describe, name = key
    return f"{file}: {describe + ' > ' if describe else ''}{name}"


def report(args):
    found = flakes(args.earlier, args.now, args.attempt)
    where = f" ({args.target})" if args.target else ""
    lines = [f"## Tests that failed, then passed{where}", ""]
    attempts = earlier_attempts(args.earlier, args.attempt)
    if not attempts:
        lines.append("No earlier attempt's test reports in this run, so nothing to compare.")
    elif not found:
        lines.append(f"None: no test that failed in attempt {', '.join(str(n) for n, _ in attempts)} passed in this one.")
    else:
        lines += ["Each failed in an earlier attempt of this run and passed when the job ran again. A pass on a rerun is not a "
                  "fix: find the cause (spec 202).", "", "| Test | Failed in attempt |", "| --- | --- |"]
        lines += [f"| {title(k).replace('|', '/')} | {n} |" for k, n in found]
    print("\n".join(lines))
    for k, n in found:
        print(f"::warning title=Flaky test{where}::{title(k)} failed in attempt {n} and passed in this one; fix its cause (spec 202)",
              file=sys.stderr)
    return 0


def no_retries(args):
    """Fails on any way to have Bun run a test again: its flags in .github/, scripts/ and package.json, its settings in
    bunfig.toml, and the option on a test under test/."""
    root, bad = args.root, []

    def look(path, *patterns):
        with open(path, encoding="utf-8", errors="replace") as f:
            for i, line in enumerate(f, 1):
                if any(p.search(line) for p in patterns):
                    bad.append(f"{os.path.relpath(path, root)}:{i}: {line.strip()}")

    for top, patterns in ((".github", [FLAG]), ("scripts", [FLAG]), ("test", [FLAG, OPTION])):
        for folder, dirs, files in os.walk(os.path.join(root, top)):
            dirs[:] = sorted(d for d in dirs if d != "node_modules")
            for f in sorted(files):
                if f not in SELF and (top != "test" or f.endswith(".ts")):
                    look(os.path.join(folder, f), *patterns)
    for name in ("package.json", "bunfig.toml", "build.sh"):
        if os.path.isfile(os.path.join(root, name)):
            look(os.path.join(root, name), FLAG, SETTING)
    for b in bad:
        print(f"{b}\n  has Bun run a test again; a rerun hides a flaky test instead of fixing it (spec 202)", file=sys.stderr)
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
