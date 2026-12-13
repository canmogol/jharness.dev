#!/usr/bin/env python3
"""Checks scripts/soak.py's analysis: the slope, the warm-up window, the bounds and the exit checks (spec 159). Run by
the lint job: `python3 -I scripts/soak-test.py`."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "soak.py")
spec = importlib.util.spec_from_file_location("soak", SCRIPT)
soak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(soak)

CLEAN = {"platform": "test", "turns_sent": 400, "turns_done": 400, "http_turns": 57, "http_hits": 57, "step_errors": 0,
         "model_errors": 0, "exit_code": 0, "leftover_processes": [], "leftover_tmp": []}


def run(turns=400, every=10, rss=lambda t: 500000 + (t * 7919) % 20000, fds=lambda t: 30, threads=lambda t: 60,
        children=lambda t: 4, log=lambda t: 7000 * t, tmp=lambda t: 0):
    """Samples of a run of `turns` turns, one every `every` turns, each metric a function of the turn."""
    return [{"t": t / 5.0, "turns": t, "rss_kb": rss(t), "fds": fds(t), "threads": threads(t), "children": children(t),
             "log_bytes": log(t), "tmp_bytes": tmp(t), "tmp_entries": 5} for t in range(0, turns + 1, every)]


def row(verdict, metric):
    return next(r for r in verdict["rows"] if r["metric"] == metric)


class SlopeTest(unittest.TestCase):
    def test_a_line_gives_its_slope(self):
        self.assertAlmostEqual(3.0, soak.slope([0, 1, 2, 3], [1, 4, 7, 10]))

    def test_flat_noise_gives_about_zero(self):
        xs = list(range(100))
        self.assertAlmostEqual(0.0, soak.slope(xs, [10 + (-1) ** x for x in xs]), places=1)

    def test_too_few_or_equal_xs_give_zero(self):
        self.assertEqual(0.0, soak.slope([], []))
        self.assertEqual(0.0, soak.slope([5], [9]))
        self.assertEqual(0.0, soak.slope([5, 5, 5], [1, 2, 3]))


class WindowTest(unittest.TestCase):
    def test_the_second_half_of_the_turns(self):
        w = soak.second_half(run(turns=400))
        self.assertEqual(200, w[0]["turns"])
        self.assertEqual(400, w[-1]["turns"])

    def test_warm_up_growth_is_ignored(self):
        # Memory climbs for the first half (heap, caches), then stays flat: no leak.
        samples = run(rss=lambda t: 100000 + 2000 * min(t, 200))
        self.assertTrue(row(soak.analyze(samples, CLEAN), "rss_kb")["pass"])


class BoundsTest(unittest.TestCase):
    def test_a_clean_run_passes(self):
        v = soak.analyze(run(), CLEAN)
        self.assertTrue(v["pass"], v)
        self.assertEqual({"rss_kb", "fds", "threads", "children", "tmp_bytes", "tmp_entries", "log_bytes"},
                         {r["metric"] for r in v["rows"]})

    def test_a_memory_leak_fails(self):
        # 400 KB a turn: 40 MB per 100 turns, 80 MB over the window.
        v = soak.analyze(run(rss=lambda t: 500000 + 400 * t), CLEAN)
        r = row(v, "rss_kb")
        self.assertFalse(r["pass"])
        self.assertAlmostEqual(40000, r["per100"], delta=1)
        self.assertFalse(v["pass"])

    def test_a_steep_slope_below_the_floor_passes(self):
        # Over the bound per 100 turns, but 50 turns of window grow it by less than the floor.
        samples = run(turns=100, every=5, rss=lambda t: 500000 + 120 * t)
        result = dict(CLEAN, turns_sent=100, turns_done=100)
        self.assertTrue(row(soak.analyze(samples, result), "rss_kb")["pass"])

    def test_a_file_descriptor_leak_fails(self):
        v = soak.analyze(run(fds=lambda t: 30 + t // 10), CLEAN)
        self.assertFalse(row(v, "fds")["pass"])

    def test_thread_and_child_leaks_fail(self):
        v = soak.analyze(run(threads=lambda t: 60 + t // 10, children=lambda t: 4 + t // 50), CLEAN)
        self.assertFalse(row(v, "threads")["pass"])
        self.assertFalse(row(v, "children")["pass"])

    def test_temporary_files_that_pile_up_fail(self):
        v = soak.analyze(run(tmp=lambda t: 20000 * t), CLEAN)
        self.assertFalse(row(v, "tmp_bytes")["pass"])

    def test_shrinking_passes(self):
        self.assertTrue(row(soak.analyze(run(rss=lambda t: 900000 - 300 * t), CLEAN), "rss_kb")["pass"])

    def test_a_log_that_grows_faster_each_turn_fails(self):
        v = soak.analyze(run(log=lambda t: t ** 3 // 10), CLEAN)
        self.assertFalse(row(v, "log_bytes")["pass"])

    def test_a_steady_or_small_log_passes(self):
        self.assertTrue(row(soak.analyze(run(log=lambda t: 9000 * t), CLEAN), "log_bytes")["pass"])
        self.assertTrue(row(soak.analyze(run(log=lambda t: t * t // 100), CLEAN), "log_bytes")["pass"])

    def test_custom_bounds(self):
        v = soak.analyze(run(fds=lambda t: 30 + t // 10), CLEAN, bounds={"fds": (20.0, 4, "")})
        self.assertTrue(row(v, "fds")["pass"])


class ChecksTest(unittest.TestCase):
    def failed(self, **changes):
        v = soak.analyze(run(), dict(CLEAN, **changes))
        self.assertFalse(v["pass"])
        return [k for k, ok in v["checks"].items() if not ok]

    def test_each_exit_check_fails_the_run(self):
        self.assertEqual(["no child process left"], self.failed(leftover_processes=[4242]))
        self.assertEqual(["no temporary file left"], self.failed(leftover_tmp=["jharness-1/tmp"]))
        self.assertEqual(["exit code 0"], self.failed(exit_code=1))
        self.assertEqual(["exit code 0"], self.failed(exit_code=None))
        self.assertEqual(["every turn finished"], self.failed(stuck="turn 9 (git) didn't finish in 120 s"))
        self.assertEqual(["every turn finished"], self.failed(turns_done=399))
        self.assertEqual(["no failed step or model call"], self.failed(step_errors=1))
        self.assertEqual(["no failed step or model call"], self.failed(model_errors=2))
        self.assertEqual(["every http turn reached the server"], self.failed(http_hits=3))

    def test_too_short_a_run_fails(self):
        v = soak.analyze(run(turns=40, every=10), dict(CLEAN, turns_sent=40, turns_done=40))
        self.assertFalse(v["pass"])
        self.assertFalse(v["checks"]["enough samples"])
        self.assertEqual([], v["rows"])

    def test_no_samples_fails(self):
        v = soak.analyze([], dict(CLEAN, stuck="no session log or prompt after 60 s"))
        self.assertFalse(v["pass"])


class SummaryTest(unittest.TestCase):
    def test_the_table_names_each_metric_and_failure(self):
        samples = run(rss=lambda t: 500000 + 400 * t)
        result = dict(CLEAN, leftover_processes=[77])
        text = soak.summary(soak.analyze(samples, result), result, samples)
        self.assertIn("## Soak test (test): FAIL", text)
        self.assertIn("| rss_kb | ", text)
        self.assertIn("| log bytes per turn | ", text)
        self.assertIn("| no child process left | FAIL |", text)
        self.assertIn("leftover_processes: `[77]`", text)
        self.assertRegex(text, r"\| rss_kb \|[^\n]*\| FAIL \|")

    def test_a_pass(self):
        text = soak.summary(soak.analyze(run(), CLEAN), CLEAN, run())
        self.assertIn(": pass", text.splitlines()[0])
        self.assertNotIn("FAIL", text)


class CommandTest(unittest.TestCase):
    def analyze_dir(self, samples, result):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "samples.jsonl"), "w") as f:
                f.writelines(json.dumps(s) + "\n" for s in samples)
            with open(os.path.join(d, "result.json"), "w") as f:
                json.dump(result, f)
            p = subprocess.run([sys.executable, "-I", SCRIPT, "analyze", d], capture_output=True, text=True, check=False)
            with open(os.path.join(d, "summary.md")) as f:
                return p.returncode, f.read()

    def test_analyze_passes_and_fails(self):
        code, text = self.analyze_dir(run(), CLEAN)
        self.assertEqual(0, code, text)
        code, text = self.analyze_dir(run(fds=lambda t: 30 + t // 10), CLEAN)
        self.assertEqual(1, code, text)
        self.assertRegex(text, r"\| fds \|[^\n]*\| FAIL \|")

    def test_usage_errors(self):
        p = subprocess.run([sys.executable, "-I", SCRIPT], capture_output=True, text=True, check=False)
        self.assertEqual(2, p.returncode)
        p = subprocess.run([sys.executable, "-I", SCRIPT, "run", "x", "--minutes", "0"], capture_output=True, text=True, check=False)
        self.assertEqual(2, p.returncode)

    def test_replies_cover_every_kind(self):
        for i, kind in enumerate(soak.KINDS):
            r = soak.replies(i, kind, 8080)
            self.assertTrue(r and all("reply" in x for x in r), kind)
            # The turn ends with a reply that runs no code.
            self.assertNotIn("```js", r[-1]["reply"], kind)
        self.assertEqual(4, len(soak.replies(3, "subagent", 8080)))
        self.assertIn("http://127.0.0.1:8080/soak/2", soak.replies(2, "http", 8080)[0]["reply"])


if __name__ == "__main__":
    unittest.main()
