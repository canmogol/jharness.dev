#!/usr/bin/env python3
"""Checks scripts/perf-bench.py (specs 158 and 252) on stand-in binaries and small result files. Run by the lint job:
`python3 -I scripts/perf-bench-test.py`."""
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "perf-bench.py")

spec = importlib.util.spec_from_file_location("perf_bench", SCRIPT)
B = importlib.util.module_from_spec(spec)
spec.loader.exec_module(B)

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


def measured(**values):
    """Results whose best run, median and first run are all the same."""
    return {k: {"best": v, "median": v, "first": v} for k, v in values.items()}


def results(tmp, **medians):
    return write(tmp, "results.json", {"yardstick": B.yardstick_of(B.SETUP), "metrics": measured(**medians)})


class MeasureTest(unittest.TestCase):
    def test_isolates_takes_the_first_apart_and_the_median_of_the_rest(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "iso.json")
            code, text = run("measure-isolates", fake(tmp, "smoke", FAKE_SMOKE), "--out", out, "--runs", "5")
            self.assertEqual(0, code, text)
            m = read(out)["metrics"]
            self.assertEqual(6.0, m["isolate_create_ms"]["median"])
            self.assertEqual(4.0, m["isolate_create_ms"]["best"])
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

    def test_the_yardstick_is_built_once_and_runs_before_and_after_the_rest(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = os.path.join(tmp, "log")
            bun = fake(tmp, "bun", f"""import os, sys
assert sys.argv[1:4] == ["build", "--compile", "--outfile"] and "sort()" in open(sys.argv[5]).read()
open({log!r}, "a").write("built\\n")
with open(sys.argv[4], "w") as f:
    f.write("#!/bin/sh\\necho ran >> {log}\\n")
os.chmod(sys.argv[4], 0o755)
""")
            def rest():
                with open(log, "a", encoding="utf-8") as f:
                    f.write("rest\n")
            m = B.measure_machine(bun, 5, rest)["yardstick_ms"]
            self.assertEqual(6, len(m["samples"]))
            with open(log, encoding="utf-8") as f:
                self.assertEqual(["built", *["ran"] * 4, "rest", *["ran"] * 2], f.read().split())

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

    def test_over_the_factor_fails(self):
        code, out = self.compare({"turn_ms": 400.0, "startup_ms": 10.0}, turn_ms=601.0, startup_ms=15.0)
        self.assertEqual(1, code, out)
        self.assertIn("**fail**: 1.50× the baseline", out)
        self.assertEqual(1, out.count("**fail**"), out)

    def test_every_limited_metric_fails_over_its_limit(self):
        for name, (_, _, _, limited) in B.METRICS.items():
            code, out = self.compare({name: 100.0}, **{name: 151.0})
            self.assertEqual(1 if limited else 0, code, out)
            self.assertIn("**fail**: 1.51×" if limited else "shown only", out)

    def test_the_best_run_counts(self):
        text, failed, _ = B.compare({"turn_ms": {"best": 140, "median": 300, "first": 900}}, {"metrics": {"turn_ms": 100}}, "x.json")
        self.assertEqual(set(), failed, text)

    def test_the_limits_for_times_follow_the_machine(self):
        base = {"yardstick_ms": 20.0, "turn_ms": 100.0, "turn_rss_mb": 70.0}
        code, out = self.compare(base, yardstick_ms=30.0, turn_ms=224.0, turn_rss_mb=70.0)
        self.assertEqual(0, code, out)
        self.assertIn("1.50 times as long", out)
        self.assertIn("| 225.0 |", out)
        self.assertEqual(1, self.compare(base, yardstick_ms=30.0, turn_ms=226.0)[0])
        self.assertEqual(1, self.compare(base, yardstick_ms=30.0, turn_rss_mb=106.0)[0])

        # On a faster one a program that got slower would pass otherwise.
        self.assertEqual(0, self.compare(base, yardstick_ms=10.0, turn_ms=74.0, turn_rss_mb=100.0)[0])
        self.assertEqual(1, self.compare(base, yardstick_ms=10.0, turn_ms=76.0)[0])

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


BASE = {"metrics": {"turn_ms": 100.0, "startup_ms": 20.0}}


class CheckTest(unittest.TestCase):
    def check(self, *runs, base=None):
        left = [measured(**r) for r in runs]
        text, failed, seen = B.check(lambda: left.pop(0), BASE if base is None else base, "x.json")
        return failed, text, len(seen)

    def test_what_passes_is_measured_once(self):
        self.assertEqual((False, 1), self.check({"turn_ms": 120, "startup_ms": 20})[::2])

    def test_what_fails_twice_fails(self):
        failed, text, n = self.check({"turn_ms": 160, "startup_ms": 31}, {"turn_ms": 170, "startup_ms": 20})
        self.assertEqual((True, 2), (failed, n), text)
        self.assertIn("**Failed twice**: turn_ms.", text)

    def test_what_fails_once_or_each_time_something_else_passes(self):
        self.assertEqual((False, 2), self.check({"turn_ms": 160, "startup_ms": 20}, {"turn_ms": 110, "startup_ms": 20})[::2])
        failed, text, _ = self.check({"turn_ms": 160, "startup_ms": 20}, {"turn_ms": 110, "startup_ms": 40})
        self.assertFalse(failed, text)
        self.assertIn("Nothing failed twice.", text)

    def test_a_missing_baseline_fails(self):
        for base in ({}, {"metrics": {"turn_ms": 100.0}}):
            failed, text, n = self.check({"turn_ms": 100, "startup_ms": 20}, base=base)
            self.assertEqual((True, 1), (failed, n))
            self.assertIn("**No baseline** for startup_ms", text)

    def test_the_command_measures_all_and_a_slower_program_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            bun = fake(tmp, "bun", """import os, sys
with open(sys.argv[4], "w") as f:
    f.write("#!/bin/sh\\n")
os.chmod(sys.argv[4], 0o755)
""")
            smoke, out, base = fake(tmp, "smoke", FAKE_SMOKE), os.path.join(tmp, "out.json"), os.path.join(tmp, "linux-amd64.json")
            args = ("--bun", bun, "--baseline", base, "--out", out)
            program = fake(tmp, "jharness", FAKE_JHARNESS)
            self.assertEqual(1, run("check", program, smoke, *args)[0], "without a baseline")
            self.assertEqual(0, run("check", program, smoke, *args, "--report-only")[0])
            self.assertEqual(0, run("update", "--baseline", base, out)[0])
            self.assertEqual(set(B.METRICS), set(read(base)["metrics"]))
            code, text = run("check", program, smoke, *args)
            self.assertEqual(0, code, text)
            slow = fake(tmp, "slow", "import time\ntime.sleep(0.1)\n" + FAKE_JHARNESS)
            code, text = run("check", slow, smoke, *args)
            self.assertEqual(1, code, text)
            self.assertIn("**Failed twice**: startup_ms, turn_ms.", text)
            self.assertEqual(set(B.METRICS), set(read(out)["again"]))


class UpdateTest(unittest.TestCase):
    def test_results_of_another_bun_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            b, now = os.path.join(tmp, "linux-amd64.json"), B.yardstick_of(B.SETUP)
            def result(name, label):
                return write(tmp, name, {**({"yardstick": label} if label else {}), "metrics": measured(turn_ms=100.0)})
            for old in ("Bun 1.4.9, program 000000000000", None):
                code, out = run("update", "--baseline", b, result("new.json", now), result("old.json", old))
                self.assertEqual((1, False), (code, os.path.exists(b)), out)
                self.assertIn("measure again", out)
            self.assertEqual(0, run("update", "--baseline", b, result("new.json", now))[0])
            self.assertEqual(now, read(b)["yardstick"])

    def test_nothing_of_another_buns_baseline_stays(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = write(tmp, "linux-amd64.json", {"target": "linux-amd64", "yardstick": "Bun 1.4.9, program 000000000000",
                                                "metrics": {"yardstick_ms": 9.0, "turn_ms": 1.0, "startup_ms": 2.0}})
            new = write(tmp, "new.json", {"yardstick": B.yardstick_of(B.SETUP), "metrics": measured(yardstick_ms=20.0, turn_ms=100.0)})
            self.assertEqual(0, run("update", "--baseline", b, new)[0])
            self.assertEqual({"yardstick_ms": 20.0, "turn_ms": 100.0}, read(b)["metrics"])

    def test_the_middle_of_several_runs_is_the_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = os.path.join(tmp, "linux-amd64.json")
            files = [write(tmp, f"{i}.json", {"yardstick": B.yardstick_of(B.SETUP), "metrics": {"turn_ms": {"best": v, "median": 999, "first": 999}}}) for i, v in enumerate((150, 110, 120))]
            self.assertEqual(0, run("update", "--baseline", b, *files)[0])
            self.assertEqual({"turn_ms": 120}, read(b)["metrics"])

    def test_update_writes_the_best_runs_and_keeps_the_other_metrics(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = write(tmp, "linux-aarch64.json", {"target": "linux-aarch64", "yardstick": B.yardstick_of(B.SETUP),
                                                 "metrics": {"startup_ms": 5.0, "turn_ms": 400.0}})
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
            self.assertEqual({"target": "macos-aarch64", "yardstick": B.yardstick_of(B.SETUP), "metrics": {"startup_ms": 11.6}}, data)


class BaselinesTest(unittest.TestCase):
    def test_the_checked_in_baselines_hold_for_this_yardstick(self):
        # A Bun that starts everything slower would make every limit longer unseen. New baselines come with it: docs/testing/benchmarks.md.
        folder = os.path.join(os.path.dirname(SCRIPT), "perf-baselines")
        self.assertRegex(B.yardstick_of(B.SETUP), r"^Bun \d+\.\d+\.\d+, program [0-9a-f]{12}$")
        self.assertEqual({"linux-amd64.json", "linux-aarch64.json", "macos-aarch64.json"}, set(os.listdir(folder)))
        for name in os.listdir(folder):
            self.assertEqual(B.yardstick_of(B.SETUP), read(os.path.join(folder, name)).get("yardstick"), name)

    def test_the_checked_in_baselines_name_known_metrics(self):
        folder = os.path.join(os.path.dirname(SCRIPT), "perf-baselines")
        names = sorted(os.listdir(folder)) if os.path.isdir(folder) else []
        for name in names:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                data = json.load(f)
            self.assertEqual(name[:-5], data["target"])
            self.assertEqual({"yardstick_ms", *(k for k, m in B.METRICS.items() if m[3])}, set(data["metrics"]) - {"isolate_first_ms"}, name)
            with tempfile.TemporaryDirectory() as tmp:
                code, out = run("compare", "--baseline", os.path.join(folder, name),
                                results(tmp, **{k: v for k, v in data["metrics"].items()}))
            self.assertEqual(0, code, out)


if __name__ == "__main__":
    unittest.main()
