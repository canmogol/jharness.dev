#!/usr/bin/env python3
"""The cases of scripts/bun-version.py, without the network. Run: python3 -I scripts/bun-version-test.py"""
import datetime
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("bun_version", os.path.join(HERE, "bun-version.py"))
bun = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bun)
TODAY = datetime.date(2027, 3, 31)


def release(version, day, **more):
    return {"tag_name": "bun-v" + version, "published_at": day + "T10:00:00Z", **more}


class ToldTest(unittest.TestCase):
    def test_the_newest_says_so(self):
        text, warning, late = bun.told("1.5.0", [release("1.5.0", "2026-12-20"), release("1.4.9", "2026-11-01")], TODAY)
        self.assertIn("built with Bun 1.5.0, the newest", text)
        self.assertEqual((None, False), (warning, late))

    def test_a_newer_one_warns_and_fails_after_thirty_days(self):
        for day, late in (("2027-03-31", False), ("2027-03-02", False), ("2027-03-01", True), ("2026-12-31", True)):
            text, warning, failed = bun.told("1.5.0", [release("1.5.1", day), release("1.5.0", "2026-12-20")], TODAY)
            self.assertIn("Bun 1.5.1 is out; the programs are built with 1.5.0", warning)
            self.assertIn(f"1.5.1 ({day})", text)
            self.assertEqual(late, failed, day)

    def test_the_first_newer_one_counts_however_often_there_is_another(self):
        often = [release("1.5.3", "2027-03-30"), release("1.5.2", "2027-03-15"), release("1.5.1", "2027-02-20"), release("1.5.0", "2026-12-20")]
        _, warning, late = bun.told("1.5.0", often, TODAY)
        self.assertIn("Bun 1.5.3 is out", warning)
        self.assertIn("out for 39 days", warning)
        self.assertTrue(late)
        self.assertFalse(bun.told("1.5.1", often, TODAY)[2])

    def test_versions_are_numbers_and_only_real_releases_count(self):
        self.assertFalse(bun.newer([release("1.9.0", "2026-01-01")], "1.10.0"))
        self.assertEqual([(1, 10, 0)], [v for v, _ in bun.newer([release("1.10.0", "2027-01-01")], "1.9.9")])
        no = [release("2.0.0", "2027-01-01", prerelease=True), release("2.0.1", "2027-01-01", draft=True), {"tag_name": "canary", "published_at": "2027-01-01T00:00:00Z"},
              {"tag_name": "bun-v3.0.0", "published_at": None}, {}]
        self.assertEqual([], bun.newer(no, "1.5.0"))


    def test_a_list_without_ours_says_nothing_of_the_newest(self):
        for releases in ([], [release("1.4.0", "2026-10-30")], [{"tag_name": "v1.5.0", "published_at": "2026-12-20T00:00:00Z"}]):
            text, warning, late = bun.told("1.5.0", releases, TODAY)
            self.assertNotIn("the newest", text)
            self.assertIn("nobody knows", warning)
            self.assertFalse(late)


    def test_a_newer_one_counts_though_ours_is_no_longer_listed(self):
        _, warning, late = bun.told("1.5.0", [release("2.0.0", "2026-12-31")], TODAY)
        self.assertIn("Bun 2.0.0 is out", warning)
        self.assertTrue(late)


class RunTest(unittest.TestCase):
    def run_with(self, text):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "releases.json")
            if text is not None:
                with open(path, "w", encoding="utf-8") as f:
                    f.write(text)
            return subprocess.run([sys.executable, "-I", os.path.join(HERE, "bun-version.py")], env={"JHARNESS_BUN_RELEASES": path}, capture_output=True, text=True, check=False)

    def test_our_own_version_is_found(self):
        self.assertRegex(bun.pinned(os.path.dirname(HERE)), r"^\d+\.\d+\.\d+$")

    def test_exit_codes_and_where_things_are_said(self):
        own = bun.pinned(os.path.dirname(HERE))
        r = self.run_with(json.dumps([release(own, "2026-01-01")]))
        self.assertEqual((0, ""), (r.returncode, r.stderr))
        today = datetime.date.today().isoformat()
        r = self.run_with(json.dumps([release("99.0.0", today), release(own, "2026-01-01")]))
        self.assertEqual(0, r.returncode)
        self.assertTrue(r.stderr.startswith("::warning::Bun 99.0.0 is out"), r.stderr)
        r = self.run_with(json.dumps([release("99.0.0", "2026-01-01"), release(own, "2025-12-01")]))
        self.assertEqual(1, r.returncode)
        self.assertTrue(r.stderr.startswith("::error::Bun 99.0.0 is out"), r.stderr)

    def test_no_answer_is_a_warning(self):
        for text in (None, "", "<html>", '{"message": "rate limited"}', "[1]"):
            r = self.run_with(text)
            self.assertEqual(0, r.returncode, text)
            self.assertTrue(r.stderr.startswith("::warning::Bun's releases couldn't be read"), r.stderr)
            self.assertIn("couldn't be read", r.stdout)


    def test_a_broken_answer_is_a_warning(self):
        import http.client
        from unittest import mock
        for e in (http.client.IncompleteRead(b"["), http.client.BadStatusLine("x"), TimeoutError("late"), ConnectionResetError("gone")):
            with mock.patch.object(bun, "ask", side_effect=e), mock.patch("sys.stdout"), mock.patch("sys.stderr") as err:
                self.assertEqual(0, bun.main())
                self.assertIn("::warning::Bun's releases couldn't be read", "".join(str(c.args[0]) for c in err.write.call_args_list))


if __name__ == "__main__":
    unittest.main()
