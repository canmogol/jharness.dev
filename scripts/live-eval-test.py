#!/usr/bin/env python3
"""Tests of spec 214's scripts: eval.py's cap, homes, tags and checks; live-eval.py; live-eval-check.py.

  python3 -I scripts/live-eval-test.py

A fake jharness (a Python script written here) stands in for the binary: no model, no key and no network are used.
"""
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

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

# Prints one result object. FAKE_COST: what each run would cost; it stops at --max-cost plus a cent, as jharness's
# limit stops after the request that crosses it. FAKE_UNPRICED: a profile without a price. FAKE_SOLVE: writes ok.txt.
# FAKE_ECHO_KEY: puts the key's value in the reply. FAKE_LOG: appends the arguments and the home's files there.
FAKE = r'''#!/usr/bin/env python3
import json, os, sys
a = sys.argv[1:]
if a == ["--version"]:
    print("jharness 9.9.9"); sys.exit(0)
def arg(n):
    return a[a.index(n) + 1] if n in a else None
ws, home, cap = arg("--cwd"), arg("--home"), arg("--max-cost")
log = os.environ.get("FAKE_LOG")
if log:
    conf = os.path.join(home, ".jharness")
    files = {n: open(os.path.join(conf, n)).read() for n in sorted(os.listdir(conf))}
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
usage = {"requests": 1, "inputTokens": 10, "outputTokens": 1}
if cap is not None or os.environ.get("FAKE_COST"):
    usage["costUsd"] = round(cost, 6)
print(json.dumps({"type": "result", "session": "s-1", "stopReason": stop, "reply": reply, "steps": 1,
                  "exitCode": 0 if stop == "done" else 1, "usage": usage, "filesChanged": [], "subagents": []}))
sys.exit(0 if stop == "done" else 1)
'''

CHECK_OK = [["python3", "-I", "-c", "import sys, os; sys.exit(0 if os.path.isfile('ok.txt') else 1)"]]


def text_of(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def lines_of(path):
    return [line for line in text_of(path).splitlines() if line.strip()]


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="live-eval-test-")
        self.bin = os.path.join(self.tmp, "jharness")
        with open(self.bin, "w") as f:
            f.write(FAKE)
        os.chmod(self.bin, 0o755)
        self.tasks = os.path.join(self.tmp, "tasks")
        self.env = {}

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def task(self, tid, tags=("baseline",), check=None, **extra):
        d = os.path.join(self.tasks, tid)
        os.makedirs(os.path.join(d, "repo"))
        with open(os.path.join(d, "repo", "README.md"), "w") as f:
            f.write(tid + "\n")
        meta = {"title": tid, "tags": list(tags), "prompt": "do " + tid, "check": check or CHECK_OK}
        meta.update(extra)
        with open(os.path.join(d, "task.json"), "w") as f:
            json.dump(meta, f)
        with open(os.path.join(d, "replay.jsonl"), "w") as f:
            f.write('{"reply": "done"}\n')

    def evaluate(self, *args, env=None):
        old = dict(os.environ)
        os.environ.update(env or {})
        out = io.StringIO()
        try:
            with redirect_stdout(out):
                code = evalpy.main(["--tasks-dir", self.tasks, *args])
        finally:
            os.environ.clear()
            os.environ.update(old)
        return code, out.getvalue()

    def results(self, path):
        with open(path) as f:
            return json.load(f)


class EvalCap(Fixture):
    """AC-06: a run never reports more than its --max-cost; what is left is skipped."""

    def test_the_run_stays_within_its_cap(self):
        for n in range(1, 5):
            self.task("t%d" % n)
        out = os.path.join(self.tmp, "r.json")
        log = os.path.join(self.tmp, "log.jsonl")
        home = os.path.join(self.tmp, "base")
        os.makedirs(os.path.join(home, ".jharness"))
        code, text = self.evaluate(self.bin, "--home", home, "--model", "m", "--max-cost", "3", "--out", out,
                                   env={"FAKE_COST": "1.2", "FAKE_SOLVE": "1", "FAKE_LOG": log})
        self.assertEqual(1, code, text)
        doc = self.results(out)
        s = doc["summary"]
        self.assertLessEqual(s["costUsd"], 3.0)
        self.assertEqual(1, s["skipped"])
        self.assertEqual("cap", doc["tasks"][3]["skipped"])
        self.assertIn("t4 skipped", text)
        caps = [float(json.loads(l)["args"][json.loads(l)["args"].index("--max-cost") + 1]) for l in lines_of(log)]
        self.assertEqual([2.75, 1.55, 0.35], caps)
        self.assertEqual(3.0, doc["capUsd"])
        self.assertIsNone(doc["effort"])

    def test_a_profile_without_a_price_is_broken(self):
        self.task("t1")
        code, _ = self.evaluate(self.bin, "--max-cost", "1", "--home", self.tmp, env={"FAKE_UNPRICED": "1"})
        self.assertEqual(2, code)

    def test_replay_takes_no_cap(self):
        self.task("t1")
        with self.assertRaises(SystemExit) as e, redirect_stdout(io.StringIO()):
            import contextlib
            with contextlib.redirect_stderr(io.StringIO()):
                evalpy.main(["--tasks-dir", self.tasks, self.bin, "--replay", "--max-cost", "1"])
        self.assertEqual(2, e.exception.code)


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

    def test_an_unknown_tag_is_broken(self):
        self.task("a", tags=("nonsense",))
        import contextlib
        with contextlib.redirect_stderr(io.StringIO()):
            code, _ = self.evaluate("--list")
        self.assertEqual(2, code)

    def test_checks_get_no_key(self):
        check = [["python3", "-I", "-c", "import os, sys; sys.exit(1 if 'ANTHROPIC_API_KEY' in os.environ or "
                  "'GH_TOKEN' in os.environ or not os.path.isfile('ok.txt') else 0)"]]
        self.task("a", check=check)
        code, text = self.evaluate(self.bin, "--replay", env={"FAKE_SOLVE": "1", "ANTHROPIC_API_KEY": "sk-test-0123456789",
                                                               "GH_TOKEN": "x"})
        self.assertEqual(0, code, text)

    def test_the_home_gets_base_files_task_settings_profile_and_trust(self):
        self.task("a", settings={"agent": {"maxSteps": 7}, "mcp": {"servers": {"s": {"command": "python3", "args": ["${TASK}/x.py"]}}}},
                  profile={"contextWindow": 60000}, trusted=True)
        base = os.path.join(self.tmp, "base", ".jharness")
        os.makedirs(base)
        with open(os.path.join(base, "settings.json"), "w") as f:
            json.dump({"model": "m", "models": {"m": {"provider": "anthropic", "model": "x"}}, "agent": {"maxSteps": 60}}, f)
        with open(os.path.join(base, "network.rules"), "w") as f:
            f.write("default deny\n")
        with open(os.path.join(base, "unrelated.json"), "w") as f:
            f.write("{}")
        log = os.path.join(self.tmp, "log.jsonl")
        self.evaluate(self.bin, "--home", os.path.dirname(base), env={"FAKE_SOLVE": "1", "FAKE_LOG": log})
        seen = json.loads(lines_of(log)[0])
        self.assertEqual(["network.rules", "settings.json", "trusted.json"], sorted(seen["home"]))
        settings = json.loads(seen["home"]["settings.json"])
        self.assertEqual(7, settings["agent"]["maxSteps"])
        self.assertEqual(60000, settings["models"]["m"]["contextWindow"])
        self.assertEqual(os.path.join(self.tasks, "a") + "/x.py", settings["mcp"]["servers"]["s"]["args"][0])
        trust = json.loads(seen["home"]["trusted.json"])
        self.assertEqual([True], [p["trusted"] for p in trust["projects"].values()])
        # A replay gets the task's settings, but no base files and no profile.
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
        code, text = self.evaluate(self.bin, "--home", self.tmp, "--out", out, env={"FAKE_SOLVE": "1"})
        self.assertEqual(0, code, text)
        self.assertEqual(["0 subagents, not 1", "0 context.compacted events, not 1"], self.results(out)["tasks"][0]["expectMissed"])


class TheTasks(unittest.TestCase):
    """AC-01, AC-03: the committed tasks."""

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

    def test_budget_keeps_the_plan_and_the_ceiling(self):
        """D-252: $40 a month planned for scheduled runs, $50 a month at most."""
        h = os.path.join(self.tmp, "hist")
        self.write("2026-11/a.json", doc("m", "2026-11-30T00:00:00Z", {"x": "pass"}, cost=30))
        self.write("2026-12/a.json", doc("m", "2026-12-01T00:00:00Z", {"x": "pass"}, cost=20))
        self.write("2026-12/b.json", doc("m", "2026-12-08T00:00:00Z", {"x": "pass"}, cost=18))
        self.assertEqual(38.0, live.spent(h, "2026-12"))
        self.assertEqual({"start": True, "leftUsd": 2.0}, {k: live.budget(h, "schedule", "2026-12")[k] for k in ("start", "leftUsd")})
        self.write("2026-12/c.json", doc("m", "2026-12-15T00:00:00Z", {"x": "pass"}, cost=3))
        self.assertFalse(live.budget(h, "schedule", "2026-12")["start"])
        self.assertEqual({"start": True, "leftUsd": 9.0}, {k: live.budget(h, "release", "2026-12")[k] for k in ("start", "leftUsd")})
        self.write("2026-12/d.json", doc("m", "2026-12-16T00:00:00Z", {"x": "pass"}, cost=9))
        for t in ("schedule", "manual", "release"):
            self.assertFalse(live.budget(h, t, "2026-12")["start"], t)
        self.assertTrue(live.budget(h, "schedule", "2027-01")["start"])

    def test_a_score_drop_is_a_regression(self):
        """AC-09, Q-6 A: at least 2 tasks below the median of the last 3 runs."""
        tasks = ["t%d" % i for i in range(10)]
        def run(fails):
            return {t: "fail" if t in fails else "pass" for t in tasks}
        hist = [doc("m", "2026-12-0%dT00:00:00Z" % d, run(f)) for d, f in ((1, ["t0"]), (2, ["t1"]), (3, ["t0", "t1"]))]
        # The median of 9, 9 and 8 is 9; 7 is a regression, 8 isn't.
        self.assertEqual([], live.regressions(doc("m", "2026-12-04T00:00:00Z", run(["t0", "t1"])), hist))
        found = live.regressions(doc("m", "2026-12-04T00:00:00Z", run(["t0", "t1", "t2"])), hist)
        self.assertEqual(1, len(found))
        self.assertIn("score 7/10", found[0])
        # A task none of them ran, or one skipped now, doesn't count.
        cur = run(["t0", "t1"])
        cur["t9"] = "skipped"
        self.assertEqual([], live.regressions(doc("m", "2026-12-04T00:00:00Z", cur), hist))
        # Fewer than 3 earlier runs: no call.
        self.assertEqual([], live.regressions(doc("m", "2026-12-04T00:00:00Z", run(tasks)), hist[:2]))

    def test_a_task_failing_twice_after_passing_is_a_regression(self):
        tasks = ["a", "b"]
        ok = {t: "pass" for t in tasks}
        hist = [doc("m", "2026-12-0%dT00:00:00Z" % d, ok) for d in (1, 2, 3)]
        hist.append(doc("m", "2026-12-04T00:00:00Z", {"a": "fail", "b": "pass"}))
        found = live.regressions(doc("m", "2026-12-05T00:00:00Z", {"a": "fail", "b": "pass"}), hist)
        self.assertEqual(["a failed twice in a row after passing in the 3 runs before"], found)
        self.assertEqual([], live.regressions(doc("m", "2026-12-05T00:00:00Z", ok), hist))

    def test_compare_writes_the_summary_and_fails_on_a_regression(self):
        tasks = ["t%d" % i for i in range(5)]
        ok = {t: "pass" for t in tasks}
        for d in (1, 2, 3):
            self.write("2026-12/%d.json" % d, doc("m", "2026-12-0%dT00:00:00Z" % d, ok, trigger="release" if d == 2 else "schedule", label="v0.1.0"))
        self.write("2026-12/other.json", doc("other", "2026-12-03T00:00:00Z", {t: "fail" for t in tasks}))
        bad = self.write("cur/m.json", doc("m", "2026-12-09T00:00:00Z", {"t0": "fail", "t1": "fail", "t2": "pass", "t3": "pass", "t4": "pass"}))
        summary = os.path.join(self.tmp, "summary.md")
        out = io.StringIO()
        with redirect_stdout(out):
            code = live.main(["compare", os.path.join(self.tmp, "hist", "2026-12"), bad, "--summary", summary])
        self.assertEqual(1, code)
        self.assertIn("::error title=live eval regression (m)::score 3/5", out.getvalue())
        text = text_of(summary)
        self.assertIn("## Live eval: m", text)
        self.assertIn("| `t0` | **fail** | pass | pass |", text)
        self.assertIn("Last release v0.1.0", text)
        self.assertIn("**Regression**", text)
        good = self.write("cur/m.json", doc("m", "2026-12-09T00:00:00Z", ok))
        with redirect_stdout(io.StringIO()):
            self.assertEqual(0, live.main(["compare", os.path.join(self.tmp, "hist", "2026-12"), good, "--summary", summary]))

    def test_scan_names_files_never_the_value(self):
        """AC-08: a planted value is found; the output names the file only."""
        key = "sk-ant-test-0123456789abcdef"
        d = os.path.join(self.tmp, "out")
        os.makedirs(os.path.join(d, "logs"))
        with open(os.path.join(d, "logs", "s.jsonl"), "w") as f:
            f.write('{"reply": "the key is %s"}\n' % key)
        with open(os.path.join(d, "clean.json"), "w") as f:
            f.write("{}")
        os.environ["LIVE_EVAL_TEST_KEY"] = key
        try:
            out = io.StringIO()
            with redirect_stdout(out):
                code = live.main(["scan", "LIVE_EVAL_TEST_KEY", d])
        finally:
            del os.environ["LIVE_EVAL_TEST_KEY"]
        self.assertEqual(1, code)
        self.assertIn("s.jsonl", out.getvalue())
        self.assertNotIn(key, out.getvalue())
        self.assertNotIn("clean.json", out.getvalue())

    def test_run_drops_everything_when_the_key_leaks(self):
        """AC-08: a run whose output holds the key keeps nothing and fails."""
        fx = Fixture()
        fx.setUp()
        try:
            tasks = os.path.join(ROOT, "evals", "tasks")
            out = os.path.join(self.tmp, "live")
            env = dict(os.environ, ANTHROPIC_API_KEY="sk-ant-test-0123456789abcdef", FAKE_ECHO_KEY="1", FAKE_COST="0.01")
            p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "run", fx.bin, "--home", self.tmp,
                                "--models", "m", "--left", "5", "--out", out, "--tasks", "find-mailer"],
                               capture_output=True, text=True, env=env, check=False)
            self.assertEqual(3, p.returncode, p.stdout + p.stderr)
            self.assertFalse(os.path.exists(out))
            self.assertNotIn("0123456789abcdef", p.stdout + p.stderr)
            self.assertTrue(os.path.isdir(tasks))
        finally:
            fx.tearDown()

    def test_run_gives_each_model_what_is_left(self):
        fx = Fixture()
        fx.setUp()
        try:
            out = os.path.join(self.tmp, "live")
            log = os.path.join(self.tmp, "log.jsonl")
            env = dict(os.environ, FAKE_COST="4.5", FAKE_LOG=log)
            env.pop("ANTHROPIC_API_KEY", None)
            p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "live-eval.py"), "run", fx.bin, "--home", self.tmp,
                                "--models", "a,b,c", "--left", "6", "--out", out, "--tasks", "find-mailer"],
                               capture_output=True, text=True, env=env, check=False)
            self.assertEqual(0, p.returncode, p.stdout + p.stderr)
            caps = [json.loads(l)["args"][json.loads(l)["args"].index("--max-cost") + 1] for l in lines_of(log)]
            # a gets $5 and spends 4.5; b gets the $1.50 left less the reserve; c is left out.
            self.assertEqual(["4.7500", "1.2500"], caps)
            self.assertIn("c left out", p.stdout)
            self.assertEqual(["a.json", "b.json"], sorted(f for f in os.listdir(out) if f.endswith(".json")))
        finally:
            fx.tearDown()


class WorkflowCheck(unittest.TestCase):
    """AC-05: the key stays in one step of one job that only schedules, dispatches and release pushes start."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="live-eval-check-")
        shutil.copytree(os.path.join(ROOT, ".github", "workflows"), os.path.join(self.tmp, ".github", "workflows"))
        self.path = os.path.join(self.tmp, ".github", "workflows", "live-eval.yml")
        self.text = text_of(self.path)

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
        line = "          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}\n"
        self.assertIn(line, self.text)
        twice = self.text.replace("          TRIGGER: ${{ steps.budget.outputs.trigger }}\n",
                                  "          TRIGGER: ${{ steps.budget.outputs.trigger }}\n", 1).replace(
            "      - name: Compare\n", "      - name: Compare\n        env:\n" + line, 1)
        self.assertTrue(self.problems(twice))
        self.assertTrue(self.problems(other="on: push\njobs:\n  x:\n    steps:\n      - env:\n" + line))
        job_env = self.text.replace("    outputs:\n      results:", "    env:\n" + line.replace("          ", "      ") + "    outputs:\n      results:", 1).replace(line, "", 1)
        self.assertTrue(self.problems(job_env))

    def test_the_jobs_rights_and_environment(self):
        self.assertTrue(self.problems(self.text.replace("    environment: live-eval\n", "", 1)))
        self.assertTrue(self.problems(self.text.replace("    permissions:\n      contents: read\n      actions: read\n",
                                                        "    permissions:\n      contents: write\n      actions: read\n", 1)))
        self.assertTrue(self.problems(self.text.replace("    permissions:\n      contents: read\n      actions: read\n",
                                                        "    permissions: write-all\n", 1)))


if __name__ == "__main__":
    unittest.main(verbosity=1)
