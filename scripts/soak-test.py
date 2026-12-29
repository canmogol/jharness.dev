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

CLEAN = {"platform": "test", "turns_sent": 800, "turns_done": 800, "http_turns": 57, "http_hits": 57, "step_errors": 0,
         "model_errors": 0, "exit_code": 0, "leftover_processes": [], "leftover_tmp": []}


def run(turns=800, every=10, live=lambda t: 25000 + (t * 7919) % 9000, memory=lambda t: 60000 + (t * 7919) % 20000, fds=lambda t: 30, threads=lambda t: 60,
        engines=lambda t: 3000 + t % 3 * 2000, children=lambda t: 4, log=lambda t: 7000 * t, tmp=lambda t: 0):
    """Samples of a run of `turns` turns, one every `every` turns, each metric a function of the turn."""
    return [{"t": t / 5.0, "turns": t, "live_kb": live(t), "memory_kb": memory(t), "rss_kb": 2 * memory(t), "engines_kb": engines(t), "fds": fds(t), "threads": threads(t), "children": children(t),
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
    def test_the_second_half_of_the_turns_or_all_after_the_warm_up(self):
        for turns, first in ((800, 400), (560, 300), (400, 300)):
            w = soak.second_half(run(turns=turns))
            self.assertEqual((first, turns), (w[0]["turns"], w[-1]["turns"]))
        self.assertEqual([], soak.second_half(run(turns=290)))

    def test_warm_up_growth_is_ignored(self):
        # Memory climbs for the first half (heap, caches), then stays flat: no leak.
        samples = run(memory=lambda t: 100000 + 2000 * min(t, 400), live=lambda t: 9000 + 60 * min(t, 400))
        self.assertTrue(row(soak.analyze(samples, CLEAN), "memory_kb")["pass"])


class BoundsTest(unittest.TestCase):
    def test_a_clean_run_passes(self):
        v = soak.analyze(run(), CLEAN)
        self.assertTrue(v["pass"], v)
        self.assertEqual({"live_kb", "memory_kb", "engines_kb", "fds", "threads", "children", "tmp_bytes", "tmp_entries", "log_bytes"},
                         {r["metric"] for r in v["rows"]})

    def test_a_memory_leak_fails(self):
        # 400 KB a turn: 40 MB per 100 turns, 80 MB over the window.
        v = soak.analyze(run(memory=lambda t: 500000 + 400 * t), CLEAN)
        r = row(v, "memory_kb")
        self.assertFalse(r["pass"])
        self.assertAlmostEqual(40000, r["per100"], delta=1)
        self.assertFalse(v["pass"])

    def test_a_slow_leak_shows_in_what_the_collector_leaves(self):
        # A nightly run on macOS: 555 turns, a sample every 9; the conversation, emptied every 25 turns, and what the collector left for later come and go.
        # 32 KB a turn stay.
        for leak, passes in ((0, True), (32, False)):
            samples = run(turns=555, every=9, live=lambda t, leak=leak: 22000 + leak * t + t % 25 * 200 + (t * 7919) % 3000)
            for i in samples[::3]:
                i["live_kb"] = None  # no full collection in these five seconds
            v = soak.analyze(samples, dict(CLEAN, turns_sent=555, turns_done=555))
            self.assertTrue(all(v["checks"].values()), v["checks"])
            self.assertEqual(passes, row(v, "live_kb")["pass"], (leak, row(v, "live_kb")))

    def test_the_lowest_of_some_turns_counts_for_memory_only(self):
        window = [{"turns": t, "memory_kb": v, "fds": v} for t, v in ((25, 9), (30, 5), (49, 7), (50, 8), (80, 6), (99, 6))]
        self.assertEqual([(30, 5), (50, 8), (80, 6)], soak.lowest(window, "memory_kb"))
        self.assertEqual(6, len(soak.lowest([{"turns": 25 * i, "live_kb": i} for i in range(6)], "live_kb")))

    def test_a_metric_that_a_sample_lacks_fails(self):
        for name in ("live_kb", "memory_kb", "engines_kb"):
            samples = run()
            del samples[-1][name]
            v = soak.analyze(samples, CLEAN)
            self.assertEqual(["every metric measured"], [k for k, ok in v["checks"].items() if not ok])
            self.assertFalse(v["pass"])

    def test_a_log_that_says_nothing_more_fails(self):
        # As with another form of the log in a new Bun, or a program that stopped writing it.
        for last in (0, 460):
            samples = run()
            for i in samples:
                if i["turns"] > last:
                    i["live_kb"] = None
            v = soak.analyze(samples, CLEAN)
            self.assertEqual(["enough full collections"], [k for k, ok in v["checks"].items() if not ok])
            self.assertFalse(v["pass"])

    def test_a_steep_slope_below_the_floor_passes(self):
        # Over the bound per 100 turns, but 220 turns after the warm-up grow it by less than the floor.
        samples = run(turns=520, every=5, memory=lambda t: 500000 + 65 * t)
        r = row(soak.analyze(samples, dict(CLEAN, turns_sent=520, turns_done=520)), "memory_kb")
        self.assertGreater(r["per100"], r["bound"])
        self.assertTrue(r["pass"])

    def test_engines_that_grow_or_stay_fail(self):
        self.assertFalse(row(soak.analyze(run(engines=lambda t: 3000 + 50 * t), CLEAN), "engines_kb")["pass"])

    def test_the_bounds_are_those_of_the_system_that_ran(self):
        # 8 MB per 100 turns: a healthy session on macOS, where nothing is given back, and none on Linux, wherever it is judged.
        for platform, passes in (("darwin-arm64", True), ("linux-x86_64", False)):
            v = soak.analyze(run(memory=lambda t: 100000 + 80 * t), dict(CLEAN, platform=platform))
            self.assertEqual(passes, row(v, "memory_kb")["pass"], platform)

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
    # As Bun 1.5.0 writes them, without the middle: one that stops the program, and one beside it, whose result comes later.
    ONE = "[GC<%s>: START M 30000kb => %sCollection, ca=1.5kb h=2.5kb i#1:P<Msm(0)>Pbc => %dkb, p=1.4ms (max 2.9), cycle 1.4ms END]\nGC END!\n[GC<%s>: epilogue 0.2ms]\n"
    TWO = "[GC<%s>: START M 24103kb => %sCollection, ca=9552.2kb h=4776.1kb i#1:N<CsMsr> tp=0.3ms 103+0 p=1.7ms (max 6.2)...]\n[GC<%s>: M a=331kb mu=0.6 v=6229kb i#2:P<Msm(0)>Pbc => %dkb, p=6.0ms (max 6.2), cycle 10.7ms END]\nGC END!\n"

    def one(self, kb, kind="Full", heap="0xa1"):
        return self.ONE % (heap, kind, kb, heap)

    def two(self, kb, kind="Full", heap="0xa1"):
        return self.TWO % (heap, kind, heap, kb)

    def test_the_lowest_full_one_since_the_last_look(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "gc.log")

            def say(text):
                with open(path, "a") as f:
                    f.write(text)
            say("")
            c = soak.Collections(path)
            self.assertIsNone(c.lowest())
            say(self.one(900) + self.two(700) + self.one(800) + self.one(300, "Eden") + self.two(200, "Eden"))
            self.assertEqual(700, c.lowest(), "young ones don't count")
            self.assertIsNone(c.lowest(), "none since")
            say(self.two(300, "Eden"))
            self.assertIsNone(c.lowest(), "only a young one since")
            text = self.two(650)
            for part in (text[:60], text[60:200], text[200:-20]):
                say(part)
                self.assertIsNone(c.lowest())
            say(text[-20:] + self.one(20, heap="0xb2") + "a warning about the GC\n")
            self.assertEqual(650, c.lowest(), "another process collects seldom, and doesn't count")
            self.assertEqual("a warning about the GC", c.others())
            say(self.two(640).replace(">: M a=", ">: C a="))
            self.assertEqual(640, c.lowest(), "told by the collector's own thread")
            say("".join(self.two(1000 + i) for i in range(60)))
            self.assertEqual(1000, c.lowest())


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
        self.assertEqual(["every turn finished"], self.failed(turns_done=799))
        self.assertEqual(["no failed step or model call"], self.failed(step_errors=1))
        self.assertEqual(["no failed step or model call"], self.failed(model_errors=2))
        self.assertEqual(["every http turn reached the server"], self.failed(http_hits=3))

    def test_too_short_a_run_fails(self):
        v = soak.analyze(run(turns=490, every=10), dict(CLEAN, turns_sent=490, turns_done=490))
        self.assertFalse(v["pass"])
        self.assertFalse(v["checks"]["enough samples, and 200 turns after the first 300"])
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
