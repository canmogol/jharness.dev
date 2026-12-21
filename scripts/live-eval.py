#!/usr/bin/env python3
"""The live eval job's steps (spec 214, D-252), so .github/workflows/live-eval.yml stays a list of calls.

  live-eval.py spent HISTORY [--month YYYY-MM]
      The dollars the spend ledgers in HISTORY (the eval-results branch: spend/YYYY-MM/*.jsonl) count for a month.
  live-eval.py budget HISTORY --trigger schedule|manual|release [--month M] [--first-run]
      Whether a run may start and how much it may spend, as JSON: {"start", "leftUsd", "spentUsd", "reason"}. A
      scheduled run starts only below the planned $40 a month; no run is handed more than $45 of the $50 ceiling. A
      missing HISTORY starts no run, unless --first-run says the branch is known not to exist yet.
  live-eval.py run BIN --home DIR --models M1,M2 --left USD --out DIR [--time-budget S] [--timeout S] [...]
      The keyed phase: scripts/eval.py --sessions once per model, each with --max-cost min($5, what the ledgers leave)
      and its share of the time. Only jharness runs. Writes OUT/spend/MODEL.jsonl as tasks run, then searches
      OUT/work for the key in any common encoding; if found, removes OUT/work (the ledgers stay) and exits 3. Otherwise
      packs each model's sessions into OUT/sessions/MODEL.tar.gz.
  live-eval.py checks SESSIONS --out DIR
      The check phase, in a job without the key: unpacks each MODEL.tar.gz and runs scripts/eval.py --check on it.
  live-eval.py compare HISTORY CURRENT.json... [--summary FILE]
      Each current results file against the earlier live runs of its model: the step summary in Markdown, and exit 1 on
      a regression (D-252): a score at least 2 tasks below the median of the last 3 runs on the tasks all four ran, or
      a task that passed in each of the 3 runs before failing in the last two.
  live-eval.py sanitize IN OUT
      Rewrites a results file with only the fields and types the comparison reads, for the eval-results branch.
  live-eval.py scan NAME PATH...
      Exits 1 if a file under PATH holds the value of the environment variable NAME, raw or encoded; names the files,
      never the value.
"""
import argparse
import base64
import datetime
import glob
import importlib.util
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PER_MODEL = 5.0
PLANNED = 40.0
CEILING = 50.0
# Review F6 of PR #352: no run is handed the last $5 below the ceiling, for what an estimate can't see.
HANDOUT = 45.0
# Below this a model's run would end after a task or two; it is left out instead.
MIN_RUN = 0.5
KEY = "ANTHROPIC_API_KEY"

_spec = importlib.util.spec_from_file_location("evalpy", os.path.join(ROOT, "scripts", "eval.py"))
evalpy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(evalpy)


def load_results(history):
    """Every live results file under history, oldest first."""
    out = []
    for path in sorted(glob.glob(os.path.join(history, "**", "*.json"), recursive=True)):
        try:
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(doc, dict) and doc.get("mode") == "live" and isinstance(doc.get("summary"), dict):
            doc["_path"] = path
            out.append(doc)
    return sorted(out, key=lambda d: str(d.get("date", "")))


def this_month():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m")


def spent(history, month):
    """What the month's spend ledgers count. Results files never count: a check could have written them."""
    total = 0.0
    for path in sorted(glob.glob(os.path.join(history, "spend", month, "*.jsonl"))):
        total += evalpy.ledger_total(evalpy.ledger_read(path))
    return round(total, 6)


def budget(history, trigger, month, first_run=False):
    if not os.path.isdir(history) and not first_run:
        return {"start": False, "leftUsd": 0.0, "spentUsd": None,
                "reason": "the spend history can't be read, so no run starts (review F4 of PR #352)"}
    s = spent(history, month) if os.path.isdir(history) else 0.0
    line = PLANNED if trigger == "schedule" else HANDOUT
    if s >= line:
        why = ("the month's planned $%.0f is spent ($%.2f); start a run by hand to go on, up to $%.0f" % (PLANNED, s, HANDOUT)
               if trigger == "schedule" and s < HANDOUT else
               "the month's $%.0f is handed out ($%.2f spent; the ceiling is $%.0f)" % (HANDOUT, s, CEILING))
        return {"start": False, "leftUsd": 0.0, "spentUsd": s, "reason": why}
    return {"start": True, "leftUsd": round(line - s, 4), "spentUsd": s, "reason": ""}


def files_under(paths):
    for p in paths:
        if os.path.isfile(p):
            yield p
        for dirpath, _, names in os.walk(p):
            for n in names:
                yield os.path.join(dirpath, n)


def needles(value):
    """The key as it could be written: raw, base64 and base64url at each of the three alignments, URL-encoded in full,
    and hex in either case."""
    raw = value.encode("utf-8")
    out = {raw, urllib.parse.quote(value, safe="").encode(), "".join("%%%02X" % b for b in raw).encode(),
           "".join("%%%02x" % b for b in raw).encode(), raw.hex().encode(), raw.hex().upper().encode()}
    for pad in range(3):
        for enc in (base64.b64encode, base64.urlsafe_b64encode):
            text = enc(b"\0" * pad + raw).decode()
            # Only the characters whose six bits all come from the key: the same wherever the key sits in the data.
            start = -(-8 * pad // 6)
            stop = 8 * (pad + len(raw)) // 6
            core = text[start:stop]
            if len(core) >= 12:
                out.add(core.encode())
    return out


WHITE = re.compile(rb"\s+|\\[nrt]")


def scan(name, paths):
    """The files under paths that hold the value of the environment variable name, in any of needles()' forms, also
    split across lines (whitespace and escaped newlines between its characters are ignored)."""
    value = os.environ.get(name, "")
    if len(value) < 8:
        # Nothing worth searching for; a short or missing value can't be told from ordinary text.
        return []
    forms = needles(value)
    found = []
    for path in files_under(paths):
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            continue
        flat = WHITE.sub(b"", data)
        if any(n in data or n in flat for n in forms):
            found.append(path)
    return found


def run(args):
    os.makedirs(args.out, exist_ok=True)
    for sub in ("spend", "work", "sessions"):
        os.makedirs(os.path.join(args.out, sub), exist_ok=True)
    models = [m for m in args.models.split(",") if m]
    left = args.left
    code = 0
    deadline = None if args.time_budget is None else time_now() + args.time_budget
    for i, model in enumerate(models):
        cap = round(min(PER_MODEL, left), 4)
        if cap < MIN_RUN:
            print("live-eval: %s left out: $%.2f left this month" % (model, left), flush=True)
            continue
        ledger = os.path.join(args.out, "spend", model + ".jsonl")
        cmd = [sys.executable, "-I", os.path.join(ROOT, "scripts", "eval.py"), args.bin, "--home", args.home, "--model", model,
               "--max-cost", "%.4f" % cap, "--trigger", args.trigger, "--label", args.label, "--timeout", str(args.timeout),
               "--sessions", os.path.join(args.out, "work", model), "--spend", ledger]
        if deadline is not None:
            share = int((deadline - time_now()) / (len(models) - i))
            cmd += ["--time-budget", str(max(share, 0))]
        if args.commit:
            cmd += ["--commit", args.commit]
        if args.tasks:
            cmd += ["--tasks", args.tasks]
        if args.tasks_dir:
            cmd += ["--tasks-dir", args.tasks_dir]
        print("live-eval: %s with --max-cost $%.2f" % (model, cap), flush=True)
        r = subprocess.run(cmd, check=False)
        if r.returncode == 2:
            code = 2
        # What the ledger counts, which a task can't change: timeouts and lost tasks count at their full limit.
        left -= evalpy.ledger_total(evalpy.ledger_read(ledger))
    leaked = scan(KEY, [os.path.join(args.out, "work")])
    if leaked:
        for p in leaked:
            print("::error title=live eval::%s holds the value of %s; the sessions are removed, the spend is kept" % (
                os.path.relpath(p, args.out), KEY))
        shutil.rmtree(os.path.join(args.out, "work"), ignore_errors=True)
        return 3
    for model in models:
        work = os.path.join(args.out, "work", model)
        if os.path.isdir(work):
            with tarfile.open(os.path.join(args.out, "sessions", model + ".tar.gz"), "w:gz") as tar:
                tar.add(work, arcname=model)
    shutil.rmtree(os.path.join(args.out, "work"), ignore_errors=True)
    return code


def time_now():
    return time.monotonic()


def checks(args):
    """Unpacks each model's sessions and checks them; the results go to OUT/MODEL.json."""
    os.makedirs(args.out, exist_ok=True)
    code = 0
    for pack in sorted(glob.glob(os.path.join(args.sessions, "*.tar.gz"))):
        model = os.path.basename(pack)[: -len(".tar.gz")]
        tmp = tempfile.mkdtemp(prefix="live-eval-checks-")
        try:
            with tarfile.open(pack) as tar:
                tar.extractall(tmp, filter="data")
            cmd = [sys.executable, "-I", os.path.join(ROOT, "scripts", "eval.py"), "--check", os.path.join(tmp, model),
                   "--out", os.path.join(args.out, model + ".json"), "--logs", os.path.join(args.out, "logs", model)]
            if args.tasks_dir:
                cmd += ["--tasks-dir", args.tasks_dir]
            r = subprocess.run(cmd, check=False)
            if r.returncode == 2:
                code = 2
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return code


def sanitize_doc(doc):
    """Only what the comparison reads, with the types it expects: a check's code can't put anything else on the branch."""
    def s(v, n=200):
        return v[:n] if isinstance(v, str) else ""
    def num(v):
        return evalpy.number(v)
    summary = doc.get("summary") if isinstance(doc.get("summary"), dict) else {}
    tasks = []
    for t in doc.get("tasks", []) if isinstance(doc.get("tasks"), list) else []:
        if not isinstance(t, dict):
            continue
        e = {"task": s(t.get("task"), 80), "passed": t.get("passed") is True, "reason": s(t.get("reason"), 300),
             "steps": int(num(t.get("steps"))), "tags": [s(g, 40) for g in t.get("tags", []) if isinstance(g, str)][:12]}
        if t.get("skipped"):
            e["skipped"] = s(t.get("skipped"), 20)
        if isinstance(t.get("answeredBy"), list):
            e["answeredBy"] = [s(m, 80) for m in t["answeredBy"] if isinstance(m, str)][:5]
        tasks.append(e)
    keep = {k: num(summary.get(k)) for k in ("passed", "total", "score", "skipped", "steps", "seconds", "inputTokens",
                                             "outputTokens", "cacheReadTokens", "costUsd") if k in summary}
    if isinstance(summary.get("answeredBy"), list):
        keep["answeredBy"] = [s(m, 80) for m in summary["answeredBy"] if isinstance(m, str)][:10]
    keep["byTag"] = {s(g, 40): {"passed": int(num(v.get("passed"))), "total": int(num(v.get("total")))}
                     for g, v in (summary.get("byTag") or {}).items() if isinstance(v, dict)} if isinstance(summary.get("byTag"), dict) else {}
    return {"mode": "live", "label": s(doc.get("label"), 40), "version": s(doc.get("version"), 80), "model": s(doc.get("model"), 80),
            "commit": s(doc.get("commit"), 40), "trigger": s(doc.get("trigger"), 20), "capUsd": num(doc.get("capUsd")),
            "effort": None, "date": s(doc.get("date"), 30), "summary": keep, "tasks": tasks[:100]}


def passed_on(doc, tasks):
    by = {t["task"]: t for t in doc.get("tasks", [])}
    return sum(1 for t in tasks if by.get(t, {}).get("passed"))


def ran(doc):
    return {t["task"] for t in doc.get("tasks", []) if not t.get("skipped")}


def outcome(doc, task):
    t = {x["task"]: x for x in doc.get("tasks", [])}.get(task)
    if t is None:
        return None
    if t.get("skipped"):
        return "skipped"
    return "pass" if t["passed"] else "fail"


def regressions(current, history):
    """What D-252 counts as a regression of current against the earlier runs of its model, as phrases."""
    out = []
    last3 = history[-3:]
    if len(last3) == 3:
        common = ran(current)
        for h in last3:
            common &= ran(h)
        if common:
            now = passed_on(current, common)
            med = statistics.median(passed_on(h, common) for h in last3)
            if now <= med - 2:
                out.append("score %d/%d, at least 2 below the median %g of the last 3 runs on the same %d tasks"
                           % (now, len(common), med, len(common)))
    if len(history) >= 4:
        for t in sorted(ran(current)):
            if (outcome(current, t) == "fail" and outcome(history[-1], t) == "fail"
                    and all(outcome(h, t) == "pass" for h in history[-4:-1])):
                out.append("%s failed twice in a row after passing in the 3 runs before" % t)
    return out


def cell(o):
    return {"pass": "pass", "fail": "**fail**", "skipped": "skipped", None: "—"}[o]


def money(s):
    return ("$%.2f" % s["costUsd"]) if "costUsd" in s else "—"


def report(current, history):
    """(markdown, regressions) for one model's run."""
    model = current.get("model") or "default"
    prev = history[-1] if history else None
    releases = [h for h in history if h.get("trigger") == "release"]
    rel = releases[-1] if releases else None
    s = current["summary"]
    lines = ["## Live eval: %s" % model, "",
             "Commit `%s`, %s, cap %s." % ((current.get("commit") or "?")[:12], current.get("trigger") or "?",
                                          ("$%.2f" % current["capUsd"]) if current.get("capUsd") else "none"), "",
             "| Run | Score | Cost | Tokens | Steps | Skipped |", "| --- | --- | --- | --- | --- | --- |"]
    for name, d in (("This run", current), ("Previous", prev), ("Last release" + (" " + rel["label"] if rel and rel.get("label") else ""), rel)):
        if d is None:
            lines.append("| %s | — | — | — | — | — |" % name)
            continue
        x = d["summary"]
        lines.append("| %s | %d/%d | %s | %s | %s | %s |" % (name, x["passed"], x["total"], money(x),
                     "{:,}".format(x.get("inputTokens", 0) + x.get("outputTokens", 0)), x.get("steps", 0), x.get("skipped", 0)))
    if s.get("byTag"):
        lines += ["", "| Tag | Passed |", "| --- | --- |"]
        lines += ["| %s | %d/%d |" % (g, v["passed"], v["total"]) for g, v in s["byTag"].items()]
    lines += ["", "| Task | This run | Previous | Last release |", "| --- | --- | --- | --- |"]
    for t in current.get("tasks", []):
        name = t["task"]
        lines.append("| `%s` | %s | %s | %s |" % (name, cell(outcome(current, name)),
                     cell(outcome(prev, name) if prev else None), cell(outcome(rel, name) if rel else None)))
    if s.get("answeredBy"):
        lines += ["", "Some requests were answered by %s, not %s (the response named it, such as a safeguard's fallback)." % (
            ", ".join("`%s`" % m for m in s["answeredBy"]), model)]
    found = regressions(current, history)
    lines.append("")
    if found:
        lines.append("**Regression** (D-252): " + "; ".join(found) + ". The next tag needs it fixed or explained in the release notes.")
    elif len(history) < 3:
        lines.append("Not enough earlier runs of this model (%d of 3) to call a regression." % len(history))
    else:
        lines.append("No regression.")
    return "\n".join(lines) + "\n", found


def compare(args):
    history = load_results(args.history) if os.path.isdir(args.history) else []
    text = []
    failed = False
    for path in args.current:
        with open(path, encoding="utf-8") as f:
            cur = json.load(f)
        earlier = [h for h in history if h.get("model") == cur.get("model") and h.get("date", "") < cur.get("date", "")]
        md, found = report(cur, earlier)
        text.append(md)
        for r in found:
            print("::error title=live eval regression (%s)::%s" % (cur.get("model"), r))
            failed = True
    out = "\n".join(text) if text else "## Live eval\n\nNo results.\n"
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as f:
            f.write(out)
    else:
        sys.stdout.write(out)
    return 1 if failed else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="The live eval job's steps (spec 214).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("spent")
    p.add_argument("history")
    p.add_argument("--month", default=None)
    p = sub.add_parser("budget")
    p.add_argument("history")
    p.add_argument("--trigger", required=True, choices=["schedule", "manual", "release"])
    p.add_argument("--month", default=None)
    p.add_argument("--first-run", action="store_true")
    p = sub.add_parser("run")
    p.add_argument("bin")
    p.add_argument("--home", required=True)
    p.add_argument("--models", required=True)
    p.add_argument("--left", type=float, required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--trigger", default="manual")
    p.add_argument("--label", default="")
    p.add_argument("--commit", default="")
    p.add_argument("--tasks", default="")
    p.add_argument("--time-budget", type=int)
    p.add_argument("--timeout", type=int, default=300)
    p.add_argument("--tasks-dir", default="")
    p = sub.add_parser("checks")
    p.add_argument("sessions")
    p.add_argument("--out", required=True)
    p.add_argument("--tasks-dir", default="")
    p = sub.add_parser("sanitize")
    p.add_argument("src")
    p.add_argument("dest")
    p = sub.add_parser("compare")
    p.add_argument("history")
    p.add_argument("current", nargs="+")
    p.add_argument("--summary")
    p = sub.add_parser("scan")
    p.add_argument("name")
    p.add_argument("paths", nargs="+")
    args = ap.parse_args(argv)
    if args.cmd == "spent":
        if not os.path.isdir(args.history):
            print("live-eval: %s can't be read" % args.history, file=sys.stderr)
            return 2
        print("%.2f" % spent(args.history, args.month or this_month()))
        return 0
    if args.cmd == "budget":
        print(json.dumps(budget(args.history, args.trigger, args.month or this_month(), args.first_run)))
        return 0
    if args.cmd == "checks":
        return checks(args)
    if args.cmd == "sanitize":
        with open(args.src, encoding="utf-8") as f:
            doc = json.load(f)
        with open(args.dest, "w", encoding="utf-8") as f:
            json.dump(sanitize_doc(doc if isinstance(doc, dict) else {}), f, indent=2)
        return 0
    if args.cmd == "run":
        return run(args)
    if args.cmd == "compare":
        return compare(args)
    found = scan(args.name, args.paths)
    for p in found:
        print("live-eval: %s holds the value of %s" % (p, args.name))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
