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


def report(cases, file="test/x.test.ts"):
    """A JUnit report as Bun writes it, with cases {name: outcome}; outcome passed, failed or skipped."""
    inner = {"passed": "", "failed": "<failure type=\"AssertionError\" />", "skipped": "<skipped />"}
    body = "\n".join(f'<testcase name="{n}" classname="XTest" file="{file}">{inner[o]}</testcase>' for n, o in cases.items())
    return (f'<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test"><testsuite name="{file}" file="{file}">'
            f'<testsuite name="XTest" file="{file}">\n{body}\n</testsuite></testsuite></testsuites>\n')


def attempt(root, n, cases, **more):
    write(os.path.join(root, "earlier", f"test-reports-linux-amd64-1-attempt-{n}", "TEST-1.xml"), report(cases, **more))


def now(root, cases, **more):
    write(os.path.join(root, "now", "TEST-1.xml"), report(cases, **more))


def check(label, ok, detail=""):
    if not ok:
        print(f"FAIL {label}: {detail}")
        sys.exit(1)
    print(f"ok   {label}")


def main():
    with tempfile.TemporaryDirectory() as d:
        attempt(d, 1, {"flips": "failed", "stays": "failed", "fine": "passed", "gone": "failed", "skips": "failed"})
        attempt(d, 3, {"flips": "passed"})  # this attempt's own upload, which the download also brings
        now(d, {"flips": "passed", "stays": "failed", "fine": "passed", "skips": "skipped"})
        code, out, err = run("report", "--earlier", os.path.join(d, "earlier"), "--now", os.path.join(d, "now"),
                             "--target", "linux-amd64", "--attempt", "3")
        check("report exits 0", code == 0, err)
        check("a failure that passes now is listed", "| test/x.test.ts: XTest > flips | 1 |" in out, out)
        for name in ("stays", "fine", "gone", "skips"):
            check(f"{name} isn't listed", f"> {name}" not in out, out)
        check("each gets a warning", err.count("::warning title=Flaky test (linux-amd64)::") == 1, err)

    with tempfile.TemporaryDirectory() as d:
        attempt(d, 1, {"same name": "failed"}, file="test/a.test.ts")
        now(d, {"same name": "passed"}, file="test/b.test.ts")
        code, out, _ = run("report", "--earlier", os.path.join(d, "earlier"), "--now", os.path.join(d, "now"), "--attempt", "2")
        check("a test of the same name in another file is another test", code == 0 and "None: no test that failed in attempt 1 passed" in out, out)

    with tempfile.TemporaryDirectory() as d:
        now(d, {"a": "passed"})
        code, out, _ = run("report", "--earlier", os.path.join(d, "missing"), "--now", os.path.join(d, "now"))
        check("a first attempt has nothing to compare", code == 0 and "No earlier attempt" in out, out)

    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, ".github", "workflows", "ci.yml"), "run: bun test ./test\n")
        write(os.path.join(d, "test", "a.test.ts"), 'on("model.retry", { attempt: 2 });\n')
        write(os.path.join(d, "package.json"), "{}\n")
        code, _, err = run("no-retries", d)
        check("no-retries passes when nothing asks for a rerun", code == 0, err)
        for rel, text in [
            (".github/workflows/ci.yml", "run: bun test --retry=2 ./test\n"),
            (".github/workflows/ci.yml", "run: bun test --rerun-each 3 ./test\n"),
            (".github/actions/x/action.yml", "  run: bun test --retry 2\n"),
            ("scripts/x.sh", "bun test --retry=1\n"),
            ("package.json", '{"scripts": {"test": "bun test --retry=1"}}\n'),
            ("bunfig.toml", "retry = 3\n"),
            ("test/a.test.ts", 'test("a", () => {}, { retry: 3 });\n'),
            ("test/a.test.ts", 'test("a", () => {}, { repeats: 3 });\n'),
        ]:
            path = os.path.join(d, *rel.split("/"))
            kept = None
            if os.path.exists(path):
                with open(path, encoding="utf-8") as f:
                    kept = f.read()
            write(path, text)
            code, _, err = run("no-retries", d)
            check(f"no-retries fails on {rel}: {text.strip()!r}", code == 1 and f"{rel}:1" in err, err)
            if kept is None:
                os.remove(path)
            else:
                write(path, kept)

    code, _, err = run("no-retries", os.path.dirname(HERE))
    check("this repository has no reruns", code == 0, err)


if __name__ == "__main__":
    main()
