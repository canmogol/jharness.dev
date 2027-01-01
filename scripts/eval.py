#!/usr/bin/env python3
"""Evals on real repo tasks (spec 051, D-085; spec 214, D-252).

Runs each task in evals/tasks/ with a jharness binary in headless mode and scores it with the task's hidden check, in
two phases that a live CI run keeps apart, so that code the model wrote never runs where the key is:

  sessions  For each task: copy repo/ to a fresh workspace and commit it with git; make a fresh home (a live run
            copies settings.json, network.rules and secrets from --home, default your home; the task's settings are
            merged in; a trusted task's folder is marked trusted); run `jharness -p PROMPT --output json` there, with
            the task's timeout as --max-time, and --max-cost when the run has a cap. jharness ends by itself in time and
            says what it spent; it is killed only when it doesn't. Only jharness runs here: no check, no task code. Each task's start and
            spend go to the spend ledger as they happen. What is kept is the workspace, the session logs and
            jharness's result object; the home, with its settings and keys, is removed.
  checks    For each task: the check on a fresh copy of the untouched repo must fail (else the task is broken), then
            check/ is copied to .eval/ (the agent never saw it) and the check runs on the agent's workspace, or the
            reply is compared. These run the agent's code, outside any sandbox: in CI they run in a job without the key.

  scripts/eval.py BIN --replay                 # both phases, recorded solutions; CI checks the tasks and this script
  scripts/eval.py BIN --model claude           # both phases, a live run with your settings and keys
  scripts/eval.py BIN --model M --max-cost 5 --sessions WORK --spend LEDGER   # the live job's keyed phase
  scripts/eval.py --check WORK --out results.json                             # the live job's check phase
  scripts/eval.py --list                       # the tasks and their tags

A task folder holds task.json, repo/, check/ and replay.jsonl. task.json:
  "title", "prompt", "check": a list of commands (argv lists) run in the workspace that must all exit 0, or
      {"replyContains": [...], "unchanged": true} for a question whose answer is in the reply;
  "tags": what the task exercises ("baseline", "multi-file", "build", "large-repo", "multi-step", "compaction",
      "subagents", "mcp", "question", "long-conversation"); "mode", "timeout" (seconds) and "normalUsd" (below), optional;
  "trusted": true when the agent runs the project's tools; "settings": merged into the home's settings.json, with
      ${TASK} replaced by the task's folder; "profile": merged into a live run's model profile (a replay has none);
      "expect": {"subagents": N, "events": {"context.compacted": N}}, what a replay must show (a live run reports a
      miss but is scored by its check only).

Prints one line per task and a score, over the tasks that passed or failed. A task the run's budget starved is neither:
`skipped` if it never started, `capped` if it started with less than a normal budget ($1, or its normalUsd) and its --max-cost stopped it.
One stopped with a normal budget fails. Exits 1 unless every task passed, 2 for a broken task, a profile without a price
under --max-cost, or bad arguments.
"""
import argparse
import contextlib
import datetime
import glob
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TASKS = os.path.join(ROOT, "evals", "tasks")
CHECK_TIMEOUT = 120
REMOVE_TIMEOUT = 120
TAGS = {"baseline", "multi-file", "build", "large-repo", "multi-step", "compaction", "subagents", "mcp", "question", "long-conversation"}
HOME_FILES = ("settings.json", "network.rules", "secrets")
# jharness's defaults, for the worst request a profile can send.
DEFAULT_WINDOW = 1_000_000
DEFAULT_MAX_TOKENS = 8192
SUMMARY_TOKENS = 4096
DEFAULT_RUNNING = 4
# Below this a task's own limit buys about two typical requests at most (a live task averages about $0.12): it is
# skipped as `cap` rather than started and stopped at once (the local live run on 2940bec0 had one at $0.04).
MIN_TASK = 0.25
# A task given at least this much and still stopped by its limit failed: about eight times what a live task averages.
# Below it, what the run had left starved the task, which says nothing about the model. A dearer task has its own `normalUsd`.
NORMAL_TASK = 1.0
# Seconds kept for a task's setup and its checks on top of its timeout, when deciding whether it can still start.
TASK_MARGIN = 60
# Seconds after its --max-time when a jharness that is still there is killed. It ends itself 12 seconds after its stop at
# the latest, which comes up to 3 seconds before the limit.
KILL_AFTER = 30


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


def remove(path):
    """Removes a folder of the agent's, whatever it made of it: what nobody may enter, and folders in folders by the
    thousand, which shutil.rmtree can't do. A million files take 45 seconds; past REMOVE_TIMEOUT the rest stays."""
    end = time.monotonic() + REMOVE_TIMEOUT
    for cmd in (["chmod", "-R", "u+rwX"], ["rm", "-rf"]):
        with contextlib.suppress(subprocess.TimeoutExpired):
            subprocess.run([*cmd, path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=max(1, end - time.monotonic()), check=False)
    if os.path.lexists(path):
        print("eval: %s couldn't be removed whole" % path, file=sys.stderr, flush=True)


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


def base_settings(args):
    """The settings a live run starts from (--home, default yours), or {} for a replay without --home."""
    if args.replay and not args.home:
        return {}
    path = os.path.join(args.home or os.path.expanduser("~"), ".jharness", "settings.json")
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def task_settings(t, args):
    """The settings the task's home gets: the base's, the task's own, and its profile settings on the run's profile."""
    settings = merge(base_settings(args), placeholders(t.get("settings") or {}, t["folder"]))
    name = args.model or settings.get("model")
    if t.get("profile") and not args.replay and name in settings.get("models", {}):
        settings["models"][name] = merge(settings["models"][name], t["profile"])
    return settings


def make_home(t, args, homes, ws):
    """A fresh home for one task: the base files for a live run, the task's settings, and its trust."""
    home = os.path.join(homes, "home-" + t["id"])
    conf = os.path.join(home, ".jharness")
    os.makedirs(conf)
    os.chmod(conf, 0o700)
    if not args.replay or args.home:
        base = os.path.join(args.home or os.path.expanduser("~"), ".jharness")
        for name in HOME_FILES:
            src = os.path.join(base, name)
            if os.path.isfile(src):
                shutil.copy2(src, os.path.join(conf, name))
    settings = task_settings(t, args)
    if settings:
        with open(os.path.join(conf, "settings.json"), "w", encoding="utf-8") as f:
            json.dump(settings, f, indent=2)
    if t.get("trusted"):
        trust = {"projects": {os.path.realpath(ws): {"trusted": True, "date": datetime.date.today().isoformat()}}}
        path = os.path.join(conf, "trusted.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(trust, f)
        os.chmod(path, 0o600)
    return home


def worst_request(settings, profile_name):
    """Dollars of the dearest single request the profile can send, or None without a price.

    The prompt is at most the profile's contextWindow (compaction keeps it there), every input token priced as the
    dearest of input and cache writes; the output at most twice maxTokens (a compaction's retry asks for that)."""
    name = profile_name or settings.get("model")
    p = (settings.get("models") or {}).get(name) or {}
    price = p.get("price")
    if not isinstance(price, dict) or "input" not in price or "output" not in price:
        return None
    tiers = [t for t in price.get("tiers", []) if isinstance(t, dict)]
    inputs = [price["input"]] + [t.get("input", 0) for t in tiers]
    one_hour = p.get("promptCacheTtl") == "1h"
    writes = []
    for level in [price] + tiers:
        if "input" in level:
            writes.append(level.get("cacheWrite", level["input"] * 1.25))
            if one_hour:
                writes.append(level.get("cacheWrite1h", level["input"] * 2))
    outputs = [price["output"]] + [t.get("output", 0) for t in tiers]
    window = p.get("contextWindow", DEFAULT_WINDOW)
    out_tokens = 2 * max(p.get("maxTokens", DEFAULT_MAX_TOKENS), SUMMARY_TOKENS)
    return (window * max(inputs + writes) + out_tokens * max(outputs)) / 1e6


def in_flight(settings):
    """Requests that can be under way at once: main, or a foreground subagent, and each background subagent."""
    return 1 + int((settings.get("agent") or {}).get("subagentsRunning", DEFAULT_RUNNING))


def reachable(settings, profile_name):
    """The profiles a run's requests can use: its own, and every profile a subagent may pick (spawnAgent's model is any
    of settings' models)."""
    names = set((settings.get("models") or {}).keys())
    names.add(profile_name or settings.get("model"))
    return sorted(n for n in names if n)


def reserve_for(t, args):
    """What a task's limit keeps back from what is left of the cap: every request that can be in flight, each at the
    worst of every profile the run can reach. None if one of them has no price."""
    if args.reserve is not None:
        return args.reserve
    settings = task_settings(t, args)
    worst = [worst_request(settings, n) for n in reachable(settings, args.model)]
    if not worst or any(w is None for w in worst):
        return None
    return round(in_flight(settings) * max(worst), 4)


def check_env():
    """No key, token or secret from the environment for the checks (a local run's; in CI they have none at all)."""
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
            status = subprocess.run(["git", "-C", ws, "status", "--porcelain"], capture_output=True, text=True, errors="replace",
                                    timeout=CHECK_TIMEOUT, check=True).stdout.strip()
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
                p = subprocess.run(argv, cwd=ws, capture_output=True, text=True, errors="replace", timeout=CHECK_TIMEOUT,
                                   env=check_env(), check=False)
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


def session_events(sessions):
    """Every event of the task's session logs (a home's .jharness/sessions, as handed on), in order."""
    events = []
    for path in sorted(glob.glob(os.path.join(sessions, "**", "*.jsonl"), recursive=True)):
        if path.endswith(".bodies.jsonl"):
            continue
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return events


def missed(t, result, sessions):
    """What the task's "expect" asks for that the run didn't show, as a list of phrases."""
    expect = t.get("expect") or {}
    if not expect:
        return []
    events = session_events(sessions)
    out = []
    want = expect.get("subagents")
    if want is not None and len(result.get("subagents", [])) < want:
        out.append("%d subagents, not %d" % (len(result.get("subagents", [])), want))
    for kind, want in (expect.get("events") or {}).items():
        got = sum(1 for e in events if e.get("type") == kind)
        if got < want:
            out.append("%d %s events, not %d" % (got, kind, want))
    return out


# ---------------------------------------------------------------- the spend ledger

def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ledger_write(path, entry):
    """Appends one entry and flushes it to disk at once, so a job that is stopped loses none."""
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")
        f.flush()
        os.fsync(f.fileno())


def ledger_read(path):
    entries = []
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    e = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(e, dict):
                    entries.append(e)
    return entries


def number(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and not math.isnan(v) else 0.0


def time_limit(t, args):
    """A task's seconds: its own `timeout`, also when that is more than the run gives every other task."""
    return t.get("timeout", args.timeout)


def ledger_total(entries):
    """The dollars a ledger counts: each ended task's counted spend, and each task that started and never ended at its
    full limit and its reserve, since its last requests may still be billed. No amount counts below zero."""
    started, ended = {}, {}
    for e in entries:
        key = (e.get("model"), e.get("task"), e.get("run"))
        if e.get("event") == "start":
            started[key] = max(0.0, number(e.get("limitUsd"))) + max(0.0, number(e.get("reserveUsd")))
        elif e.get("event") == "end":
            ended[key] = max(0.0, number(e.get("countedUsd")))
    return round(sum(ended.values()) + sum(v for k, v in started.items() if k not in ended), 6)


# ---------------------------------------------------------------- phase 1: jharness sessions

# What is kept of a result: so many entries of a list, letters of a text in one and of a text of its own. An agent can
# make a result as long as it likes, such as by calls that are refused in a loop, and one that is too large to pack would
# take the task's outcome along. The second step is for one that is still larger than RESULT_BYTES.
KEPT = ((1000, 1000, 100_000), (100, 200, 20_000))
RESULT_BYTES = 2 * 1024 * 1024


def bounded(result):
    """result, and what was cut from it as {field: entries, or letters of a text}, with
    "denied texts" for those of the texts in a list; empty when nothing was."""
    for entries, letters, own in KEPT:
        cut = {}

        def short(v, field, most, cut=cut, entries=entries, letters=letters):
            if isinstance(v, str) and len(v) > most:
                cut[field] = cut.get(field, 0) + len(v) - most
                return v[:most]
            if isinstance(v, list):
                if len(v) > entries:
                    cut[field] = len(v) - entries
                return [short(x, field.removesuffix(" texts") + " texts", letters) for x in v[:entries]]
            if isinstance(v, dict):
                return {k: short(x, field, letters) for k, x in v.items()}
            return v
        small = {k: short(v, k, own) for k, v in result.items()}
        if len(json.dumps(small)) <= RESULT_BYTES:
            break
    return small, cut


def run_session(t, args, work, homes, limit):
    """Runs jharness on one task; returns the session record, which the caller keeps for the checks."""
    folder = os.path.join(work, t["id"])
    ws = os.path.join(folder, "ws")
    os.makedirs(folder)
    try:
        prepare(t, ws)
        home = make_home(t, args, homes, ws)
    except Exception:
        # The machine's fault: the checks take a folder without a result for a task whose result was lost.
        shutil.rmtree(folder, ignore_errors=True)
        raise
    cmd = [args.bin, "--cwd", ws, "--home", home, "--output", "json", "--mode", t.get("mode", "accept-edits")]
    if args.replay:
        cmd += ["--replay", os.path.join(t["folder"], "replay.jsonl")]
    if args.model:
        cmd += ["--model", args.model]
    timeout = time_limit(t, args)
    cmd += ["--max-time", str(timeout)]
    if limit is not None:
        cmd += ["--max-cost", "%.4f" % limit]
    cmd += ["-p", t["prompt"]]
    started = time.monotonic()
    env = dict(os.environ, NO_COLOR="1")
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + KILL_AFTER, env=env, check=False)
        lines = [l for l in p.stdout.splitlines() if l.strip()]
        result = json.loads(lines[-1]) if lines else {}
        code = p.returncode
    except subprocess.TimeoutExpired:
        result, code = {}, None
    except json.JSONDecodeError:
        result, code = {}, p.returncode
    if not isinstance(result, dict):
        result = {}
    result, cut = bounded(result)
    record = {"task": t["id"], "exitCode": code, "seconds": round(time.monotonic() - started, 1),
              "limitUsd": limit, "limitSeconds": timeout, "result": result}
    if cut:
        record["resultCut"] = cut
        print("eval %s: its result was cut: %s" % (t["id"], ", ".join("%d of %s" % (n, k) for k, n in sorted(cut.items()))), flush=True)
    # Hand on the session logs only; the home's settings and any key file stay behind and are removed.
    src = os.path.join(home, ".jharness", "sessions")
    if os.path.isdir(src):
        shutil.copytree(src, os.path.join(folder, "sessions"))
    shutil.rmtree(home, ignore_errors=True)
    return record


def sessions_phase(tasks, args, work):
    """Phase 1. Returns (records, spent); raises Broken for a profile without a price under --max-cost."""
    os.makedirs(work, exist_ok=True)
    spend = args.spend or os.path.join(work, "spend.jsonl")
    run_id = "%s-%d" % (now(), os.getpid())
    version = subprocess.run([args.bin, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    meta = {"version": version, "mode": "replay" if args.replay else "live", "model": args.model,
            "commit": args.commit if args.commit is not None else commit_of(ROOT), "trigger": args.trigger,
            "label": args.label, "capUsd": args.max_cost, "date": now(), "tasks": [t["id"] for t in tasks]}
    with open(os.path.join(work, "run.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    records = {}
    spent = 0.0
    began = time.monotonic()
    homes = tempfile.mkdtemp(prefix="jharness-eval-homes-")
    try:
        for t in tasks:
            if args.time_budget is not None and time.monotonic() - began + time_limit(t, args) + KILL_AFTER + TASK_MARGIN > args.time_budget:
                records[t["id"]] = {"task": t["id"], "skipped": "time"}
                print("eval %s skipped  not enough time left for it" % t["id"], flush=True)
                continue
            limit = None
            if args.max_cost is not None:
                reserve = reserve_for(t, args)
                if reserve is None:
                    raise Broken("a model profile the run can reach (its own, or one a subagent may pick) has no price, "
                                 "so --max-cost can't count the run")
                limit = round(args.max_cost - spent - reserve, 4)
                if limit < args.min_task:
                    records[t["id"]] = {"task": t["id"], "skipped": "cap"}
                    print("eval %s skipped  the run's --max-cost $%.2f leaves $%.4f, under the $%.2f a task needs ($%.4f spent, $%.2f kept back)" % (
                        t["id"], args.max_cost, max(limit, 0), args.min_task, spent, reserve), flush=True)
                    continue
            base = {"model": args.model, "task": t["id"], "run": run_id}
            ledger_write(spend, dict(base, event="start", limitUsd=limit, reserveUsd=reserve if limit is not None else None, at=now()))
            r = run_session(t, args, work, homes, limit)
            usage = r["result"].get("usage") if isinstance(r["result"].get("usage"), dict) else {}
            # Nothing was spent when the time was up before the session was open. Any other result without a cost says
            # nothing: `requests` counts those that were answered.
            unopened = r["result"].get("stopReason") == "max_time" and r["result"].get("session") is None
            known = r["exitCode"] is not None and ("costUsd" in usage or unopened)
            cost = max(0.0, number(usage.get("costUsd")))
            # The requests in flight when a task is killed still finish and are billed: it counts at its limit and the
            # reserve kept back for them. Those that jharness broke off itself may be billed too, on top of its cost.
            counted = cost
            if limit is not None and not known:
                counted = round(limit + reserve, 6)
            elif limit is not None and number(usage.get("unfinishedRequests")) > 0:
                # The reserve is for as many requests as can be under way at once; a run may have broken off more in turn.
                times = math.ceil(number(usage["unfinishedRequests"]) / in_flight(task_settings(t, args)))
                counted = round(max(cost, min(cost + times * reserve, limit + reserve)), 6)
            ledger_write(spend, dict(base, event="end", costUsd=cost, known=known, countedUsd=counted, at=now()))
            # What the task took of the run's cap, so that a run it starved can say which task that was.
            r.update(countedUsd=counted, costUnknown=not known)
            with open(os.path.join(work, t["id"], "session.json"), "w", encoding="utf-8") as f:
                json.dump(r, f, indent=2)
            spent += counted
            records[t["id"]] = r
            if r["exitCode"] == 2 and "--max-cost needs" in str(r["result"].get("error", "")):
                raise Broken("the model profile has no price, so --max-cost can't count the run: " + r["result"]["error"])
            print("eval %s ran  exit=%s steps=%s cost=%s %.1fs" % (t["id"], r["exitCode"], r["result"].get("steps"),
                  cost_text(usage) if known else "unknown, counted $%.4f" % counted, r["seconds"]), flush=True)
    finally:
        shutil.rmtree(homes, ignore_errors=True)
        meta["skips"] = {k: v["skipped"] for k, v in records.items() if "skipped" in v}
        with open(os.path.join(work, "run.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2)
    return records, spent


def cost_text(usage):
    """What a task cost. The requests whose reply JHarness ended itself are in it with an estimate: at least what they took (+),
    or about that (~) when a server didn't even say what the prompt took."""
    estimated, about = (int(number(usage.get(k))) for k in ("estimatedRequests", "inputEstimatedRequests"))
    cost = "$%.4f" % max(0.0, number(usage.get("costUsd")))
    return cost if estimated <= 0 else "%s (%d estimated)" % ("~" + cost if about > 0 else cost + "+", estimated)


def ended_text(ended, estimated=0):
    """How many replies JHarness ended early and, of a whole run, for how many requests the cost is an estimate; nothing for none."""
    return (" ended=%d" % ended if ended else "") + (" estimated=%d" % estimated if estimated else "")


# ---------------------------------------------------------------- phase 2: the checks

def baseline(t, scratch):
    """The check on a fresh copy of the untouched repo must fail; otherwise the task is broken."""
    if not isinstance(t["check"], list):
        return
    ws = os.path.join(scratch, "baseline-" + t["id"])
    prepare(t, ws)
    ok, _ = run_check(t, ws, "")
    if ok:
        raise Broken(t["id"] + ": the check passes before the agent ran")


def skipped(t, why):
    return {"task": t["id"], "title": t["title"], "tags": t["tags"], "passed": False, "skipped": why,
            "reason": "not run: " + why, "exitCode": None, "stopReason": None, "steps": None, "seconds": 0.0,
            "session": None, "filesChanged": [], "subagents": [], "usage": {}}


def without_result(t):
    """A task that ran, and whose record isn't there: that says nothing good of it, and is no skip."""
    return dict(skipped(t, ""), skipped=None, reason="its result was left out: it was too large, or couldn't be read")


def check_task(t, record, folder, replay):
    result = record["result"]
    code = record["exitCode"]
    ws = os.path.join(folder, "ws")
    notes = []
    if code is None:
        passed, reason = False, "jharness timed out"
    elif not result:
        passed, reason = False, "no result object (exit " + str(code) + ")"
    elif result.get("stopReason") == "max_time":
        passed, reason = False, "stopped at its time limit of %s s" % record.get("limitSeconds")
    else:
        try:
            passed, reason = run_check(t, ws, result.get("reply", ""))
        except Exception as e:  # noqa: BLE001 - the workspace is the agent's: whatever it holds may only fail this task
            # A fault of the machine, such as a missing tool, stops the run earlier, in baseline().
            passed, reason = False, "the check couldn't run on what the agent left (%s)" % type(e).__name__
        if passed and code != 0:
            reason = "check passed, but the turn ended with " + str(result.get("stopReason"))
        notes = missed(t, result, os.path.join(folder, "sessions"))
        if notes and replay and passed:
            passed, reason = False, "the replay showed " + "; ".join(notes)
    # The task's --max-cost stopped it: a fail with a normal budget; with less, neither a pass nor a fail (capped).
    capped = False
    if code is not None and result.get("stopReason") == "max_cost":
        limit = number(record.get("limitUsd"))
        capped = limit < t.get("normalUsd", NORMAL_TASK)
        passed, reason = False, "%sstopped at its --max-cost limit of $%.2f" % ("capped: " if capped else "", limit)
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
    out = {
        "task": t["id"], "title": t["title"], "tags": t["tags"], "passed": passed, "reason": reason, "exitCode": code,
        "stopReason": result.get("stopReason"), "steps": result.get("steps"), "seconds": record.get("seconds", 0.0),
        "session": result.get("session"), "filesChanged": result.get("filesChanged", []),
        "subagents": result.get("subagents", []), "usage": usage,
    }
    if record.get("countedUsd") is not None:
        out["countedUsd"] = record["countedUsd"]
        out["costUnknown"] = record["costUnknown"]
    if notes:
        out["expectMissed"] = notes
    if record.get("resultCut"):
        out["resultCut"] = record["resultCut"]
    if capped:
        out["capped"] = True
    # Spec 214: a model other than the requested one answered some requests (a safeguard's fallback, as the response
    # reported it); the result says which, so a score isn't taken for the requested model's alone.
    completed = [e for e in session_events(os.path.join(folder, "sessions")) if e.get("type") == "model.completed"]
    by = sorted({e["answeredBy"] for e in completed if isinstance(e.get("answeredBy"), str) and e["answeredBy"]})
    # Spec 264: replies that went on after their first code block and were ended there. For how many of them the cost is an
    # estimate is in usage.estimatedRequests.
    out["endedReplies"] = sum(1 for e in completed if e.get("endedAt"))
    if by:
        out["answeredBy"] = by
    return out


def checks_phase(tasks, work, logs=None, logs_all=False):
    """Phase 2. Reads every session record before any check runs, since checks run the agent's code."""
    with open(os.path.join(work, "run.json"), encoding="utf-8") as f:
        meta = json.load(f)
    records = {}
    for t in tasks:
        path = os.path.join(work, t["id"], "session.json")
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as f:
                records[t["id"]] = json.load(f)
    results = []
    scratch = tempfile.mkdtemp(prefix="jharness-eval-checks-")
    try:
        for t in tasks:
            baseline(t, scratch)
        for t in tasks:
            if t["id"] not in records and t["id"] not in meta.get("skips", {}) and os.path.isdir(os.path.join(work, t["id"])):
                results.append(without_result(t))
                print("eval %s fail  %s" % (t["id"], results[-1]["reason"]), flush=True)
                continue
            if t["id"] not in records:
                results.append(skipped(t, meta.get("skips", {}).get(t["id"], "not run")))
                print("eval %s skipped" % t["id"], flush=True)
                continue
            folder = os.path.join(work, t["id"])
            r = check_task(t, records[t["id"]], folder, meta.get("mode") == "replay")
            results.append(r)
            if logs and (not r["passed"] or logs_all) and os.path.isdir(os.path.join(folder, "sessions")):
                shutil.copytree(os.path.join(folder, "sessions"), os.path.join(logs, t["id"]), dirs_exist_ok=True)
            u = r["usage"]
            cost = cost_text(u) if "costUsd" in u else "-"
            print("eval %s %s  steps=%s tokens=%s cost=%s%s %.1fs%s" % (r["task"], "pass" if r["passed"] else "fail", r["steps"],
                  u.get("inputTokens", 0) + u.get("outputTokens", 0), cost, ended_text(r["endedReplies"]), r["seconds"],
                  ("  " + r["reason"]) if r["reason"] else ""), flush=True)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return meta, results


def summary(results):
    passed = sum(1 for r in results if r["passed"])
    # A task the run's budget or time starved is neither a pass nor a fail, whether it never started (skipped) or was
    # stopped (capped): each is counted apart and left out of the total and the tags.
    scored = [r for r in results if not r.get("skipped") and not r.get("capped")]
    total = len(scored)
    def add(key):
        return sum(number(r["usage"].get(key, 0)) for r in results)
    s = {"passed": passed, "total": total, "score": round(100.0 * passed / total, 1) if total else 0.0,
         "skipped": sum(1 for r in results if r.get("skipped")),
         "capped": sum(1 for r in results if r.get("capped")),
         "steps": sum(r["steps"] or 0 for r in results if isinstance(r["steps"], int)),
         "seconds": round(sum(number(r["seconds"]) for r in results), 1),
         "inputTokens": int(add("inputTokens")), "outputTokens": int(add("outputTokens")),
         "cacheReadTokens": int(add("cacheReadTokens")), "unpricedRequests": int(add("unpricedRequests")),
         "endedReplies": sum(r.get("endedReplies", 0) for r in results), "estimatedRequests": int(add("estimatedRequests"))}
    if any("costUsd" in r["usage"] for r in results):
        s["costUsd"] = round(add("costUsd"), 6)
    by_tag = {}
    for r in scored:
        for g in r.get("tags", []):
            e = by_tag.setdefault(g, {"passed": 0, "total": 0})
            e["total"] += 1
            e["passed"] += 1 if r["passed"] else 0
    s["byTag"] = dict(sorted(by_tag.items()))
    answered = sorted({m for r in results for m in r.get("answeredBy", [])})
    if answered:
        s["answeredBy"] = answered
    return s


def commit_of(root):
    p = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True, check=False)
    return p.stdout.strip() if p.returncode == 0 else ""


def report(meta, results, out):
    s = summary(results)
    print("score %d/%d (%s%%)  steps=%d tokens=%d%s%s  %.0fs%s" % (s["passed"], s["total"], s["score"], s["steps"],
          s["inputTokens"] + s["outputTokens"], ("  cost=$%.4f" % s["costUsd"]) if "costUsd" in s else "",
          ended_text(s["endedReplies"], s["estimatedRequests"]), s["seconds"],
          ("  skipped=%d" % s["skipped"]) if s["skipped"] else "") + (("  capped=%d" % s["capped"]) if s["capped"] else ""))
    if out:
        doc = {"label": meta.get("label", ""), "version": meta.get("version"), "mode": meta.get("mode"),
               "model": meta.get("model"), "commit": meta.get("commit"), "trigger": meta.get("trigger"),
               "capUsd": meta.get("capUsd"), "effort": None, "date": meta.get("date"), "summary": s, "tasks": results}
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            json.dump(doc, f, indent=2)
            f.write("\n")
    return 0 if s["passed"] == len(results) else 1


def parse(argv):
    ap = argparse.ArgumentParser(description="Run the evals in evals/tasks/ with a jharness binary.")
    ap.add_argument("bin", nargs="?", help="the jharness binary")
    ap.add_argument("--list", action="store_true", help="list the tasks with their tags, and check each task.json")
    ap.add_argument("--replay", action="store_true", help="use each task's recorded replies (checks the tasks, not a model)")
    ap.add_argument("--model", help="the model profile for a live run (default: your settings' default)")
    ap.add_argument("--home", help="the base home folder: its settings, rules and keys are copied (default for a live run: yours)")
    ap.add_argument("--tasks", help="comma-separated task ids (default: all)")
    ap.add_argument("--timeout", type=int, default=900, help="seconds for a task that has no timeout of its own, its --max-time (default: 900)")
    ap.add_argument("--time-budget", type=int, help="seconds the whole run may take; a task that can't finish in what is left doesn't start")
    ap.add_argument("--max-cost", type=float, help="US dollars the whole run may spend; tasks get what is left (needs a priced profile)")
    ap.add_argument("--reserve", type=float,
                    help="dollars kept back from each task's limit (default: every request that can be in flight, at the profile's worst)")
    ap.add_argument("--min-task", type=float, default=MIN_TASK,
                    help="dollars a task's own limit must reach to start; below it the task is skipped: cap (default: 0.25)")
    ap.add_argument("--label", default="", help="what this run measures, such as a version")
    ap.add_argument("--commit", help="the commit the binary was built from (default: this checkout's HEAD)")
    ap.add_argument("--trigger", default="manual", help="what started the run: manual, schedule or release")
    ap.add_argument("--out", help="write the results as JSON to this file")
    ap.add_argument("--logs", help="copy the session logs of failed tasks to this folder")
    ap.add_argument("--logs-all", action="store_true", help="with --logs, keep every task's session logs")
    ap.add_argument("--sessions", metavar="WORK", help="phase 1 only: run the sessions into WORK, no checks")
    ap.add_argument("--spend", help="the spend ledger (default: WORK/spend.jsonl)")
    ap.add_argument("--check", metavar="WORK", help="phase 2 only: check the sessions in WORK")
    ap.add_argument("--tasks-dir", help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    if args.list or args.check:
        return args
    if not args.bin:
        ap.error("the jharness binary is required")
    if args.replay and args.model:
        ap.error("--replay doesn't take --model")
    if args.max_cost is not None and not args.max_cost > 0:
        ap.error("--max-cost must be a positive number of US dollars")
    if args.reserve is not None and args.reserve < 0:
        ap.error("--reserve can't be negative")
    args.bin = os.path.abspath(args.bin)
    return args


def main(argv=None):
    args = parse(sys.argv[1:] if argv is None else argv)
    base = args.tasks_dir or TASKS
    try:
        if args.check:
            with open(os.path.join(args.check, "run.json"), encoding="utf-8") as f:
                ids = json.load(f)["tasks"]
        else:
            ids = args.tasks.split(",") if args.tasks else task_ids(base)
        tasks = [load(i, base) for i in ids]
    except Broken as e:
        print("eval broken: " + str(e), file=sys.stderr)
        return 2
    if args.list:
        for t in tasks:
            print("%-26s %-34s %s" % (t["id"], ",".join(t["tags"]), t["title"]))
        print("%d tasks" % len(tasks))
        return 0
    work = args.sessions or args.check or tempfile.mkdtemp(prefix="jharness-eval-")
    try:
        if not args.check:
            try:
                sessions_phase(tasks, args, work)
            except Broken as e:
                print("eval broken: " + str(e), file=sys.stderr)
                return 2
            if args.sessions:
                return 0
        try:
            meta, results = checks_phase(tasks, work, args.logs, args.logs_all)
        except Broken as e:
            print("eval broken: " + str(e), file=sys.stderr)
            return 2
        return report(meta, results, args.out)
    finally:
        if not args.sessions and not args.check:
            remove(work)


if __name__ == "__main__":
    sys.exit(main())
