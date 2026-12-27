#!/usr/bin/env python3
"""Checks scripts/perf-bench.py (spec 158) on stand-in binaries and small result files. Run by the lint job:
`python3 -I scripts/perf-bench-test.py`."""
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "perf-bench.py")

FAKE_JHARNESS = """\
import sys
a = sys.argv[1:]
if a[:1] == ["--home"] and a[2:] == ["--version"]:
    print("jharness 0.0.0-test")
elif "--replay" in a and "-p" in a:
    assert open(a[a.index("--cwd") + 1] + "/a.txt").read().startswith("hello")
    assert "a.txt" in open(a[a.index("--replay") + 1]).read()
    print("The file says hello.")
else:
    sys.exit(2)
"""

FAKE_SMOKE = """\
import json, sys
assert sys.argv[1] == "--bench"
n = int(sys.argv[2])
print("noise")
print(json.dumps({"bench": "isolates", "runs": n, "createMs": [12.0] + [4.0 + i for i in range(n)],
                  "runMs": [30.0] + [2.0] * n}))
"""


def run(*args, cwd=None):
    p = subprocess.run([sys.executable, "-I", SCRIPT, *args], capture_output=True, text=True, check=False, cwd=cwd)
    return p.returncode, p.stdout + p.stderr


def fake(tmp, name, body):
    path = os.path.join(tmp, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"#!{sys.executable} -I\n{body}")
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)
    return path


def write(tmp, name, data):
    path = os.path.join(tmp, name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    return path


def read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def results(tmp, **medians):
    return write(tmp, "results.json", {"metrics": {k: {"median": v, "first": v} for k, v in medians.items()}})


class MeasureTest(unittest.TestCase):
    def test_isolates_takes_the_first_apart_and_the_median_of_the_rest(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "iso.json")
            code, text = run("measure-isolates", fake(tmp, "smoke", FAKE_SMOKE), "--out", out, "--runs", "5")
            self.assertEqual(0, code, text)
            m = read(out)["metrics"]
            self.assertEqual(6.0, m["isolate_create_ms"]["median"])
            self.assertEqual(12.0, m["isolate_first_ms"]["median"])
            self.assertEqual(2.0, m["isolate_run_ms"]["median"])
            self.assertEqual(30.0, m["isolate_run_ms"]["first"])

    def test_cli_measures_start_up_a_turn_and_its_rss(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "cli.json")
            code, text = run("measure-cli", fake(tmp, "jharness", FAKE_JHARNESS), "--out", out, "--runs", "2")
            self.assertEqual(0, code, text)
            m = read(out)["metrics"]
            self.assertEqual({"startup_ms", "turn_ms", "turn_rss_mb"}, set(m))
            self.assertEqual(3, len(m["startup_ms"]["samples"]))
            self.assertTrue(0 < m["startup_ms"]["median"] < 5000, m)
            # A Python process: some megabytes, not kilobytes or gigabytes (the unit differs by OS).
            self.assertTrue(2 < m["turn_rss_mb"]["median"] < 500, m)

    def test_a_failing_binary_fails_the_measurement(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, text = run("measure-cli", fake(tmp, "jharness", "import sys\nsys.exit(3)\n"), "--out",
                             os.path.join(tmp, "x.json"))
            self.assertNotEqual(0, code)
            self.assertIn("exited 3", text)

    def test_a_turn_without_the_reply_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, text = run("measure-cli", fake(tmp, "jharness", "print('jharness')\n"), "--out",
                             os.path.join(tmp, "x.json"), "--runs", "1")
            self.assertNotEqual(0, code)
            self.assertIn("didn't finish", text)


class CompareTest(unittest.TestCase):
    def compare(self, baseline, **medians):
        with tempfile.TemporaryDirectory() as tmp:
            b = write(tmp, "linux-amd64.json", {"target": "linux-amd64", "metrics": baseline})
            return run("compare", "--baseline", b, results(tmp, **medians))

    def test_within_the_factor_passes(self):
        code, out = self.compare({"isolate_create_ms": 4.0, "turn_ms": 400}, isolate_create_ms=5.9, turn_ms=590)
        self.assertEqual(0, code, out)
        self.assertIn("| Engine start, up to the answer of an empty block | ms | 5.9 |", out)
        self.assertIn("### Benchmarks, linux-amd64", out)

    def test_over_the_factor_but_under_the_floor_passes(self):
        # 3× the baseline, but only 20 ms above it: noise on a 10 ms number.
        code, out = self.compare({"isolate_run_ms": 10.0}, isolate_run_ms=30.0)
        self.assertEqual(0, code, out)
        self.assertIn("| 35.0 |", out)

    def test_over_the_factor_and_the_floor_fails(self):
        code, out = self.compare({"turn_ms": 400.0, "startup_ms": 10.0}, turn_ms=700.0, startup_ms=11.0)
        self.assertEqual(1, code, out)
        self.assertIn("**fail**: 1.75× the baseline", out)
        self.assertEqual(1, out.count("**fail**"), out)

    def test_the_hard_limits_fail_without_a_baseline(self):
        code, out = self.compare({}, startup_ms=2100.0)
        self.assertEqual(1, code, out)
        self.assertIn("at or over the 2,000 ms limit", out)
        code, out = self.compare({}, isolate_create_ms=300.0)
        self.assertEqual(1, code, out)

    def test_report_only_shows_a_failure_and_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, out = run("compare", "--report-only", "--baseline", os.path.join(tmp, "x.json"), results(tmp, startup_ms=2100.0))
            self.assertEqual(0, code, out)
            self.assertIn("**fail**: at or over the 2,000 ms limit", out)

    def test_the_hard_limit_holds_even_when_the_baseline_is_slow(self):
        code, out = self.compare({"isolate_create_ms": 290.0}, isolate_create_ms=310.0)
        self.assertEqual(1, code, out)

    def test_no_baseline_file_reports_and_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, out = run("compare", "--baseline", os.path.join(tmp, "macos-aarch64.json"),
                            results(tmp, startup_ms=12.0, turn_rss_mb=300.0))
            self.assertEqual(0, code, out)
            self.assertEqual(2, out.count("no baseline"), out)
            self.assertIn("### Benchmarks, macos-aarch64", out)

    def test_only_the_measured_metrics_are_rows(self):
        code, out = self.compare({"startup_ms": 5.0, "turn_ms": 400.0}, startup_ms=5.0)
        self.assertEqual(0, code, out)
        self.assertNotIn("Replayed", out)

    def test_an_unknown_metric_is_an_error(self):
        code, out = self.compare({}, bogus_ms=1.0)
        self.assertNotEqual(0, code)
        self.assertIn("unknown metric bogus_ms", out)


class UpdateTest(unittest.TestCase):
    def test_update_writes_medians_and_keeps_the_other_metrics(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = write(tmp, "linux-aarch64.json", {"target": "linux-aarch64", "metrics": {"startup_ms": 5.0, "turn_ms": 400.0}})
            code, out = run("update", "--baseline", b, "--source", "CI run 1", results(tmp, turn_ms=512.345, isolate_run_ms=3.0))
            self.assertEqual(0, code, out)
            data = read(b)
            self.assertEqual({"startup_ms": 5.0, "turn_ms": 512.3, "isolate_run_ms": 3.0}, data["metrics"])
            self.assertEqual("CI run 1", data["source"])
            self.assertEqual("linux-aarch64", data["target"])
            # After an update the same results pass.
            self.assertEqual(0, run("compare", "--baseline", b, os.path.join(tmp, "results.json"))[0])

    def test_update_creates_a_missing_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = os.path.join(tmp, "macos-aarch64.json")
            code, out = run("update", "--baseline", b, results(tmp, startup_ms=11.6))
            self.assertEqual(0, code, out)
            data = read(b)
            self.assertEqual({"target": "macos-aarch64", "metrics": {"startup_ms": 11.6}}, data)


class BaselinesTest(unittest.TestCase):
    def test_the_checked_in_baselines_name_known_metrics(self):
        folder = os.path.join(os.path.dirname(SCRIPT), "perf-baselines")
        names = sorted(os.listdir(folder)) if os.path.isdir(folder) else []
        for name in names:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                data = json.load(f)
            self.assertEqual(name[:-5], data["target"])
            with tempfile.TemporaryDirectory() as tmp:
                code, out = run("compare", "--baseline", os.path.join(folder, name),
                                results(tmp, **{k: v for k, v in data["metrics"].items()}))
            self.assertEqual(0, code, out)


if __name__ == "__main__":
    unittest.main()
