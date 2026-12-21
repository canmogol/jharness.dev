#!/usr/bin/env python3
"""Evals on real repo tasks (spec 051, D-085; spec 214, D-252).

Runs each task in evals/tasks/ with a jharness binary in headless mode and scores it with the task's hidden check:

  1. Copy the task's repo/ to a fresh folder and commit it with git.
  2. Run the check on the untouched repo: it must fail, or the task is broken.
  3. Make a fresh home for the task: a live run copies settings.json, network.rules and secrets from --home (default
     your home); the task's own settings are merged in, and a trusted task's folder is marked trusted.
  4. Run `jharness -p PROMPT --output json --mode MODE` there, with --max-cost when the run has a cap.
  5. Copy check/ to .eval/ (the agent never sees it) and run the check, or compare the reply.

A task folder holds task.json, repo/, check/ and replay.jsonl. task.json:
  "title", "prompt", "check": a list of commands (argv lists) run in the workspace that must all exit 0, or
      {"replyContains": [...], "unchanged": true} for a question whose answer is in the reply;
  "tags": what the task exercises ("baseline", "multi-file", "build", "large-repo", "multi-step", "compaction",
      "subagents", "mcp", "question"); "mode" and "timeout" (seconds), optional;
  "trusted": true when the agent runs the project's tools; "settings": merged into the home's settings.json, with
      ${TASK} replaced by the task's folder; "profile": merged into a live run's model profile (a replay has none);
      "expect": {"subagents": N, "events": {"context.compacted": N}}, what a replay must show (a live run reports a
      miss but is scored by its check only).

Usage:
  scripts/eval.py path/to/jharness --replay            # the recorded solutions; CI checks the tasks and this script
  scripts/eval.py path/to/jharness --model claude      # a live run with your settings and keys
  scripts/eval.py path/to/jharness --model sonnet --max-cost 5 --label v0.1.0 --out evals/results/v0.1.0-sonnet.json
  scripts/eval.py --list                               # the tasks and their tags

Prints one "eval TASK pass|fail|skipped ..." line per task and a score; exits 1 if any task fails or is skipped, 2 for a
broken task, a profile without a price under --max-cost, or bad arguments.
"""
import argparse
import datetime
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TASKS = os.path.join(ROOT, "evals", "tasks")
CHECK_TIMEOUT = 120
# The request that reaches a task's --max-cost still counts, and subagents may have one in flight each: keep this much
# of the run's cap back from each task's limit.
DEFAULT_RESERVE = 0.25
TAGS = {"baseline", "multi-file", "build", "large-repo", "multi-step", "compaction", "subagents", "mcp", "question"}
HOME_FILES = ("settings.json", "network.rules", "secrets")


class Broken(Exception):
    """The task itself is wrong: a bad task.json, or a check that passes before the agent ran."""


def load(task_id, tasks=None):
    folder = os.path.join(tasks or TASKS, task_id)
    with open(os.path.join(folder, "task.json"), encoding="utf-8") as f:
        t = json.load(f)
    for key in ("title", "prompt", "check", "tags"):
        if key not in t:
            raise Broken(task_id + ": task.json needs " + key)
    unknown = [g for g in t["tags"] if g not in TAGS]
    if unknown or not t["tags"]:
        raise Broken(task_id + ": unknown or no tags " + ", ".join(unknown))
    if not os.path.isdir(os.path.join(folder, "repo")):
        raise Broken(task_id + ": no repo/ folder")
    t["id"] = task_id
    t["folder"] = folder
    return t


def task_ids(tasks=None):
    base = tasks or TASKS
    return sorted(d for d in os.listdir(base) if os.path.isdir(os.path.join(base, d)))


def git(ws, *args):
    subprocess.run(["git", "-C", ws, *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def prepare(t, ws):
    shutil.copytree(os.path.join(t["folder"], "repo"), ws)
    git(ws, "init", "-q", "-b", "main")
    git(ws, "config", "user.email", "eval@example.invalid")
    git(ws, "config", "user.name", "eval")
    git(ws, "add", ".")
    git(ws, "commit", "-q", "-m", "Initial commit")
    with open(os.path.join(ws, ".git", "info", "exclude"), "a", encoding="utf-8") as f:
        f.write(".eval/\n")


def merge(base, extra):
    """extra's keys over base's, objects merged key by key."""
    out = dict(base)
    for k, v in extra.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def placeholders(value, folder):
    if isinstance(value, str):
        return value.replace("${TASK}", folder)
    if isinstance(value, list):
        return [placeholders(v, folder) for v in value]
    if isinstance(value, dict):
        return {k: placeholders(v, folder) for k, v in value.items()}
    return value


def make_home(t, args, tmp, ws):
    """A fresh home for one task: the base files for a live run, the task's settings, and its trust."""
    home = os.path.join(tmp, "home-" + t["id"])
    conf = os.path.join(home, ".jharness")
    os.makedirs(conf)
    os.chmod(conf, 0o700)
    if not args.replay:
        base = os.path.join(args.home or os.path.expanduser("~"), ".jharness")
        for name in HOME_FILES:
            src = os.path.join(base, name)
            if os.path.isfile(src):
                shutil.copy2(src, os.path.join(conf, name))
    settings_file = os.path.join(conf, "settings.json")
    if t.get("settings") or (t.get("profile") and not args.replay):
        settings = {}
        if os.path.isfile(settings_file):
            with open(settings_file, encoding="utf-8") as f:
                settings = json.load(f)
        settings = merge(settings, placeholders(t.get("settings") or {}, t["folder"]))
        # A live run's profile gets the task's profile settings, such as a smaller contextWindow; a replay has none.
        name = args.model or settings.get("model")
        if t.get("profile") and not args.replay and name in settings.get("models", {}):
            settings["models"][name] = merge(settings["models"][name], t["profile"])
        with open(settings_file, "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
    if t.get("trusted"):
        trust = {"projects": {os.path.realpath(ws): {"trusted": True, "date": datetime.date.today().isoformat()}}}
        path = os.path.join(conf, "trusted.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(trust, f)
        os.chmod(path, 0o600)
    return home


def check_env():
    """The checks run the agent's code outside any sandbox: they get no key, token or secret from the environment."""
    return {k: v for k, v in os.environ.items() if not any(w in k.upper() for w in ("KEY", "TOKEN", "SECRET", "PASSWORD"))}


def place_check(t, ws):
    dest = os.path.join(ws, ".eval")
    shutil.rmtree(dest, ignore_errors=True)
    src = os.path.join(t["folder"], "check")
    if os.path.isdir(src):
        shutil.copytree(src, dest)
    else:
        os.makedirs(dest)


def run_check(t, ws, reply):
    """(passed, reason)."""
    check = t["check"]
    if isinstance(check, dict):
        if check.get("unchanged"):
            status = subprocess.run(["git", "-C", ws, "status", "--porcelain"], capture_output=True, text=True, check=True).stdout.strip()
            if status:
                return False, "files changed: " + status.replace("\n", ", ")
        missing = [w for w in check.get("replyContains", []) if w not in (reply or "")]
        if missing:
            return False, "the reply doesn't name " + ", ".join(missing)
        return True, ""
    place_check(t, ws)
    try:
        for argv in check:
            try:
                p = subprocess.run(argv, cwd=ws, capture_output=True, text=True, timeout=CHECK_TIMEOUT, env=check_env(), check=False)
            except subprocess.TimeoutExpired:
                return False, " ".join(argv[:2]) + " timed out"
            if p.returncode != 0:
                out = (p.stderr or p.stdout).strip().splitlines()
                # The assertion or compiler error, not the stack trace's last line.
                errors = [l.strip() for l in out if "Error" in l or "error:" in l]
                line = errors[0] if errors else out[-1] if out else "exit " + str(p.returncode)
                return False, line[:300]
        return True, ""
    finally:
        shutil.rmtree(os.path.join(ws, ".eval"), ignore_errors=True)


def session_events(home):
    """Every event of the task's sessions, in order."""
    events = []
    for path in sorted(glob.glob(os.path.join(home, ".jharness", "sessions", "**", "*.jsonl"), recursive=True)):
        if path.endswith(".bodies.jsonl"):
            continue
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return events


def missed(t, result, home):
    """What the task's "expect" asks for that the run didn't show, as a list of phrases."""
    expect = t.get("expect") or {}
    if not expect:
        return []
    events = session_events(home)
    out = []
    want = expect.get("subagents")
    if want is not None and len(result.get("subagents", [])) < want:
        out.append("%d subagents, not %d" % (len(result.get("subagents", [])), want))
    for kind, want in (expect.get("events") or {}).items():
        got = sum(1 for e in events if e.get("type") == kind)
        if got < want:
            out.append("%d %s events, not %d" % (got, kind, want))
    return out


def keep_logs(t, home, logs):
    src = os.path.join(home, ".jharness", "sessions")
    if logs and os.path.isdir(src):
        shutil.copytree(src, os.path.join(logs, t["id"]), dirs_exist_ok=True)


def run_task(t, args, tmp, limit):
    ws = os.path.join(tmp, t["id"])
    prepare(t, ws)
    if isinstance(t["check"], list):
        ok, _ = run_check(t, ws, "")
        if ok:
            raise Broken(t["id"] + ": the check passes before the agent ran")
    home = make_home(t, args, tmp, ws)
    cmd = [args.bin, "--cwd", ws, "--home", home, "--output", "json", "--mode", t.get("mode", "accept-edits")]
    if args.replay:
        cmd += ["--replay", os.path.join(t["folder"], "replay.jsonl")]
    elif args.model:
        cmd += ["--model", args.model]
    if limit is not None:
        cmd += ["--max-cost", "%.4f" % limit]
    cmd += ["-p", t["prompt"]]
    started = time.monotonic()
    env = dict(os.environ, NO_COLOR="1")
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=t.get("timeout", args.timeout), env=env, check=False)
        lines = [l for l in p.stdout.splitlines() if l.strip()]
        result = json.loads(lines[-1]) if lines else {}
        code = p.returncode
    except subprocess.TimeoutExpired:
        result, code = {}, None
    except json.JSONDecodeError:
        result, code = {}, p.returncode
    seconds = round(time.monotonic() - started, 1)
    if code == 2 and "--max-cost needs" in result.get("error", ""):
        raise Broken("the model profile has no price, so --max-cost can't count the run: " + result["error"])
    notes = []
    if code is None:
        passed, reason = False, "jharness timed out"
    elif not result:
        passed, reason = False, "no result object (exit " + str(code) + ")"
    else:
        passed, reason = run_check(t, ws, result.get("reply", ""))
        if passed and code != 0:
            reason = "check passed, but the turn ended with " + str(result.get("stopReason"))
        notes = missed(t, result, home)
        if notes and args.replay and passed:
            passed, reason = False, "the replay showed " + "; ".join(notes)
    if not passed or args.logs_all:
        keep_logs(t, home, args.logs)
    usage = result.get("usage", {})
    out = {
        "task": t["id"], "title": t["title"], "tags": t["tags"], "passed": passed, "reason": reason, "exitCode": code,
        "stopReason": result.get("stopReason"), "steps": result.get("steps"), "seconds": seconds,
        "session": result.get("session"), "filesChanged": result.get("filesChanged", []),
        "subagents": result.get("subagents", []), "usage": usage,
    }
    if notes:
        out["expectMissed"] = notes
    return out


def skipped(t, why):
    return {"task": t["id"], "title": t["title"], "tags": t["tags"], "passed": False, "skipped": why,
            "reason": "not run: " + why, "exitCode": None, "stopReason": None, "steps": None, "seconds": 0.0,
            "session": None, "filesChanged": [], "subagents": [], "usage": {}}


def summary(results):
    passed = sum(1 for r in results if r["passed"])
    total = len(results)
    def add(key):
        return sum(r["usage"].get(key, 0) for r in results)
    s = {"passed": passed, "total": total, "score": round(100.0 * passed / total, 1) if total else 0.0,
         "skipped": sum(1 for r in results if r.get("skipped")),
         "steps": sum(r["steps"] or 0 for r in results), "seconds": round(sum(r["seconds"] for r in results), 1),
         "inputTokens": add("inputTokens"), "outputTokens": add("outputTokens"), "cacheReadTokens": add("cacheReadTokens"),
         "unpricedRequests": add("unpricedRequests")}
    if any("costUsd" in r["usage"] for r in results):
        s["costUsd"] = round(sum(r["usage"].get("costUsd", 0) for r in results), 6)
    by_tag = {}
    for r in results:
        for g in r.get("tags", []):
            e = by_tag.setdefault(g, {"passed": 0, "total": 0})
            e["total"] += 1
            e["passed"] += 1 if r["passed"] else 0
    s["byTag"] = dict(sorted(by_tag.items()))
    return s


def commit_of(root):
    p = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True, check=False)
    return p.stdout.strip() if p.returncode == 0 else ""


def parse(argv):
    ap = argparse.ArgumentParser(description="Run the evals in evals/tasks/ with a jharness binary.")
    ap.add_argument("bin", nargs="?", help="the jharness binary")
    ap.add_argument("--list", action="store_true", help="list the tasks with their tags, and check each task.json")
    ap.add_argument("--replay", action="store_true", help="use each task's recorded replies (checks the tasks, not a model)")
    ap.add_argument("--model", help="the model profile for a live run (default: your settings' default)")
    ap.add_argument("--home", help="a live run's base home folder: its settings, rules and keys are copied (default: yours)")
    ap.add_argument("--tasks", help="comma-separated task ids (default: all)")
    ap.add_argument("--timeout", type=int, default=900, help="seconds per task (default: 900)")
    ap.add_argument("--max-cost", type=float, help="US dollars the whole run may spend; tasks get what is left (needs a priced profile)")
    ap.add_argument("--reserve", type=float, default=DEFAULT_RESERVE,
                    help="dollars kept back from each task's limit for the requests that cross it (default: %.2f)" % DEFAULT_RESERVE)
    ap.add_argument("--label", default="", help="what this run measures, such as a version")
    ap.add_argument("--commit", help="the commit the binary was built from (default: this checkout's HEAD)")
    ap.add_argument("--trigger", default="manual", help="what started the run: manual, schedule or release")
    ap.add_argument("--out", help="write the results as JSON to this file")
    ap.add_argument("--logs", help="copy the session logs of failed tasks to this folder")
    ap.add_argument("--logs-all", action="store_true", help="with --logs, keep every task's session logs")
    ap.add_argument("--tasks-dir", help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    if args.list:
        return args
    if not args.bin:
        ap.error("the jharness binary is required")
    if args.replay and (args.model or args.home or args.max_cost is not None):
        ap.error("--replay doesn't take --model, --home or --max-cost")
    if args.max_cost is not None and not args.max_cost > 0:
        ap.error("--max-cost must be a positive number of US dollars")
    if args.reserve < 0:
        ap.error("--reserve can't be negative")
    args.bin = os.path.abspath(args.bin)
    return args


def main(argv=None):
    args = parse(sys.argv[1:] if argv is None else argv)
    base = args.tasks_dir or TASKS
    ids = args.tasks.split(",") if args.tasks else task_ids(base)
    try:
        tasks = [load(i, base) for i in ids]
    except Broken as e:
        print("eval broken: " + str(e), file=sys.stderr)
        return 2
    if args.list:
        for t in tasks:
            print("%-26s %-34s %s" % (t["id"], ",".join(t["tags"]), t["title"]))
        print("%d tasks" % len(tasks))
        return 0
    version = subprocess.run([args.bin, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    results = []
    spent = 0.0
    tmp = tempfile.mkdtemp(prefix="jharness-eval-")
    try:
        for t in tasks:
            limit = None
            if args.max_cost is not None:
                limit = round(args.max_cost - spent - args.reserve, 4)
                if limit <= 0:
                    r = skipped(t, "cap")
                    results.append(r)
                    print("eval %s skipped  the run's --max-cost $%.2f is spent ($%.4f)" % (t["id"], args.max_cost, spent), flush=True)
                    continue
            r = run_task(t, args, tmp, limit)
            results.append(r)
            u = r["usage"]
            spent += u.get("costUsd", 0)
            cost = ("$%.4f" % u["costUsd"]) if "costUsd" in u else "-"
            print("eval %s %s  steps=%s tokens=%s cost=%s %.1fs%s" % (r["task"], "pass" if r["passed"] else "fail", r["steps"],
                  u.get("inputTokens", 0) + u.get("outputTokens", 0), cost, r["seconds"], ("  " + r["reason"]) if r["reason"] else ""), flush=True)
    except Broken as e:
        print("eval broken: " + str(e), file=sys.stderr)
        return 2
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    s = summary(results)
    print("score %d/%d (%s%%)  steps=%d tokens=%d%s  %.0fs%s" % (s["passed"], s["total"], s["score"], s["steps"],
          s["inputTokens"] + s["outputTokens"], ("  cost=$%.4f" % s["costUsd"]) if "costUsd" in s else "", s["seconds"],
          ("  skipped=%d" % s["skipped"]) if s["skipped"] else ""))
    if args.out:
        doc = {"label": args.label, "version": version, "mode": "replay" if args.replay else "live", "model": args.model,
               "commit": args.commit if args.commit is not None else commit_of(ROOT), "trigger": args.trigger,
               "capUsd": args.max_cost, "effort": None,
               "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "summary": s, "tasks": results}
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(doc, f, indent=2)
            f.write("\n")
    return 0 if s["passed"] == s["total"] else 1


if __name__ == "__main__":
    sys.exit(main())
