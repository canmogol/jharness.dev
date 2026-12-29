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


def run(turns=400, every=10, live=lambda t: 25000 + (t * 7919) % 9000, memory=lambda t: 60000 + (t * 7919) % 20000, fds=lambda t: 30, threads=lambda t: 60,
        children=lambda t: 4, log=lambda t: 7000 * t, tmp=lambda t: 0):
    """Samples of a run of `turns` turns, one every `every` turns, each metric a function of the turn."""
    return [{"t": t / 5.0, "turns": t, "live_kb": live(t), "memory_kb": memory(t), "rss_kb": 2 * memory(t), "fds": fds(t), "threads": threads(t), "children": children(t),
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
        samples = run(memory=lambda t: 100000 + 2000 * min(t, 200))
        self.assertTrue(row(soak.analyze(samples, CLEAN), "memory_kb")["pass"])


class BoundsTest(unittest.TestCase):
    def test_a_clean_run_passes(self):
        v = soak.analyze(run(), CLEAN)
        self.assertTrue(v["pass"], v)
        self.assertEqual({"live_kb", "memory_kb", "fds", "threads", "children", "tmp_bytes", "tmp_entries", "log_bytes"},
                         {r["metric"] for r in v["rows"]})

    def test_a_memory_leak_fails(self):
        # 400 KB a turn: 40 MB per 100 turns, 80 MB over the window.
        v = soak.analyze(run(memory=lambda t: 500000 + 400 * t), CLEAN)
        r = row(v, "memory_kb")
        self.assertFalse(r["pass"])
        self.assertAlmostEqual(40000, r["per100"], delta=1)
        self.assertFalse(v["pass"])

    def test_a_slow_leak_shows_in_what_the_collector_leaves(self):
        # A nightly run on macOS: 555 turns, a sample every 9; the conversation, emptied every 25 turns, and what the collector left for later come and go. 32 KB a turn stay.
        for leak, passes in ((0, True), (32, False)):
            v = soak.analyze(run(turns=555, every=9, live=lambda t: 22000 + leak * t + t % 25 * 200 + (t * 7919) % 9000), dict(CLEAN, turns_sent=555, turns_done=555))
            self.assertEqual(passes, row(v, "live_kb")["pass"], (leak, row(v, "live_kb")))

    def test_the_lowest_of_some_turns_counts_for_memory_only(self):
        window = [{"turns": t, "memory_kb": v, "fds": v} for t, v in ((25, 9), (30, 5), (49, 7), (50, 8), (80, 6), (99, 6))]
        self.assertEqual([(30, 5), (50, 8), (80, 6)], soak.lowest(window, "memory_kb"))
        self.assertEqual(6, len(soak.lowest([{"turns": 25 * i, "live_kb": i} for i in range(6)], "live_kb")))

    def test_a_metric_that_a_sample_lacks_fails(self):
        samples = run()
        samples[-1]["live_kb"] = None
        v = soak.analyze(samples, CLEAN)
        self.assertEqual(["every metric measured"], [k for k, ok in v["checks"].items() if not ok])
        self.assertFalse(v["pass"])
        del samples[-1]["live_kb"]
        self.assertFalse(soak.analyze(samples, CLEAN)["pass"])

    def test_a_steep_slope_below_the_floor_passes(self):
        # Over the bound per 100 turns, but 50 turns of window grow it by less than the floor.
        samples = run(turns=100, every=5, memory=lambda t: 500000 + 120 * t)
        result = dict(CLEAN, turns_sent=100, turns_done=100)
        self.assertTrue(row(soak.analyze(samples, result), "memory_kb")["pass"])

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
        self.assertTrue(row(soak.analyze(run(memory=lambda t: 900000 - 300 * t), CLEAN), "memory_kb")["pass"])

    def test_a_log_that_grows_faster_each_turn_fails(self):
        v = soak.analyze(run(log=lambda t: t ** 3 // 10), CLEAN)
        self.assertFalse(row(v, "log_bytes")["pass"])

    def test_a_steady_or_small_log_passes(self):
        self.assertTrue(row(soak.analyze(run(log=lambda t: 9000 * t), CLEAN), "log_bytes")["pass"])
        self.assertTrue(row(soak.analyze(run(log=lambda t: t * t // 100), CLEAN), "log_bytes")["pass"])

    def test_custom_bounds(self):
        v = soak.analyze(run(fds=lambda t: 30 + t // 10), CLEAN, bounds={"fds": (20.0, 4, "")})
        self.assertTrue(row(v, "fds")["pass"])


class CollectionsTest(unittest.TestCase):
    LINE = "[GC<%s>: START M 30000kb => EdenCollection, ca=1.5kb h=2.5kb v=0kb i#1:P<Msm(0)>Pbc => %dkb, p=1.4ms (max 2.9), cycle 1.4ms END]\nGC END!\n[GC<%s>: epilogue 0.2ms]\n"

    def test_the_lowest_since_the_last_look(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "gc.log")

            def say(text):
                with open(path, "a") as f:
                    f.write(text)

            def gc(kb, heap="0xa1"):
                return self.LINE % (heap, kb, heap)
            say("")
            c = soak.Collections(path)
            self.assertIsNone(c.lowest())
            say(gc(900) + gc(700) + gc(800))
            self.assertEqual(700, c.lowest())
            self.assertEqual(700, c.lowest(), "none since: what is known")
            half = gc(650)
            say(half[:60])
            self.assertEqual(700, c.lowest())
            say(half[60:] + gc(20, "0xb2") + "a warning of the program\n")
            self.assertEqual(650, c.lowest(), "another process collects seldom, and doesn't count")
            self.assertEqual("a warning of the program", c.others())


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
        samples = run(memory=lambda t: 500000 + 400 * t)
        result = dict(CLEAN, leftover_processes=[77])
        text = soak.summary(soak.analyze(samples, result), result, samples)
        self.assertIn("## Soak test (test): FAIL", text)
        self.assertIn("| memory_kb | ", text)
        self.assertIn("| log bytes per turn | ", text)
        self.assertIn("| no child process left | FAIL |", text)
        self.assertIn("leftover_processes: `[77]`", text)
        self.assertRegex(text, r"\| memory_kb \|[^\n]*\| FAIL \|")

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
