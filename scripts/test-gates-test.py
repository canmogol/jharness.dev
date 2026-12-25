#!/usr/bin/env python3
"""Cases for the CI test gates of spec 193 (D-225): sandbox-skips.py and coverage-summary.py --floors.

    python3 -I scripts/test-gates-test.py
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))

REPORT = """<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="dev.jharness.process.X" tests="3" skipped="{n}">
  <testcase classname="dev.jharness.process.X" name="runs"/>
  {cases}
</testsuite>
"""

CSV_HEAD = "GROUP,PACKAGE,CLASS,INSTRUCTION_MISSED,INSTRUCTION_COVERED,BRANCH_MISSED,BRANCH_COVERED,LINE_MISSED,LINE_COVERED\n"


def run(script, *args):
    p = subprocess.run([sys.executable, "-I", os.path.join(HERE, script), *args], check=False, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def skipped(reason):
    return f'<testcase classname="dev.jharness.process.X" name="needsIt"><skipped message="{reason}"/></testcase>'


def check(name, ok, out):
    if not ok:
        print(f"FAIL {name}\n{out}")
        sys.exit(1)
    print(f"ok   {name}")


def sandbox_cases():
    for reason, fails in [
        ("Assumption failed: no OS sandbox here: bwrap: setting up uid map: Permission denied", True),
        ("Assumption failed: needs the OS sandbox", True),
        ("Assumption failed: needs npm", False),
        ("Assumption failed: macOS 15.5 refuses mapped loopback in the sandbox", False),
        ("Assumption failed: Linux only", False),
    ]:
        with tempfile.TemporaryDirectory() as d:
            write(os.path.join(d, "m", "target", "surefire-reports", "TEST-x.xml"), REPORT.format(n=1, cases=skipped(reason)))
            code, out = run("sandbox-skips.py", d)
            check(f"sandbox skip {'fails' if fails else 'passes'}: {reason}", (code != 0) == fails, out)
    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, "m", "target", "surefire-reports", "TEST-x.xml"), REPORT.format(n=0, cases=""))
        code, out = run("sandbox-skips.py", d)
        check("no skips pass", code == 0, out)
    with tempfile.TemporaryDirectory() as d:
        code, out = run("sandbox-skips.py", d)
        check("no reports at all fail", code != 0 and "no TEST-*.xml report" in out, out)
    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, "a", "pom.xml"), "<project/>")
        write(os.path.join(d, "a", "src", "test", "java", "x", "ATest.java"), "class ATest {}")
        write(os.path.join(d, "a", "target", "surefire-reports", "TEST-x.ATest.xml"), REPORT.format(n=0, cases=""))
        write(os.path.join(d, "b", "pom.xml"), "<project/>")
        write(os.path.join(d, "b", "src", "test", "java", "x", "BTest.java"), "class BTest {}")
        write(os.path.join(d, "c", "pom.xml"), "<project/>")
        code, out = run("sandbox-skips.py", d)
        check("a module with tests but no report fails", code != 0 and "b has tests but no TEST-*.xml report" in out
              and "c has" not in out, out)


def smoke_cases():
    def line(check, status, detail):
        return json.dumps({"check": check, "status": status, "detail": detail}) + "\n"
    ok = "not JSON\n" + line("api", "pass", "") + line("security ESC-04", "pass", "contained")
    for name, text, fails in [
        ("no skips", ok, False),
        ("a skip for want of a tool", ok + line("security LEAK project: npm", "skip", "npm is not installed"), False),
        ("a skip for want of the sandbox", ok + line("security LEAK project: git show", "skip", "no OS sandbox here: bwrap"), True),
        ("no security check at all", line("api", "pass", ""), True),
    ]:
        with tempfile.TemporaryDirectory() as d:
            write(os.path.join(d, "smoke.jsonl"), text)
            code, out = run("sandbox-skips.py", "--smoke", os.path.join(d, "smoke.jsonl"))
            check(f"smoke {'fails' if fails else 'passes'}: {name}", (code != 0) == fails, out)


def coverage_cases():
    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, "jharness-net", "target", "site", "jacoco", "jacoco.csv"),
              CSV_HEAD + "net,dev.jharness.net,A,1,9,0,0,1,9\n")
        write(os.path.join(d, "jharness-testkit", "target", "site", "jacoco-aggregate", "jacoco.csv"), CSV_HEAD
              + "all,dev.jharness.net,A,0,0,0,0,10,90\n"
              + "all,dev.jharness.net.http,B,0,0,0,0,10,10\n"
              + "all,dev.jharness.netty,C,0,0,0,0,100,0\n")
        floors = os.path.join(d, "floors.txt")
        # dev.jharness.net with its subpackage: 100 of 120 lines (83.3 %); dev.jharness.netty is another package.
        write(floors, "# comment\ndev.jharness.net 83.0\n")
        code, out = run("coverage-summary.py", "--floors", floors, d)
        check("a level above its floor passes", code == 0 and "83.3%" in out, out)
        write(floors, "dev.jharness.net 84.0\n")
        code, out = run("coverage-summary.py", "--floors", floors, d)
        check("a level below its floor fails", code != 0 and "below its floor of 84.0%" in out, out)
        write(floors, "dev.jharness.missing 1.0\n")
        code, out = run("coverage-summary.py", "--floors", floors, d)
        check("a package with no lines fails", code != 0 and "no lines" in out, out)
        code, out = run("coverage-summary.py", d)
        check("without floors it only reports", code == 0 and "Coverage floors" not in out, out)


if __name__ == "__main__":
    sandbox_cases()
    smoke_cases()
    coverage_cases()
