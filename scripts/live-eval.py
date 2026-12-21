#!/usr/bin/env python3
"""The live eval job's steps (spec 214, D-252), so .github/workflows/live-eval.yml stays a list of calls.

  live-eval.py spent HISTORY [--month YYYY-MM]
      The dollars the live results in HISTORY (the eval-results branch's results/) spent in a month (default: this one).
  live-eval.py budget HISTORY --trigger schedule|manual|release [--month M]
      Whether a run may start and how much it may spend, as JSON: {"start", "leftUsd", "spentUsd", "reason"}.
      A scheduled run starts only below the planned $40 a month; any run stops at the $50 ceiling.
  live-eval.py run BIN --home DIR --models M1,M2 --left USD --out DIR [--trigger T] [--label L] [--commit SHA] [--tasks IDS]
      Runs scripts/eval.py once per model, each with --max-cost min($5, what is left), then searches what it wrote for
      the value of ANTHROPIC_API_KEY. Exits 3 and removes the output if the key is there, 2 for a broken task.
  live-eval.py compare HISTORY CURRENT.json... [--summary FILE]
      Each current results file against the earlier live runs of its model: the step summary in Markdown, and exit 1 on
      a regression (D-252): a score at least 2 tasks below the median of the last 3 runs on the tasks all four ran, or
      a task that passed in each of the 3 runs before failing in the last two.
  live-eval.py scan NAME PATH...
      Exits 1 if a file under PATH holds the value of the environment variable NAME; names the files, never the value.
"""
import argparse
import datetime
import glob
import json
import os
import shutil
import statistics
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PER_MODEL = 5.0
PLANNED = 40.0
CEILING = 50.0
# Below this a model's run would end after a task or two; it is left out instead.
MIN_RUN = 0.5
KEY = "ANTHROPIC_API_KEY"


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
    return sorted(out, key=lambda d: d.get("date", ""))


def this_month():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m")


def spent(history, month):
    return round(sum(d["summary"].get("costUsd", 0) for d in load_results(history) if d.get("date", "").startswith(month)), 6)


def budget(history, trigger, month):
    s = spent(history, month)
    if s >= CEILING:
        return {"start": False, "leftUsd": 0.0, "spentUsd": s, "reason": "the month's $%.0f ceiling is reached ($%.2f spent)" % (CEILING, s)}
    if trigger == "schedule" and s >= PLANNED:
        return {"start": False, "leftUsd": 0.0, "spentUsd": s,
                "reason": "the month's planned $%.0f is spent ($%.2f); start a run by hand to go on, up to $%.0f" % (PLANNED, s, CEILING)}
    left = (PLANNED if trigger == "schedule" else CEILING) - s
    return {"start": True, "leftUsd": round(left, 4), "spentUsd": s, "reason": ""}


def files_under(paths):
    for p in paths:
        if os.path.isfile(p):
            yield p
        for dirpath, _, names in os.walk(p):
            for n in names:
                yield os.path.join(dirpath, n)


def scan(name, paths):
    """The files under paths that hold the value of the environment variable name."""
    value = os.environ.get(name, "")
    if len(value) < 8:
        # Nothing worth searching for; a short or missing value can't be told from ordinary text.
        return []
    needle = value.encode("utf-8")
    found = []
    for path in files_under(paths):
        try:
            with open(path, "rb") as f:
                if needle in f.read():
                    found.append(path)
        except OSError:
            continue
    return found


def run(args):
    os.makedirs(args.out, exist_ok=True)
    left = args.left
    code = 0
    for model in [m for m in args.models.split(",") if m]:
        cap = round(min(PER_MODEL, left), 4)
        if cap < MIN_RUN:
            print("live-eval: %s left out: $%.2f left this month" % (model, left), flush=True)
            continue
        out = os.path.join(args.out, model + ".json")
        cmd = [sys.executable, "-I", os.path.join(ROOT, "scripts", "eval.py"), args.bin, "--home", args.home, "--model", model,
               "--max-cost", "%.4f" % cap, "--trigger", args.trigger, "--label", args.label, "--out", out,
               "--logs", os.path.join(args.out, "logs", model)]
        if args.commit:
            cmd += ["--commit", args.commit]
        if args.tasks:
            cmd += ["--tasks", args.tasks]
        print("live-eval: %s with --max-cost $%.2f" % (model, cap), flush=True)
        r = subprocess.run(cmd, check=False)
        if r.returncode == 2:
            code = 2
        if os.path.isfile(out):
            with open(out, encoding="utf-8") as f:
                left -= json.load(f)["summary"].get("costUsd", 0)
    leaked = scan(KEY, [args.out])
    if leaked:
        for p in leaked:
            print("::error title=live eval::%s holds the value of %s; nothing is kept or uploaded" % (os.path.relpath(p, args.out), KEY))
        shutil.rmtree(args.out, ignore_errors=True)
        return 3
    return code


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
    p = sub.add_parser("compare")
    p.add_argument("history")
    p.add_argument("current", nargs="+")
    p.add_argument("--summary")
    p = sub.add_parser("scan")
    p.add_argument("name")
    p.add_argument("paths", nargs="+")
    args = ap.parse_args(argv)
    if args.cmd == "spent":
        print("%.2f" % spent(args.history, args.month or this_month()))
        return 0
    if args.cmd == "budget":
        print(json.dumps(budget(args.history, args.trigger, args.month or this_month())))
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
