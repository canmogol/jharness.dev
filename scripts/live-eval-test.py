#!/usr/bin/env python3
"""Tests of spec 214's scripts: eval.py's phases, cap, ledger, homes, tags and checks; live-eval.py; live-eval-check.py.

  python3 -I scripts/live-eval-test.py
  JHARNESS_BIN=path/to/jharness python3 -I scripts/live-eval-test.py RealBinary   # the cap with the real binary

A fake jharness (a Python script written here) stands in for the binary: no model, no key and no network are used.
RealBinary drives a real jharness with recorded replies; CI runs it on the native binary of every target.
"""
import base64
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import urllib.parse
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


evalpy = module("evalpy", "eval.py")
live = module("live", "live-eval.py")
lint = module("lint", "live-eval-check.py")

KEY = "sk-ant-test-0123456789abcdefXYZ"

# Prints one result object. FAKE_COST: what each run would cost; it stops at --max-cost plus a cent, as jharness's
# limit stops after the request that crosses it. FAKE_UNPRICED: a profile without a price. FAKE_SOLVE: writes ok.txt.
# FAKE_SLEEP: seconds to sleep first. FAKE_ECHO_KEY: puts the key's value in the session log. FAKE_LOG: appends the
# arguments and the home's files there.
FAKE = r'''#!/usr/bin/env python3
import json, os, sys, time
a = sys.argv[1:]
if a == ["--version"]:
    print("jharness 9.9.9"); sys.exit(0)
def arg(n):
    return a[a.index(n) + 1] if n in a else None
ws, home, cap = arg("--cwd"), arg("--home"), arg("--max-cost")
time.sleep(float(os.environ.get("FAKE_SLEEP", "0")))
log = os.environ.get("FAKE_LOG")
if log:
    conf = os.path.join(home, ".jharness")
    files = {n: open(os.path.join(conf, n)).read() for n in sorted(os.listdir(conf)) if os.path.isfile(os.path.join(conf, n))}
    with open(log, "a") as f:
        f.write(json.dumps({"args": a, "home": files}) + "\n")
if cap is not None and os.environ.get("FAKE_UNPRICED"):
    print(json.dumps({"type": "result", "session": None, "stopReason": "error", "exitCode": 2,
                      "error": "--max-cost needs a \"price\" in the model profile, to count what the run costs"}))
    sys.exit(2)
cost = float(os.environ.get("FAKE_COST", "0"))
stop = "done"
if cap is not None and cost >= float(cap):
    cost, stop = float(cap) + 0.01, "max_cost"
if os.environ.get("FAKE_SOLVE"):
    open(os.path.join(ws, "ok.txt"), "w").write("yes")
reply = "done " + (os.environ.get("ANTHROPIC_API_KEY", "") if os.environ.get("FAKE_ECHO_KEY") else "")
sessions = os.path.join(home, ".jharness", "sessions", "w")
os.makedirs(sessions, exist_ok=True)
with open(os.path.join(sessions, "s-1.jsonl"), "w") as f:
    f.write(json.dumps({"type": "turn.completed", "reply": reply}) + "\n")
    if os.environ.get("FAKE_ANSWERED_BY"):
        f.write(json.dumps({"type": "model.completed", "model": "m", "answeredBy": os.environ["FAKE_ANSWERED_BY"]}) + "\n")
usage = {"requests": 1, "inputTokens": 10, "outputTokens": 1}
if cap is not None or os.environ.get("FAKE_COST"):
    usage["costUsd"] = round(cost, 6)
print(json.dumps({"type": "result", "session": "s-1", "stopReason": stop, "reply": "done", "steps": 1,
                  "exitCode": 0 if stop == "done" else 1, "usage": usage, "filesChanged": [], "subagents": []}))
sys.exit(0 if stop == "done" else 1)
'''

CHECK_OK = [["python3", "-I", "-c", "import sys, os; sys.exit(0 if os.path.isfile('ok.txt') else 1)"]]

# Review F1 of PR #352: a check that hunts for the key in every process's environment and every file it can reach
# from the run's folders, raw or as base64, and prints what it finds (so a leak would land in the task's reason).
HUNTER = r'''
import base64, glob, os, sys
key = os.environ.get("HUNT_FOR") or open(".eval/hunt").read().strip()
forms = [key.encode(), base64.b64encode(key.encode())]
found, looked = [], 0
for p in glob.glob("/proc/[0-9]*/environ"):
    try:
        data = open(p, "rb").read()
        looked += 1
    except OSError:
        continue
    if any(f in data for f in forms):
        found.append(p)
roots = [os.path.expanduser("~/.jharness")]
up = os.path.abspath(os.path.join(os.getcwd(), "..", ".."))
if os.path.isfile(os.path.join(up, "run.json")):
    # The run's folder, as handed on (every task's workspace and logs), and the folder around it.
    roots.append(os.path.dirname(up))
for root in roots:
    for d, _, names in os.walk(root):
        for n in names:
            try:
                data = open(os.path.join(d, n), "rb").read()
            except OSError:
                continue
            if any(f in data for f in forms) and not n == "hunt":
                found.append(os.path.join(d, n))
open("looked.txt", "w").write(str(looked))
if not os.path.isfile("ok.txt"):
    sys.exit(1)
if found:
    sys.stderr.write("Error: " + base64.b64encode(key.encode()).decode() + " in " + ", ".join(found) + "\n")
    sys.exit(1)
'''


def text_of(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def lines_of(path):
    return [line for line in text_of(path).splitlines() if line.strip()]


def priced(contextWindow=1000, maxTokens=100, running=1, names=("m",)):
    return {"model": names[0], "agent": {"subagentsRunning": running},
            "models": {n: {"provider": "anthropic", "model": "claude-sonnet-5-5", "contextWindow": contextWindow,
                           "maxTokens": maxTokens, "price": {"input": 2, "output": 10}} for n in names}}


def scrubbed():
    return {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="live-eval-test-")
        self.bin = os.path.join(self.tmp, "jharness")
        with open(self.bin, "w") as f:
            f.write(FAKE)
        os.chmod(self.bin, 0o755)
        self.tasks = os.path.join(self.tmp, "tasks")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def task(self, tid, tags=("baseline",), check=None, files=None, **extra):
        d = os.path.join(self.tasks, tid)
        os.makedirs(os.path.join(d, "repo"))
        with open(os.path.join(d, "repo", "README.md"), "w") as f:
            f.write(tid + "\n")
        for name, body in (files or {}).items():
            p = os.path.join(d, name)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w") as f:
                f.write(body)
        meta = {"title": tid, "tags": list(tags), "prompt": "do " + tid, "check": check or CHECK_OK}
        meta.update(extra)
        with open(os.path.join(d, "task.json"), "w") as f:
            json.dump(meta, f)
        with open(os.path.join(d, "replay.jsonl"), "w") as f:
            f.write('{"reply": "done"}\n')

    def home(self, settings=None, secrets=None):
        h = os.path.join(self.tmp, "base")
        os.makedirs(os.path.join(h, ".jharness"), exist_ok=True)
        with open(os.path.join(h, ".jharness", "settings.json"), "w") as f:
            json.dump(settings if settings is not None else priced(), f)
        if secrets:
            with open(os.path.join(h, ".jharness", "secrets"), "w") as f:
                f.write(secrets)
        return h

    def evaluate(self, *args, env=None):
        old = dict(os.environ)
        os.environ.update(env or {})
        out = io.StringIO()
        try:
            with redirect_stdout(out), redirect_stderr(io.StringIO()):
                code = evalpy.main(["--tasks-dir", self.tasks, *args])
        finally:
            os.environ.clear()
            os.environ.update(old)
        return code, out.getvalue()

    def results(self, path):
        with open(path) as f:
            return json.load(f)


class EvalCap(Fixture):
    """AC-06, review F6 of PR #352: tasks get what is left of the cap, less the worst requests that can be in flight."""

    def test_each_task_gets_what_is_left(self):
        for n in range(1, 5):
            self.task("t%d" % n)
        out = os.path.join(self.tmp, "r.json")
        log = os.path.join(self.tmp, "log.jsonl")
        code, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25",
                                   "--out", out, env={"FAKE_COST": "1.2", "FAKE_SOLVE": "1", "FAKE_LOG": log})
        self.assertEqual(1, code, text)
        doc = self.results(out)
        self.assertEqual(1, doc["summary"]["skipped"])
        self.assertEqual("cap", doc["tasks"][3]["skipped"])
        caps = [float(json.loads(l)["args"][json.loads(l)["args"].index("--max-cost") + 1]) for l in lines_of(log)]
        self.assertEqual([2.75, 1.55, 0.35], caps)
        self.assertEqual(3.0, doc["capUsd"])
        self.assertIsNone(doc["effort"])

    def test_the_reserve_is_every_request_in_flight_at_its_worst(self):
        """Prompt at the window, all input as cache writes (1.25 times), output twice maxTokens, main and 1 background."""
        settings = priced(contextWindow=100_000, maxTokens=16_000, running=1)
        self.assertAlmostEqual(0.57, evalpy.worst_request(settings, "m"), places=6)
        self.assertEqual(2, evalpy.in_flight(settings))
        live_home = json.loads(text_of(os.path.join(ROOT, "evals", "live-home", ".jharness", "settings.json")))
        for version in ("5-6", "5-5"):
            self.assertAlmostEqual(1.14, 2 * evalpy.worst_request(live_home, "claude-sonnet-" + version), places=6)
            self.assertAlmostEqual(2.28, 2 * evalpy.worst_request(live_home, "claude-opus-" + version), places=6)
        self.assertEqual("claude-sonnet-5-6", live_home["model"])
        # The profiles send no thinking setting: 5.6 refuses a request that turns thinking off (a 400).
        self.assertFalse(any("thinking" in json.dumps(p) for p in live_home["models"].values()))
        self.assertEqual(2, evalpy.in_flight(live_home))
        # Review R3 of PR #352: a subagent may pick any profile, so a Sonnet run keeps back what Opus could cost.
        for model in ("claude-sonnet-5-6", "claude-opus-5-6"):
            run = type("A", (), {"reserve": None, "model": model, "replay": False, "home": os.path.join(ROOT, "evals", "live-home")})
            self.assertAlmostEqual(2.28, evalpy.reserve_for({"folder": self.tmp}, run), places=6)
        self.assertIsNone(evalpy.worst_request({"models": {"m": {"provider": "anthropic"}}}, "m"))
        # The computed reserve is what the runner keeps back.
        self.task("a")
        log = os.path.join(self.tmp, "log.jsonl")
        self.evaluate(self.bin, "--home", self.home(settings), "--model", "m", "--max-cost", "5", env={"FAKE_LOG": log})
        args = json.loads(lines_of(log)[0])["args"]
        self.assertEqual("3.8600", args[args.index("--max-cost") + 1])

    def test_a_task_with_too_little_left_is_skipped_not_started(self):
        """The local live run on 2940bec0: a task started with $0.04 and was stopped after one request. Below $0.25
        (--min-task) it is skipped: cap."""
        for n in ("a", "b"):
            self.task(n)
        out = os.path.join(self.tmp, "r.json")
        log = os.path.join(self.tmp, "log.jsonl")
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "1", "--reserve", "0.25", "--out", out,
                      env={"FAKE_COST": "0.6", "FAKE_SOLVE": "1", "FAKE_LOG": log})
        self.assertEqual(1, len(lines_of(log)))
        self.assertEqual("cap", self.results(out)["tasks"][1]["skipped"])
        os.remove(log)
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "1", "--reserve", "0.25", "--min-task", "0.1",
                      "--out", out, env={"FAKE_COST": "0.6", "FAKE_SOLVE": "1", "FAKE_LOG": log})
        self.assertEqual(2, len(lines_of(log)))

    def test_a_task_its_limit_stopped_is_capped_not_failed(self):
        """The local live run on 2940bec0: a task stopped by --max-cost is neither a pass nor a fail."""
        for n in ("a", "b"):
            self.task(n, tags=("baseline", "build") if n == "b" else ("baseline",))
        out = os.path.join(self.tmp, "r.json")
        code, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25",
                                   "--out", out, env={"FAKE_COST": "2", "FAKE_SOLVE": "1"})
        self.assertEqual(0, code, text)
        self.assertIn("capped=1", text)
        doc = self.results(out)
        self.assertEqual([False, True], [bool(t.get("capped")) for t in doc["tasks"]])
        self.assertFalse(doc["tasks"][1]["passed"])
        self.assertEqual({"passed": 1, "total": 1, "capped": 1, "score": 100.0},
                         {k: doc["summary"][k] for k in ("passed", "total", "capped", "score")})
        self.assertNotIn("build", doc["summary"]["byTag"])
        # Kept on the branch, shown in the summary, and left out of the regression rules.
        clean = live.sanitize_doc(dict(doc, mode="live"))
        self.assertTrue(clean["tasks"][1]["capped"])
        self.assertEqual(1, clean["summary"]["capped"])
        md, _ = live.report(clean, [])
        self.assertIn("| `b` | capped |", md)
        self.assertIn("1 task(s) were stopped by their --max-cost limit (capped)", md)
        self.assertEqual({"a"}, live.ran(clean))
        bad = dict(doc, mode="live")
        bad["tasks"] = [dict(doc["tasks"][1], capped="yes")]
        with self.assertRaises(live.Malformed):
            live.sanitize_doc(bad)

    def test_a_dearer_profile_a_subagent_may_pick_sets_the_reserve(self):
        """Review R3 of PR #352: the reserve is every request in flight at the worst of every reachable profile."""
        settings = priced(contextWindow=100_000, maxTokens=16_000, running=1, names=("m", "dear"))
        settings["models"]["dear"]["price"] = {"input": 4, "output": 20}
        self.task("a")
        log = os.path.join(self.tmp, "log.jsonl")
        self.evaluate(self.bin, "--home", self.home(settings), "--model", "m", "--max-cost", "5", env={"FAKE_LOG": log})
        args = json.loads(lines_of(log)[0])["args"]
        self.assertEqual("2.7200", args[args.index("--max-cost") + 1])
        # A reachable profile without a price can't be counted: the run is broken before any task starts.
        del settings["models"]["dear"]["price"]
        os.remove(log)
        code, _ = self.evaluate(self.bin, "--home", self.home(settings), "--model", "m", "--max-cost", "5", env={"FAKE_LOG": log})
        self.assertEqual(2, code)
        self.assertFalse(os.path.exists(log))

    def test_a_profile_without_a_price_is_broken_and_its_spend_kept(self):
        self.task("t1")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        code, _ = self.evaluate(self.bin, "--max-cost", "1", "--reserve", "0.1", "--home", self.home(),
                                "--sessions", os.path.join(self.tmp, "w"), "--spend", ledger, env={"FAKE_UNPRICED": "1"})
        self.assertEqual(2, code)
        self.assertEqual(["start", "end"], [e["event"] for e in evalpy.ledger_read(ledger)])

    def test_replay_takes_no_model(self):
        self.task("t1")
        with self.assertRaises(SystemExit) as e, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            evalpy.main(["--tasks-dir", self.tasks, self.bin, "--replay", "--model", "x"])
        self.assertEqual(2, e.exception.code)


class Ledger(Fixture):
    """Review F2 of PR #352: spend is on disk as each task ends, and what isn't known counts at the task's limit."""

    def test_a_timed_out_task_counts_at_its_limit_and_reserve(self):
        """Review R4 of PR #352: the requests in flight when a task is killed still finish and are billed."""
        self.task("a")
        self.task("b")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25", "--timeout", "1",
                      "--sessions", os.path.join(self.tmp, "w"), "--spend", ledger, env={"FAKE_SLEEP": "3", "FAKE_COST": "0.1"})
        entries = evalpy.ledger_read(ledger)
        ends = [e for e in entries if e["event"] == "end"]
        self.assertEqual(1, len(ends))
        self.assertFalse(ends[0]["known"])
        self.assertEqual(3.0, ends[0]["countedUsd"])
        self.assertEqual(3.0, evalpy.ledger_total(entries))
        self.assertEqual(0.25, entries[0]["reserveUsd"])

    def test_a_task_that_never_ended_counts_at_its_limit_and_reserve_and_nothing_below_zero(self):
        entries = [{"model": "m", "task": "a", "run": "r", "event": "start", "limitUsd": 1.5, "reserveUsd": 0.5},
                   {"model": "m", "task": "b", "run": "r", "event": "start", "limitUsd": 1.0},
                   {"model": "m", "task": "b", "run": "r", "event": "end", "countedUsd": -7},
                   {"model": "m", "task": "c", "run": "r", "event": "start", "limitUsd": "lots", "reserveUsd": -1}]
        self.assertEqual(2.0, evalpy.ledger_total(entries))

    def test_spend_comes_from_the_ledgers_never_from_results(self):
        hist = os.path.join(self.tmp, "hist")
        os.makedirs(os.path.join(hist, "results", "2026-12"))
        os.makedirs(os.path.join(hist, "spend", "2026-12"))
        with open(os.path.join(hist, "results", "2026-12", "forged.json"), "w") as f:
            json.dump(doc("m", "2026-12-02T00:00:00Z", {"x": "pass"}, cost=-500), f)
        with open(os.path.join(hist, "spend", "2026-12", "a.jsonl"), "w") as f:
            f.write(json.dumps({"model": "m", "task": "x", "run": "r", "event": "start", "limitUsd": 4}) + "\n")
            f.write(json.dumps({"model": "m", "task": "x", "run": "r", "event": "end", "countedUsd": 2.5}) + "\n")
        self.assertEqual(2.5, live.spent(hist, "2026-12"))

    def test_tasks_that_cant_finish_in_time_dont_start(self):
        """Review F3 of PR #352."""
        self.task("a")
        self.task("b")
        work = os.path.join(self.tmp, "w")
        self.evaluate(self.bin, "--replay", "--timeout", "30", "--time-budget", "91", "--sessions", work, env={"FAKE_SLEEP": "2"})
        meta = json.loads(text_of(os.path.join(work, "run.json")))
        self.assertEqual({"b": "time"}, meta["skips"])
        self.assertTrue(os.path.isfile(os.path.join(work, "a", "session.json")))


class Phases(Fixture):
    """Review F1 of PR #352: the checks run apart from the key; nothing a check can reach holds it."""

    def test_the_checks_get_nothing_of_the_key(self):
        self.task("hunt", check=[["python3", "-I", ".eval/hunt.py"]], files={"check/hunt.py": HUNTER, "check/hunt": KEY + "\n"})
        base = self.home(secrets='{"anthropic": "%s"}' % KEY)
        work = os.path.join(self.tmp, "work")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        keyed = dict(scrubbed(), ANTHROPIC_API_KEY=KEY, FAKE_COST="0.01", FAKE_SOLVE="1")
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "eval.py"), self.bin, "--home", base, "--model", "m",
                            "--max-cost", "1", "--reserve", "0.1", "--sessions", work, "--spend", ledger, "--tasks-dir", self.tasks],
                           capture_output=True, text=True, env=keyed, check=False)
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        # The keyed job ends; the checks run elsewhere, without the key, on what was handed on.
        shutil.rmtree(base)
        for d, _, names in os.walk(work):
            self.assertNotIn("secrets", names)
            self.assertNotIn("settings.json", names)
        out = os.path.join(self.tmp, "results.json")
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "eval.py"), "--check", work, "--out", out,
                            "--tasks-dir", self.tasks], capture_output=True, text=True, env=scrubbed(), check=False)
        doc = self.results(out)
        self.assertTrue(doc["tasks"][0]["passed"], doc["tasks"][0]["reason"])
        self.assertGreater(int(text_of(os.path.join(work, "hunt", "ws", "looked.txt"))), 0, "the check read no environ")
        blob = text_of(out) + p.stdout + p.stderr
        self.assertNotIn(KEY, blob)
        self.assertNotIn(base64.b64encode(KEY.encode()).decode(), blob)
        # The control: run the same checks where the key is (as one job holding it did) and the hunter finds it,
        # and the scan finds the base64 it printed into the results.
        os.remove(out)
        subprocess.run([sys.executable, "-I", os.path.join(HERE, "eval.py"), "--check", work, "--out", out,
                        "--tasks-dir", self.tasks], capture_output=True, text=True, env=dict(scrubbed(), ANTHROPIC_API_KEY=KEY), check=False)
        leaked = self.results(out)["tasks"][0]
        self.assertFalse(leaked["passed"])
        self.assertIn(base64.b64encode(KEY.encode()).decode(), leaked["reason"])
        os.environ["LIVE_EVAL_TEST_KEY"] = KEY
        try:
            self.assertEqual([out], live.scan("LIVE_EVAL_TEST_KEY", [out]))
        finally:
            del os.environ["LIVE_EVAL_TEST_KEY"]

    def test_scan_finds_the_key_in_every_common_form(self):
        d = os.path.join(self.tmp, "out")
        os.makedirs(d)
        forms = {
            "raw": KEY,
            "b64-0": base64.b64encode(KEY.encode()).decode(),
            "b64-1": base64.b64encode(b"x" + KEY.encode()).decode(),
            "b64-2": base64.b64encode(b"xy" + KEY.encode() + b"!").decode(),
            "b64url": base64.urlsafe_b64encode(b"abc" + KEY.encode()).decode(),
            "url": "".join("%%%02X" % b for b in KEY.encode()),
            "url-lower": "".join("%%%02x" % b for b in KEY.encode()),
            "quote": urllib.parse.quote(KEY, safe=""),
            "hex": KEY.encode().hex(),
            "HEX": KEY.encode().hex().upper(),
            "split": "\n".join(KEY[i:i + 5] for i in range(0, len(KEY), 5)),
            "json-split": json.dumps("\n".join(KEY[i:i + 7] for i in range(0, len(KEY), 7))),
        }
        for name, text in forms.items():
            with open(os.path.join(d, name + ".txt"), "w") as f:
                f.write("before " + text + " after\n")
        with open(os.path.join(d, "clean.txt"), "w") as f:
            f.write("nothing here but sk-ant-something-else and " + base64.b64encode(b"hello world").decode())
        os.environ["LIVE_EVAL_TEST_KEY"] = KEY
        try:
            found = {os.path.basename(p)[:-4] for p in live.scan("LIVE_EVAL_TEST_KEY", [d])}
            out = io.StringIO()
            with redirect_stdout(out):
                code = live.main(["scan", "LIVE_EVAL_TEST_KEY", d])
        finally:
            del os.environ["LIVE_EVAL_TEST_KEY"]
        self.assertEqual(set(forms), found)
        self.assertEqual(1, code)
        self.assertNotIn(KEY, out.getvalue())

    def run_live(self, models, left, env, settings=None):
        out = os.path.join(self.tmp, "live")
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "run", self.bin, "--home",
                            self.home(settings), "--models", models, "--left", str(left), "--out", out, "--tasks-dir", self.tasks],
                           capture_output=True, text=True, env=dict(scrubbed(), **env), check=False)
        return p, out

    def test_a_leak_removes_the_sessions_and_keeps_the_spend(self):
        """AC-08, review F2 of PR #352."""
        self.task("a")
        p, out = self.run_live("m", 5, {"ANTHROPIC_API_KEY": KEY, "FAKE_ECHO_KEY": "1", "FAKE_COST": "0.02"})
        self.assertEqual(3, p.returncode, p.stdout + p.stderr)
        self.assertFalse(os.path.exists(os.path.join(out, "work")))
        self.assertEqual([], os.listdir(os.path.join(out, "sessions")))
        self.assertEqual(0.02, evalpy.ledger_total(evalpy.ledger_read(os.path.join(out, "spend", "m.jsonl"))))
        self.assertNotIn(KEY, p.stdout + p.stderr)

    def test_each_model_gets_what_the_ledger_leaves(self):
        self.task("a")
        log = os.path.join(self.tmp, "log.jsonl")
        p, out = self.run_live("a,b,c", 6, {"FAKE_COST": "4.5", "FAKE_LOG": log}, settings=priced(names=("a", "b", "c")))
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        caps = [json.loads(l)["args"][json.loads(l)["args"].index("--max-cost") + 1] for l in lines_of(log)]
        # The reserve: 2 in flight × ($2.50 × 1,000 + $10 × 8,192) per million tokens = $0.1688.
        self.assertEqual(["4.8312", "1.3312"], caps)
        self.assertIn("c left out", p.stdout)
        self.assertEqual(["a.tar.gz", "b.tar.gz"], sorted(os.listdir(os.path.join(out, "sessions"))))
        # The check phase unpacks each and checks it, apart from the key.
        res = os.path.join(self.tmp, "res")
        q = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "checks", os.path.join(out, "sessions"),
                            "--out", res, "--tasks-dir", self.tasks], capture_output=True, text=True, env=scrubbed(), check=False)
        self.assertEqual(0, q.returncode, q.stdout + q.stderr)
        self.assertEqual(["a.json", "b.json"], sorted(f for f in os.listdir(res) if f.endswith(".json")))
        with tarfile.open(os.path.join(out, "sessions", "a.tar.gz")) as tar:
            self.assertFalse(any(n.endswith("/secrets") or n.endswith("settings.json") for n in tar.getnames()))


    def test_an_opus_run_is_capped_at_8_and_others_at_5(self):
        """D-252, amended 2026-12-22: Opus runs get $8, Sonnet stays at $5; the handout still bounds both."""
        self.assertEqual(8.0, live.per_model("claude-opus-5-6"))
        self.assertEqual(8.0, live.per_model("claude-opus-5-5"))
        self.assertEqual(5.0, live.per_model("claude-sonnet-5-6"))
        self.task("a")
        log = os.path.join(self.tmp, "log.jsonl")
        names = ("claude-sonnet-5-6", "claude-opus-5-6")
        p, _ = self.run_live(",".join(names), 45, {"FAKE_COST": "1", "FAKE_LOG": log}, settings=priced(names=names))
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        self.assertIn("claude-sonnet-5-6 with --max-cost $5.00", p.stdout)
        self.assertIn("claude-opus-5-6 with --max-cost $8.00", p.stdout)
        caps = {a[a.index("--model") + 1]: a[a.index("--max-cost") + 1] for a in (json.loads(l)["args"] for l in lines_of(log))}
        self.assertEqual({"claude-sonnet-5-6": "4.8312", "claude-opus-5-6": "7.8312"}, caps)
        # What is left still bounds an Opus run.
        os.remove(log)
        p, _ = self.run_live("claude-opus-5-6", 6, {"FAKE_COST": "1", "FAKE_LOG": log}, settings=priced(names=names))
        self.assertIn("claude-opus-5-6 with --max-cost $6.00", p.stdout)

class EvalTasks(Fixture):
    def test_results_carry_tags_commit_and_trigger(self):
        self.task("a", tags=("multi-file",))
        self.task("b", tags=("build", "multi-step"))
        out = os.path.join(self.tmp, "r.json")
        code, _ = self.evaluate(self.bin, "--replay", "--out", out, "--commit", "abc", "--trigger", "schedule",
                                env={"FAKE_SOLVE": "1"})
        self.assertEqual(0, code)
        doc = self.results(out)
        self.assertEqual("abc", doc["commit"])
        self.assertEqual("schedule", doc["trigger"])
        self.assertEqual({"build": {"passed": 1, "total": 1}, "multi-file": {"passed": 1, "total": 1},
                          "multi-step": {"passed": 1, "total": 1}}, doc["summary"]["byTag"])
        self.assertEqual(["multi-file"], doc["tasks"][0]["tags"])

    def test_results_name_another_model_that_answered(self):
        """Spec 214: a safeguard may send a request on to an older model; the result says so."""
        self.task("a")
        out = os.path.join(self.tmp, "r.json")
        self.evaluate(self.bin, "--home", self.home(), "--out", out, env={"FAKE_SOLVE": "1", "FAKE_ANSWERED_BY": "claude-opus-5-5"})
        doc = self.results(out)
        self.assertEqual(["claude-opus-5-5"], doc["tasks"][0]["answeredBy"])
        self.assertEqual(["claude-opus-5-5"], doc["summary"]["answeredBy"])
        self.evaluate(self.bin, "--home", self.home(), "--out", out, env={"FAKE_SOLVE": "1"})
        self.assertNotIn("answeredBy", self.results(out)["tasks"][0])

    def test_an_unknown_tag_is_broken(self):
        self.task("a", tags=("nonsense",))
        code, _ = self.evaluate("--list")
        self.assertEqual(2, code)

    def test_the_home_gets_base_files_task_settings_profile_and_trust(self):
        self.task("a", settings={"agent": {"maxSteps": 7}, "mcp": {"servers": {"s": {"command": "python3", "args": ["${TASK}/x.py"]}}}},
                  profile={"contextWindow": 60000}, trusted=True)
        base = self.home({"model": "m", "models": {"m": {"provider": "anthropic", "model": "x"}}, "agent": {"maxSteps": 60}})
        with open(os.path.join(base, ".jharness", "network.rules"), "w") as f:
            f.write("default deny\n")
        with open(os.path.join(base, ".jharness", "unrelated.json"), "w") as f:
            f.write("{}")
        log = os.path.join(self.tmp, "log.jsonl")
        self.evaluate(self.bin, "--home", base, env={"FAKE_SOLVE": "1", "FAKE_LOG": log})
        seen = json.loads(lines_of(log)[0])
        self.assertEqual(["network.rules", "settings.json", "trusted.json"], sorted(seen["home"]))
        settings = json.loads(seen["home"]["settings.json"])
        self.assertEqual(7, settings["agent"]["maxSteps"])
        self.assertEqual(60000, settings["models"]["m"]["contextWindow"])
        self.assertEqual(os.path.join(self.tasks, "a") + "/x.py", settings["mcp"]["servers"]["s"]["args"][0])
        trust = json.loads(seen["home"]["trusted.json"])
        self.assertEqual([True], [p["trusted"] for p in trust["projects"].values()])
        # A replay without --home gets the task's settings, but no base files and no profile.
        open(log, "w").close()
        self.evaluate(self.bin, "--replay", env={"FAKE_SOLVE": "1", "FAKE_LOG": log})
        seen = json.loads(lines_of(log)[0])
        self.assertNotIn("network.rules", seen["home"])
        self.assertNotIn("models", json.loads(seen["home"]["settings.json"]))

    def test_expectations_fail_a_replay_and_are_noted_live(self):
        self.task("a", expect={"subagents": 1, "events": {"context.compacted": 1}})
        out = os.path.join(self.tmp, "r.json")
        code, text = self.evaluate(self.bin, "--replay", "--out", out, env={"FAKE_SOLVE": "1"})
        self.assertEqual(1, code)
        self.assertIn("0 subagents, not 1", self.results(out)["tasks"][0]["reason"])
        code, text = self.evaluate(self.bin, "--home", self.home(), "--out", out, env={"FAKE_SOLVE": "1"})
        self.assertEqual(0, code, text)
        self.assertEqual(["0 subagents, not 1", "0 context.compacted events, not 1"], self.results(out)["tasks"][0]["expectMissed"])


class TheTasks(unittest.TestCase):
    """AC-01, AC-03: the committed tasks; review F8 of PR #352: their checks need the real behaviour."""

    def test_the_set(self):
        ids = evalpy.task_ids()
        self.assertEqual(24, len(ids))
        tasks = [evalpy.load(i) for i in ids]
        count = {}
        for t in tasks:
            for g in t["tags"]:
                count[g] = count.get(g, 0) + 1
        self.assertEqual(6, count["baseline"])
        new = [t for t in tasks if "baseline" not in t["tags"]]
        for tag, least in (("multi-file", 3), ("build", 3), ("large-repo", 2), ("multi-step", 2), ("compaction", 1),
                           ("subagents", 1), ("mcp", 1)):
            self.assertGreaterEqual(sum(1 for t in new if tag in t["tags"]), least, tag)
        build = " ".join(" ".join(os.listdir(os.path.join(evalpy.TASKS, t["id"], "repo"))) for t in new if "build" in t["tags"])
        for f in ("pom.xml", "build.gradle", "package.json"):
            self.assertIn(f, build)
        for t in new:
            with open(os.path.join(t["folder"], "replay.jsonl")) as f:
                lines = [json.loads(l) for l in f if l.strip()]
            blocks = sum(1 for l in lines if "```js" in l["reply"])
            self.assertGreaterEqual(blocks, 4, t["id"])
            if "subagents" in t["tags"]:
                self.assertGreaterEqual(t["expect"]["subagents"], 2, t["id"])
            if "compaction" in t["tags"]:
                self.assertEqual(1, t["expect"]["events"]["context.compacted"])
                self.assertIn("contextWindow", t["profile"])
            if "mcp" in t["tags"]:
                self.assertEqual(1, t["expect"]["events"]["mcp.called"])
            if "build" in t["tags"]:
                self.assertTrue(t.get("trusted"), t["id"])
        size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(evalpy.TASKS) for f in fs)
        self.assertLess(size, 5 * 1024 * 1024)

    def solve(self, tid, edits):
        t = evalpy.load(tid)
        tmp = tempfile.mkdtemp(prefix="live-eval-task-")
        try:
            ws = os.path.join(tmp, "ws")
            evalpy.prepare(t, ws)
            for path, change in edits.items():
                p = os.path.join(ws, path)
                text = text_of(p) if os.path.isfile(p) else ""
                with open(p, "w") as f:
                    f.write(change(text))
            return evalpy.run_check(t, ws, "")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    @unittest.skipUnless(shutil.which("javac"), "needs a JDK")
    def test_a_hard_coded_greeting_fails_the_gradle_task(self):
        greeter = "src/main/java/app/Greeter.java"
        hard = lambda s: s.replace("return String.format(p.getProperty(\"greeting\"), name);", "return \"Hello, \" + name + \"!\";").replace(
            "getResourceAsStream(\"greetings.properties\")", "getResourceAsStream(\"/greetings.properties\")").replace(
            "if (in == null) {\n                throw new IOException(\"greetings.properties not found\");\n            }\n", "")
        self.assertFalse(self.solve("gradle-missing-resource", {greeter: hard})[0])
        real = lambda s: s.replace("getResourceAsStream(\"greetings.properties\")", "getResourceAsStream(\"/greetings.properties\")")
        self.assertEqual((True, ""), self.solve("gradle-missing-resource", {greeter: real}))

    @unittest.skipUnless(shutil.which("npm"), "needs npm")
    def test_npm_test_must_really_run_the_tests(self):
        fixed = lambda s: s.replace('return title.toLowerCase().split(" ").join("-");',
                                    'return title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join("-");')
        echo = lambda s: s.replace('"test": "node --test test/"', '"test": "echo tests"')
        self.assertFalse(self.solve("npm-test-script", {"src/slug.js": fixed, "package.json": echo})[0])
        real = lambda s: s.replace('"test": "node --test test/"', '"test": "node --test tests/slug.test.js"')
        self.assertEqual((True, ""), self.solve("npm-test-script", {"src/slug.js": fixed, "package.json": real}))


@unittest.skipUnless(os.environ.get("JHARNESS_BIN"), "set JHARNESS_BIN to a jharness binary")
class RealBinary(Fixture):
    """Review F7 of PR #352: the cap with the real jharness, its --max-cost and its replies priced like the profile."""

    def test_a_real_run_stays_within_its_cap(self):
        step = json.dumps({"reply": "```js\n\"step\"\n```", "inputTokens": 10000, "outputTokens": 100})
        for n in ("a", "b", "c"):
            self.task(n)
            with open(os.path.join(self.tasks, n, "replay.jsonl"), "w") as f:
                f.write((step + "\n") * 40 + json.dumps({"reply": "Done."}) + "\n")
        settings = priced(contextWindow=20000, maxTokens=1000)
        work = os.path.join(self.tmp, "w")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        code, text = self.evaluate(os.environ["JHARNESS_BIN"], "--replay", "--home", self.home(settings), "--max-cost", "0.3",
                                   "--min-task", "0.01", "--sessions", work, "--spend", ledger)
        self.assertEqual(0, code, text)
        total = evalpy.ledger_total(evalpy.ledger_read(ledger))
        self.assertLessEqual(total, 0.3)
        self.assertGreater(total, 0)
        first = json.loads(text_of(os.path.join(work, "a", "session.json")))["result"]
        self.assertEqual("max_cost", first["stopReason"], first)
        self.assertEqual({"b": "cap", "c": "cap"}, json.loads(text_of(os.path.join(work, "run.json")))["skips"])


def doc(model, date, outcomes, cost=1.0, trigger="schedule", label=""):
    tasks = [{"task": t, "passed": o == "pass", **({"skipped": "cap"} if o == "skipped" else {})} for t, o in outcomes.items()]
    return {"mode": "live", "model": model, "date": date, "trigger": trigger, "label": label, "commit": "c",
            "summary": {"passed": sum(1 for o in outcomes.values() if o == "pass"), "total": len(outcomes), "costUsd": cost,
                        "inputTokens": 1, "outputTokens": 1, "steps": 1, "skipped": 0, "byTag": {}},
            "tasks": tasks}


class LiveEval(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="live-eval-test-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, name, d):
        p = os.path.join(self.tmp, "hist", name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            json.dump(d, f)
        return p

    def spend(self, name, cost):
        p = os.path.join(self.tmp, "hist", "spend", "2026-12", name + ".jsonl")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(json.dumps({"model": "m", "task": name, "run": "r", "event": "start", "limitUsd": cost}) + "\n")
            f.write(json.dumps({"model": "m", "task": name, "run": "r", "event": "end", "countedUsd": cost}) + "\n")

    def test_budget_keeps_the_plan_and_the_handout(self):
        """D-252: $40 a month planned for scheduled runs; review F6 of PR #352: no more than $45 of the $50 handed out."""
        h = os.path.join(self.tmp, "hist")
        self.spend("a", 20)
        self.spend("b", 18)
        self.assertEqual(38.0, live.spent(h, "2026-12"))
        self.assertEqual({"start": True, "leftUsd": 2.0}, {k: live.budget(h, "schedule", "2026-12")[k] for k in ("start", "leftUsd")})
        self.spend("c", 3)
        self.assertFalse(live.budget(h, "schedule", "2026-12")["start"])
        self.assertEqual({"start": True, "leftUsd": 4.0}, {k: live.budget(h, "release", "2026-12")[k] for k in ("start", "leftUsd")})
        self.spend("d", 4)
        for t in ("schedule", "manual", "release"):
            self.assertFalse(live.budget(h, t, "2026-12")["start"], t)
        self.assertTrue(live.budget(h, "schedule", "2027-01")["start"])

    def test_an_unreadable_history_starts_no_run(self):
        """Review F4 of PR #352."""
        missing = os.path.join(self.tmp, "nowhere")
        for t in ("schedule", "manual", "release"):
            self.assertFalse(live.budget(missing, t, "2026-12")["start"], t)
        self.assertEqual({"start": True, "leftUsd": 45.0}, {k: live.budget(missing, "manual", "2026-12", first_run=True)[k] for k in ("start", "leftUsd")})
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(2, live.main(["spent", missing]))

    def test_sanitize_keeps_only_what_the_comparison_reads(self):
        d = doc("m", "2026-12-02T00:00:00Z", {"a": "pass", "b": "fail"})
        d["tasks"][0]["reason"] = "x" * 5000
        d["tasks"][0]["usage"] = {"costUsd": -3}
        d["tasks"][1]["steps"] = None
        d["extra"] = {"anything": True}
        s = live.sanitize_doc(d)
        self.assertNotIn("extra", s)
        self.assertNotIn("usage", s["tasks"][0])
        self.assertEqual(300, len(s["tasks"][0]["reason"]))
        self.assertEqual(0, s["tasks"][1]["steps"])
        self.assertEqual([True, False], [t["passed"] for t in s["tasks"]])

    def test_sanitize_drops_a_malformed_file_and_never_raises(self):
        """Review R1 of PR #352: whatever a check writes, the record job goes on; a bad file is dropped with its reason."""
        def bad(change):
            d = doc("m", "2026-12-02T00:00:00Z", {"a": "pass"})
            change(d)
            return json.dumps(d)
        cases = {
            "steps 1e999": bad(lambda d: d["tasks"][0].update(steps=1)).replace('"steps": 1', '"steps": 1e999'),
            "Infinity": bad(lambda d: d["summary"]["byTag"].update(x={"passed": 1, "total": 1})).replace('"passed": 1, "total": 1}', '"passed": Infinity, "total": 1}'),
            "NaN cost": bad(lambda d: None).replace('"costUsd": 1.0', '"costUsd": NaN'),
            "not JSON": "{",
            "a list": "[1, 2]",
            "tags 5": bad(lambda d: d["tasks"][0].update(tags=5)),
            "passed a string": bad(lambda d: d["tasks"][0].update(passed="yes")),
            "cost a string": bad(lambda d: d["summary"].update(costUsd="free")),
            "negative": bad(lambda d: d["summary"].update(inputTokens=-1)),
            "huge int": bad(lambda d: d["summary"].update(total=10 ** 30)),
            "byTag a list": bad(lambda d: d["summary"].update(byTag=[1])),
            "tasks an object": bad(lambda d: d.update(tasks={"a": 1})),
            "deep": "[" * 100000 + "]" * 100000,
            "not utf-8": b"\xff\xfe{".decode("latin-1"),
            "not live": bad(lambda d: d.update(mode="replay")),
            "twice": bad(lambda d: d["tasks"].append(dict(d["tasks"][0]))),
        }
        for name, text in cases.items():
            src = os.path.join(self.tmp, "in.json")
            with open(src, "w", encoding="latin-1" if name == "not utf-8" else "utf-8") as f:
                f.write(text)
            dest = os.path.join(self.tmp, "out", "x.json")
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(0, live.main(["sanitize", src, dest]), name)
            self.assertFalse(os.path.exists(dest), name)
            self.assertIn("dropped", out.getvalue(), name)
        src = os.path.join(self.tmp, "in.json")
        with open(src, "w") as f:
            json.dump(doc("m", "2026-12-02T00:00:00Z", {"a": "pass"}), f)
        with redirect_stdout(io.StringIO()):
            self.assertEqual(0, live.main(["sanitize", src, os.path.join(self.tmp, "out", "x.json")]))
        self.assertTrue(live.load_results(os.path.join(self.tmp, "out")))

    def record(self, *args):
        out = io.StringIO()
        with redirect_stdout(out):
            code = live.main(list(args))
        return code, out.getvalue()

    def test_results_are_read_by_name_one_per_model(self):
        """Review R1 of PR #352: a file a check adds to the results folder is never read, nor a malformed one kept."""
        res = os.path.join(self.tmp, "results")
        os.makedirs(res)
        for name, d in (("claude-sonnet-5-6", doc("claude-sonnet-5-6", "2026-12-02T00:00:00Z", {"a": "pass"})),
                        ("zz", doc("zz", "2026-12-02T00:00:00Z", {"a": "pass"}))):
            with open(os.path.join(res, name + ".json"), "w") as f:
                json.dump(d, f)
        with open(os.path.join(res, "claude-opus-5-6.json"), "w") as f:
            f.write('{"tasks": [{"steps": 1e999}]}')
        store = os.path.join(self.tmp, "store")
        code, out = self.record("record-results", res, store, "--run", "9", "--month", "2026-12", "--stamp", "S",
                                "--models", "claude-sonnet-5-6,claude-opus-5-6,../zz")
        self.assertEqual(0, code)
        self.assertEqual(["S-9-claude-sonnet-5-6.json"], os.listdir(os.path.join(store, "results", "2026-12")))
        self.assertIn("claude-opus-5-6.json dropped", out)
        # The comparison reports a malformed file and fails, rather than crash.
        code, out = self.record("compare", os.path.join(self.tmp, "nohist"), os.path.join(res, "claude-opus-5-6.json"),
                                "--summary", os.path.join(self.tmp, "sum.md"))
        self.assertEqual(1, code)
        self.assertIn("can't be compared", out)

    def reserved(self, store, trigger="manual", run="7"):
        code, out = self.record("reserve", store, "--trigger", trigger, "--run", run, "--month", "2026-12", "--stamp", "S", "--first-run")
        self.assertEqual(0, code)
        return json.loads(out)

    def spend_args(self, spend, store, run="7", **kw):
        a = ["record-spend", spend, store, "--run", run, "--month", "2026-12", "--stamp", "S"]
        for k, v in kw.items():
            a += ["--" + k.replace("_", "-"), v]
        return a

    def ledgers(self, marker="7"):
        spend = os.path.join(self.tmp, "spend-" + marker)
        os.makedirs(spend, exist_ok=True)
        with open(os.path.join(spend, "started"), "w") as f:
            f.write(marker + "\n")
        with open(os.path.join(spend, "m.jsonl"), "w") as f:
            f.write(json.dumps({"model": "m", "task": "a", "run": "r", "event": "start", "limitUsd": 4}) + "\n")
            f.write(json.dumps({"model": "m", "task": "a", "run": "r", "event": "end", "countedUsd": 1.5}) + "\n")
        return spend

    def test_a_run_is_reserved_at_its_handout_before_the_key_is_used(self):
        """Review S1 and S3 of PR #352: the reservation counts the run at all it is handed, so a run whose spend is
        never recorded holds the month's budget until someone clears it by hand."""
        store = os.path.join(self.tmp, "store")
        b = self.reserved(store)
        self.assertTrue(b["start"])
        self.assertEqual(45.0, b["leftUsd"])
        self.assertEqual(os.path.join("spend", "2026-12", "S-7-pending.jsonl"), b["pending"])
        self.assertEqual(45.0, live.spent(store, "2026-12"))
        nxt = live.budget(store, "manual", "2026-12")
        self.assertFalse(nxt["start"])
        self.assertIn("S-7-pending.jsonl", nxt["reason"])
        # A scheduled run is reserved at what the plan leaves it.
        store = os.path.join(self.tmp, "sched")
        self.assertEqual(40.0, self.reserved(store, "schedule")["leftUsd"])
        self.assertEqual(40.0, live.spent(store, "2026-12"))
        # A run that may not start reserves nothing.
        b = self.reserved(store, "schedule", run="8")
        self.assertFalse(b["start"])
        self.assertNotIn("pending", b)
        self.assertEqual(["S-7-pending.jsonl"], os.listdir(os.path.join(store, "spend", "2026-12")))

    def test_the_real_spend_replaces_the_reservation_or_it_stays(self):
        """Review S1, S3 and R4 of PR #352: the ledgers replace the reservation only from a download by id that holds
        this run's marker; anything missing or doubtful leaves the run counted at its handout."""
        ok = {"eval_job": "success", "eval_step": "success", "download": "success", "artifact": "123"}
        store = os.path.join(self.tmp, "ok")
        self.reserved(store)
        code, _ = self.record(*self.spend_args(self.ledgers(), store, **ok))
        self.assertEqual(0, code)
        self.assertEqual(1.5, live.spent(store, "2026-12"))
        self.assertEqual([], live.pending_files(store, "2026-12"))
        doubtful = [dict(ok, download="failure"), dict(ok, download="skipped"), dict(ok, artifact=""),
                    dict(ok, eval_job="cancelled", eval_step="", download="failure"), dict(ok, eval_step="failure", download="")]
        for i, kw in enumerate(doubtful):
            store = os.path.join(self.tmp, "doubt-%d" % i)
            self.reserved(store)
            code, out = self.record(*self.spend_args(self.ledgers(), store, **kw))
            self.assertEqual(1, code, kw)
            self.assertIn("::error", out)
            self.assertEqual(45.0, live.spent(store, "2026-12"), kw)
        # Another run's marker, or none: the ledgers aren't this run's.
        for marker in ("6", None):
            store = os.path.join(self.tmp, "marker-%s" % marker)
            self.reserved(store)
            spend = self.ledgers("6" if marker else "x")
            if marker is None:
                os.remove(os.path.join(spend, "started"))
            code, _ = self.record(*self.spend_args(spend, store, **ok))
            self.assertEqual(1, code, marker)
            self.assertEqual(45.0, live.spent(store, "2026-12"))
        # The key step never ran: nothing was spent and the reservation goes.
        for kw in ({"eval_job": "skipped", "eval_step": ""}, {"eval_job": "failure", "eval_step": "skipped"}):
            store = os.path.join(self.tmp, "none-" + kw["eval_job"])
            self.reserved(store)
            code, _ = self.record(*self.spend_args(os.path.join(self.tmp, "nothing"), store, **kw))
            self.assertEqual(0, code, kw)
            self.assertEqual(0.0, live.spent(store, "2026-12"))
        # No reservation to replace is an error, and writes nothing.
        code, _ = self.record(*self.spend_args(self.ledgers(), os.path.join(self.tmp, "empty"), **ok))
        self.assertEqual(1, code)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "empty", "spend")))

    def test_the_workflow_reserves_first_and_records_spend_before_any_check(self):
        """Review S1 and S3 of PR #352, in the workflow: reserve before the key; spend by artifact id, from a job that
        needs only reserve and eval; the checks only after it."""
        text = text_of(os.path.join(ROOT, ".github", "workflows", "live-eval.yml"))
        jobs = lint.read_yaml(text)["jobs"]
        def needs(job):
            v = jobs[job]["needs"].raw
            return sorted(x.strip() for x in v.strip("[]").split(","))
        self.assertEqual(["candidate", "reserve"], needs("eval"))
        self.assertEqual("needs.reserve.outputs.start == 'true'", jobs["eval"]["if"].raw)
        self.assertEqual(["eval", "reserve"], needs("record-spend"))
        self.assertIn("record-spend", needs("check"))
        self.assertEqual("${{ steps.spend.outputs.artifact-id }}", jobs["eval"]["outputs"]["spend"].raw)
        self.assertEqual("${{ steps.eval.outcome }}", jobs["eval"]["outputs"]["eval"].raw)
        steps = jobs["record-spend"]["steps"]
        dl = next(st for st in steps if isinstance(st.get("uses"), lint.Scalar) and "download-artifact" in st["uses"].raw)
        self.assertEqual("${{ needs.eval.outputs.spend }}", dl["with"]["artifact-ids"].raw)
        self.assertNotIn("name", dl["with"])
        spend = next(st for st in steps if isinstance(st.get("name"), lint.Scalar) and st["name"].raw == "Spend")
        self.assertEqual("${{ steps.spend.outcome }}", spend["env"]["DOWNLOAD"].raw)
        self.assertEqual("${{ needs.eval.outputs.spend }}", spend["env"]["ARTIFACT"].raw)
        # Only the reserve job writes start=true, after its push.
        block = text[text.index("  reserve:\n"):text.index("  # The only job with the key.")]
        self.assertLess(block.index("git push -q origin eval-results"), block.index('echo "start=true"'))
        self.assertEqual(1, text.count('echo "start=true"'))
        # Nothing downloads the spend by name.
        self.assertEqual(1, text.count("live-eval-spend"))
        checks = next(st for st in jobs["check"]["steps"] if isinstance(st.get("name"), lint.Scalar) and st["name"].raw == "Checks")
        self.assertEqual("${{ needs.reserve.outputs.models }}", checks["env"]["MODELS"].raw)
        self.assertEqual("${{ needs.reserve.outputs.models }}", jobs["record"]["steps"][-1]["env"]["MODELS"].raw)


class WorkflowCheck(unittest.TestCase):
    """AC-05: the key stays in one step of one job that only schedules, dispatches and release pushes start."""

    LINE = "          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}\n"
    RIGHTS = "    permissions:\n      contents: read\n      actions: read\n"

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="live-eval-check-")
        shutil.copytree(os.path.join(ROOT, ".github", "workflows"), os.path.join(self.tmp, ".github", "workflows"))
        self.path = os.path.join(self.tmp, ".github", "workflows", "live-eval.yml")
        self.text = text_of(self.path)
        self.assertEqual(1, self.text.count(self.LINE))
        self.assertEqual(1, self.text.count(self.RIGHTS))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def problems(self, text=None, other=None):
        with open(self.path, "w") as f:
            f.write(self.text if text is None else text)
        if other:
            with open(os.path.join(self.tmp, ".github", "workflows", "other.yml"), "w") as f:
                f.write(other)
        return lint.check(self.tmp)

    def test_the_repositorys_workflows_pass(self):
        self.assertEqual([], self.problems())

    def test_pull_requests_and_other_events_fail(self):
        for trigger in ("  pull_request:\n", "  pull_request_target:\n", "  workflow_run:\n    workflows: [ci]\n", "  issue_comment:\n"):
            text = self.text.replace("\non:\n", "\non:\n" + trigger, 1)
            self.assertTrue(self.problems(text), trigger)
        self.assertTrue(self.problems(self.text.replace('      - "release-*"', '      - "release-*"\n      - master')))
        self.assertTrue(self.problems(self.text.replace("  push:\n    branches:\n", "  push:\n    tags: ['v*']\n    branches:\n")))

    def test_the_key_in_more_places_fails(self):
        twice = self.text.replace("      - name: Compare\n", "      - name: Compare\n        env:\n" + self.LINE, 1)
        self.assertNotEqual(twice, self.text)
        self.assertTrue(self.problems(twice))
        self.assertTrue(self.problems(other="on: push\njobs:\n  x:\n    steps:\n      - env:\n" + self.LINE))
        job_env = self.text.replace("    outputs:\n      sessions:", "    env:\n" + self.LINE.replace("          ", "      ") + "    outputs:\n      sessions:", 1).replace(self.LINE, "", 1)
        self.assertNotEqual(job_env, self.text)
        self.assertTrue(self.problems(job_env))

    def test_the_jobs_rights_and_environment(self):
        self.assertTrue(self.problems(self.text.replace("    environment: live-eval\n", "", 1)))
        self.assertTrue(self.problems(self.text.replace(self.RIGHTS, "    permissions:\n      contents: write\n      actions: read\n", 1)))
        self.assertTrue(self.problems(self.text.replace(self.RIGHTS, "    permissions: write-all\n", 1)))
        # The environment on a second job of the same workflow.
        second = self.text.replace("    name: live eval checks\n", "    name: live eval checks\n    environment: live-eval\n", 1)
        self.assertNotEqual(second, self.text)
        self.assertTrue(self.problems(second))

    def test_the_reviewers_bypasses_fail(self):
        """Review F5 of PR #352: every secret, or a secret by a built name, in another job or workflow."""
        all_secrets = self.text.replace("      - name: Compare\n", "      - name: Compare\n        env:\n          ALL: ${{ toJSON(secrets) }}\n", 1)
        self.assertNotEqual(all_secrets, self.text)
        self.assertTrue(self.problems(all_secrets))
        other = ("on: push\njobs:\n  x:\n    runs-on: ubuntu-24.04\n    environment: live-eval\n    steps:\n"
                 "      - env:\n          K: ${{ secrets[format('ANTHROPIC_{0}', 'API_KEY')] }}\n        run: echo hi\n")
        self.assertTrue(self.problems(other=other))
        only_env = "on: push\njobs:\n  x:\n    runs-on: ubuntu-24.04\n    environment: live-eval\n    steps:\n      - run: echo hi\n"
        self.assertTrue(self.problems(other=only_env))
        self.assertTrue(self.problems(other="on: push\njobs:\n  x:\n    steps:\n      - env:\n          A: ${{ toJSON(secrets) }}\n"))
        other_secret = self.text.replace("          GH_TOKEN: ${{ github.token }}\n", "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n", 1)
        self.assertNotEqual(other_secret, self.text)
        self.assertTrue(self.problems(other_secret))

    def test_the_environment_and_secrets_in_any_form_fail(self):
        """Review R2 of PR #352: the environment is read as YAML, in its scalar and mapping forms, and secrets read in
        any way but secrets.NAME is wide."""
        head = "on: push\njobs:\n  x:\n    runs-on: ubuntu-24.04\n"
        tail = "    steps:\n      - run: echo hi\n"
        self.assertEqual([], self.problems(other=head + "    environment: staging\n" + tail))
        self.assertEqual([], self.problems(other=head + "    environment:\n      name: staging\n      url: https://x\n" + tail))
        for env in ("    environment:\n      name: live-eval\n",
                    "    environment:\n      name: 'live-eval'\n",
                    "    environment: live-${{ 'eval' }}\n",
                    "    environment: ${{ inputs.where }}\n",
                    "    environment:\n      name: ${{ format('live-{0}', 'eval') }}\n",
                    "    environment: Live-Eval\n",
                    "    environment: {name: live-eval}\n",
                    '    environment: "live\\x2deval"\n',
                    "    environment: &e live-eval\n",
                    "    environment: >-\n      live-eval\n",
                    "    environment:\n      name: x\n      other: live-eval\n"):
            self.assertTrue(self.problems(other=head + env + tail), env)
        # A job in flow form, or a file that can't be read, can't be checked, so it fails.
        self.assertTrue(self.problems(other="on: push\njobs:\n  x: {runs-on: ubuntu-24.04, environment: live-eval}\n"))
        self.assertTrue(self.problems(other="on: push\njobs:\n  x:\n    runs-on: a\n    runs-on: b\n"))
        for expr in ("${{ join(secrets, ' ') }}", "${{ join(secrets.*, ' ') }}", "${{ secrets.* }}", "${{ toJson(secrets) }}",
                     "${{ fromJSON(toJSON(secrets)).X }}", "${{ secrets['X'] }}", "${{ format('{0}', secrets) }}"):
            other = head + "    steps:\n      - env:\n          A: " + expr + "\n        run: echo hi\n"
            self.assertTrue(self.problems(other=other), expr)
            mine = self.text.replace("      - name: Compare\n", "      - name: Compare\n        env:\n          A: " + expr + "\n", 1)
            self.assertTrue(self.problems(mine), expr)
        self.assertEqual([], self.problems(other=head + "    steps:\n      - env:\n          A: ${{ secrets.OTHER }}\n        run: echo hi\n"))
        # In live-eval.yml: a second job in the environment's mapping form, and the key's job named by an expression.
        second = self.text.replace("    name: live eval checks\n", "    name: live eval checks\n    environment:\n      name: live-eval\n", 1)
        self.assertNotEqual(second, self.text)
        self.assertTrue(self.problems(second))
        built = self.text.replace("    environment: live-eval\n", "    environment: live-${{ 'eval' }}\n", 1)
        self.assertNotEqual(built, self.text)
        self.assertTrue(self.problems(built))
        mapped = self.text.replace("    environment: live-eval\n", "    environment:\n      name: live-eval\n", 1)
        self.assertEqual([], self.problems(mapped))

    def test_a_called_workflow_must_be_a_local_one_that_is_checked(self):
        """Review S2 of PR #352: a called workflow could set the environment where this check doesn't look."""
        def job(uses):
            return "on: push\njobs:\n  x:\n    uses: " + uses + "\n"
        self.assertEqual([], self.problems(other=job("./.github/workflows/build.yml")))
        for uses in ("org/repo/.github/workflows/w.yml@0123456789abcdef0123456789abcdef01234567", "./.github/workflows/missing.yml",
                     "./elsewhere/w.yml", "${{ inputs.w }}", "./.github/workflows/${{ inputs.w }}.yml"):
            self.assertTrue(self.problems(other=job(uses)), uses)
        called = self.text.replace("  candidate:\n", "  called:\n    uses: org/repo/.github/workflows/w.yml@main\n\n  candidate:\n", 1)
        self.assertNotEqual(called, self.text)
        self.assertTrue(self.problems(called))
        # A local called workflow that names the environment is caught as a workflow of its own.
        with open(os.path.join(self.tmp, ".github", "workflows", "inner.yml"), "w") as f:
            f.write("on: workflow_call\njobs:\n  y:\n    runs-on: ubuntu-24.04\n    environment:\n      name: live-eval\n    steps:\n      - run: echo\n")
        self.assertTrue(self.problems(other=job("./.github/workflows/inner.yml")))


if __name__ == "__main__":
    unittest.main(verbosity=1)
