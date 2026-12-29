#!/usr/bin/env python3
"""Checks scripts/load.py's analysis and its model server's routing (spec 169). Run by the lint job:
`python3 -I scripts/load-test.py`."""
import copy
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import typing
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "load.py")
spec = importlib.util.spec_from_file_location("load", SCRIPT)
load = importlib.util.module_from_spec(spec)
spec.loader.exec_module(load)


def rnd(n, viewers, seconds=10.0, echo=(20.0, 30.0, 40.0)):
    return {"round": n, "viewers": viewers, "warmup": n in (0, 3), "started": 16, "refused": 2, "sub_failures": 0,
            "seconds": seconds, "sub_seconds": [5.0] * 16, "echo_ms": list(echo), "echo_lost": 0}


CLEAN = {
    "platform": "test", "running": 16, "extra": 2, "tools": 500, "plugin_count": 5,
    "measured": {"startup_s": 2.0, "mcp_turn_s": 0.5, "main_request_kb": 40.0, "grep_s": 1.0, "diff_s": 2.0, "write_s": 1.0,
                 "print_s": 1.0, "long_reply_s": 1.0, "result_chars": 30100, "log_line_kb": 1200.0, "outputs_memory_mb": 160.0,
                 "burst_memory_mb": 170.0, "burst_engines_mb": 100.0, "burst_threads": 20, "viewer_lag_s": 0.5, "threads_left": 0, "fds_left": 1},
    "rounds": [rnd(0, False), rnd(1, False), rnd(2, False), rnd(3, True), rnd(4, True, 11.0), rnd(5, True, 12.0)],
    "sub_http_hits": 96, "mcp_ok": True, "outputs_ok": True,
    "viewers": {"connected": 8, "ninth": 503, "readers_complete": True, "stuck_slot_freed": True},
    "plugins": {"ran": {f"load{i}": 10 for i in range(5)}, "failed": [], "off": []},
    "model_errors": 0, "model_retries": 1, "exit_code": 0, "leftover_processes": [], "leftover_tmp": [],
}


def clean(**changes):
    r = copy.deepcopy(CLEAN)
    r.update(changes)
    return r


def row(verdict, name):
    return next(r for r in verdict["rows"] if r["metric"] == name)


class StatsTest(unittest.TestCase):
    def test_percentiles_by_nearest_rank(self):
        self.assertIsNone(load.pct([], 95))
        self.assertEqual(7, load.pct([7], 95))
        self.assertEqual(95, load.pct(list(range(1, 101)), 95))
        self.assertEqual(10, load.pct(list(range(1, 11)), 95))
        self.assertEqual(1, load.pct([3, 1, 2], 0))

    def test_timestamps_to_nanoseconds(self):
        self.assertAlmostEqual(1797237232.541670, load.ts({"ts": "2026-12-14T08:33:52.541670353Z"}), places=5)
        self.assertEqual(1797237232.0, load.ts({"ts": "2026-12-14T08:33:52Z"}))
        self.assertIsNone(load.ts({"ts": "yesterday"}))
        self.assertIsNone(load.ts({}))

    def test_measurements_skip_warm_up_rounds(self):
        m = load.measurements(CLEAN)
        self.assertEqual(10.0, m["round_s"], "rounds 1 and 2; round 0 warms up")
        self.assertEqual(1.15, m["viewer_round_ratio"], "rounds 4 and 5 over 1 and 2")
        self.assertEqual(40.0, m["echo_max_ms"])
        self.assertEqual(5.0, m["sub_turn_p95_s"])


class VerdictTest(unittest.TestCase):
    def test_many_retries_fail(self):
        v = load.analyze(clean(model_retries=40))
        self.assertFalse(v["pass"])
        self.assertIn("model_retries_pct", [r["metric"] for r in v["rows"] if not r["pass"]])

    def test_a_clean_run_passes(self):
        v = load.analyze(CLEAN)
        self.assertTrue(v["pass"], json.dumps(v, indent=1))
        self.assertEqual(len(load.BOUNDS), len(v["rows"]))

    def test_each_bound_fails_above_it_and_when_missing(self):
        for name, (most, _, _) in load.BOUNDS.items():
            if name in CLEAN["measured"]:
                r = clean()
                r["measured"][name] = most * 2 + 1
                self.assertFalse(row(load.analyze(r), name)["pass"], name)
                del r["measured"][name]
                self.assertFalse(row(load.analyze(r), name)["pass"], name + " missing")

    def test_slow_echoes_and_slow_viewer_rounds_fail(self):
        r = clean()
        r["rounds"][1]["echo_ms"] = [20.0, 3000.0]
        self.assertFalse(row(load.analyze(r), "echo_max_ms")["pass"])
        r = clean()
        for x in r["rounds"][3:]:
            x["seconds"] = 30.0
        self.assertFalse(row(load.analyze(r), "viewer_round_ratio")["pass"])

    def test_each_check_fails(self):
        def failing(r):
            return [k for k, ok in load.analyze(r)["checks"].items() if not ok]

        def round_change(**kw):
            r = clean()
            r["rounds"][2].update(kw)
            return r

        cases = {
            "every phase ran": clean(stuck="round 2: subagents or their replies didn't end in 180 s"),
            "the limit started the most and refused the rest": round_change(refused=0),
            "every subagent step succeeded": round_change(sub_failures=1),
            "every subagent's http call reached the server": clean(sub_http_hits=95),
            "keys echoed during every burst": round_change(echo_lost=1),
            "all MCP tools listed and the last one answered": clean(mcp_ok=False),
            "the outputs' caps held": clean(outputs_ok=False),
            "8 viewers connected and a ninth refused": clean(viewers=dict(CLEAN["viewers"], ninth=200)),
            "every reading viewer got every event": clean(viewers=dict(CLEAN["viewers"], readers_complete=False)),
            "a viewer that stopped reading was cut and its slot freed": clean(viewers=dict(CLEAN["viewers"], stuck_slot_freed=False)),
            "every plugin ran and none failed or turned off": clean(plugins={"ran": {"load0": 3}, "failed": [], "off": []}),
            "no failed model call": clean(model_errors=1),
            "exit code 0": clean(exit_code=1),
            "no child process left": clean(leftover_processes=[42]),
            "no temporary file left": clean(leftover_tmp=["jharness-1"]),
        }
        self.assertEqual(set(cases), set(load.analyze(CLEAN)["checks"]), "a case per check")
        for name, r in cases.items():
            self.assertEqual([name], failing(r), name)
        off = clean(plugins={"ran": {f"load{i}": 1 for i in range(5)}, "failed": [], "off": [{"plugin": "load1"}]})
        self.assertEqual(["every plugin ran and none failed or turned off"], failing(off))

    def test_no_rounds_fails(self):
        self.assertFalse(load.analyze(clean(rounds=[], stuck="no session log or prompt after 60 s"))["pass"])


class SummaryTest(unittest.TestCase):
    def test_the_table_names_each_measurement_and_failure(self):
        r = clean(leftover_processes=[77])
        r["measured"]["grep_s"] = 99.0
        text = load.summary(load.analyze(r), r)
        self.assertIn("## Load test (test): FAIL", text)
        self.assertRegex(text, r"\| grep_s: [^\n]*\| FAIL \|")
        self.assertIn("| no child process left | FAIL |", text)
        self.assertIn("leftover_processes: `[77]`", text)

    def test_a_pass(self):
        text = load.summary(load.analyze(CLEAN), CLEAN)
        self.assertIn(": pass", text.splitlines()[0])
        self.assertNotIn("FAIL", text)


class ModelTest(unittest.TestCase):
    CTX: typing.ClassVar[dict] = {"http_port": 8080, "running": 16, "extra": 2}

    def test_routing_by_the_last_marker_and_the_steps_since(self):
        sys_msg = {"role": "system", "content": "You are JHarness. [[load:not-this]]"}
        self.assertEqual((None, 0), load.route([sys_msg, {"role": "user", "content": "hi"}]))
        msgs = [sys_msg, {"role": "user", "content": "Run it. [[load:grep]]"}]
        self.assertEqual(("grep", 0), load.route(msgs))
        msgs += [{"role": "assistant", "content": "```js\n1\n```"}, {"role": "user", "content": "Result of your code:\n[[load:x]]"}]
        self.assertEqual(("grep", 1), load.route(msgs), "a step's result never routes")
        msgs += [{"role": "assistant", "content": "Done."}, {"role": "user", "content": "Subagent 1-2 is done: ... [[load:sub-1-2]] ... [[load:ack]]"}]
        self.assertEqual(("ack", 0), load.route(msgs), "a new prompt, by its last marker")
        parts = [{"role": "user", "content": [{"type": "text", "text": "[[load:mcp]]"}]}]
        self.assertEqual(("mcp", 0), load.route(parts))

    def test_every_script_ends_with_a_reply_that_runs_no_code(self):
        for rid in ("mcp", "grep", "diff", "write", "print", "burst-0", "sub-0-3", "ack"):
            steps = [load.reply_for(rid, s, self.CTX) for s in range(4)]
            self.assertTrue(any("```js" not in x for x in steps), rid)
        self.assertEqual(load.LONG, load.reply_for("long", 0, self.CTX))
        self.assertIn("[[load:ack]]", load.reply_for("sub-0-3", 2, self.CTX))
        self.assertIn("k < 18", load.reply_for("burst-1", 0, self.CTX), "running + extra")
        self.assertIn("[[load:sub-1-", load.reply_for("burst-1", 0, self.CTX))
        self.assertIn("http://127.0.0.1:8080/load/sub/0-3", load.reply_for("sub-0-3", 0, self.CTX))


class CommandTest(unittest.TestCase):
    def analyze_dir(self, result):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "result.json"), "w") as f:
                json.dump(result, f)
            p = subprocess.run([sys.executable, "-I", SCRIPT, "analyze", d], capture_output=True, text=True, check=False)
            with open(os.path.join(d, "summary.md")) as f:
                return p.returncode, f.read()

    def test_analyze_passes_and_fails(self):
        code, text = self.analyze_dir(CLEAN)
        self.assertEqual(0, code, text)
        code, text = self.analyze_dir(clean(exit_code=137))
        self.assertEqual(1, code, text)
        self.assertIn("| exit code 0 | FAIL |", text)

    def test_usage_errors(self):
        for args in ([], ["run", "x", "--running", "17"], ["run", "x", "--rounds", "1"]):
            p = subprocess.run([sys.executable, "-I", SCRIPT, *args], capture_output=True, text=True, check=False)
            self.assertEqual(2, p.returncode, args)


if __name__ == "__main__":
    unittest.main()
