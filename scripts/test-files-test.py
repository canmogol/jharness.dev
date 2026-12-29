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

    def skips(self, target, *entries):
        path = os.path.join(self.root, "skips.json")
        write(path, json.dumps([{"systems": s, "reason": r, "tests": t} for s, r, t in entries]))
        return self.run_it("skips", self.reports, target, path)

    def test_a_skip_with_a_reason_passes(self):
        for system in ("linux", "linux-amd64"):
            code, out = self.skips("linux-amd64", ([system], "needs a Mac", ["test/a.test.ts: XTest > two"]))
            self.assertEqual(0, code, out)
        self.assertIn("all 1 tests skipped on linux-amd64", out)

    def test_a_skip_that_isnt_listed_fails(self):
        for entries in ([], [(["macos", "linux-aarch64"], "elsewhere", ["test/a.test.ts: XTest > two"])], [(["linux"], "another", ["test/a.test.ts: XTest > tw"])]):
            code, out = self.skips("linux-amd64", *entries)
            self.assertEqual(1, code, out)
            self.assertIn("test/a.test.ts: XTest > two was skipped on linux-amd64", out)

    def test_an_entry_whose_test_ran_fails(self):
        # Also when it names the block or the file around a test that ran.
        for test in ("test/a.test.ts: XTest > one", "test/a.test.ts: XTest", "test/a.test.ts"):
            code, out = self.skips("linux-amd64", (["linux"], "r", ["test/a.test.ts: XTest > two"]), (["linux"], "r", [test]))
            self.assertEqual(1, code, out)
            self.assertIn("test/a.test.ts: XTest > one ran on linux-amd64", out)

    def test_a_whole_block_or_file_may_be_named(self):
        write(self.reports + "/part-1/TEST-1.xml", report({"test/a.test.ts": (1, {"one": True, "two": True})}))
        for test in ("test/a.test.ts: XTest", "test/a.test.ts"):
            code, out = self.skips("macos-aarch64", (["macos"], "Linux's", [test]))
            self.assertEqual(0, code, out)

    def test_an_entry_without_a_test_fails(self):
        code, out = self.skips("linux-amd64", (["linux"], "r", ["test/a.test.ts: XTest > two", "test/a.test.ts: XTest > gone"]))
        self.assertEqual(1, code, out)
        self.assertIn("XTest > gone is in skips.json, and no test on linux-amd64 has that name", out)

    def test_the_last_attempt_of_a_part_counts(self):
        name = "/test-reports-linux-amd64-2-attempt-"
        write(self.reports + name + "9/TEST-2.xml", report({"test/b.test.ts": (1, {"tool": True})}))
        write(self.reports + name + "10/TEST-2.xml", report({"test/b.test.ts": (1, {"tool": False})}))
        entry = (["linux"], "r", ["test/a.test.ts: XTest > two"])
        code, out = self.skips("linux-amd64", entry)
        self.assertEqual(0, code, out)
        write(self.reports + name + "11/TEST-2.xml", report({"test/b.test.ts": (1, {"tool": True})}))
        self.assertEqual(1, self.skips("linux-amd64", entry)[0])

    def test_a_list_against_its_own_rules_fails(self):
        two = ["test/a.test.ts: XTest > two"]
        for entry, says in (((["linux"], " ", two), "no reason is given for test/a.test.ts: XTest > two"), ((["windows"], "r", two), "systems out of"),
                            (([], "r", two), "systems out of"), ((["linux"], "r", []), "needs tests")):
            code, out = self.skips("linux-amd64", entry)
            self.assertEqual(1, code, out)
            self.assertIn(says, out)

    def test_the_nightly_run_has_what_the_list_says(self):
        path = os.path.join(self.root, "skips.json")
        for test, code in (("XTest > one", 0), ("XTest > two", 1), ("XTest", 1), ("XTest > gone", 1)):
            write(path, json.dumps([{"systems": ["linux"], "reason": "r", "nightly": True, "tests": ["test/a.test.ts: " + test]},
                                    {"systems": ["macos"], "reason": "not at night", "tests": ["test/a.test.ts: other"]}]))
            got, out = self.run_it("nightly", self.reports, path)
            self.assertEqual(code, got, test + out)
            self.assertIn({"XTest > one": "all of the 1 entries", "XTest > gone": "isn't in the reports"}.get(test, "XTest > two was skipped"), out)
        write(path, "[]")
        self.assertNotEqual(0, self.run_it("nightly", self.reports, path)[0])

    def test_a_security_test_runs_on_linux_or_macos(self):
        test, two = "test/security/suite.test.ts: SecuritySuiteTest > ESC-01", (["linux"], "r", ["test/a.test.ts: XTest > two"])
        for entries in ([(["linux", "macos"], "r", [test])], [(["linux-amd64"], "r", [test]), (["macos"], "r", ["test/security/suite.test.ts: SecuritySuiteTest"])]):
            code, out = self.skips("linux-amd64", two, *entries)
            self.assertEqual(1, code, out)
            self.assertIn("may not be skipped on both", out)
        self.assertNotIn("both", self.skips("linux-amd64", two, (["macos"], "r", [test]))[1])

    def contained(self, inside, outside, *under):
        write(self.root + "/in/TEST-1.xml", report(inside))
        write(self.root + "/out/TEST-1.xml", report(outside))
        return self.run_it("contained", self.root + "/in", self.root + "/out", *under)

    def test_what_ran_outside_ran_in_the_container(self):
        outside = {"test/process/a.test.ts": (1, {"one": False, "tool missing": True}), "test/cli/b.test.ts": (1, {"x": False})}
        code, out = self.contained({"test/process/a.test.ts": (1, {"one": False, "tool missing": True, "only here": False})}, outside, "test/process")
        self.assertEqual(0, code, out)
        self.assertIn("all 1 tests under test/process", out)

    def test_a_test_skipped_only_in_the_container_fails(self):
        code, out = self.contained({"test/process/a.test.ts": (1, {"one": True})}, {"test/process/a.test.ts": (1, {"one": False})}, "test/process")
        self.assertEqual(1, code, out)
        self.assertIn("test/process/a.test.ts: XTest > one ran outside the container and not in it", out)

    def test_a_test_missing_in_the_container_fails(self):
        self.assertEqual(1, self.contained({"test/process/a.test.ts": (1, {"two": False})}, {"test/process/a.test.ts": (1, {"one": False})}, "test/process")[0])

    def test_nothing_to_compare_with_fails(self):
        code, out = self.contained({"test/process/a.test.ts": (1, {"one": False})}, {"test/cli/a.test.ts": (1, {"one": False})}, "test/process")
        self.assertNotEqual(0, code)
        self.assertIn("nothing to compare with", out)

    def test_times_are_what_bun_reads(self):
        code, out = self.run_it("times", self.reports)
        self.assertEqual(0, code, out)
        self.assertEqual({"version": 1, "files": {"test/a.test.ts": 1500}}, json.loads(out))


if __name__ == "__main__":
    unittest.main()
