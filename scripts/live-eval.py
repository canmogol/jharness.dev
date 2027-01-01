#!/usr/bin/env python3
"""The live eval job's steps (spec 214, D-252), so .github/workflows/live-eval.yml stays a list of calls.

  live-eval.py spent HISTORY [--month YYYY-MM]
      The dollars the spend ledgers in HISTORY (the eval-results branch: spend/YYYY-MM/*.jsonl) count for a month.
  live-eval.py budget HISTORY --trigger schedule|manual|release [--month M] [--first-run]
      Whether a run may start and how much it may spend, as JSON: {"start", "leftUsd", "spentUsd", "reason"}. A
      scheduled run starts only below the planned $40 a month; no run is handed more than $45 of the $50 ceiling. A
      missing HISTORY starts no run, unless --first-run says the branch is known not to exist yet.
  live-eval.py run BIN --home DIR --models M1,M2 --left USD --out DIR [--time-budget S] [--timeout S] [...]
      The keyed phase: scripts/eval.py --sessions once per model, each with --max-cost min($5, or $8 for Opus; what
      the ledgers leave) and its share of the time. A model left less than its reserve and one task's minimum is left
      out, and the run then exits 4: it has no verdict on that model. Only jharness runs. Writes OUT/spend/MODEL.jsonl
      as tasks run, then reads all that the runs left once: searches it for the key in any common encoding, and packs
      what it searched. If the key is found, removes it all (the ledgers stay) and exits 3; otherwise each model's
      sessions are in OUT/sessions/MODEL.tar.gz. What can't be searched, such as a named pipe, isn't packed, and
      --summary FILE says so.
  live-eval.py checks SESSIONS --out DIR
      The check phase, in a job without the key: unpacks each MODEL.tar.gz and runs scripts/eval.py --check on it. Exits
      2 if one of them left no results.
  live-eval.py compare HISTORY RESULTS --models M1,M2 [--summary FILE]
      RESULTS/MODEL.json of each of the run's models against the earlier live runs of that model: the step summary in
      Markdown, and exit 1 on a regression (D-252): a score at least 2 tasks below the median of the last 3 runs on the
      tasks all four ran, or a task that passed in 3 runs and then in neither of the last two. Exit 1 too without a
      verdict on every model: no readable results file, no HISTORY folder, or fewer than two thirds of the run's tasks
      passed or failed, or could be compared. And exit 1 for a damaged file in HISTORY, one that `sanitize` would drop,
      by name; the comparison goes on without it. Earlier runs that ran fewer than two thirds of this run's tasks are left
      out of the comparison. Tasks that passed when they last ran and didn't this time are named.
  live-eval.py sanitize IN OUT
      Rewrites a results file with only the fields and types the comparison reads, for the eval-results branch; a
      malformed file is dropped with its reason, never an error.
  live-eval.py reserve STORE --trigger T --run ID --attempt N --month M --stamp S [--first-run]
      The budget, as above, from STORE (the eval-results branch); if the run may start, also writes
      STORE/spend/M/S-ID-N-pending.jsonl, which counts the run at all it is handed until record-spend replaces it. N is
      the run attempt; an existing file is never overwritten.
  live-eval.py record-spend SPEND STORE --run ID --attempt N --this-attempt N2 --month M --stamp S --artifact ID
                            [--eval-job R] [--eval-step O] [--download O]
      Replaces attempt N's pending file with the keyed job's ledgers from SPEND, or removes it if the key step was
      skipped; anything missing or doubtful leaves it in place and exits 1. A keyed job skipped in a later attempt N2,
      since N's reservation isn't its own, changes nothing and exits 1.
  live-eval.py record-results RESULTS STORE --run ID --month M --stamp S --models M1,M2
      Copies RESULTS/MODEL.json of each of the run's models, sanitized, into STORE/results/M; nothing else is read.
  live-eval.py scan NAME PATH...
      Exits 1 if a file under PATH, its name or a link holds the value of the environment variable NAME, raw or
      encoded, or if something can't be searched; names the files, never the value.
"""
import argparse
import base64
import datetime
import glob
import importlib.util
import io
import itertools
import json
import math
import os
import re
import shutil
import stat
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PER_MODEL = 5.0
# D-252, amended 2026-12-22: an Opus run is capped at $8, since the reserve over every reachable profile left a $5 Opus
# run about $2.72 for its tasks.
OPUS_PER_MODEL = 8.0


def per_model(model):
    """A model's cap for one run: $8 for an Opus model, $5 for any other."""
    return OPUS_PER_MODEL if "opus" in model.lower() else PER_MODEL
PLANNED = 40.0
CEILING = 50.0
# No run is handed the last $5 below the ceiling, for what an estimate can't see.
HANDOUT = 45.0
# A verdict needs this share of the run's tasks (18 of 26) to have passed or failed, and an earlier run is a reference
# only if it ran as many of them.
VERDICT_SHARE = 2 / 3
KEY = "ANTHROPIC_API_KEY"

_spec = importlib.util.spec_from_file_location("evalpy", os.path.join(ROOT, "scripts", "eval.py"))
evalpy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(evalpy)


def min_run(home, model):
    """The least a model's run can start a task with: the task's reserve and eval.py's --min-task. 0 when a
    reachable profile has no price: eval.py refuses that run itself."""
    reserve = evalpy.reserve_for({"folder": ""}, argparse.Namespace(reserve=None, replay=False, home=home, model=model))
    return 0.0 if reserve is None else round(reserve + evalpy.MIN_TASK, 4)


def load_results(history):
    """The results files under history, oldest first, and those that are damaged, as (path, why). Every file there was
    checked when it was written: one that doesn't pass now would silently be a run fewer to compare with."""
    out, damaged = [], []
    for path in sorted(glob.glob(os.path.join(history, "**", "*.json"), recursive=True)):
        doc, why = read_clean(path)
        # Without these it would be compared with nothing, and nobody would hear of it.
        for part in ("model", "date", "tasks"):
            if doc is not None and not doc[part]:
                doc, why = None, "it has no " + part
        if doc is None:
            damaged.append((os.path.relpath(path, history), why))
        else:
            out.append(doc)
    return sorted(out, key=lambda d: d["date"]), damaged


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
                "reason": "the spend history can't be read, so no run starts"}
    s = spent(history, month) if os.path.isdir(history) else 0.0
    line = PLANNED if trigger == "schedule" else HANDOUT
    if s >= line:
        why = ("the month's planned $%.0f is spent ($%.2f); start a run by hand to go on, up to $%.0f" % (PLANNED, s, HANDOUT)
               if trigger == "schedule" and s < HANDOUT else
               "the month's $%.0f is handed out ($%.2f spent; the ceiling is $%.0f)" % (HANDOUT, s, CEILING))
        held = pending_files(history, month)
        if held:
            why += ("; %d run(s) are still held at their full handout until their real spend is recorded or someone "
                    "removes the file by hand: %s" % (len(held), ", ".join(held)))
        return {"start": False, "leftUsd": 0.0, "spentUsd": s, "reason": why}
    return {"start": True, "leftUsd": round(line - s, 4), "spentUsd": s, "reason": ""}


PENDING = "-pending.jsonl"


def pending_files(history, month):
    """The month's pending reservations: runs whose real spend was never recorded."""
    return [os.path.relpath(p, history) for p in sorted(glob.glob(os.path.join(history, "spend", month, "*" + PENDING)))]


def pending_name(stamp, run, attempt):
    return "%s-%s-%s%s" % (stamp, run, attempt, PENDING)


def reserve(args):
    """Before the key is used, the run is written down at all it may spend. Prints the
    budget as JSON, with the pending file's path under STORE when the run may start; spent() counts that file at its
    full value (a start line without an end) until record-spend replaces it with the real ledgers."""
    b = budget(args.store, args.trigger, args.month, args.first_run)
    if b["start"]:
        rel = os.path.join("spend", args.month, pending_name(args.stamp, args.run, args.attempt))
        os.makedirs(os.path.join(args.store, "spend", args.month), exist_ok=True)
        try:
            with open(os.path.join(args.store, rel), "x", encoding="utf-8") as f:
                f.write(json.dumps({"model": "pending", "task": "run", "run": args.run, "event": "start",
                                    "limitUsd": b["leftUsd"], "at": evalpy.now()}) + "\n")
        except FileExistsError:
            print("live-eval: %s is there already; a reservation is never overwritten" % rel, file=sys.stderr)
            return 1
        b["pending"] = rel
    print(json.dumps(b))
    return 0


# Far above what a run leaves (its largest file has 0.7 MB, a session's log; all of it 3.3 MB in 3,300 entries), and little
# enough that every model is searched and packed in time, whatever the agent of one left.
MAX_FILE = 16 * 1024 * 1024
MAX_BYTES = 100 * 1024 * 1024
MAX_ENTRIES = 50_000
MAX_DEPTH = 100
KINDS = ((stat.S_ISFIFO, "a named pipe"), (stat.S_ISSOCK, "a socket"), (stat.S_ISCHR, "a device"), (stat.S_ISBLK, "a device"))


def open_up(path, st):
    """Gives us, its owner, the right to read a file or to list a folder, which the agent may have taken."""
    want = 0o500 if stat.S_ISDIR(st.st_mode) else 0o400
    if st.st_mode & want != want:
        # It is no link. Where the system can, it is held to that.
        os.chmod(path, stat.S_IMODE(st.st_mode) | want, follow_symlinks=os.chmod not in os.supports_follow_symlinks)


def read_entry(path, st, most):
    """What there is to search and pack at path: a file's bytes, a link's target, b"" for a folder. Raises ValueError
    with the reason for what has none or holds more than `most` bytes, and OSError."""
    if stat.S_ISLNK(st.st_mode):
        return os.fsencode(os.readlink(path))
    for of_kind, kind in KINDS:
        if of_kind(st.st_mode):
            raise ValueError(kind)
    open_up(path, st)
    if stat.S_ISDIR(st.st_mode):
        return b""
    # Neither a link nor a pipe that came in its place: opening one of these fails, or doesn't wait.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        now = os.fstat(f.fileno())
        if not stat.S_ISREG(now.st_mode):
            raise ValueError("no plain file")
        data = f.read(min(MAX_FILE, most) + 1) if now.st_size <= min(MAX_FILE, most) else None
    if data is None or len(data) > min(MAX_FILE, most):
        raise ValueError("larger than %d MB" % (MAX_FILE >> 20) if now.st_size > MAX_FILE else
                         "past the %d MB that are searched of one run" % (MAX_BYTES >> 20))
    return data


def list_folder(path, most):
    """At most `most` names in a folder, sorted, and whether there are more."""
    with os.scandir(path) as d:
        names = [e.name for e in itertools.islice(d, most + 1)]
    return sorted(names[:most]), len(names) > most


def entries(root, turn=lambda rel: 0):
    """What is at and under root, no link followed, as (path relative to root, its stat, what read_entry gives, None),
    or (path, None, None, why) for what can't be read or is past a limit. A folder for which `turn` says 1 or 2 comes after
    all with a lower one, so that it can't use up their part of the limits."""
    todo, room, count = [[""], [], []], MAX_BYTES, 1
    while any(todo):
        rel = next(t for t in todo if t).pop()
        path = os.path.join(root, rel) if rel else root
        names, more = [], False
        try:
            st = os.lstat(path)
            data = read_entry(path, st, max(room, 0))
            if stat.S_ISDIR(st.st_mode):
                if rel.count("/") >= MAX_DEPTH:
                    raise ValueError("a folder in more than %d others" % MAX_DEPTH)
                names, more = list_folder(path, MAX_ENTRIES - count)
        except ValueError as e:
            yield rel, None, None, str(e)
            continue
        except OSError as e:
            yield rel, None, None, "can't be read: %s" % e.strerror
            continue
        room -= len(data)
        count += len(names)
        for n in reversed(names):
            child = os.path.join(rel, n)
            todo[turn(child)].append(child)
        yield rel, st, data, None
        if more:
            yield rel, None, None, "more in it than the %d files and folders that are searched of one run" % MAX_ENTRIES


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


def forms_of(name):
    """needles() of the environment variable name's value; none for a short or missing one, which can't be told from
    ordinary text."""
    value = os.environ.get(name, "")
    return needles(value) if len(value) >= 8 else set()


def holds(data, forms):
    """Whether data has one of forms, also split across lines (whitespace and escaped newlines between its characters
    are ignored)."""
    if not forms:
        return False
    # Not with a regular expression, which takes many times the memory of the data.
    flat = data.translate(None, b" \t\n\r\v\f")
    for escaped in (b"\\n", b"\\r", b"\\t"):
        flat = flat.replace(escaped, b"")
    return any(n in data or n in flat for n in forms)


def scan(name, paths):
    """(what under paths holds the value of the environment variable name, in its text or its name; what couldn't be
    searched, as (path, why))."""
    forms = forms_of(name)
    found, left = [], []
    for root in paths:
        for rel, _, data, why in entries(root):
            path = os.path.join(root, rel) if rel else root
            if why:
                left.append((path, why))
            if holds(os.fsencode(rel), forms) or data and holds(data, forms):
                found.append(path)
    return found, left


def shown(path, forms):
    """A path that an agent made, for a log and a summary: on one line in plain characters, cut, and without a name that
    holds the key."""
    while path and holds(os.fsencode(path), forms):
        path = os.path.dirname(path)
    text = json.dumps(path).replace("`", "'")
    return text if len(text) <= 200 else text[:200] + "..."


def turn_of(rel):
    """In a model's folder every task's result comes first, then the tasks' logs, then what the agents made."""
    return {"sessions": 1, "ws": 2}.get(os.path.basename(rel), 0) if rel.count("/") == 1 else 0


def pack(work, model, forms, to):
    """Searches what model's run left in work and packs what it searched, the same bytes, into the archive `to`. Returns
    (the paths that hold one of forms, those left out as (path, why)); both relative to the model's folder."""
    found, left = [], []
    with tarfile.open(to, "w:gz") as tar:
        for rel, st, data, why in entries(os.path.join(work, model), turn_of):
            if holds(os.fsencode(rel), forms) or data and holds(data, forms):
                found.append(rel)
            if why:
                left.append((rel, why))
                continue
            info = tarfile.TarInfo(os.path.join(model, rel) if rel else model)
            info.mode, info.mtime = stat.S_IMODE(st.st_mode), int(st.st_mtime)
            if stat.S_ISDIR(st.st_mode):
                info.type = tarfile.DIRTYPE
            elif stat.S_ISLNK(st.st_mode):
                info.type, info.linkname = tarfile.SYMTYPE, os.fsdecode(data)
            else:
                info.size = len(data)
            tar.addfile(info, io.BytesIO(data) if info.size else None)
    return found, left


def say_left_out(model, left, forms, summary):
    """Tells what of a model's run the checks don't get."""
    names = ["`%s` (%s)" % (shown(p, forms), why) for p, why in left[:10]] + (["and %d more" % (len(left) - 10)] if len(left) > 10 else [])
    text = "%d thing(s) that the agent left couldn't be searched for the key, so the checks don't get them: %s" % (len(left), ", ".join(names))
    print("::warning title=live eval (%s)::%s" % (model, text), flush=True)
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write("## Live eval: %s\n\n%s.\n" % (model, text))


def pack_all(args, models):
    """Every model's sessions, searched and packed; none leaves its place before all were searched. The exit code."""
    work, packs, forms, code, ready = os.path.join(args.out, "work"), os.path.join(args.out, "packs"), forms_of(KEY), 0, []
    os.makedirs(packs, exist_ok=True)
    try:
        for model in models:
            if not os.path.isdir(os.path.join(work, model)):
                continue
            to = os.path.join(packs, model + ".tar.gz")
            try:
                found, left = pack(work, model, forms, to)
            except Exception as e:  # noqa: BLE001 - whatever the agent left or the disk lacks may cost this model's run only
                print("::error title=live eval, no verdict (%s)::its sessions can't be packed (%s)" % (model, type(e).__name__), flush=True)
                code = 2
                continue
            for p in found[:10]:
                print("::error title=live eval::%s of %s holds the value of %s; the sessions are removed, the spend is kept" % (
                    shown(p, forms), model, KEY), flush=True)
            if found:
                return 3
            if left:
                say_left_out(model, left, forms, args.summary)
            ready.append(to)
        for to in ready:
            os.replace(to, os.path.join(args.out, "sessions", os.path.basename(to)))
        return code
    finally:
        evalpy.remove(packs)
        evalpy.remove(work)


def run(args):
    os.makedirs(args.out, exist_ok=True)
    for sub in ("spend", "work", "sessions"):
        os.makedirs(os.path.join(args.out, sub), exist_ok=True)
    models = [m for m in args.models.split(",") if m]
    left = args.left
    code = 0
    deadline = None if args.time_budget is None else time_now() + args.time_budget
    for i, model in enumerate(models):
        cap = round(min(per_model(model), left), 4)
        least = min_run(args.home, model)
        if cap < least:
            print("::error title=live eval, no verdict (%s)::%s left out: $%.2f left of the run's budget, under the $%.2f one task "
                  "needs (its reserve and minimum)" % (model, model, left, least), flush=True)
            code = code or 4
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
        if r.returncode != 0:
            code = 2
        # What the ledger counts, which a task can't change: timeouts and lost tasks count at their full limit.
        left -= evalpy.ledger_total(evalpy.ledger_read(ledger))
    packed = pack_all(args, models)
    return 3 if packed == 3 else code or packed


def time_now():
    return time.monotonic()


def checks(args):
    """Unpacks each model's sessions and checks them; the results go to OUT/MODEL.json. eval.py exits 1 both when a task
    failed and when it died, so only the results file tells the two apart."""
    os.makedirs(args.out, exist_ok=True)
    code = 0
    for pack in sorted(glob.glob(os.path.join(args.sessions, "*.tar.gz"))):
        model = os.path.basename(pack)[: -len(".tar.gz")]
        out = os.path.join(args.out, model + ".json")
        tmp = tempfile.mkdtemp(prefix="live-eval-checks-")
        why = None
        try:
            with tarfile.open(pack) as tar:
                tar.extractall(tmp, filter="data")
            cmd = [sys.executable, "-I", os.path.join(ROOT, "scripts", "eval.py"), "--check", os.path.join(tmp, model),
                   "--out", out, "--logs", os.path.join(args.out, "logs", model)]
            if args.tasks_dir:
                cmd += ["--tasks-dir", args.tasks_dir]
            r = subprocess.run(cmd, check=False)
            if r.returncode not in (0, 1) or not os.path.isfile(out):
                why = "its checks ended with exit %d and %s results" % (r.returncode, "with" if os.path.isfile(out) else "no")
        except Exception as e:  # noqa: BLE001 - whatever is in a pack, the other models get their results
            why = "its sessions can't be unpacked (%s)" % type(e).__name__
        finally:
            evalpy.remove(tmp)
        if why:
            print("::error title=live eval, no verdict (%s)::%s" % (model, why), flush=True)
            code = 2
    return code


class Malformed(Exception):
    """A results file, or one of its fields, isn't what eval.py writes."""


BIG = 10 ** 15


def _str(v, what, n, none=True):
    if v is None and none:
        return ""
    if not isinstance(v, str):
        raise Malformed("%s isn't a string" % what)
    return v[:n]


def _num(v, what, whole=False, none=False):
    if v is None and none:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or (whole and not isinstance(v, int)):
        raise Malformed("%s isn't a %s" % (what, "whole number" if whole else "number"))
    if not math.isfinite(v) or not 0 <= v < BIG:
        raise Malformed("%s is out of range" % what)
    return v


def _strs(v, what, n, most):
    if not isinstance(v, list) or len(v) > most or not all(isinstance(x, str) for x in v):
        raise Malformed("%s isn't a list of at most %d strings" % (what, most))
    return [x[:n] for x in v]


def sanitize_doc(doc):
    """Only what the comparison reads, checked field by field: a check's code can't put anything else on the branch,
    nor a value the comparison or the record job would choke on. Raises Malformed."""
    if not isinstance(doc, dict):
        raise Malformed("not an object")
    if doc.get("mode") != "live":
        raise Malformed("mode isn't live")
    summary = doc.get("summary")
    if not isinstance(summary, dict):
        raise Malformed("summary isn't an object")
    raw_tasks = doc.get("tasks")
    if not isinstance(raw_tasks, list) or len(raw_tasks) > 100:
        raise Malformed("tasks isn't a list of at most 100")
    tasks = []
    for i, t in enumerate(raw_tasks):
        w = "tasks[%d]" % i
        if not isinstance(t, dict):
            raise Malformed(w + " isn't an object")
        name = _str(t.get("task"), w + ".task", 80, none=False)
        if not name:
            raise Malformed(w + ".task is empty")
        if not isinstance(t.get("passed"), bool):
            raise Malformed(w + ".passed isn't true or false")
        steps = _num(t.get("steps"), w + ".steps", whole=True, none=True)
        e = {"task": name, "passed": t["passed"], "reason": _str(t.get("reason"), w + ".reason", 300),
             "steps": steps or 0, "tags": _strs(t.get("tags", []), w + ".tags", 40, 12)}
        if t.get("skipped") is not None and t.get("skipped") is not False:
            e["skipped"] = _str(t.get("skipped"), w + ".skipped", 20, none=False) or "skipped"
        if "capped" in t:
            if not isinstance(t["capped"], bool):
                raise Malformed(w + ".capped isn't true or false")
            if t["capped"]:
                e["capped"] = True
        if "countedUsd" in t:
            e["countedUsd"] = _num(t["countedUsd"], w + ".countedUsd")
            if t.get("costUnknown") is True:
                e["costUnknown"] = True
        if "answeredBy" in t:
            e["answeredBy"] = _strs(t["answeredBy"], w + ".answeredBy", 80, 5)
        tasks.append(e)
    if len({t["task"] for t in tasks}) != len(tasks):
        raise Malformed("a task is listed twice")
    keep = {}
    for k in ("passed", "total", "skipped", "capped", "steps", "inputTokens", "outputTokens", "cacheReadTokens", "endedReplies", "estimatedRequests"):
        if k in summary:
            keep[k] = _num(summary[k], "summary." + k, whole=True)
    for k in ("score", "seconds", "costUsd"):
        if k in summary:
            keep[k] = _num(summary[k], "summary." + k)
    for k in ("passed", "total"):
        if k not in keep:
            raise Malformed("summary.%s is missing" % k)
    if "answeredBy" in summary:
        keep["answeredBy"] = _strs(summary["answeredBy"], "summary.answeredBy", 80, 10)
    by = summary.get("byTag", {})
    if not isinstance(by, dict) or len(by) > 40:
        raise Malformed("summary.byTag isn't an object of at most 40 tags")
    keep["byTag"] = {}
    for g, v in by.items():
        if not isinstance(v, dict):
            raise Malformed("summary.byTag.%s isn't an object" % g[:40])
        keep["byTag"][g[:40]] = {"passed": _num(v.get("passed"), "summary.byTag.passed", whole=True),
                                  "total": _num(v.get("total"), "summary.byTag.total", whole=True)}
    return {"mode": "live", "label": _str(doc.get("label"), "label", 40), "version": _str(doc.get("version"), "version", 80),
            "model": _str(doc.get("model"), "model", 80), "commit": _str(doc.get("commit"), "commit", 40),
            "trigger": _str(doc.get("trigger"), "trigger", 20), "capUsd": _num(doc.get("capUsd"), "capUsd", none=True),
            "effort": None, "date": _str(doc.get("date"), "date", 30), "summary": keep, "tasks": tasks}


def _no_constant(name):
    raise Malformed("holds " + name)


def read_clean(path):
    """(the file sanitized, None) or (None, why it was dropped). Never raises: model-written code may have
    written the file, and the record job must go on."""
    try:
        if os.path.getsize(path) > 4 * 1024 * 1024:
            return None, "larger than 4 MiB"
        with open(path, encoding="utf-8") as f:
            doc = json.loads(f.read(), parse_constant=_no_constant)
        return sanitize_doc(doc), None
    except Malformed as e:
        return None, str(e)
    except (OSError, UnicodeError, ValueError, RecursionError) as e:
        return None, "not readable JSON (%s)" % type(e).__name__
    except Exception as e:  # noqa: BLE001 - whatever a check wrote, the record job goes on
        return None, "unreadable (%s)" % type(e).__name__


def sanitize_file(src, dest):
    """Writes src, sanitized, to dest; or writes nothing and returns why. Never raises."""
    clean, why = read_clean(src)
    if clean is None:
        return why
    try:
        os.makedirs(os.path.dirname(os.path.abspath(dest)), exist_ok=True)
        with open(dest, "w", encoding="utf-8") as f:
            json.dump(clean, f, indent=2)
    except OSError as e:
        return "can't be written (%s)" % type(e).__name__
    return None


MODEL_NAME = re.compile(r"^[a-z0-9][a-z0-9.-]{0,79}$")


def model_list(text):
    """The run's models, from the keyed job's own output: the only results files read, since a
    check's code could add others."""
    return [m for m in (text or "").split(",") if MODEL_NAME.match(m)]


def record_results(args):
    """Copies, sanitized, RESULTS/MODEL.json of each of the run's models into STORE/results/MONTH; any other file a
    check left is never read. A malformed file is dropped with its reason. Never fails."""
    for model in model_list(args.models):
        src = os.path.join(args.results, model + ".json")
        if not os.path.isfile(src):
            continue
        why = sanitize_file(src, os.path.join(args.store, "results", args.month, "%s-%s-%s.json" % (args.stamp, args.run, model)))
        if why:
            print("::warning title=live eval::%s.json dropped: %s" % (model, why))
    return 0


def record_spend(args):
    """Replaces the run's pending reservation in STORE/spend/MONTH with the keyed job's own ledgers, or leaves it in
    place: spend that can't be read is never taken as less than the handout. The ledgers are
    taken only when the download of the eval step's artifact, by its id, succeeded and holds that step's started
    marker for this run and attempt. A keyed job, or a key step, known to be skipped spent nothing, and the
    reservation goes."""
    pending = os.path.join(args.store, "spend", args.month, pending_name(args.stamp, args.run, args.attempt))
    if args.eval_job == "skipped" and args.attempt != args.this_attempt:
        # "Re-run failed jobs" keeps the old reservation's outputs, so the keyed job didn't start.
        # Whether that reservation is settled is its own attempt's business.
        held = ("" if not os.path.isfile(pending) else ". Attempt %s's reservation is still held at its full handout in %s, so a new "
                "attempt may be refused until someone resolves it (docs/testing/evals.md, \"A pending reservation\")"
                % (args.attempt, os.path.relpath(pending, args.store)))
        print("::error title=live eval::nothing ran and the key wasn't used: this is attempt %s of run %s, but the budget was "
              "reserved in attempt %s. Use \"Re-run all jobs\", or start a new run; \"Re-run failed jobs\" can't run the "
              "live eval again%s" % (args.this_attempt, args.run, args.attempt, held))
        return 1
    if not os.path.isfile(pending):
        print("::error title=live eval::run %s has no pending reservation (%s) to replace" % (args.run, os.path.relpath(pending, args.store)))
        return 1
    if args.eval_job == "skipped" or args.eval_step == "skipped":
        os.remove(pending)
        print("live-eval: the key step didn't run; the reservation is removed")
        return 0
    marker = os.path.join(args.spend, "started")
    try:
        with open(marker, encoding="utf-8") as f:
            mark = f.read().strip()
    except OSError:
        mark = None
    marked = mark == "%s-%s" % (args.run, args.attempt)
    if args.download != "success" or not args.artifact or not marked:
        print("::error title=live eval::run %s's spend can't be trusted (download %s, artifact %s, marker %s, eval job %s, "
              "key step %s); it stays counted at its full handout in %s. Replace that file with the run's ledgers by hand, "
              "or remove it, once the run's spend is known (docs/testing/evals.md)"
              % (args.run, args.download or "?", args.artifact or "none", "ok" if marked else "missing",
                 args.eval_job or "?", args.eval_step or "?", os.path.relpath(pending, args.store)))
        return 1
    ledgers = sorted(glob.glob(os.path.join(args.spend, "*.jsonl")))
    for path in ledgers:
        shutil.copyfile(path, os.path.join(os.path.dirname(pending), "%s-%s-%s-%s" % (
            args.stamp, args.run, args.attempt, os.path.basename(path))))
    os.remove(pending)
    print("live-eval: %d ledger(s) recorded in place of the reservation" % len(ledgers))
    return 0


def passed_on(doc, tasks):
    by = {t["task"]: t for t in doc.get("tasks", [])}
    return sum(1 for t in tasks if by.get(t, {}).get("passed"))


def ran(doc):
    return {t["task"] for t in doc.get("tasks", []) if not t.get("skipped") and not t.get("capped")}


def outcome(doc, task):
    t = {x["task"]: x for x in doc.get("tasks", [])}.get(task)
    if t is None:
        return None
    if t.get("skipped"):
        return "skipped"
    if t.get("capped"):
        return "capped"
    return "pass" if t["passed"] else "fail"


def enough(tasks, current):
    """Whether tasks are enough of current's to judge it by."""
    return len(tasks) > 0 and len(tasks) >= VERDICT_SHARE * len(current["tasks"])


def references(current, history):
    """The earlier runs that ran enough of current's tasks to compare it with: a starved run, or one of a few chosen
    tasks, would leave the rules nothing to compare."""
    names = {t["task"] for t in current["tasks"]}
    return [h for h in history if enough(ran(h) & names, current)]


def common_tasks(current, last3):
    common = ran(current)
    for h in last3:
        common &= ran(h)
    return common


def dearest(current):
    """Which task took most of the run's cap, as a sentence: what a starved run needs looked at first."""
    counted = [t for t in current["tasks"] if t.get("countedUsd")]
    if not counted:
        return ""
    t = max(counted, key=lambda t: t["countedUsd"])
    of = (" of the run's $%.2f" % current["capUsd"]) if current.get("capUsd") else ""
    why = (", all it could have spent, since its cost isn't known (%s)" % t["reason"]) if t.get("costUnknown") else ""
    return ". The most went to %s: $%.2f%s%s" % (t["task"], t["countedUsd"], of, why)


def unheard(current, history):
    """The tasks that didn't run to an end in current, and passed the last time they did. A run can be green without
    them for good, so they are named every time."""
    out = []
    for t in current["tasks"]:
        if outcome(current, t["task"]) in ("skipped", "capped"):
            last = [o for o in (outcome(h, t["task"]) for h in reversed(history)) if o in ("pass", "fail")]
            if last and last[0] == "pass":
                out.append(t["task"])
    return out


def unheard_line(names):
    return "%d task(s) passed when they last ran and didn't run to an end this time: %s" % (len(names), ", ".join(names))


def no_verdict(current, refs):
    """Why current can't be judged, or None. refs is references(current, ...)."""
    n = len(current["tasks"])
    if not enough(ran(current), current):
        s = [outcome(current, t["task"]) for t in current["tasks"]]
        return ("only %d of %d tasks passed or failed (%d skipped, %d capped); a verdict needs two thirds%s"
                % (len(ran(current)), n, s.count("skipped"), s.count("capped"), dearest(current)))
    if len(refs) >= 3 and not enough(common_tasks(current, refs[-3:]), current):
        return ("only %d of %d tasks also ran in each of the last 3 runs; a verdict needs two thirds"
                % (len(common_tasks(current, refs[-3:])), n))
    return None


def regressions(current, history):
    """What D-252 counts as a regression of current against history (references()), as phrases."""
    out = []
    last3 = history[-3:]
    if len(last3) == 3:
        common = common_tasks(current, last3)
        if enough(common, current):
            now = passed_on(current, common)
            med = statistics.median(passed_on(h, common) for h in last3)
            if now <= med - 2:
                out.append("score %d/%d, at least 2 below the median %g of the last 3 runs on the same %d tasks"
                           % (now, len(common), med, len(common)))
    if len(history) >= 4:
        # A task the budget didn't reach counts like a failed one here: an earlier task that loops would otherwise hide it.
        for t in sorted(t["task"] for t in current["tasks"]):
            last, now = outcome(history[-1], t), outcome(current, t)
            if now != "pass" and last not in ("pass", None) and all(outcome(h, t) == "pass" for h in history[-4:-1]):
                out.append("%s didn't pass twice in a row (%s, %s) after passing in the 3 runs before" % (t, last, now))
    return out


def cell(o):
    return {"pass": "pass", "fail": "**fail**", "skipped": "skipped", "capped": "capped", None: "—"}[o]


def money(s):
    return ("$%.2f" % s["costUsd"]) if "costUsd" in s else "—"


def report(current, history):
    """(markdown, problems) for one model's run; each problem is (kind, phrase), of kind "no verdict" or "regression"."""
    model = current.get("model") or "default"
    unrun = unheard(current, history)
    history = references(current, history)
    prev = history[-1] if history else None
    releases = [h for h in history if h.get("trigger") == "release"]
    rel = releases[-1] if releases else None
    s = current["summary"]
    lines = ["## Live eval: %s" % model, "",
             "Commit `%s`, %s, cap %s." % ((current.get("commit") or "?")[:12], current.get("trigger") or "?",
                                          ("$%.2f" % current["capUsd"]) if current.get("capUsd") else "none"), "",
             "| Run | Score | Cost | Tokens | Steps | Skipped | Capped |", "| --- | --- | --- | --- | --- | --- | --- |"]
    for name, d in (("This run", current), ("Previous", prev), ("Last release" + (" " + rel["label"] if rel and rel.get("label") else ""), rel)):
        if d is None:
            lines.append("| %s | — | — | — | — | — | — |" % name)
            continue
        x = d["summary"]
        lines.append("| %s | %d/%d | %s | %s | %s | %s | %s |" % (name, x["passed"], x["total"], money(x),
                     "{:,}".format(x.get("inputTokens", 0) + x.get("outputTokens", 0)), x.get("steps", 0), x.get("skipped", 0),
                     x.get("capped", 0)))
    if s.get("byTag"):
        lines += ["", "| Tag | Passed |", "| --- | --- |"]
        lines += ["| %s | %d/%d |" % (g, v["passed"], v["total"]) for g, v in s["byTag"].items()]
    lines += ["", "| Task | This run | Previous | Last release |", "| --- | --- | --- | --- |"]
    for t in current.get("tasks", []):
        name = t["task"]
        lines.append("| `%s` | %s | %s | %s |" % (name, cell(outcome(current, name)),
                     cell(outcome(prev, name) if prev else None), cell(outcome(rel, name) if rel else None)))
    skips, caps = s.get("skipped", 0), s.get("capped", 0)
    if skips or caps:
        lines += ["", "%d task(s) are left out of the score, neither passed nor failed: %d skipped, %d capped (what was left of "
                  "the run's budget or time was too little for them)." % (skips + caps, skips, caps)]
    if unrun:
        lines += ["", unheard_line(unrun) + "."]
    if s.get("endedReplies") or s.get("estimatedRequests"):
        lines += ["", "Replies ended early, since the model wrote on after its code: %d. Requests whose cost is an estimate: %d." % (
            s.get("endedReplies", 0), s.get("estimatedRequests", 0))]
    if s.get("answeredBy"):
        lines += ["", "Some requests were answered by %s, not %s (the response named it, such as a safeguard's fallback)." % (
            ", ".join("`%s`" % m for m in s["answeredBy"]), model)]
    found = regressions(current, history)
    why = no_verdict(current, history)
    lines.append("")
    if why:
        lines += ["**No verdict**: " + why + ".", ""]
    if found:
        lines.append("**Regression** (D-252): " + "; ".join(found) + ". The next tag needs it fixed or explained in the release notes.")
    elif why:
        lines.pop()
    elif len(history) < 3:
        lines.append("Not enough earlier runs of this model (%d of 3) to call a regression." % len(history))
    else:
        lines.append("No regression.")
    return "\n".join(lines) + "\n", ([("no verdict", why)] if why else []) + [("regression", f) for f in found]


def compare(args):
    """Every model of the run gets a section and, for exit 0, a verdict; one without results fails like any other."""
    history, damaged = load_results(args.history) if os.path.isdir(args.history) else (None, [])
    models = model_list(args.models)
    text = []
    failed = not models or bool(damaged)
    for model in models:
        path = os.path.join(args.results, model + ".json")
        cur = None
        if history is None:
            why = "the earlier runs can't be read"
        elif not os.path.isfile(path):
            why = "it has no results file"
        else:
            cur, bad = read_clean(path)
            why = "its results file can't be read: %s" % bad
        if cur is None:
            print("::error title=live eval, no verdict (%s)::%s" % (model, why))
            text.append("## Live eval: %s\n\n**No verdict**: %s.\n" % (model, why))
            failed = True
            continue
        earlier = [h for h in history if h.get("model") == cur.get("model") and h.get("date", "") < cur.get("date", "")]
        md, found = report(cur, earlier)
        text.append(md)
        unrun = unheard(cur, earlier)
        if unrun:
            print("::warning title=live eval (%s)::%s" % (model, unheard_line(unrun)))
        for kind, what in found:
            print("::error title=live eval, %s (%s)::%s" % (kind, cur.get("model"), what))
            failed = True
    if damaged:
        for path, why in damaged:
            print("::error title=live eval::the earlier results file %s is damaged, so the run isn't compared with it: %s" % (path, why))
        text.append("## Live eval: damaged earlier results\n\nThis run isn't compared with these files. Mend or remove them on the `eval-results` "
                    "branch:\n\n%s\n" % "\n".join("- `%s`: %s" % d for d in damaged))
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
    p.add_argument("--summary")
    p = sub.add_parser("checks")
    p.add_argument("sessions")
    p.add_argument("--out", required=True)
    p.add_argument("--tasks-dir", default="")
    p = sub.add_parser("sanitize")
    p.add_argument("src")
    p.add_argument("dest")
    p = sub.add_parser("reserve")
    p.add_argument("store")
    p.add_argument("--trigger", required=True, choices=["schedule", "manual", "release"])
    p.add_argument("--first-run", action="store_true")
    for a in ("--run", "--attempt", "--month", "--stamp"):
        p.add_argument(a, required=True)
    p = sub.add_parser("record-spend")
    p.add_argument("spend")
    p.add_argument("store")
    for a in ("--run", "--attempt", "--this-attempt", "--month", "--stamp"):
        p.add_argument(a, required=True)
    p.add_argument("--artifact", default="")
    p.add_argument("--eval-job", default="")
    p.add_argument("--eval-step", default="")
    p.add_argument("--download", default="")
    p = sub.add_parser("record-results")
    p.add_argument("results")
    p.add_argument("store")
    for a in ("--run", "--month", "--stamp", "--models"):
        p.add_argument(a, required=True)
    p = sub.add_parser("compare")
    p.add_argument("history")
    p.add_argument("results")
    p.add_argument("--models", required=True)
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
        why = sanitize_file(args.src, args.dest)
        if why:
            print("::warning title=live eval::%s dropped: %s" % (os.path.basename(args.src), why))
        return 0
    if args.cmd == "reserve":
        return reserve(args)
    if args.cmd == "record-spend":
        return record_spend(args)
    if args.cmd == "record-results":
        return record_results(args)
    if args.cmd == "run":
        return run(args)
    if args.cmd == "compare":
        return compare(args)
    found, left = scan(args.name, args.paths)
    for p in found:
        print("live-eval: %s holds the value of %s" % (shown(p, forms_of(args.name)), args.name))
    for p, why in left:
        print("live-eval: %s couldn't be searched (%s)" % (shown(p, forms_of(args.name)), why))
    return 1 if found or left else 0


if __name__ == "__main__":
    sys.exit(main())
