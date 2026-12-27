#!/usr/bin/env python3
"""Cases for scripts/test-files.py: python3 -I scripts/test-files-test.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test-files.py")


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def report(files):
    """{file: (seconds, {test: skipped})} as Bun writes it."""
    out = []
    for file, (seconds, tests) in files.items():
        cases = "".join(f'<testcase name="{n}" classname="XTest" file="{file}">{"<skipped />" if s else ""}</testcase>' for n, s in tests.items())
        out.append(f'<testsuite name="{file}" file="{file}" tests="{len(tests)}" time="{seconds}"><testsuite name="XTest" file="{file}" '
                   f'tests="{len(tests)}" time="{seconds}">{cases}</testsuite></testsuite>')
    return '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test">' + "".join(out) + "</testsuites>\n"


class Cases(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = t.name
        for f in ("test/a.test.ts", "test/new/b.test.ts", "test/support/help.ts"):
            write(os.path.join(self.root, f), "")
        self.reports = os.path.join(self.root, "reports")
        write(self.reports + "/part-1/TEST-1.xml", report({"test/a.test.ts": (1.5, {"one": False, "two": True})}))

    def run_it(self, *args):
        p = subprocess.run([sys.executable, "-I", SCRIPT, *args], capture_output=True, text=True, check=False)
        return p.returncode, p.stdout + p.stderr

    def test_a_file_that_no_part_ran_fails(self):
        code, out = self.run_it("ran", self.reports, self.root)
        self.assertEqual(1, code, out)
        self.assertIn("test/new/b.test.ts ran in no part", out)
        self.assertNotIn("test/a.test.ts", out)

    def test_all_parts_together_pass(self):
        write(self.reports + "/part-2/TEST-2.xml", report({"test/new/b.test.ts": (0.1, {"x": False})}))
        code, out = self.run_it("ran", self.reports, self.root)
        self.assertEqual(0, code, out)
        self.assertIn("all 2 test files ran", out)

    def test_a_file_without_a_test_didnt_run(self):
        write(self.reports + "/part-2/TEST-2.xml", report({"test/new/b.test.ts": (0.1, {})}))
        self.assertEqual(1, self.run_it("ran", self.reports, self.root)[0])

    def test_no_report_fails(self):
        code, out = self.run_it("ran", os.path.join(self.root, "none"), self.root)
        self.assertNotEqual(0, code)
        self.assertIn("no TEST-*.xml", out)

    def test_skipped_tests_are_named(self):
        code, out = self.run_it("skipped", self.reports)
        self.assertEqual(0, code, out)
        self.assertIn("Skipped tests: 1", out)
        self.assertIn("- test/a.test.ts: XTest > two", out)
        self.assertNotIn("> one", out)

    def test_times_are_what_bun_reads(self):
        code, out = self.run_it("times", self.reports)
        self.assertEqual(0, code, out)
        self.assertEqual({"version": 1, "files": {"test/a.test.ts": 1500}}, json.loads(out))


if __name__ == "__main__":
    unittest.main()
