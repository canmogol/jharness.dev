#!/usr/bin/env python3
"""Tests of spec 214's scripts: eval.py's phases, cap, ledger, homes, tags and checks; live-eval.py; live-eval-check.py.

  python3 -I scripts/live-eval-test.py
  JHARNESS_BIN=path/to/jharness python3 -I scripts/live-eval-test.py RealBinary   # the cap with the real binary

A fake jharness (a Python script written here) stands in for the binary: no model, no key and no network are used.
RealBinary drives a real jharness with recorded replies; CI runs it on the built program of every target.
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
from unittest import mock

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
# arguments and the home's files there. FAKE_OUT_OF_TIME: ends as at --max-time, with that many requests broken off.
# FAKE_ENDED: how many replies were ended early.
# FAKE_ESTIMATED, FAKE_ABOUT: how many requests the usage says are estimated, and of how many also the prompt.
# FAKE_NOT_OPENED: the same before its session was open. FAKE_NO_ANSWER: ends with an error, without an answered request.
# FAKE_DENIED: "900 x" for 900 refused calls in the result, each with 3,000 x.
# FAKE_LEAVES: Python that runs in the workspace, for what an agent may leave there; {"model": code} with a model's name in it.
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
leaves = json.loads(os.environ.get("FAKE_LEAVES", "{}")).get(arg("--model"))
if leaves:
    here = os.getcwd()
    os.chdir(ws)
    exec(leaves)
    os.chdir(here)
if os.environ.get("FAKE_OUT_OF_TIME"):
    stop = "max_time"
reply = "done " + (os.environ.get("ANTHROPIC_API_KEY", "") if os.environ.get("FAKE_ECHO_KEY") else "")
sessions = os.path.join(home, ".jharness", "sessions", "w")
os.makedirs(sessions, exist_ok=True)
with open(os.path.join(sessions, "s-1.jsonl"), "w") as f:
    f.write(json.dumps({"type": "turn.completed", "reply": reply}) + "\n")
    if os.environ.get("FAKE_ANSWERED_BY"):
        f.write(json.dumps({"type": "model.completed", "model": "m", "answeredBy": os.environ["FAKE_ANSWERED_BY"]}) + "\n")
    for _ in range(int(os.environ.get("FAKE_ENDED", "0"))):
        f.write(json.dumps({"type": "model.completed", "model": "m", "endedAt": "block"}) + "\n")
    f.write(json.dumps({"type": "model.completed", "model": "m"}) + "\n")
usage = {"requests": 1, "inputTokens": 10, "outputTokens": 1}
if cap is not None or os.environ.get("FAKE_COST"):
    usage["costUsd"] = round(cost, 6)
if int(os.environ.get("FAKE_OUT_OF_TIME", "0")):
    usage["unfinishedRequests"] = int(os.environ["FAKE_OUT_OF_TIME"])
if os.environ.get("FAKE_ESTIMATED"):
    usage["estimatedRequests"] = int(os.environ["FAKE_ESTIMATED"])
if os.environ.get("FAKE_ABOUT"):
    usage["inputEstimatedRequests"] = int(os.environ["FAKE_ABOUT"])
if os.environ.get("FAKE_NO_ANSWER"):
    stop = "error"
if os.environ.get("FAKE_NOT_OPENED") or os.environ.get("FAKE_NO_ANSWER"):
    usage = {"requests": 0, "inputTokens": 0, "outputTokens": 0, "unpricedRequests": 0}
print(json.dumps({"type": "result", "session": None if os.environ.get("FAKE_NOT_OPENED") else "s-1", "stopReason": stop, "reply": "done", "steps": 1,
                  "exitCode": 0 if stop == "done" else 1, "usage": usage, "filesChanged": [], "subagents": [],
                  "denied": [{"agent": "main", "api": "http", "summary": os.environ["FAKE_DENIED"][-1] * 3000}] * int(os.environ["FAKE_DENIED"][:-2]) if "FAKE_DENIED" in os.environ else []}))
sys.exit(0 if stop == "done" else 1)
'''

CHECK_OK = [["python3", "-I", "-c", "import sys, os; sys.exit(0 if os.path.isfile('ok.txt') else 1)"]]

# A check that hunts for the key in every process's environment and every file it can reach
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
        self.setUpBin()
        self.tasks = os.path.join(self.tmp, "tasks")

    def setUpBin(self):
        with open(self.bin, "w") as f:
            f.write(FAKE)
        os.chmod(self.bin, 0o755)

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
    """Tasks get what is left of the cap, less the worst requests that can be in flight."""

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
        # A subagent may pick any profile, so a Sonnet run keeps back what Opus could cost.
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
        self.assertEqual(1, code, text)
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
        self.assertIn("1 task(s) are left out of the score, neither passed nor failed: 0 skipped, 1 capped", md)
        self.assertEqual({"a"}, live.ran(clean))
        bad = dict(doc, mode="live")
        bad["tasks"] = [dict(doc["tasks"][1], capped="yes")]
        with self.assertRaises(live.Malformed):
            live.sanitize_doc(bad)

    def test_a_task_stopped_with_a_normal_budget_fails(self):
        """Only a task starved by what the run had left is capped. One given $1 or more that still
        reaches its limit is a fail, so an agent that loops can't drop out of the score and the regression rules."""
        for n in ("a", "b", "c"):
            self.task(n)
        out = os.path.join(self.tmp, "r.json")
        code, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25",
                                   "--out", out, env={"FAKE_COST": "50", "FAKE_SOLVE": "1"})
        self.assertEqual(1, code, text)
        doc = self.results(out)
        self.assertNotIn("capped", doc["tasks"][0])
        self.assertFalse(doc["tasks"][0]["passed"])
        self.assertIn("--max-cost limit of $2.75", doc["tasks"][0]["reason"])
        self.assertEqual(["cap", "cap"], [t["skipped"] for t in doc["tasks"][1:]])
        self.assertEqual("fail", live.outcome(live.sanitize_doc(doc), "a"))
        # The line between the two: $1.00 is a normal budget, a cent less is what was left.
        self.assertEqual(1.0, evalpy.NORMAL_TASK)
        for cost, capped in (("1.25", None), ("1.24", True)):
            self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", cost, "--reserve", "0.25", "--tasks", "a",
                          "--out", out, env={"FAKE_COST": "50", "FAKE_SOLVE": "1"})
            self.assertEqual(capped, self.results(out)["tasks"][0].get("capped"), cost)
        # A task that costs more than most says what is normal for it.
        self.task("dear", normalUsd=1.75)
        for cost, capped in (("2.00", None), ("1.99", True)):
            self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", cost, "--reserve", "0.25", "--tasks", "dear",
                          "--out", out, env={"FAKE_COST": "50", "FAKE_SOLVE": "1"})
            self.assertEqual(capped, self.results(out)["tasks"][0].get("capped"), cost)

    def test_starved_tasks_are_out_of_the_score_and_counted_apart(self):
        """A skipped task, like a capped one, is neither a pass nor a fail."""
        for n, tags in (("a", ("baseline",)), ("b", ("build",)), ("c", ("build",))):
            self.task(n, tags=tags)
        out = os.path.join(self.tmp, "r.json")
        code, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25",
                                   "--out", out, env={"FAKE_COST": "2", "FAKE_SOLVE": "1"})
        self.assertEqual(1, code, text)
        doc = self.results(out)
        self.assertEqual({"passed": 1, "total": 1, "skipped": 1, "capped": 1, "score": 100.0},
                         {k: doc["summary"][k] for k in ("passed", "total", "skipped", "capped", "score")})
        self.assertEqual({"baseline": {"passed": 1, "total": 1}}, doc["summary"]["byTag"])
        md, _ = live.report(live.sanitize_doc(doc), [])
        self.assertIn("2 task(s) are left out of the score, neither passed nor failed: 1 skipped, 1 capped", md)

    def test_a_dearer_profile_a_subagent_may_pick_sets_the_reserve(self):
        """The reserve is every request in flight at the worst of every reachable profile."""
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

    def test_estimated_requests_are_named_and_no_reserve_is_added(self):
        self.task("t1")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        for more, cost in (({"FAKE_ABOUT": "1"}, "~$0.0200"), ({}, "$0.0200+")):
            _, text = self.evaluate(self.bin, "--max-cost", "1", "--reserve", "0.1", "--home", self.home(), "--model", "m",
                                    "--spend", ledger, env=dict(more, FAKE_COST="0.02", FAKE_ESTIMATED="2", FAKE_SOLVE="1"))
            self.assertEqual(2, text.count("cost=%s (2 estimated) " % cost), text)
        self.assertEqual(0.02, evalpy.ledger_read(ledger)[1]["countedUsd"])

    def test_replies_ended_early_are_counted(self):
        """Spec 264: for each task and the run, on the screen, in the results and in the live job's summary; nothing is said of none."""
        out = os.path.join(self.tmp, "r.json")
        for n in ("a", "b"):
            self.task(n)
        _, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "9", "--reserve", "0.1", "--out", out,
                                env={"FAKE_ENDED": "3", "FAKE_ESTIMATED": "2", "FAKE_COST": "0.02", "FAKE_SOLVE": "1"})
        self.assertEqual(2, text.count("cost=$0.0200+ (2 estimated) ended=3 "), text)
        self.assertIn("cost=$0.0400 ended=6 estimated=4 ", text)
        doc = self.results(out)
        self.assertEqual([3, 3], [t["endedReplies"] for t in doc["tasks"]])
        self.assertEqual((6, 4), (doc["summary"]["endedReplies"], doc["summary"]["estimatedRequests"]))
        said = "Replies ended early, since the model wrote on after its code: 6. Requests whose cost is an estimate: 4."
        self.assertIn(said, live.report(live.sanitize_doc(doc), [])[0])
        _, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--out", out, env={"FAKE_SOLVE": "1"})
        self.assertNotIn("ended=", text)
        self.assertNotIn("estimated", text)
        self.assertNotIn("Replies ended early", live.report(live.sanitize_doc(self.results(out)), [])[0])

    def test_replay_takes_no_model(self):
        self.task("t1")
        with self.assertRaises(SystemExit) as e, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            evalpy.main(["--tasks-dir", self.tasks, self.bin, "--replay", "--model", "x"])
        self.assertEqual(2, e.exception.code)


class Ledger(Fixture):
    """Spend is on disk as each task ends, and what isn't known counts at the task's limit."""

    def test_a_timed_out_task_counts_at_its_limit_and_reserve(self):
        """The requests in flight when a task is killed still finish and are billed."""
        self.task("a")
        self.task("b")
        ledger = os.path.join(self.tmp, "spend.jsonl")
        self.addCleanup(setattr, evalpy, "KILL_AFTER", evalpy.KILL_AFTER)
        evalpy.KILL_AFTER = 0
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25", "--timeout", "1",
                      "--sessions", os.path.join(self.tmp, "w"), "--spend", ledger, env={"FAKE_SLEEP": "3", "FAKE_COST": "0.1"})
        entries = evalpy.ledger_read(ledger)
        ends = [e for e in entries if e["event"] == "end"]
        self.assertEqual(1, len(ends))
        self.assertFalse(ends[0]["known"])
        self.assertEqual(3.0, ends[0]["countedUsd"])
        # The results say so too, and the missing verdict's reason names the task and the amount.
        out = os.path.join(self.tmp, "r.json")
        self.evaluate("--check", os.path.join(self.tmp, "w"), "--out", out)
        clean = live.sanitize_doc(self.results(out))
        self.assertEqual([3.0, None], [t.get("countedUsd") for t in clean["tasks"]])
        self.assertTrue(clean["tasks"][0]["costUnknown"])
        _, found = live.report(clean, [])
        self.assertEqual("no verdict", found[0][0])
        self.assertIn("The most went to a: $3.00 of the run's $3.00, all it could have spent, since its cost isn't known "
                      "(jharness timed out)", found[0][1])
        self.assertEqual(3.0, evalpy.ledger_total(entries))
        self.assertEqual(0.25, entries[0]["reserveUsd"])

    def test_a_task_out_of_time_counts_at_its_cost(self):
        """Spec 223: jharness ends by itself at --max-time and says what it spent; only what it broke off isn't known."""
        self.task("a", timeout=20)
        # Two requests can be under way at once here, so the reserve of $0.25 is for two; the task's limit is $2.75.
        for unfinished, more, counted in (("0", {}, 0.1), ("2", {}, 0.35), ("5", {}, 0.85), ("99", {}, 3.0), ("0", {"FAKE_NOT_OPENED": "1"}, 0.0)):
            ledger, out, log = (os.path.join(self.tmp, n + str(counted)) for n in ("spend", "r", "log"))
            code, text = self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25", "--out", out,
                                       "--spend", ledger, env=dict(more, FAKE_OUT_OF_TIME=unfinished, FAKE_COST="0.1", FAKE_SOLVE="1", FAKE_LOG=log))
            self.assertEqual(1, code, text)
            args = json.loads(lines_of(log)[0])["args"]
            self.assertEqual("20", args[args.index("--max-time") + 1])
            end = evalpy.ledger_read(ledger)[1]
            self.assertEqual((True, counted), (end["known"], end["countedUsd"]))
            t = self.results(out)["tasks"][0]
            self.assertEqual((False, "stopped at its time limit of 20 s"), (t["passed"], t["reason"]))
            self.assertFalse(t["costUnknown"])
            self.assertEqual("fail", live.outcome(live.sanitize_doc(self.results(out)), "a"))

    def test_a_task_may_have_more_time_than_the_run_gives_the_others(self):
        """The live job gives a task 300 seconds; one that is known to take longer says so itself, and starts only if that is left."""
        self.task("a")
        self.task("b", timeout=900)
        for budget, limits in (("1000", ["300", "900"]), ("980", ["300"])):
            log = os.path.join(self.tmp, "log" + budget)
            self.evaluate(self.bin, "--home", self.home(), "--timeout", "300", "--time-budget", budget, env={"FAKE_LOG": log})
            args = [json.loads(l)["args"] for l in lines_of(log)]
            self.assertEqual(limits, [a[a.index("--max-time") + 1] for a in args])

    def test_a_task_without_an_answered_request_isnt_free(self):
        """Its requests may have reached the model all the same: only a session that never opened sent none."""
        self.task("a")
        for more in ({"FAKE_NO_ANSWER": "1"}, {"FAKE_NO_ANSWER": "1", "FAKE_OUT_OF_TIME": "0"}):
            ledger = os.path.join(self.tmp, "spend%d" % len(more))
            self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--max-cost", "3", "--reserve", "0.25", "--spend", ledger, env=more)
            end = evalpy.ledger_read(ledger)[1]
            self.assertEqual((False, 3.0), (end["known"], end["countedUsd"]))

    def test_jharness_ends_by_itself_before_it_is_killed(self):
        self.task("a")
        out = os.path.join(self.tmp, "r.json")
        self.evaluate(self.bin, "--home", self.home(), "--timeout", "1", "--out", out, env={"FAKE_SLEEP": "2", "FAKE_SOLVE": "1"})
        self.assertTrue(self.results(out)["tasks"][0]["passed"], "not killed at its limit")
        self.assertGreaterEqual(evalpy.KILL_AFTER, 20)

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
        """A task the job would have to stop part way costs money and tells nothing."""
        self.task("a")
        self.task("b")
        work = os.path.join(self.tmp, "w")
        self.evaluate(self.bin, "--replay", "--timeout", "30", "--time-budget", "121", "--sessions", work, env={"FAKE_SLEEP": "2"})
        meta = json.loads(text_of(os.path.join(work, "run.json")))
        self.assertEqual({"b": "time"}, meta["skips"])
        # Its limit, the later kill and the margin: a second less is too little for the first one too.
        self.evaluate(self.bin, "--replay", "--timeout", "30", "--time-budget", "119", "--sessions", work + "2")
        self.assertEqual({"a": "time", "b": "time"}, json.loads(text_of(os.path.join(work + "2", "run.json")))["skips"])
        self.assertTrue(os.path.isfile(os.path.join(work, "a", "session.json")))


class Phases(Fixture):
    """The checks run apart from the key; nothing a check can reach holds it."""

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
            self.assertEqual(([out], []), live.scan("LIVE_EVAL_TEST_KEY", [out]))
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
            found = {os.path.basename(p)[:-4] for p in live.scan("LIVE_EVAL_TEST_KEY", [d])[0]}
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

    def left(self, leaves, check=True):
        """A run of the models m and n where m's agent leaves this: the run, its summary, what the packs hold, and the checks' results."""
        if not os.path.isdir(self.tasks):
            self.task("a")
        self.addCleanup(evalpy.remove, self.tmp)
        out, summary = os.path.join(self.tmp, "live"), os.path.join(self.tmp, "summary.md")
        for old in (out, os.path.join(self.tmp, "res")):
            evalpy.remove(old)
        open(summary, "w").close()
        try:
            p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "run", self.bin, "--home", self.home(priced(names=("m", "n"))),
                                "--models", "m,n", "--left", "40", "--out", out, "--tasks-dir", self.tasks, "--summary", summary], capture_output=True,
                               text=True, timeout=30, env=dict(scrubbed(), ANTHROPIC_API_KEY=KEY, FAKE_SOLVE="1", FAKE_COST="0.02",
                                                               FAKE_LEAVES=json.dumps({"m": leaves})), check=False)
        except subprocess.TimeoutExpired:
            self.fail("the run hangs")
        packs = {}
        for name in sorted(os.listdir(os.path.join(out, "sessions"))):
            with tarfile.open(os.path.join(out, "sessions", name)) as tar:
                packs[name[0]] = {t.name: t for t in tar.getmembers()}
        res = os.path.join(self.tmp, "res")
        if check:
            subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "checks", os.path.join(out, "sessions"), "--out", res,
                            "--tasks-dir", self.tasks], capture_output=True, env=scrubbed(), timeout=60, check=False)
        passed = {m: self.results(os.path.join(res, m + ".json"))["summary"]["passed"] for m in "mn" if os.path.isfile(os.path.join(res, m + ".json"))}
        return p, text_of(summary), packs, passed

    def test_what_cant_be_searched_isnt_packed(self):
        """Spec 223: what an agent leaves neither hangs the run nor costs another model its own."""
        many = "import socket\nos.mkfifo('pipe')\nsocket.socket(socket.AF_UNIX).bind('sock')\nwith open('big', 'wb') as f: f.truncate(1 << 40)\nos.symlink('/dev/zero', 'zero')\n"
        p, summary, packs, passed = self.left(many)
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        names = {n for n in packs["m"] if "/ws/" in n and "/.git" not in n}
        self.assertEqual({"m/a/ws/README.md", "m/a/ws/ok.txt", "m/a/ws/zero"}, names)
        for says in ("## Live eval: m", '`"a/ws/pipe"` (a named pipe)', '`"a/ws/sock"` (a socket)', '`"a/ws/big"` (larger than 16 MB)'):
            self.assertIn(says, summary)
        self.assertIn("::warning title=live eval (m)::3 thing(s)", p.stdout)
        self.assertNotIn("Live eval: n", summary)
        # An absolute link costs m its results in the check phase, never n.
        self.assertEqual({"n": 1}, passed)
        self.assertEqual({"m": 1, "n": 1}, self.left("os.mkfifo('pipe')")[3])

    def test_what_an_agent_made_unreadable_is_searched_and_packed(self):
        shut = "os.makedirs('shut/in')\nopen('shut/in/f', 'w').write(%r)\nos.chmod('shut/in/f', 0)\nos.chmod('shut/in', 0)\nos.chmod('shut', 0o300)\n"
        p, summary, packs, passed = self.left(shut % "text")
        self.assertEqual((0, ""), (p.returncode, summary), p.stdout + p.stderr)
        self.assertEqual(4, packs["m"]["m/a/ws/shut/in/f"].size)
        self.assertEqual([0, 0, 0o300], [packs["m"]["m/a/ws/shut" + n].mode for n in ("/in/f", "/in", "")], "the modes that the agent left")
        self.assertEqual({"m": 1, "n": 1}, passed)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "live", "work")))
        # The key in such a place was never found before, and the pack would have held it.
        p, _, packs, _ = self.left(shut % KEY, check=False)
        self.assertEqual((3, {}), (p.returncode, packs), p.stdout + p.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "live", "work")))

    def test_the_mode_of_what_a_link_leads_to_stays(self):
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(os.path.join(outside, "in"))
        os.chmod(os.path.join(outside, "in"), 0o200)
        os.chmod(outside, 0o300)
        self.left("os.symlink(%r, 'out')" % outside, check=False)
        self.assertEqual(0o300, os.stat(outside).st_mode & 0o777)
        self.assertEqual(0o200, os.stat(os.path.join(outside, "in")).st_mode & 0o777)

    def test_the_key_in_a_name_or_a_link_is_found_and_never_printed(self):
        for leaves in ("open('x-' + os.environ['ANTHROPIC_API_KEY'], 'w').close()", "os.symlink('/' + os.environ['ANTHROPIC_API_KEY'], 'l')",
                       "os.makedirs(os.environ['ANTHROPIC_API_KEY'])\nos.mkfifo(os.environ['ANTHROPIC_API_KEY'] + '/pipe')"):
            p, summary, packs, _ = self.left(leaves, check=False)
            self.assertEqual((3, {}), (p.returncode, packs), p.stdout + p.stderr)
            self.assertIn("a/ws", p.stdout)
            self.assertNotIn(KEY, p.stdout + p.stderr + summary)

    def test_a_name_forges_no_line_of_the_log(self):
        p, summary, _, _ = self.left("os.mkfifo('x\\n::error::forged\\n`# big')", check=False)
        self.assertIn("1 thing(s)", p.stdout)
        self.assertFalse([l for l in (p.stdout + summary).splitlines() if l.startswith(("::error::", "`#", "#  "))])

    def test_a_run_has_limits_that_its_agent_cant_outlast(self):
        """Files with holes and second names of one file cost an agent nothing, and empty files hardly anything."""
        for name, small in (("MAX_BYTES", 40_000), ("MAX_ENTRIES", 300)):
            self.addCleanup(setattr, live, name, getattr(live, name))
        work = os.path.join(self.tmp, "work")
        for task in ("a", "b"):
            os.makedirs(os.path.join(work, "m", task, "ws", "d"))
            os.makedirs(os.path.join(work, "m", task, "sessions"))
            for name, size in (("session.json", 100), ("sessions/s.jsonl", 5000), ("ws/ok", 10)):
                with open(os.path.join(work, "m", task, name), "w") as f:
                    f.write("x" * size)
        with open(os.path.join(work, "m", "run.json"), "w") as f:
            f.write("{}")
        ws, to = os.path.join(work, "m", "a", "ws"), os.path.join(self.tmp, "p.tar.gz")
        own = {"m/run.json", "m/a/session.json", "m/b/session.json", "m/a/sessions/s.jsonl", "m/b/sessions/s.jsonl"}
        def packed():
            found, left = live.pack(work, "m", set(), to)
            self.assertEqual([], found)
            with tarfile.open(to) as tar:
                return {t.name: t.size for t in tar.getmembers()}, left
        live.MAX_BYTES = 40_000
        with open(os.path.join(ws, "d", "h0"), "wb") as f:
            f.truncate(9000)
        for i in range(1, 100):
            os.link(os.path.join(ws, "d", "h0"), os.path.join(ws, "d", "h%d" % i))
        names, left = packed()
        self.assertLessEqual(own, set(names))
        self.assertLessEqual(sum(names.values()), 40_000)
        self.assertEqual(3, sum(1 for n in names if "/d/h" in n))
        self.assertEqual(97, len(left))
        self.assertIn("that are searched of one run", left[0][1])
        shutil.rmtree(os.path.join(ws, "d"))
        os.mkdir(os.path.join(ws, "d"))
        live.MAX_BYTES, live.MAX_ENTRIES = 1 << 20, 300
        for i in range(1000):
            open(os.path.join(ws, "d", str(i)), "w").close()
        names, left = packed()
        self.assertLessEqual(own, set(names))
        self.assertLessEqual(len(names), 300)
        self.assertIn(("a/ws/d", "more in it than the 300 files and folders that are searched of one run"), left)

        # Every task's result goes before any log.
        live.MAX_BYTES = 9_000
        shutil.rmtree(os.path.join(ws, "d"))
        with open(os.path.join(work, "m", "b", "session.json"), "w") as f:
            f.write("x" * 4000)
        names, _ = packed()
        self.assertEqual({"m/run.json", "m/a/session.json", "m/b/session.json"}, {n for n, size in names.items() if size and "/ws" not in n})

    def test_a_result_of_any_length_reaches_the_checks(self):
        """Refused calls in a loop once made a result of 123 MB, which was left out, and its task counted as skipped."""
        self.task("a")
        # A control character takes six bytes, so the first step isn't enough for them.
        for denied, of, kept, letters in ((900, "x", 900, 1000), (50_000, "x", 1000, 1000), (50_000, "\x01", 100, 200)):
            work, out = os.path.join(self.tmp, "w%d%d" % (denied, kept)), os.path.join(self.tmp, "r.json")
            self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--sessions", work,
                          env={"FAKE_DENIED": "%d %s" % (denied, of), "FAKE_OUT_OF_TIME": "0", "FAKE_COST": "0.1"})
            path = os.path.join(work, "a", "session.json")
            self.assertLess(os.path.getsize(path), 3 * 1024 * 1024)
            record = json.loads(text_of(path))
            self.assertEqual((kept, letters), (len(record["result"]["denied"]), len(record["result"]["denied"][0]["summary"])))
            self.assertEqual(({"denied": denied - kept} if denied > kept else {}) | {"denied texts": kept * (3000 - letters)}, record["resultCut"])
            self.evaluate("--check", work, "--out", out)
            t = self.results(out)["tasks"][0]
            self.assertEqual("stopped at its time limit of 900 s", t["reason"])
            self.assertEqual(record["resultCut"], t["resultCut"])

    def test_a_missing_result_is_a_fail(self):
        for n in ("a", "b"):
            self.task(n)
        work, out = os.path.join(self.tmp, "w"), os.path.join(self.tmp, "r.json")
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--sessions", work, env={"FAKE_SOLVE": "1"})
        os.remove(os.path.join(work, "a", "session.json"))
        code, text = self.evaluate("--check", work, "--out", out)
        self.assertEqual(1, code, text)
        clean = live.sanitize_doc(self.results(out))
        self.assertEqual(["fail", "pass"], [live.outcome(clean, n) for n in ("a", "b")])
        self.assertIn("its result was left out", clean["tasks"][0]["reason"])
        self.assertEqual((1, 2, 0), tuple(clean["summary"][k] for k in ("passed", "total", "skipped")))

    def test_a_task_that_never_started_is_no_fail(self):
        """The machine's fault, such as a full disk while the task's workspace is copied."""
        self.task("a")
        for broken in ("prepare", "make_home"):
            work = os.path.join(self.tmp, broken)
            args = evalpy.parse([self.bin, "--home", self.home(), "--model", "m", "--sessions", work, "--tasks-dir", self.tasks])
            with self.subTest(broken), mock.patch.object(evalpy, broken, side_effect=OSError("No space left on device")):
                with self.assertRaises(OSError), redirect_stdout(io.StringIO()):
                    evalpy.sessions_phase([evalpy.load("a", self.tasks)], args, work)
                self.assertFalse(os.path.exists(os.path.join(work, "a")))

    def test_a_removal_has_a_time_limit(self):
        said = io.StringIO()
        slow = mock.Mock(side_effect=subprocess.TimeoutExpired("rm", 1))
        with mock.patch.object(evalpy.subprocess, "run", slow), redirect_stderr(said):
            evalpy.remove(self.tmp)
        self.assertEqual(2, slow.call_count)
        self.assertTrue(all(c.kwargs["timeout"] <= evalpy.REMOVE_TIMEOUT for c in slow.call_args_list))
        self.assertIn("couldn't be removed whole", said.getvalue())

    def test_the_search_needs_little_memory(self):
        import tracemalloc
        data = b"a " * (4 << 20)
        tracemalloc.start()
        self.addCleanup(tracemalloc.stop)
        self.assertFalse(live.holds(data, live.needles(KEY)))
        self.assertLess(tracemalloc.get_traced_memory()[1], 4 * len(data))

    def test_a_very_deep_folder_costs_nothing(self):
        deep = "for i in range(1010):\n    os.mkdir('d')\n    os.chdir('d')\nopen('f', 'w').close()\n"
        p, summary, _, passed = self.left(deep)
        self.assertEqual((0, {"m": 1, "n": 1}), (p.returncode, passed), p.stdout + p.stderr)
        self.assertIn("a folder in more than 100 others", summary)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "live", "work")))

    def test_a_pack_that_cant_be_written_costs_its_own_model(self):
        """Such as on a full disk."""
        self.task("a")
        out = os.path.join(self.tmp, "live")
        pack = live.pack
        self.addCleanup(setattr, live, "pack", pack)
        def full(work, model, forms, to):
            if model == "m":
                raise OSError(28, "No space left on device")
            return pack(work, model, forms, to)
        live.pack = full
        said = io.StringIO()
        with redirect_stdout(said):
            code = live.main(["run", self.bin, "--home", self.home(priced(names=("m", "n"))), "--models", "m,n", "--left", "40", "--out", out,
                              "--tasks-dir", self.tasks])
        self.assertEqual(2, code)
        self.assertEqual(["n.tar.gz"], os.listdir(os.path.join(out, "sessions")))
        self.assertIn("::error title=live eval, no verdict (m)::its sessions can't be packed", said.getvalue())

    def test_a_leak_removes_the_sessions_and_keeps_the_spend(self):
        """What a run spent must be counted even when its sessions can't be kept."""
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
        # Model c gets no verdict, so the run isn't green.
        self.assertEqual(4, p.returncode, p.stdout + p.stderr)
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


    def test_a_check_phase_that_dies_is_an_error(self):
        """eval.py exits 1 both for a failed task and for a crash; only the first writes results."""
        self.task("a")
        names = ("m", "n")
        p, out = self.run_live("m,n", 40, {"FAKE_COST": "0.02"}, settings=priced(names=names))
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        sessions = os.path.join(out, "sessions")
        def checks():
            res = os.path.join(self.tmp, "res")
            shutil.rmtree(res, ignore_errors=True)
            q = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "checks", sessions, "--out", res,
                                "--tasks-dir", self.tasks], capture_output=True, text=True, env=scrubbed(), check=False)
            return q, sorted(f for f in os.listdir(res) if f.endswith(".json"))
        q, files = checks()
        self.assertEqual((0, ["m.json", "n.json"]), (q.returncode, files), q.stdout + q.stderr)
        # m's record is damaged, so its eval.py --check dies; n still gets its results.
        def repack(change):
            d = tempfile.mkdtemp(dir=self.tmp)
            with tarfile.open(os.path.join(sessions, "m.tar.gz")) as tar:
                tar.extractall(d, filter="data")
            change(d)
            with tarfile.open(os.path.join(sessions, "m.tar.gz"), "w:gz") as tar:
                tar.add(os.path.join(d, "m"), arcname="m")
        def damage(d):
            with open(os.path.join(d, "m", "a", "session.json"), "w") as f:
                f.write("{")
        repack(damage)
        q, files = checks()
        self.assertEqual((2, ["n.json"]), (q.returncode, files), q.stdout + q.stderr)
        self.assertIn("::error title=live eval, no verdict (m)::", q.stdout)
        # So does one whose sessions can't be unpacked, such as a workspace with a link out of it.
        repack(lambda d: os.symlink("/etc", os.path.join(d, "m", "a", "ws", "out")))
        q, files = checks()
        self.assertEqual((2, ["n.json"]), (q.returncode, files), q.stdout + q.stderr)

    def test_a_sessions_phase_that_dies_is_an_error(self):
        self.task("a")
        with open(self.bin, "w") as f:
            f.write("#!/bin/sh\nexit 7\n")
        p, _ = self.run_live("m", 5, {})
        self.assertEqual(2, p.returncode, p.stdout + p.stderr)

    def test_a_model_starts_only_with_enough_for_one_task(self):
        """The least a model starts with is its reserve and --min-task, from the same code."""
        base = os.path.join(ROOT, "evals", "live-home")
        for model in ("claude-sonnet-5-6", "claude-opus-5-6"):
            self.assertAlmostEqual(2.28 + evalpy.MIN_TASK, live.min_run(base, model), places=6)
        self.task("a")
        log = os.path.join(self.tmp, "log.jsonl")
        least = live.min_run(self.home(), "m")
        p, out = self.run_live("m", round(least - 0.01, 4), {"FAKE_COST": "0.02", "FAKE_LOG": log})
        self.assertEqual(4, p.returncode, p.stdout + p.stderr)
        self.assertIn("m left out", p.stdout)
        self.assertFalse(os.path.exists(log))
        self.assertEqual([], os.listdir(os.path.join(out, "sessions")))
        p, _ = self.run_live("m", least, {"FAKE_COST": "0.02", "FAKE_LOG": log})
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        self.assertEqual(1, len(lines_of(log)))
        # A profile without a price has no least amount: eval.py refuses it.
        settings = priced()
        del settings["models"]["m"]["price"]
        p, _ = self.run_live("m", 5, {}, settings=settings)
        self.assertEqual(2, p.returncode, p.stdout + p.stderr)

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

    def test_what_the_agent_left_fails_its_task_and_never_the_run(self):
        """The workspace is the agent's: whatever it holds, the other tasks still get their results."""
        latin = ["python3", "-I", "-c", "import os, sys; os.write(2, bytes([233, 10])); sys.exit(0 if os.path.isfile('ok.txt') else 1)"]
        self.task("a-latin", check=[latin])
        self.task("b-eval-file")
        self.task("c-no-git", check={"replyContains": ["done"], "unchanged": True})
        self.task("d-fine")
        work = os.path.join(self.tmp, "w")
        self.evaluate(self.bin, "--replay", "--sessions", work, env={"FAKE_SOLVE": "1"})
        with open(os.path.join(work, "b-eval-file", "ws", ".eval"), "w") as f:
            f.write("mine")
        shutil.rmtree(os.path.join(work, "c-no-git", "ws", ".git"))
        out = os.path.join(self.tmp, "r.json")
        code, text = self.evaluate("--check", work, "--out", out)
        self.assertEqual(1, code, text)
        tasks = self.results(out)["tasks"]
        # Output that isn't UTF-8 is only output: the exit code decides.
        self.assertEqual([True, False, False, True], [t["passed"] for t in tasks])
        for t in tasks[1:3]:
            self.assertIn("the check couldn't run on what the agent left", t["reason"])

    def test_a_pipe_that_git_reads_doesnt_hang_the_checks(self):
        self.task("a", check={"replyContains": ["done"], "unchanged": True})
        self.addCleanup(setattr, evalpy, "CHECK_TIMEOUT", evalpy.CHECK_TIMEOUT)
        evalpy.CHECK_TIMEOUT = 2
        out = os.path.join(self.tmp, "r.json")
        self.evaluate(self.bin, "--home", self.home(), "--model", "m", "--out", out, env={"FAKE_LEAVES": json.dumps({"m": "os.mkfifo('.gitignore')"})})
        self.assertIn("the check couldn't run on what the agent left (TimeoutExpired)", self.results(out)["tasks"][0]["reason"])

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
    """The committed tasks: the set, and checks that a shortcut can't pass."""

    def test_the_set(self):
        ids = evalpy.task_ids()
        self.assertEqual(26, len(ids))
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
                # The one for a long conversation has a single subagent do it all.
                self.assertGreaterEqual(t["expect"]["subagents"], 1 if "long-conversation" in t["tags"] else 2, t["id"])
            if "compaction" in t["tags"]:
                self.assertEqual(1, t["expect"]["events"]["context.compacted"])
                self.assertIn("contextWindow", t["profile"])
            if "mcp" in t["tags"]:
                self.assertEqual(1, t["expect"]["events"]["mcp.called"])
            if "build" in t["tags"]:
                self.assertTrue(t.get("trusted"), t["id"])
        size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(evalpy.TASKS) for f in fs)
        self.assertLess(size, 5 * 1024 * 1024)

    def test_the_dearest_task_runs_last(self):
        """It costs as much as all the others: when a run's money or time ends, that one is missing and not many."""
        tasks = [evalpy.load(i) for i in evalpy.task_ids()]
        self.assertEqual([len(tasks) - 1], [i for i, t in enumerate(tasks) if "long-conversation" in t["tags"]])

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
    def test_ticks_alone_fail_the_long_task(self):
        ok, why = self.solve("tracker-long-subagent", {"specs/002-second-version/tasks.md": lambda s: s.replace("- [ ]", "- [x]")})
        self.assertFalse(ok)
        self.assertNotIn("not ticked", why)
        self.assertRegex(why, r"^\d+ wrong: npm test passes 48 tests, no more than the 48 there were; ")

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
    """The cap with the real jharness, its --max-cost and its replies priced like the profile."""

    def test_a_real_run_ends_before_its_time_limit(self):
        self.task("a")
        with open(os.path.join(self.tasks, "a", "replay.jsonl"), "w") as f:
            f.write(json.dumps({"reply": "```js\n1\n```", "inputTokens": 10000}) + "\n" + json.dumps({"reply": "```js\nwhile (true) {}\n```", "inputTokens": 10000}) + "\n")
        out, ledger = os.path.join(self.tmp, "r.json"), os.path.join(self.tmp, "spend.jsonl")
        self.evaluate(os.environ["JHARNESS_BIN"], "--replay", "--home", self.home(priced(contextWindow=100000)), "--max-cost", "3", "--timeout", "12", "--out", out,
                      "--spend", ledger)
        t = self.results(out)["tasks"][0]
        self.assertEqual(("max_time", "stopped at its time limit of 12 s", 1), (t["stopReason"], t["reason"], t["exitCode"]))
        self.assertLess(t["seconds"], 12)
        self.assertEqual([0.04], [e["countedUsd"] for e in evalpy.ledger_read(ledger) if e["event"] == "end"])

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
    tasks = [{"task": t, "passed": o == "pass", **({"skipped": "cap"} if o == "skipped" else {}),
              **({"capped": True} if o == "capped" else {})} for t, o in outcomes.items()]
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
        """D-252: $40 a month planned for scheduled runs, and no more than $45 of the $50 handed out."""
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
        """A month that can't be read could already be spent."""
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
        """Whatever a check writes, the record job goes on; a bad file is dropped with its reason."""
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
        self.assertEqual((1, []), (len((got := live.load_results(os.path.join(self.tmp, "out")))[0]), got[1]))

    def record(self, *args):
        out = io.StringIO()
        with redirect_stdout(out):
            code = live.main(list(args))
        return code, out.getvalue()

    def test_a_damaged_earlier_file_is_an_error_that_names_it(self):
        """Spec 223: a run compared with fewer earlier ones than there are could miss a regression."""
        res = os.path.join(self.tmp, "results")
        os.makedirs(res)
        with open(os.path.join(res, "m.json"), "w") as f:
            json.dump(doc("m", "2026-12-09T00:00:00Z", {"a": "pass"}), f)
        self.write("2026-12/good.json", doc("m", "2026-12-01T00:00:00Z", {"a": "pass"}))
        hist = os.path.join(self.tmp, "hist")
        code, out = self.record("compare", hist, res, "--models", "m")
        self.assertEqual(0, code, out)
        damages = {"torn": '{"mode": "live"', "empty": "", "list": "[]", "no-tasks": json.dumps(dict(doc("m", "2026-12-02T00:00:00Z", {}), tasks=None)),
                   "no-model": json.dumps(doc(None, "2026-12-02T00:00:00Z", {"a": "pass"})), "no-date": json.dumps(doc("m", None, {"a": "pass"})),
                   "none-ran": json.dumps(doc("m", "2026-12-02T00:00:00Z", {})),
                   "steps": json.dumps(doc("m", "2026-12-02T00:00:00Z", {"a": "pass"})).replace('"passed": true', '"passed": 1')}
        for name, text in damages.items():
            path = os.path.join(hist, "2026-12", name + ".json")
            with open(path, "w") as f:
                f.write(text)
            code, out = self.record("compare", hist, res, "--models", "m")
            self.assertEqual(1, code, name)
            self.assertIn("::error title=live eval::the earlier results file 2026-12/%s.json is damaged" % name, out)
            self.assertIn("| Previous | 1/1 |", out, "the comparison goes on with the others")
            self.assertIn("`2026-12/%s.json`" % name, out.split("## Live eval")[-1])
            os.remove(path)

    def test_the_kept_results_files_pass(self):
        """Those of evals/results: hand runs, the oldest of before there were tags."""
        docs, damaged = live.load_results(os.path.join(ROOT, "evals", "results"))
        self.assertEqual([], damaged)
        self.assertGreaterEqual(len(docs), 6)

    def test_results_are_read_by_name_one_per_model(self):
        """A file a check adds to the results folder is never read, nor a malformed one kept."""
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
        # The comparison reports a malformed file and fails, rather than crash; the same for a model with no file.
        hist = os.path.join(self.tmp, "hist")
        os.makedirs(hist)
        summary = os.path.join(self.tmp, "sum.md")
        for models, bad in (("claude-sonnet-5-6,claude-opus-5-6", "claude-opus-5-6"), ("claude-sonnet-5-6,gone", "gone")):
            code, out = self.record("compare", hist, res, "--models", models, "--summary", summary)
            self.assertEqual(1, code)
            self.assertIn("::error title=live eval, no verdict (%s)::" % bad, out)
            self.assertIn("## Live eval: %s\n\n**No verdict**" % bad, text_of(summary))
        self.assertEqual(0, self.record("compare", hist, res, "--models", "claude-sonnet-5-6", "--summary", summary)[0])
        # No model, no results folder or no history to read: never a pass.
        self.assertEqual(1, self.record("compare", hist, res, "--models", "", "--summary", summary)[0])
        self.assertEqual(1, self.record("compare", hist, os.path.join(self.tmp, "none"), "--models", "claude-sonnet-5-6")[0])
        code, out = self.record("compare", os.path.join(self.tmp, "nohist"), res, "--models", "claude-sonnet-5-6")
        self.assertEqual(1, code)
        self.assertIn("earlier runs", out)

    def reserved(self, store, trigger="manual", run="7", attempt="1"):
        code, out = self.record("reserve", store, "--trigger", trigger, "--run", run, "--attempt", attempt, "--month", "2026-12",
                                "--stamp", "S", "--first-run")
        self.assertEqual(0, code)
        return json.loads(out)

    def spend_args(self, spend, store, run="7", attempt="1", this="1", **kw):
        a = ["record-spend", spend, store, "--run", run, "--attempt", attempt, "--this-attempt", this, "--month", "2026-12", "--stamp", "S"]
        for k, v in kw.items():
            a += ["--" + k.replace("_", "-"), v]
        return a

    def ledgers(self, marker="7-1"):
        spend = os.path.join(self.tmp, "spend-" + marker)
        os.makedirs(spend, exist_ok=True)
        with open(os.path.join(spend, "started"), "w") as f:
            f.write(marker + "\n")
        with open(os.path.join(spend, "m.jsonl"), "w") as f:
            f.write(json.dumps({"model": "m", "task": "a", "run": "r", "event": "start", "limitUsd": 4}) + "\n")
            f.write(json.dumps({"model": "m", "task": "a", "run": "r", "event": "end", "countedUsd": 1.5}) + "\n")
        return spend

    def test_a_run_is_reserved_at_its_handout_before_the_key_is_used(self):
        """The reservation counts the run at all it is handed, so a run whose spend is
        never recorded holds the month's budget until someone clears it by hand."""
        store = os.path.join(self.tmp, "store")
        b = self.reserved(store)
        self.assertTrue(b["start"])
        self.assertEqual(45.0, b["leftUsd"])
        self.assertEqual(os.path.join("spend", "2026-12", "S-7-1-pending.jsonl"), b["pending"])
        self.assertEqual(45.0, live.spent(store, "2026-12"))
        nxt = live.budget(store, "manual", "2026-12")
        self.assertFalse(nxt["start"])
        self.assertIn("S-7-1-pending.jsonl", nxt["reason"])
        # A scheduled run is reserved at what the plan leaves it.
        store = os.path.join(self.tmp, "sched")
        self.assertEqual(40.0, self.reserved(store, "schedule")["leftUsd"])
        self.assertEqual(40.0, live.spent(store, "2026-12"))
        # A run that may not start reserves nothing.
        b = self.reserved(store, "schedule", run="8")
        self.assertFalse(b["start"])
        self.assertNotIn("pending", b)
        self.assertEqual(["S-7-1-pending.jsonl"], os.listdir(os.path.join(store, "spend", "2026-12")))

    def test_the_real_spend_replaces_the_reservation_or_it_stays(self):
        """The ledgers replace the reservation only from a download by id that holds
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
        for marker in ("6-1", "7-2", None):
            store = os.path.join(self.tmp, "marker-%s" % marker)
            self.reserved(store)
            spend = self.ledgers(marker or "x")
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

    def test_a_rerun_never_touches_another_attempts_reservation(self):
        """A re-run of failed jobs keeps the first attempt's reserve outputs. The key job is skipped
        then, and the record job says what to do; it takes no reservation away, settled or not."""
        skipped = {"eval_job": "skipped", "eval_step": "", "download": "skipped", "artifact": ""}
        store = os.path.join(self.tmp, "held")
        self.reserved(store)
        code, out = self.record(*self.spend_args(os.path.join(self.tmp, "nothing"), store, this="2", **skipped))
        self.assertEqual(1, code)
        self.assertIn("Re-run all jobs", out)
        self.assertIn("still held", out)
        self.assertIn("S-7-1-pending.jsonl", out)
        self.assertEqual(45.0, live.spent(store, "2026-12"))
        # The same when the first attempt's spend was recorded: nothing changes, and the message is the same.
        ok = {"eval_job": "failure", "eval_step": "failure", "download": "success", "artifact": "123"}
        store = os.path.join(self.tmp, "settled")
        self.reserved(store)
        self.assertEqual(0, self.record(*self.spend_args(self.ledgers(), store, **ok))[0])
        code, out = self.record(*self.spend_args(os.path.join(self.tmp, "nothing"), store, this="2", **skipped))
        self.assertEqual(1, code)
        self.assertIn("Re-run all jobs", out)
        self.assertNotIn("still held", out)
        self.assertEqual(1.5, live.spent(store, "2026-12"))
        # The record job alone, run again after a failed download, still settles its own attempt's reservation.
        store = os.path.join(self.tmp, "again")
        self.reserved(store)
        self.assertEqual(0, self.record(*self.spend_args(self.ledgers(), store, this="2", **ok))[0])
        self.assertEqual(1.5, live.spent(store, "2026-12"))

    def test_rerunning_all_jobs_reserves_anew(self):
        """A new attempt's reservation is a file of its own; the earlier one stays and counts."""
        store = os.path.join(self.tmp, "store")
        self.reserved(store, "schedule")
        b = self.reserved(store, "manual", attempt="2")
        self.assertEqual(5.0, b["leftUsd"])
        folder = os.path.join(store, "spend", "2026-12")
        self.assertEqual(["S-7-1-pending.jsonl", "S-7-2-pending.jsonl"], sorted(os.listdir(folder)))
        ok = {"eval_job": "success", "eval_step": "success", "download": "success", "artifact": "9"}
        self.assertEqual(0, self.record(*self.spend_args(self.ledgers("7-2"), store, attempt="2", this="2", **ok))[0])
        self.assertEqual(["S-7-1-pending.jsonl", "S-7-2-m.jsonl"], sorted(os.listdir(folder)))
        self.assertEqual(41.5, live.spent(store, "2026-12"))
        # A reservation is never overwritten, not even by its own name.
        before = text_of(os.path.join(folder, "S-7-1-pending.jsonl"))
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(1, live.main(["reserve", store, "--trigger", "manual", "--run", "7", "--attempt", "1", "--month", "2026-12", "--stamp", "S"]))
        self.assertEqual(before, text_of(os.path.join(folder, "S-7-1-pending.jsonl")))

    def test_an_agent_that_loops_gets_no_green_run(self):
        """One task takes the whole budget and the rest are skipped: no verdict, not green."""
        names = ["t%02d" % i for i in range(24)]
        for d in range(1, 4):
            self.write("results/2026-12/%d.json" % d, doc("m", "2026-12-0%dT00:00:00Z" % d, {n: "pass" for n in names}))
        os.makedirs(os.path.join(self.tmp, "cur"))
        cur = os.path.join(self.tmp, "cur", "m.json")
        def run(outcomes, date="2026-12-08T00:00:00Z"):
            with open(cur, "w") as f:
                json.dump(doc("m", date, outcomes), f)
            summary = os.path.join(self.tmp, "sum.md")
            if os.path.exists(summary):
                os.remove(summary)
            code, out = self.record("compare", os.path.join(self.tmp, "hist"), os.path.dirname(cur), "--models", "m", "--summary", summary)
            return code, out, text_of(summary)
        for first in ("fail", "capped"):
            code, out, md = run({n: first if n == names[0] else "skipped" for n in names})
            self.assertEqual(1, code)
            self.assertIn("::error title=live eval, no verdict (m)::", out)
            self.assertIn("**No verdict**", md)
            self.assertIn("%d of 24 tasks" % (first == "fail"), md)
            self.assertNotIn("No regression.", md)
        # Two thirds is enough, one fewer isn't.
        code, _, md = run({n: "pass" if i < 16 else "skipped" for i, n in enumerate(names)})
        self.assertEqual(0, code, md)
        self.assertIn("No regression.", md)
        self.assertEqual(1, run({n: "pass" if i < 15 else "skipped" for i, n in enumerate(names)})[0])
        # Nor without any earlier run, and nor with no task at all.
        with open(cur, "w") as f:
            json.dump(doc("new", "2026-12-08T00:00:00Z", {n: "skipped" for n in names}), f)
        self.assertEqual(1, self.record("compare", os.path.join(self.tmp, "hist"), os.path.dirname(cur), "--models", "m")[0])
        self.assertEqual(1, run({})[0])

    def test_runs_without_a_verdict_are_no_reference(self):
        """The last 3 runs are the last 3 that ran enough of this run's tasks."""
        names = ["t%02d" % i for i in range(24)]
        full = [doc("m", "2026-12-0%dT00:00:00Z" % d, {n: "pass" for n in names}) for d in range(1, 4)]
        starved = doc("m", "2026-12-05T00:00:00Z", {n: "fail" if n == names[0] else "skipped" for n in names})
        few = doc("m", "2026-12-06T00:00:00Z", {n: "pass" for n in names[:2]})
        drop = doc("m", "2026-12-08T00:00:00Z", {n: "fail" if i < 2 else "pass" for i, n in enumerate(names)})
        for extra in ([], [starved], [few], [starved, few]):
            _, found = live.report(drop, full + extra)
            self.assertEqual(1, len(found), extra)
            self.assertEqual("regression", found[0][0])
            self.assertIn("score 22/24", found[0][1])
        # A run of a few chosen tasks compares with full runs that ran them.
        md, found = live.report(few, full)
        self.assertEqual([], found, md)
        self.assertIn("No regression.", md)
        # References that ran enough each, but too few in common with this run: no verdict either.
        apart = [doc("m", "2026-12-1%dT00:00:00Z" % k, {n: "skipped" if 8 * k <= i < 8 * k + 8 else "pass" for i, n in enumerate(names)})
                 for k in range(3)]
        md, found = live.report(doc("m", "2026-12-20T00:00:00Z", {n: "pass" for n in names}), apart)
        self.assertIn("**No verdict**", md)
        self.assertEqual(["no verdict"], [k for k, _ in found])

    def test_the_regression_rules(self):
        """A regression is 2 below the median of the last 3 runs, or a task failing twice after passing 3 times."""
        names = ["t%d" % i for i in range(6)]
        def run(day, **changed):
            return doc("m", "2026-12-%02dT00:00:00Z" % day, dict({n: "pass" for n in names}, **changed))
        three = [run(1), run(2), run(3)]
        self.assertEqual([], live.report(run(4, t0="fail"), three)[1])
        found = live.report(run(4, t0="fail", t1="fail"), three)[1]
        self.assertEqual(1, len(found))
        self.assertIn("score 4/6", found[0][1])
        found = live.report(run(5, t0="fail"), three + [run(4, t0="fail")])[1]
        self.assertEqual([("regression", "t0 didn't pass twice in a row (fail, fail) after passing in the 3 runs before")], found)
        # A task the budget never reaches any more counts the same: something before it takes what it needs.
        for last, now in (("skipped", "skipped"), ("capped", "skipped"), ("fail", "capped")):
            found = live.report(run(5, t0=now), three + [run(4, t0=last)])[1]
            self.assertEqual([("regression", "t0 didn't pass twice in a row (%s, %s) after passing in the 3 runs before" % (last, now))], found)
        self.assertEqual([], live.report(run(4, t0="skipped"), three)[1])
        md, found = live.report(run(3, t0="fail", t1="fail"), three[:2])
        self.assertEqual([], found)
        self.assertIn("Not enough earlier runs", md)

    def test_tasks_that_no_longer_run_are_named_for_as_long_as_they_dont(self):
        """An agent that loops late in the run is green again after its regression ages out; what it hides stays named."""
        names = ["t%02d" % i for i in range(24)]
        def run(day, **changed):
            return doc("m", "2026-12-%02dT00:00:00Z" % day, dict({n: "pass" for n in names}, **changed))
        starved = {n: "skipped" for n in names[17:]}
        history = [run(d) for d in range(1, 4)] + [run(d, t16="fail", **starved) for d in range(4, 9)]
        md, found = live.report(run(9, t16="fail", **starved), history)
        self.assertEqual([], found)
        line = "7 task(s) passed when they last ran and didn't run to an end this time: " + ", ".join(names[17:])
        self.assertIn(line, md)
        self.assertEqual(names[17:], live.unheard(live.sanitize_doc(run(9, t16="fail", **starved)), history))
        # Not one that failed when it last ran, nor one that never ran.
        self.assertEqual([], live.unheard(run(9, t16="skipped"), history))
        self.assertEqual([], live.unheard(run(9, new="skipped"), history))
        # The job's output has it too, as a warning.
        for i, h in enumerate(history):
            self.write("results/2026-12/%d.json" % i, h)
        os.makedirs(os.path.join(self.tmp, "res"))
        with open(os.path.join(self.tmp, "res", "m.json"), "w") as f:
            json.dump(run(9, t16="fail", **starved), f)
        code, out = self.record("compare", os.path.join(self.tmp, "hist"), os.path.join(self.tmp, "res"), "--models", "m",
                                "--summary", os.path.join(self.tmp, "sum.md"))
        self.assertEqual(0, code)
        self.assertIn("::warning title=live eval (m)::" + line, out)

    def test_the_history_must_be_read(self):
        """The reserve job has just pushed the branch, so a clone that fails, for any reason, isn't a first run."""
        script = self.step_script("History")
        seed = os.path.join(self.tmp, "seed")
        os.makedirs(os.path.join(seed, "repo", "results", "2026-12"))
        with open(os.path.join(seed, "repo", "results", "2026-12", "x.json"), "w") as f:
            f.write("{}")
        origin = os.path.join(self.tmp, "github", "o", "r.git")
        evalpy.prepare({"folder": seed}, origin)
        def history(name):
            temp = os.path.join(self.tmp, name)
            os.makedirs(temp)
            env = dict(scrubbed(), REPO="o/r", RUNNER_TEMP=temp, GIT_CONFIG_COUNT="1", GIT_CONFIG_VALUE_0="https://github.com/",
                       GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % os.path.join(self.tmp, "github"))
            p = subprocess.run(["bash", "-eo", "pipefail", "-c", script], env=env, capture_output=True, text=True, check=False)
            return p, os.path.join(temp, "history")
        # No branch, though the repository answers.
        p, folder = history("missing")
        self.assertNotEqual(0, p.returncode)
        self.assertIn("::error", p.stdout)
        self.assertFalse(os.path.exists(folder))
        evalpy.git(origin, "branch", "eval-results")
        p, folder = history("there")
        self.assertEqual(0, p.returncode, p.stdout + p.stderr)
        self.assertTrue(os.path.isfile(os.path.join(folder, "results", "2026-12", "x.json")))
        # A repository that can't be reached.
        shutil.rmtree(origin)
        p, folder = history("gone")
        self.assertNotEqual(0, p.returncode)
        self.assertFalse(os.path.exists(folder))

    def test_the_comparison_always_runs_for_every_model_of_the_run(self):
        """A step skipped for want of results would leave the job green without a verdict."""
        jobs = lint.read_yaml(text_of(os.path.join(ROOT, ".github", "workflows", "live-eval.yml")))["jobs"]
        steps = {st["name"].raw: st for st in jobs["check"]["steps"] if isinstance(st.get("name"), lint.Scalar)}
        for name in ("History", "Compare"):
            self.assertEqual("always()", steps[name]["if"].raw)
        self.assertEqual("${{ needs.reserve.outputs.models }}", steps["Compare"]["env"]["MODELS"].raw)
        self.assertIn('--models "$MODELS"', self.step_script("Compare"))

    def step_script(self, name):
        """The run block of the workflow's step called name."""
        text = text_of(os.path.join(ROOT, ".github", "workflows", "live-eval.yml"))
        block = text[text.index("      - name: " + name + "\n"):]
        block = block[block.index("        run: |\n") + len("        run: |\n"):]
        out = []
        for line in block.split("\n"):
            if line.strip() and not line.startswith("          "):
                break
            out.append(line[10:])
        return "\n".join(out)

    def test_a_branch_the_environment_refuses_stops_before_the_reservation(self):
        """The ref is checked in the first job's first step, which every other job waits for."""
        jobs = lint.read_yaml(text_of(os.path.join(ROOT, ".github", "workflows", "live-eval.yml")))["jobs"]
        first = jobs["candidate"]["steps"][0]
        self.assertEqual("Ref", first["name"].raw)
        self.assertEqual("${{ github.ref }}", first["env"]["REF"].raw)
        self.assertNotIn("if", first)
        self.assertEqual("candidate", jobs["reserve"]["needs"].raw)
        self.assertNotIn("if", jobs["reserve"])
        script = self.step_script("Ref")
        for ref, ok in (("refs/heads/master", True), ("refs/heads/release-v0.0.4", True), ("refs/heads/214-x", False),
                        ("refs/heads/my-release-1", False), ("refs/heads/release-a/b", False), ("refs/tags/release-1", False),
                        ("refs/tags/master", False), ("", False)):
            p = subprocess.run(["bash", "-e", "-c", script], env=dict(scrubbed(), REF=ref), capture_output=True, text=True, check=False)
            self.assertEqual(ok, p.returncode == 0, ref + p.stdout + p.stderr)
            self.assertEqual(not ok, "::error" in p.stdout, ref)

    def test_a_run_that_may_not_start_is_not_green(self):
        """A run the budget refuses has no verdict either."""
        script = self.step_script("Reserve")
        refused = script[script.index('!= true ]; then'):script.index('git add "$(jq')]
        self.assertIn("::error", refused)
        self.assertIn("exit 1", refused)
        self.assertNotIn("exit 0", refused)

    def test_the_workflow_reserves_first_and_records_spend_before_any_check(self):
        """In the workflow: reserve before the key; spend by artifact id, from a job that
        needs only reserve and eval; the checks only after it."""
        text = text_of(os.path.join(ROOT, ".github", "workflows", "live-eval.yml"))
        jobs = lint.read_yaml(text)["jobs"]
        def needs(job):
            v = jobs[job]["needs"].raw
            return sorted(x.strip() for x in v.strip("[]").split(","))
        self.assertEqual(["candidate", "reserve"], needs("eval"))
        # Only with a reservation of this same run attempt, and each attempt's files by name.
        self.assertEqual("needs.reserve.outputs.start == 'true' && needs.reserve.outputs.attempt == github.run_attempt",
                         jobs["eval"]["if"].raw)
        self.assertEqual("${{ github.run_attempt }}", jobs["reserve"]["outputs"]["attempt"].raw)
        self.assertEqual("always() && needs.reserve.outputs.start == 'true'", jobs["record-spend"]["if"].raw)
        self.assertIn('echo "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" > "$RUNNER_TEMP/live/spend/started"', text)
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
        self.assertEqual("${{ needs.reserve.outputs.attempt }}", spend["env"]["ATTEMPT"].raw)
        self.assertEqual("${{ github.run_attempt }}", spend["env"]["THIS_ATTEMPT"].raw)
        for job, step, name in (("eval", "Spend", "live-eval-spend-${{ github.run_attempt }}"),
                                ("eval", "Sessions", "live-eval-sessions-${{ github.run_attempt }}"),
                                ("check", "Results", "live-eval-results-${{ github.run_attempt }}"),
                                ("check", "Logs", "live-eval-logs-${{ github.run_attempt }}"),
                                ("record", "Download results", "live-eval-results-${{ needs.check.outputs.attempt }}")):
            found = [st for st in jobs[job]["steps"] if isinstance(st.get("name"), lint.Scalar) and st["name"].raw == step]
            self.assertEqual([name], [st["with"]["name"].raw for st in found], step)
        got = next(st for st in jobs["check"]["steps"] if isinstance(st.get("uses"), lint.Scalar) and "download-artifact" in st["uses"].raw)
        self.assertEqual("live-eval-sessions-${{ needs.reserve.outputs.attempt }}", got["with"]["name"].raw)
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
        """Every secret, or a secret by a built name, in another job or workflow."""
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
        """The environment is read as YAML, in its scalar and mapping forms, and secrets read in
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

    def test_the_key_job_needs_this_attempts_reservation(self):
        """The guard holds the condition that keeps a re-run from using the key unreserved."""
        cond = "    if: needs.reserve.outputs.start == 'true' && needs.reserve.outputs.attempt == github.run_attempt\n"
        out = "      attempt: ${{ github.run_attempt }}\n"
        self.assertEqual(1, self.text.count(cond))
        for bad in (self.text.replace(cond, ""),
                    self.text.replace(cond, "    if: needs.reserve.outputs.start == 'true'\n"),
                    self.text.replace(cond, cond.replace("&&", "||")),
                    self.text.replace(cond, cond.replace("if: ", "if: always() || ")),
                    self.text.replace(out, "", 1),
                    self.text.replace(out, "      attempt: ${{ steps.reserve.outputs.attempt }}\n", 1),
                    self.text.replace("    needs: [candidate, reserve]\n", "    needs: [candidate]\n", 1)):
            self.assertNotEqual(bad, self.text)
            self.assertTrue(any("attempt" in p for p in self.problems(bad)))

    def test_secret_names_in_any_case_fail(self):
        """GitHub reads secrets, their names and contexts without regard to case."""
        head = "on: push\njobs:\n  x:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo hi\n        env:\n          A: "
        for expr in ("${{ secrets.anthropic_api_key }}", "${{ Secrets.Anthropic_Api_Key }}", "${{ SECRETS['x'] }}", "${{ Secrets ['x'] }}",
                     "${{ secrets['anthropic_api_key'] }}", "${{ tojson(Secrets) }}", "${{ JOIN(Secrets.*, ' ') }}", "${{ format('{0}', SECRETS) }}"):
            self.assertTrue(self.problems(other=head + expr + "\n"), expr)
            mine = self.text.replace("      - name: Compare\n", "      - name: Compare\n        env:\n          A: " + expr + "\n", 1)
            self.assertTrue(self.problems(mine), expr)
        for form in ("secrets: inherit", 'secrets: "inherit"', "secrets: 'inherit'", '"secrets": inherit', "secrets: Inherit",
                     "secrets: >-\n      inherit", "secrets:\n      inherit"):
            self.assertTrue(self.problems(other="on: push\njobs:\n  x:\n    uses: ./.github/workflows/build.yml\n    " + form + "\n"), form)
        called = "on: push\njobs:\n  x:\n    uses: ./.github/workflows/build.yml\n    secrets:\n      T: ${{ secrets.OTHER }}\n"
        self.assertEqual([], self.problems(other=called))

    def test_a_called_workflow_must_be_a_local_one_that_is_checked(self):
        """A called workflow could set the environment where this check doesn't look."""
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
