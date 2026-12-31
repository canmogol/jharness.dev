#!/usr/bin/env python3
"""Checks scripts/differential.py's normalising, grouping, allow-list and comparison (spec 170). Run by the lint job:
`python3 -I scripts/differential-test.py`."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "differential.py")
spec = importlib.util.spec_from_file_location("differential", SCRIPT)
diff = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diff)


def ev(type_, agent="main", **body):
    return dict({"id": "x", "ts": "2026-01-01T00:00:00Z", "session": "s-2026-01-01T000000Z-abcd", "agent": agent, "turn": 1,
                 "source": "host", "type": type_}, **body)


def stream(events, run="r", by_turn=False):
    n = diff.Normaliser({"/w/out": "<OUT>"}, 4567)
    return diff.group(run, [n.event(e) for e in events], by_turn)


class NormaliseTest(unittest.TestCase):
    def setUp(self):
        self.n = diff.Normaliser({"/tmp/a/out": "<OUT>", "/tmp/a/out/ws": "<WS>", "/tmp/j": "<JTMP>"}, 40123)

    def test_drops_the_id_and_time(self):
        e = self.n.event(ev("turn.started"))
        self.assertNotIn("id", e)
        self.assertNotIn("ts", e)

    def test_only_the_envelope_loses_its_id(self):
        # A plugin row's or an operation's own id is part of what the build produced (review of PR #287).
        e = self.n.event(ev("plugins.list", rows=[{"id": "p1"}]))
        self.assertEqual([{"id": "p1"}], e["rows"])

    def test_limits_and_counts_stay_visible(self):
        # A build that reads a limit wrongly must still differ: only timings are placeholders.
        e = self.n.event(ev("sandbox.watchdog", wallClockMs=30000, timeoutMs=10000, cpuLimitMs=2000, items=3, waitedMs=7))
        self.assertEqual((30000, 10000, 2000, 3, "<N>"),
                         (e["wallClockMs"], e["timeoutMs"], e["cpuLimitMs"], e["items"], e["waitedMs"]))

    def test_a_fixed_port_stays_and_the_servers_port_is_replaced(self):
        self.assertEqual(1, self.n.event(ev("network.blocked", port=1))["port"])
        self.assertEqual("<PORT>", self.n.event(ev("network.allowed", port=40123))["port"])

    def test_a_limit_in_log_text_stays(self):
        self.assertEqual("Maximum CPU time limit of 2s exceeded after <DUR>",
                         self.n.screen("Maximum CPU time limit of 2s exceeded after 2004 ms"))

    def test_json_text_with_nothing_to_replace_is_kept_as_written(self):
        raw = '["\\u00e9", 1]'
        self.assertEqual(raw, self.n.event(ev("custom.result", value=raw))["value"])

    def test_sessions_are_numbered_in_order(self):
        a = self.n.event(ev("x", session="s-2026-01-01T000000Z-aaaa"))
        b = self.n.event(ev("x", session="s-2026-01-01T000001Z-bbbb", text="from s-2026-01-01T000000Z-aaaa"))
        self.assertEqual("<S1>", a["session"])
        self.assertEqual("<S2>", b["session"])
        self.assertEqual("from <S1>", b["text"])

    def test_paths_longest_first(self):
        self.assertEqual("<WS>/a.txt and <OUT>/home", self.n.text("/tmp/a/out/ws/a.txt and /tmp/a/out/home"))
        self.assertEqual("<JTMP>/jharness-<N>/tmp", self.n.text("/tmp/j/jharness-a1B2c3/tmp"))
        self.assertEqual("<JTMP>/jharness-engine", self.n.text("/tmp/j/jharness-engine"))

    def test_durations_and_pids_but_not_counts(self):
        e = self.n.event(ev("process.completed", durationMs=12, waitedMs=3, pid=999, exitCode=1, lines=4))
        self.assertEqual(("<N>", "<N>", "<N>"), (e["durationMs"], e["waitedMs"], e["pid"]))
        self.assertEqual((1, 4), (e["exitCode"], e["lines"]))

    def test_the_port_only_after_a_colon(self):
        self.assertEqual("http://127.0.0.1:<PORT>/x 40123 bytes", self.n.text("http://127.0.0.1:40123/x 40123 bytes"))

    def test_commit_hashes(self):
        self.assertEqual("[main <HASH>] notes\n<HASH> start", self.n.text("[main 1a2b3c4] notes\n9f8e7d6 start"))
        self.assertEqual("[main <HASH>] notes\n<HASH> start", self.n.text("[main 1234567] notes\n7654321 start"))
        self.assertEqual("[main <HASH>] notes\n<HASH> start", self.n.text("[main ecdadba] notes\nfacebad start"))
        self.assertEqual("size 1234567", self.n.text("size 1234567"))

    def test_commit_hashes_inside_a_json_encoded_result(self):
        # A custom.result value is JSON text: git's lines there are separated by an escaped newline, so a digit-only
        # hash at a line's start was missed in one build's run and replaced in the other's (CI, spec 170's PR).
        for h in ("9014775", "1a2b3c4"):
            raw = json.dumps([0, f"{h} notes\nb173118 start\n"])
            e = self.n.event(ev("custom.result", value=raw))
            self.assertEqual([0, "<HASH> notes\n<HASH> start\n"], json.loads(e["value"]), h)

    def test_limit_measurements_keep_the_limit(self):
        self.assertEqual("Maximum CPU time limit of 2000ms exceeded. Time executed <N>ms.",
                         self.n.text("Maximum CPU time limit of 2000ms exceeded. Time executed 2004ms."))

    def test_rg_timings(self):
        self.assertEqual('{"elapsed":{"secs":"<N>","nanos":"<N>","human":"<N>"}}',
                         self.n.text('{"elapsed":{"secs":0,"nanos":27754,"human":"0.000028s"}}'))

    def test_screen_text_times_dates_and_durations(self):
        self.assertEqual("── <DATE> ──\n<HH:MM>  t1  process.completed  durationMs=<N> in <DUR>",
                         self.n.screen("── 2026-12-14 ──\n10:33:24  t1  process.completed  durationMs=22 in 13 ms"))
        self.assertIn("sessions/<DIR>/", self.n.screen("/x/.jharness/sessions/abc-123/s.jsonl"))
        self.assertEqual("~/.jharness/projects/<DIR>/protected-files", self.n.text("~/.jharness/projects/tmp-jh-x1-ws-0a1b2c3/protected-files"))
        self.assertEqual("src/projects/mine/a.txt", self.n.text("src/projects/mine/a.txt"))

    def test_a_cut_log_line_ends_at_its_last_path(self):
        def cut(folder, rest="", at=60):
            return f'10:33  t0  x  {{"path":"~/.jharness/projects/{folder}/a","found":false,"n":0{rest}'[:at] + "\u2026"
        short, long = self.n.log(cut("ws-1")), self.n.log(cut("workspace-1"))
        self.assertEqual(short, long)
        self.assertEqual(short, '<HH:MM>  t0  x  {"path":"~/.jharness/projects/<DIR>\u2026')
        # A cut line without a path is the same everywhere, and one that isn't cut is kept whole.
        self.assertEqual(self.n.log("10:33  t1  a long wor\u2026"), "<HH:MM>  t1  a long wor\u2026")
        whole = '10:33  t0  x  {"path":"~/.jharness/projects/ws-1/a","found":false}'
        self.assertTrue(self.n.log(whole + "\n" + cut("ws-1")).startswith('<HH:MM>  t0  x  {"path":"~/.jharness/projects/<DIR>/a","found":false}\n'))


class GroupTest(unittest.TestCase):
    def test_main_first_then_agents_by_name_each_in_order(self):
        g = stream([ev("a"), ev("b", agent="sub-2"), ev("c", agent="sub-1"), ev("d"), ev("e", agent="sub-1")])
        self.assertEqual([("main", 0, "a"), ("main", 1, "d"), ("sub-1", 0, "c"), ("sub-1", 1, "e"), ("sub-2", 0, "b")],
                         [(r["agent"], r["n"], r["event"]["type"]) for r in g])

    def test_by_turn_compares_a_turn_as_a_set(self):
        a = stream([ev("x", turn=0), ev("y", turn=0), ev("z")], by_turn=True)
        b = stream([ev("y", turn=0), ev("x", turn=0), ev("z")], by_turn=True)
        self.assertIsNone(diff.compare(a, b, []))
        self.assertIsNotNone(diff.compare(stream([ev("x"), ev("y")]), stream([ev("y"), ev("x")]), []))


class CompareTest(unittest.TestCase):
    def test_equal_streams_match(self):
        a = stream([ev("a", x=1), ev("b", agent="sub-1")])
        self.assertIsNone(diff.compare(a, stream([ev("a", x=1), ev("b", agent="sub-1")]), []))

    def test_names_the_first_differing_event_and_its_fields(self):
        a = stream([ev("a"), ev("api.call", api="readBytes", status="ok"), ev("c", v=1)])
        b = stream([ev("a"), ev("api.call", api="readBytes", status="error", error="unsupported charset"), ev("c", v=2)])
        d = diff.compare(a, b, [])
        self.assertEqual("run r, agent main, event 1", d["where"])
        self.assertEqual("api.call", d["type"])
        self.assertEqual([("status", "ok", "error"), ("error", "<missing>", "unsupported charset")], d["fields"])
        self.assertIn("First difference: run r, agent main, event 1 (api.call).", diff.describe(d))

    def test_a_missing_event_is_named_with_its_side(self):
        d = diff.compare(stream([ev("a"), ev("b")]), stream([ev("a")]), [])
        self.assertEqual(("A", "b"), (d["only"], d["event"]["type"]))
        d = diff.compare(stream([ev("a")]), stream([ev("a"), ev("b", agent="sub-1")]), [])
        self.assertEqual(("B", "sub-1"), (d["only"], d["where"].split(", ")[1].split()[1]))

    def test_a_changed_type_names_both(self):
        d = diff.compare(stream([ev("a")]), stream([ev("b")]), [])
        self.assertEqual("a / b", d["type"])

    def test_multi_line_values_show_a_diff(self):
        d = diff.compare(stream([ev("p", output="one\ntwo\n")]), stream([ev("p", output="one\nthree\n")]), [])
        text = diff.describe(d)
        self.assertIn("-two", text)
        self.assertIn("+three", text)


class AllowTest(unittest.TestCase):
    def allow(self, entries, pair="os"):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump({"entries": entries}, f)
        try:
            return diff.load_allow(f.name, pair)
        finally:
            os.unlink(f.name)

    def test_a_field_is_masked_for_its_pair_only(self):
        entries = [{"type": "sandbox.os", "field": "mechanism", "pairs": ["os"], "reason": "bubblewrap or seatbelt"}]
        a = stream([ev("sandbox.os", mechanism="bubblewrap")])
        b = stream([ev("sandbox.os", mechanism="seatbelt")])
        self.assertIsNone(diff.compare(a, b, self.allow(entries, "os")))
        self.assertIsNotNone(diff.compare(a, b, self.allow(entries, "repeat")))

    def test_the_views_copy_of_an_event_is_masked_like_the_event(self):
        entries = [{"type": "sandbox.os", "field": "mechanism", "pairs": ["os"], "reason": "bubblewrap or seatbelt"},
                   {"type": "process.retried", "field": "*", "pairs": ["os"], "reason": "macOS only"}]
        allow = self.allow(entries)
        a = stream([ev("view.event", data={"type": "sandbox.os", "mechanism": "bubblewrap"})])
        b = stream([ev("view.event", data={"type": "sandbox.os", "mechanism": "seatbelt"})])
        self.assertIsNone(diff.compare(a, b, allow))
        self.assertIsNotNone(diff.compare(a, b, self.allow(entries, "repeat")))
        self.assertIsNotNone(diff.compare(stream([ev("view.event", data={"type": "sandbox.os", "tmp": "/a"})]),
                                          stream([ev("view.event", data={"type": "sandbox.os", "tmp": "/b"})]), allow))
        self.assertIsNone(diff.compare(stream([ev("a"), ev("view.event", data={"type": "process.retried"})]),
                                       stream([ev("a")]), allow))

    def test_an_agent_filter_reads_the_agent_of_the_views_copy(self):
        allow = self.allow([{"type": "sandbox.os", "agent": "main", "field": "mechanism", "pairs": ["os"], "reason": "main's"}])
        def view(mech, agent="main"):
            return [{"run": "view", "agent": "events", "n": 0,
                     "event": {"type": "view.event", "data": {"type": "sandbox.os", "agent": agent, "mechanism": mech}}}]
        self.assertIsNone(diff.compare(view("bubblewrap"), view("seatbelt"), allow))
        self.assertIsNotNone(diff.compare(view("bubblewrap", "sub-1"), view("seatbelt", "sub-1"), allow))

    def test_a_star_field_drops_the_event_and_renumbers(self):
        entries = [{"type": "process.retried", "field": "*", "pairs": ["os"], "reason": "macOS only"}]
        a = stream([ev("a"), ev("process.retried"), ev("b", v=1)])
        b = stream([ev("a"), ev("b", v=1)])
        self.assertIsNone(diff.compare(a, b, self.allow(entries)))

    def test_prefix_where_match_agent_and_nested_fields(self):
        entries = [{"type": "process.*", "where": {"executable": "rg"}, "field": "path", "pairs": ["os"], "reason": "rg's folder"},
                   {"type": "x", "match": "special", "agent": "sub-1", "field": "a.b", "pairs": ["os"], "reason": "nested"}]
        allow = self.allow(entries)
        self.assertIsNone(diff.compare(stream([ev("process.started", executable="rg", path="/usr/bin/rg")]),
                                       stream([ev("process.started", executable="rg", path="/opt/homebrew/bin/rg")]), allow))
        self.assertIsNotNone(diff.compare(stream([ev("process.started", executable="git", path="/usr/bin/git")]),
                                          stream([ev("process.started", executable="git", path="/opt/git")]), allow))
        self.assertIsNone(diff.compare(stream([ev("x", agent="sub-1", a={"b": 1}, t="special")]),
                                       stream([ev("x", agent="sub-1", a={"b": 2}, t="special")]), allow))
        self.assertIsNotNone(diff.compare(stream([ev("x", a={"b": 1}, t="special")]), stream([ev("x", a={"b": 2}, t="special")]), allow))

    def test_every_entry_needs_a_reason(self):
        with self.assertRaises(ValueError):
            self.allow([{"type": "x", "field": "y", "pairs": ["os"]}])

    def test_the_checked_in_list_loads_and_gives_reasons(self):
        for pair in ("os", "repeat"):
            for e in diff.load_allow(diff.ALLOW, pair):
                self.assertGreater(len(e["reason"]), 10, e)


class CommandTest(unittest.TestCase):
    def test_compare_exit_codes_and_summary(self):
        with tempfile.TemporaryDirectory() as t:
            a, b, s = os.path.join(t, "a.jsonl"), os.path.join(t, "b.jsonl"), os.path.join(t, "summary.md")
            for path, v in ((a, 1), (b, 2)):
                with open(path, "w") as f:
                    f.writelines(json.dumps(r) + "\n" for r in stream([ev("a", v=v)]))
            same = subprocess.run([sys.executable, "-I", SCRIPT, "compare", a, a], capture_output=True, text=True, check=False)
            other = subprocess.run([sys.executable, "-I", SCRIPT, "compare", a, b, "--summary", s], capture_output=True, text=True, check=False)
            self.assertEqual(0, same.returncode, same.stdout + same.stderr)
            self.assertEqual(1, other.returncode)
            with open(s) as f:
                text = f.read()
            self.assertIn("DIFFERENT", text)
            self.assertIn("- `v`: A 1, B 2", text)


if __name__ == "__main__":
    unittest.main()
