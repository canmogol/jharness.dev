#!/usr/bin/env python3
"""Cases for scripts/flaky-report.py (spec 202): failed-then-passed tests across a run's attempts, and no retries.

    python3 -I scripts/flaky-report-test.py
"""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "flaky-report.py")


def run(*args):
    p = subprocess.run([sys.executable, "-I", SCRIPT, *args], check=False, capture_output=True, text=True)
    return p.returncode, p.stdout, p.stderr


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def report(cases):
    """A TEST-*.xml with cases {name: outcome}; outcome passed, failed, error, skipped or flaky."""
    body = []
    for name, outcome in cases.items():
        inner = {"passed": "", "failed": "<failure message=\"x\"/>", "error": "<error message=\"x\"/>",
                 "skipped": "<skipped/>", "flaky": "<flakyFailure message=\"x\"/>"}[outcome]
        body.append(f'  <testcase classname="dev.jharness.process.X" name="{name}">{inner}</testcase>')
    return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="dev.jharness.process.X">\n' + "\n".join(body) + "\n</testsuite>\n"


def attempt(root, n, cases):
    write(os.path.join(root, "earlier", f"test-reports-linux-amd64-attempt-{n}", "jharness-process", "target", "surefire-reports",
                       "TEST-dev.jharness.process.X.xml"), report(cases))


def now(root, cases):
    write(os.path.join(root, "now", "jharness-process", "target", "surefire-reports", "TEST-dev.jharness.process.X.xml"), report(cases))


def check(label, ok, detail=""):
    if not ok:
        print(f"FAIL {label}: {detail}")
        sys.exit(1)
    print(f"ok   {label}")


def main():
    with tempfile.TemporaryDirectory() as d:
        attempt(d, 1, {"flips": "failed", "erred": "error", "stays": "failed", "fine": "passed", "gone": "failed"})
        attempt(d, 3, {"flips": "passed"})  # this attempt's own upload, which the download also brings
        now(d, {"flips": "passed", "erred": "passed", "stays": "failed", "fine": "passed", "skips": "skipped"})
        code, out, err = run("report", "--earlier", os.path.join(d, "earlier"), "--now", os.path.join(d, "now"),
                             "--target", "linux-amd64", "--attempt", "3")
        check("report exits 0", code == 0, err)
        check("a failure that passes now is listed", "| `X.flips` | 1 | failed | passed |" in out, out)
        check("an error that passes now is listed", "| `X.erred` | 1 | error | passed |" in out, out)
        check("one still failing isn't", "X.stays" not in out, out)
        check("one not run now isn't", "X.gone" not in out, out)
        check("this attempt's own reports aren't an earlier attempt", "attempt 3" not in out.split("|")[0], out)
        check("each gets a warning", err.count("::warning title=Flaky test (linux-amd64)::") == 2, err)

    with tempfile.TemporaryDirectory() as d:
        attempt(d, 1, {"a": "failed"})
        now(d, {"a": "failed"})
        code, out, _ = run("report", "--earlier", os.path.join(d, "earlier"), "--now", os.path.join(d, "now"), "--attempt", "2")
        check("nothing to list says so", code == 0 and "None: no test that failed in attempt 1 passed" in out, out)

    with tempfile.TemporaryDirectory() as d:
        now(d, {"a": "passed"})
        code, out, _ = run("report", "--earlier", os.path.join(d, "missing"), "--now", os.path.join(d, "now"))
        check("a first attempt has nothing to compare", code == 0 and "No earlier attempt" in out, out)

    with tempfile.TemporaryDirectory() as d:
        now(d, {"a": "flaky"})
        code, out, _ = run("report", "--earlier", os.path.join(d, "missing"), "--now", os.path.join(d, "now"))
        check("Surefire's own reruns are named", "`X.a`: flakyFailure" in out, out)

    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, "pom.xml"), "<rerunFailingTestsCount>0</rerunFailingTestsCount>\n")
        write(os.path.join(d, ".github", "workflows", "ci.yml"), "run: mvn test -Dsurefire.rerunFailingTestsCount=0\n")
        code, _, err = run("no-retries", d)
        check("no-retries passes with reruns off", code == 0, err)
        write(os.path.join(d, "jharness-x", "pom.xml"), "  <rerunFailingTestsCount>2</rerunFailingTestsCount>\n")
        code, _, err = run("no-retries", d)
        check("no-retries fails on a pom that turns them on", code == 1 and "jharness-x/pom.xml:1" in err, err)
        os.remove(os.path.join(d, "jharness-x", "pom.xml"))
        write(os.path.join(d, ".github", "workflows", "ci.yml"), "run: mvn test -Dsurefire.rerunFailingTestsCount=3\n")
        code, _, err = run("no-retries", d)
        check("no-retries fails on a workflow that turns them on", code == 1 and ".github/workflows/ci.yml:1" in err, err)
        write(os.path.join(d, ".github", "workflows", "ci.yml"), "run: mvn test\n")
        write(os.path.join(d, ".mvn", "maven.config"), "-Dsurefire.rerunFailingTestsCount=2\n")
        code, _, err = run("no-retries", d)
        check("no-retries fails on .mvn/maven.config", code == 1 and ".mvn/maven.config:1" in err, err)
        os.remove(os.path.join(d, ".mvn", "maven.config"))
        write(os.path.join(d, "a", "b", "pom.xml"), "<rerunFailingTestsCount>3</rerunFailingTestsCount>\n")
        code, _, err = run("no-retries", d)
        check("no-retries fails on a nested pom", code == 1 and "a/b/pom.xml:1" in err, err)
        write(os.path.join(d, "a", "b", "pom.xml"), "<rerunFailingTestsCount>${n}</rerunFailingTestsCount>\n")
        code, _, err = run("no-retries", d)
        check("no-retries fails on a property value", code == 1 and "a/b/pom.xml:1" in err, err)
        os.remove(os.path.join(d, "a", "b", "pom.xml"))
        write(os.path.join(d, "target", "pom.xml"), "<rerunFailingTestsCount>3</rerunFailingTestsCount>\n")
        code, _, err = run("no-retries", d)
        check("no-retries skips build output", code == 0, err)

    code, _, err = run("no-retries", os.path.dirname(HERE))
    check("this repository turns no reruns on", code == 0, err)


if __name__ == "__main__":
    main()
