#!/usr/bin/env python3
"""Soak test: one long JHarness TUI session, watched for leaks (spec 159, D-195).

Usage:
  soak.py run BINARY [--minutes M] [--turns N] [--out DIR] [--sample-every S] [--clear-every K]
  soak.py analyze DIR

`run` starts the TUI in a pseudo-terminal with recorded model replies (--replay) and sends turn
after turn until M minutes (default 5) or N turns have passed; a run by minutes goes on until 600 turns, for twice its time at most. The turns cycle through JS runs, file writes and reads,
listFiles and grep (rg), git (add, commit, status, log), api.http to a local server through the egress proxy, a
foreground subagent, an MCP server's tool, and a reply with no code; every K turns (default 25) /clear empties the
conversation, so its expected growth doesn't hide a leak. Every S seconds (default 5) it samples the process's
own memory, open file descriptors, threads and child processes (Linux: /proc; macOS: ps, lsof and libproc), the session
log's size and the size of JHarness's temporary folder. Then it quits with Ctrl-D.

The verdict: after the warm-up, the first half of the turns and 300 at least, a least-squares slope per 100 turns is fitted to
each metric; a metric fails when its slope is over its bound in BOUNDS *and* it grew by more than the bound's floor
over that time, so noise in a short run doesn't fail it. Too few turns, samples or full collections after the warm-up fail too. The run also fails on a turn that didn't finish, a JS step or
model call that failed, a non-zero exit, a child process left running or a file left in the temporary folder.

DIR gets samples.jsonl, result.json, summary.md (a Markdown table, for $GITHUB_STEP_SUMMARY) and transcript.txt (the
terminal's last output). `analyze DIR` prints the verdict again from DIR/samples.jsonl and DIR/result.json.
Exit code: 0 pass, 1 fail, 2 usage error.
"""
import argparse
import ctypes
import http.server
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time

# metric: (largest slope per 100 turns, floor: the growth after the warm-up that a failure also needs, unit). Set
# from runs with the Bun programs on Linux and macOS, healthy ones and one that keeps 32 KB a turn (docs/testing/soak-test.md).
BOUNDS = {
    "live_kb": (2048, 4096, "KB"),
    "memory_kb": (6144, 16384, "KB"),
    "engines_kb": (1024, 16384, "KB"),
    "fds": (2.0, 10, ""),
    "threads": (1.0, 8, ""),
    "children": (0.5, 2, ""),
    "tmp_bytes": (65536, 1048576, "B"),
    "tmp_entries": (1.0, 4, ""),
}


def bounds_for(platform):
    """On macOS memory_kb is the most that was ever in use, which goes on growing for longer (COUNTED)."""
    return {**BOUNDS, "memory_kb": (16384, 32768, "KB")} if str(platform).startswith("darwin") else BOUNDS


# The session log grows by design; it fails when the last quarter of the turns writes more per turn than this many
# times the third quarter (and more than LOG_RATE_FLOOR bytes a turn).
LOG_RATE_RATIO = 1.5
LOG_RATE_FLOOR = 4096
# Memory is judged by its lowest value in so many turns.
LOWEST_OF = 25
# So many turns at least are warm-up: until then what is in use grows in a healthy session too.
WARM_UP = 300
# Below this many samples, turns or full collections after the warm-up the run says nothing, and fails.
MIN_WINDOW_SAMPLES = 6
MIN_WINDOW_TURNS = 200
MIN_COLLECTIONS = 8
# What such a verdict needs: a run by minutes goes on until then, for at most twice its time.
ENOUGH_TURNS = 600
KINDS = ["files", "git", "http", "subagent", "mcp", "compute", "text"]
TURN_TIMEOUT = 120.0
MAX_TURNS_PER_SECOND = 10


# ---------------------------------------------------------------- analysis (tested by soak-test.py)

def slope(xs, ys):
    """Least-squares slope of ys over xs; 0 when there are fewer than two distinct xs."""
    n = len(xs)
    if n < 2:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        return 0.0
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx


def second_half(samples):
    """The samples taken after the warm-up: the first half of the run's turns, and WARM_UP at least."""
    if not samples:
        return []
    mid = max(samples[-1]["turns"] / 2.0, WARM_UP)
    return [s for s in samples if s["turns"] >= mid]


def lowest(window, name):
    """(turn, value) of the lowest value of each LOWEST_OF turns: between them the collector hasn't run yet, and that is no growth."""
    best = {}
    for s in window:
        k = s["turns"] // LOWEST_OF
        if k not in best or s[name] < best[k][1]:
            best[k] = (s["turns"], s[name])
    return [best[k] for k in sorted(best)]


def check_metric(name, window, bound, floor):
    window = [s for s in window if s[name] is not None]
    points = lowest(window, name) if name in ("live_kb", "memory_kb") else [(s["turns"], s[name]) for s in window]
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    k = slope(xs, ys)
    span = xs[-1] - xs[0] if xs else 0
    growth = k * span
    return {
        "metric": name,
        "first": ys[0] if ys else None,
        "last": ys[-1] if ys else None,
        "per100": round(k * 100, 3),
        "growth": round(growth, 3),
        "bound": bound,
        "floor": floor,
        "pass": not (k * 100 > bound and growth > floor),
    }


def log_rate(samples):
    """Session-log bytes per turn in the third and the last quarter of the turns (both after warm-up), and whether the
    last stays within LOG_RATE_RATIO of the third: a log that grows faster as the session goes on fails."""
    if len(samples) < 4:
        return {"metric": "log_bytes", "first_rate": None, "second_rate": None, "ratio": LOG_RATE_RATIO, "pass": False}
    total = samples[-1]["turns"]
    third = [s for s in samples if total / 2.0 <= s["turns"] <= total * 0.75]
    last = [s for s in samples if s["turns"] >= total * 0.75]

    def rate(part):
        if len(part) < 2 or part[-1]["turns"] == part[0]["turns"]:
            return 0.0
        return (part[-1]["log_bytes"] - part[0]["log_bytes"]) / (part[-1]["turns"] - part[0]["turns"])

    a, b = rate(third), rate(last)
    # A small rate (a few KB a turn) is noise, not a baseline: up to LOG_RATE_FLOOR bytes a turn always passes.
    ok = b <= max(a * LOG_RATE_RATIO, LOG_RATE_FLOOR)
    return {"metric": "log_bytes", "first_rate": round(a, 1), "second_rate": round(b, 1), "ratio": LOG_RATE_RATIO, "pass": ok}


def analyze(samples, result, bounds=None):
    """The verdict: one row per metric, the exit checks, and pass only if every row and check passes."""
    bounds = bounds or bounds_for(result.get("platform"))
    window = second_half(samples)
    rows = []
    enough = len(window) >= MIN_WINDOW_SAMPLES and window and window[-1]["turns"] - window[0]["turns"] >= MIN_WINDOW_TURNS
    if enough:
        for name, (bound, floor, _) in bounds.items():
            if all(name in s for s in window) and any(s[name] is not None for s in window):
                rows.append(check_metric(name, window, bound, floor))
        rows.append(log_rate(samples))
    checks = {
        f"enough samples, and {MIN_WINDOW_TURNS} turns after the first {WARM_UP}": bool(enough),
        "every metric measured": all(name in s and (s[name] is not None or name == "live_kb") for s in window for name in bounds),
        "enough full collections": "live_kb" not in bounds or sum(s.get("live_kb") is not None for s in window) >= MIN_COLLECTIONS,
        "every turn finished": result.get("turns_done", 0) >= result.get("turns_sent", 1) and not result.get("stuck"),
        "no failed step or model call": result.get("step_errors", 0) == 0 and result.get("model_errors", 0) == 0,
        "every http turn reached the server": result.get("http_hits", 0) >= result.get("http_turns", 0),
        "exit code 0": result.get("exit_code") == 0,
        "no child process left": not result.get("leftover_processes"),
        "no temporary file left": not result.get("leftover_tmp"),
    }
    ok = all(r["pass"] for r in rows) and all(checks.values())
    return {"pass": ok, "rows": rows, "checks": checks}


def fmt(v):
    if v is None:
        return "-"
    if isinstance(v, float):
        return f"{v:,.1f}"
    return f"{v:,}"


def summary(verdict, result, samples):
    """Markdown for $GITHUB_STEP_SUMMARY: the run, one table row per metric, then the checks."""
    lines = [f"## Soak test ({result.get('platform', '?')}): {'pass' if verdict['pass'] else 'FAIL'}", ""]
    last = samples[-1] if samples else {}
    lines.append(f"{result.get('turns_done', 0)} turns in {fmt(round(last.get('t', 0) / 60.0, 1))} min, "
                 f"{len(samples)} samples; slopes fitted after the warm-up (turn {fmt(second_half(samples)[0]['turns']) if second_half(samples) else '-'} on).")
    lines += ["", "| Metric | Start of window | End | Slope per 100 turns | Bound (floor) | Result |", "| --- | --- | --- | --- | --- | --- |"]
    for r in verdict["rows"]:
        if r["metric"] == "log_bytes":
            lines.append(f"| log bytes per turn | {fmt(r['first_rate'])} (third quarter) | {fmt(r['second_rate'])} (last quarter) | - "
                         f"| at most {r['ratio']}x the third quarter | {'pass' if r['pass'] else 'FAIL'} |")
        else:
            unit = BOUNDS.get(r["metric"], (0, 0, ""))[2]
            lines.append(f"| {r['metric']} | {fmt(r['first'])} | {fmt(r['last'])} | {fmt(r['per100'])} | "
                         f"{fmt(r['bound'])} ({fmt(r['floor'])}) {unit} | {'pass' if r['pass'] else 'FAIL'} |")
    lines += ["", "| Check | Result |", "| --- | --- |"]
    for k, v in verdict["checks"].items():
        lines.append(f"| {k} | {'pass' if v else 'FAIL'} |")
    for key in ("leftover_processes", "leftover_tmp", "stuck"):
        if result.get(key):
            lines += ["", f"{key}: `{json.dumps(result[key])[:2000]}`"]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- sampling

def proc_table():
    """{pid: (ppid, start)} for every process; start tells a reused pid apart."""
    table = {}
    if sys.platform.startswith("linux"):
        for d in os.listdir("/proc"):
            if not d.isdigit():
                continue
            try:
                with open(f"/proc/{d}/stat") as f:
                    s = f.read()
            except OSError:
                continue
            rest = s[s.rfind(")") + 2:].split()
            table[int(d)] = (int(rest[1]), rest[19])
    else:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,lstart="], capture_output=True, text=True, check=False).stdout
        for line in out.splitlines():
            p = line.split(None, 2)
            if len(p) == 3:
                table[int(p[0])] = (int(p[1]), p[2].strip())
    return table


def descendants(pid, table):
    kids = {}
    for p, (pp, _) in table.items():
        kids.setdefault(pp, []).append(p)
    out, todo = [], list(kids.get(pid, []))
    while todo:
        p = todo.pop()
        out.append(p)
        todo += kids.get(p, [])
    return out


def folder_size(path):
    total, entries = 0, 0
    for root, dirs, files in os.walk(path):
        entries += len(dirs) + len(files)
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total, entries


def temp_folders(jtmp, session_tmp):
    """Where JHarness's temporary files are: the private TMPDIR, which it uses on macOS, and the folder that its session
    named in sandbox.os, which on Linux is in /tmp whatever TMPDIR says."""
    inside = session_tmp and os.path.realpath(session_tmp).startswith(os.path.realpath(jtmp) + os.sep)
    return [jtmp] if inside or not session_tmp else [jtmp, session_tmp]


def temp_left(jtmp, session_tmp):
    """What is still there after the end. A session that never named its folder leaves nothing to look at: that counts too."""
    if not session_tmp:
        return ["(the session named no temporary folder)"]
    left = [session_tmp] if len(temp_folders(jtmp, session_tmp)) == 2 and os.path.exists(session_tmp) else []
    for folder in temp_folders(jtmp, session_tmp):
        for root, dirs, files in os.walk(folder):
            left += [os.path.relpath(os.path.join(root, n), folder) for n in dirs + files]
    return sorted(left)[:50]


class Collections:
    """What full collections leave in use, from the log that BUN_JSC_logGC has the program write to its standard error: JavaScript's objects and
    texts, and the buffers they hold. The same on every system, where the memory of a process moves by megabytes for other reasons. The many
    collections of young objects only don't count: dead old ones are still in what they leave.
    A collection that runs beside the program has its result some lines after its start, on one of the program's thread (M) or the collector's (C). Should another process write there too, the one that
    collects most is the program."""

    LINE = re.compile(rb"\[GC<(0x[0-9a-f]+)>: (?:START .*?=> (Full|Eden)Collection|[MC] )(?:.*=> (\d+)kb, p=)?")

    def __init__(self, path):
        self.path, self.at, self.rest, self.kind, self.seen = path, 0, b"", {}, {}

    def lowest(self):
        """The least that a full collection left since the last call, in KB, or None when there was none."""
        with open(self.path, "rb") as f:
            f.seek(self.at)
            new = f.read()
        self.at += len(new)
        whole, _, self.rest = (self.rest + new).rpartition(b"\n")
        now = {}
        for heap, kind, left in self.LINE.findall(whole):
            if kind:
                self.kind[heap] = kind
                self.seen[heap] = self.seen.get(heap, 0) + 1
            if left and self.kind.get(heap) == b"Full":
                now.setdefault(heap, []).append(int(left))
        return min(now.get(max(self.seen, key=self.seen.get, default=None), []), default=None)

    def others(self):
        """What the program wrote there besides."""
        with open(self.path, "rb") as f:
            return b"\n".join(x for x in f.read().split(b"\n") if x.strip() and not re.match(rb"\[GC<0x|GC END!", x)).decode("utf-8", "replace")


def linux_status(pid):
    with open(f"/proc/{pid}/status") as f:
        return {k: v.strip() for k, _, v in (line.partition(":") for line in f)}


def linux_memory_kb(st):
    """What only this process holds: no pages of files, but memory it could share with others, and what was swapped out."""
    return sum(int(st.get(k, "0").split()[0]) for k in ("RssAnon", "RssShmem", "VmSwap"))


# On macOS Bun's allocator tells the system what it gives back, and not when it uses that again: so of 200 MB that a program takes for the
# second time the footprint has 20. An allocator that gives nothing back is counted right: then memory is the most that was ever in use.
COUNTED = {"MIMALLOC_PURGE_DELAY": "-1"} if sys.platform == "darwin" else {}
_libproc = None


def mac_memory_kb(pid):
    """What macOS charges the process with, its physical footprint. ps counts what it has given back too, until the system collects it."""
    global _libproc
    _libproc = _libproc or ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    info = (ctypes.c_uint64 * 64)()  # struct rusage_info_v2: a 16-byte id, then 64-bit numbers, the eighth of which is ri_phys_footprint
    if _libproc.proc_pid_rusage(pid, 2, ctypes.byref(info)) != 0:
        raise OSError(ctypes.get_errno(), f"no memory count of process {pid}")
    return info[9] // 1024


def engines_kb(pids):
    """Memory of the engines among these processes, where the agents' JavaScript lives."""
    total = 0
    if sys.platform.startswith("linux"):
        for p in pids:
            try:
                st = linux_status(p)
            except OSError:
                continue
            # Its sandbox shows it as /engine.
            if st.get("Name") == "engine":
                total += linux_memory_kb(st)
        return total
    out = subprocess.run(["ps", "-A", "-o", "pid=,comm="], capture_output=True, text=True, check=False).stdout
    rows = [line.split(None, 1) for line in out.splitlines()]
    for r in rows:
        if len(r) == 2 and int(r[0]) in pids and os.path.basename(r[1].strip()) == "jharness-engine":
            try:
                total += mac_memory_kb(int(r[0]))
            except OSError:
                pass  # it has just ended
    return total


def process_stats(pid):
    if sys.platform.startswith("linux"):
        st = linux_status(pid)
        return {"memory_kb": linux_memory_kb(st), "rss_kb": int(st["VmRSS"].split()[0]), "threads": int(st["Threads"]), "fds": len(os.listdir(f"/proc/{pid}/fd"))}
    rss = int(subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True, check=True).stdout.strip())
    threads = len(subprocess.run(["ps", "-M", "-p", str(pid)], capture_output=True, text=True, check=True).stdout.splitlines()) - 1
    lsof = subprocess.run(["lsof", "-n", "-P", "-p", str(pid), "-F", "f"], capture_output=True, text=True, check=False).stdout
    fds = sum(1 for line in lsof.splitlines() if line.startswith("f") and line[1:].isdigit())
    return {"memory_kb": mac_memory_kb(pid), "rss_kb": rss, "threads": threads, "fds": fds}


# ---------------------------------------------------------------- the session

def replies(turn, kind, port):
    """The recorded model replies one turn of this kind takes, in order."""
    def js(code):
        return {"reply": "```js\n" + code + "\n```"}
    done = {"reply": f"Turn {turn} done."}
    if kind == "files":
        return [js(f'const n = "soak/f{turn % 20}.txt"; api.writeFile(n, "turn {turn}\\n" + "line\\n".repeat(200));\n'
                   f'if (!api.readFile(n).startsWith("turn {turn}")) throw new Error("bad read");\n'
                   'const l = JSON.parse(api.listFiles({path: "soak"})); const g = JSON.parse(api.grep({pattern: "^turn", path: "soak", max: 5}));\n'
                   'l.files.length + " files, " + g.matches.length + " matches"'), done]
    if kind == "git":
        return [js(f'const a = JSON.parse(api.git({{op: "add", paths: ["soak"]}}));\n'
                   f'const c = JSON.parse(api.git({{op: "commit", message: "soak {turn}"}}));\n'
                   'const s = JSON.parse(api.git({op: "status"})); const l = JSON.parse(api.git({op: "log", max: 3, oneline: true}));\n'
                   'if (s.exitCode !== 0 || l.exitCode !== 0) throw new Error("git: " + s.output + l.output);\n'
                   '"git " + a.exitCode + c.exitCode + s.exitCode + l.exitCode'), done]
    if kind == "http":
        return [js(f'const r = JSON.parse(api.http("http://127.0.0.1:{port}/soak/{turn}"));\n'
                   'if (r.status !== 200) throw new Error("http " + r.status + " " + r.body); r.body'), done]
    if kind == "subagent":
        return [js('JSON.parse(api.spawnAgent("read README.md")).reply'),
                js('api.readFile("README.md").length'), {"reply": "Read it."}, done]
    if kind == "mcp":
        return [js('const l = JSON.parse(api.mcp({list: true})); if (!l[0].available) throw new Error("mcp down");\n'
                   f'JSON.parse(api.mcp({{server: "fake", tool: "add", input: {{a: {turn}, b: 1}}}})).content[0].text'), done]
    if kind == "compute":
        return [js(f'let s = ""; for (let i = 0; i < 20000; i++) s += String.fromCharCode(97 + (i * {turn}) % 26);\n'
                   'const o = JSON.parse(JSON.stringify({s, a: Array.from({length: 5000}, (_, i) => i * i)})); o.s.length + o.a.length'), done]
    return [{"reply": f"Turn {turn}: nothing to run."}]


class Hits(http.server.BaseHTTPRequestHandler):
    count = 0

    def do_GET(self):
        Hits.count += 1
        body = json.dumps({"path": self.path, "hit": Hits.count}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Terminal:
    """Reads the pseudo-terminal all the time (a full one would stop JHarness) and answers any approval with y."""

    def __init__(self, fd):
        self.fd = fd
        self.buf = bytearray()
        self.total = 0
        self.approvals = 0
        self.last_output = time.time()
        self.lock = threading.Lock()
        self.closed = False
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        seen = 0
        while True:
            try:
                r, _, _ = select.select([self.fd], [], [], 0.1)
                if not r:
                    continue
                chunk = os.read(self.fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            with self.lock:
                self.buf += chunk
                self.total += len(chunk)
                self.last_output = time.time()
                if len(self.buf) > 512 * 1024:
                    del self.buf[:len(self.buf) - 256 * 1024]
                    seen = 0
                text = self.buf[seen:].decode("utf-8", "replace")
                if "[y] once" in text:
                    seen = len(self.buf)
                    self.approvals += 1
                    self.write(b"y\r")
        self.closed = True

    def write(self, data):
        try:
            os.write(self.fd, data)
        except OSError:
            pass

    def tail(self):
        with self.lock:
            return bytes(self.buf).decode("utf-8", "replace")


class Log:
    """Follows the session log: main turns finished, failed steps, model errors and the session's temporary folder."""

    def __init__(self, sessions):
        self.sessions = sessions
        self.path = None
        self.pos = 0
        self.partial = b""
        self.turns = 0
        self.started = 0
        self.cleared = 0
        self.step_errors = 0
        self.model_errors = 0
        self.tmp = None
        self.errors = []

    def poll(self):
        if self.path is None:
            found = [os.path.join(r, f) for r, _, fs in os.walk(self.sessions) for f in fs if f.endswith(".jsonl")]
            if not found:
                return
            self.path = max(found, key=os.path.getmtime)
        with open(self.path, "rb") as f:
            f.seek(self.pos)
            data = f.read()
        self.pos += len(data)
        data = self.partial + data
        lines = data.split(b"\n")
        self.partial = lines.pop()
        for line in lines:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            t = e.get("type")
            if t == "turn.completed" and e.get("agent") == "main":
                self.turns += 1
            elif t == "turn.started" and e.get("agent") == "main":
                self.started += 1
            elif t == "conversation.cleared":
                self.cleared += 1
            elif t == "loop.result" and e.get("status") not in ("ok", None):
                self.step_errors += 1
                self.errors.append({k: e.get(k) for k in ("agent", "turn", "status", "error", "message")})
            elif t == "model.error":
                self.model_errors += 1
                self.errors.append({k: e.get(k) for k in ("agent", "turn", "message")})
            elif t == "sandbox.os" and self.tmp is None:
                self.tmp = os.path.dirname(e.get("tmp", "")) or None

    def size(self):
        return os.path.getsize(self.path) if self.path else 0


def setup(out, port, max_turns):
    home, ws = os.path.join(out, "home"), os.path.join(out, "ws")
    jh = os.path.join(home, ".jharness")
    os.makedirs(jh)
    os.makedirs(os.path.join(ws, "soak"))
    # The test MCP server, copied into the workspace: the OS sandbox it runs in sees the workspace, not every folder.
    here = os.path.dirname(os.path.abspath(__file__))
    os.makedirs(os.path.join(ws, "mcp"))
    mcp = os.path.join(ws, "mcp", "fake_mcp_server.py")
    shutil.copyfile(os.path.join(os.path.dirname(here), "test", "mcp", "fake_mcp_server.py"), mcp)
    with open(os.path.join(jh, "settings.json"), "w") as f:
        json.dump({"mcp": {"servers": {"fake": {"command": "python3", "args": ["-I", mcp]}}}}, f)
    with open(os.path.join(jh, "network.rules"), "w") as f:
        f.write(f"allow 127.0.0.1:{port}\n")
    real_ws = os.path.realpath(ws)
    with open(os.path.join(jh, "trusted.json"), "w") as f:
        json.dump({"projects": {real_ws: {"trusted": True}}}, f)
    for c in (["init", "-q", "-b", "main"], ["config", "user.email", "soak@example.invalid"], ["config", "user.name", "soak"],
              ["config", "commit.gpgsign", "false"]):
        subprocess.run(["git", "-C", ws, *c], check=True)
    with open(os.path.join(ws, "README.md"), "w") as f:
        f.write("soak\n")
    subprocess.run(["git", "-C", ws, "add", "README.md"], check=True)
    subprocess.run(["git", "-C", ws, "commit", "-q", "-m", "start"], check=True)
    http_turns = 0
    with open(os.path.join(out, "replay.jsonl"), "w") as f:
        for turn in range(max_turns):
            kind = KINDS[turn % len(KINDS)]
            http_turns += kind == "http"
            for r in replies(turn, kind, port):
                f.write(json.dumps(r) + "\n")
    return home, ws


def run(args):
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="jharness-soak-"))
    os.makedirs(out, exist_ok=True)
    if os.listdir(out):
        print(f"soak: {out} is not empty", file=sys.stderr)
        return 2
    binary = os.path.abspath(args.binary)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Hits)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    # A time-boxed run gets replies for more turns than it can send; the recording is read once, at start.
    max_turns = args.turns or int(args.minutes * 60 * MAX_TURNS_PER_SECOND) + 50
    home, ws = setup(out, port, max_turns)
    # A short private TMPDIR: on macOS JHarness's session folder (and the proxy socket in it) lands there, so a file left
    # behind is JHarness's own; the path stays under the 104-byte limit of a Unix socket's name. temp_folders() has Linux's.
    jtmp = tempfile.mkdtemp(prefix="jhsoak-")
    argv = [binary, "--home", home, "--cwd", ws, "--replay", os.path.join(out, "replay.jsonl"), "--mode", "auto"]
    gc_log = os.path.join(out, "gc.log")
    open(gc_log, "x").close()
    collections = Collections(gc_log)
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.environ["TMPDIR"] = jtmp
        os.environ.update(COUNTED)
        os.environ["BUN_JSC_logGC"] = "1"
        os.dup2(os.open(gc_log, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), 2)
        os.execv(binary, argv)
    import fcntl
    import termios
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    term = Terminal(fd)
    log = Log(os.path.join(home, ".jharness", "sessions"))
    samples, seen = [], {}
    start = time.time()
    result = {"platform": f"{sys.platform}-{os.uname().machine}", "binary": binary, "out": out, "tmpdir": jtmp,
              "turns_sent": 0, "turns_done": 0, "http_turns": 0, "kinds": KINDS, "clear_every": args.clear_every}
    stop = threading.Event()
    sample_lock = threading.Lock()

    def sample():
        table = proc_table()
        kids = descendants(pid, table)
        for k in kids:
            seen[k] = table[k][1]
        s = {"t": round(time.time() - start, 2), "turns": log.turns, "live_kb": collections.lowest(), **process_stats(pid), "engines_kb": engines_kb(kids), "children": len(kids), "log_bytes": log.size()}
        sizes = [folder_size(f) for f in temp_folders(jtmp, log.tmp)]
        s["tmp_bytes"], s["tmp_entries"] = (sum(x) for x in zip(*sizes))
        with sample_lock:
            samples.append(s)
            # Written as it goes, so a run that is killed (a CI timeout) still leaves its samples.
            with open(os.path.join(out, "samples.jsonl"), "a") as f:
                f.write(json.dumps(s) + "\n")

    def sampler():
        while not stop.wait(args.sample_every):
            try:
                sample()
            except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
                if stop.is_set():
                    break

    def wait_turns(n, seconds):
        end = time.time() + seconds
        while time.time() < end:
            log.poll()
            if log.turns >= n:
                return True
            time.sleep(0.05)
        return False

    resends = [0]

    def send(text, done):
        """Types a line once the screen is quiet, then waits for done(). Keys typed before the prompt is back are held
        as text and their Enter only joins them (spec 154), so a line that started nothing gets one more Enter."""
        end = time.time() + 5
        while time.time() < end and time.time() - term.last_output < 0.15:
            time.sleep(0.02)
        term.write(text.encode() + b"\r")
        for _ in range(4):
            end = time.time() + 3
            while time.time() < end:
                log.poll()
                if done():
                    return True
                time.sleep(0.02)
            resends[0] += 1
            term.write(b"\r")
        return False

    # Start-up: the session log and the prompt.
    end = time.time() + 60
    while time.time() < end and not term.closed and (log.path is None or "/help for commands" not in term.tail()):
        log.poll()
        time.sleep(0.1)
    if log.path is None or term.closed:
        result["stuck"] = "no session log or prompt after 60 s"
    else:
        time.sleep(1.0)
        sample()
        threading.Thread(target=sampler, daemon=True).start()
        deadline = start + args.minutes * 60
        turn = 0
        while turn < max_turns and (args.turns or time.time() < deadline or turn < ENOUGH_TURNS and time.time() < deadline + args.minutes * 60):
            if turn and turn % args.clear_every == 0:
                cleared = log.cleared
                if not send("/clear", lambda c=cleared: log.cleared > c):
                    result["stuck"] = f"/clear before turn {turn} did nothing"
                    break
            kind = KINDS[turn % len(KINDS)]
            result["turns_sent"] = turn + 1
            result["http_turns"] += kind == "http"
            if not send(f"soak turn {turn}: {kind}", lambda n=turn + 1: log.started >= n) or not wait_turns(turn + 1, TURN_TIMEOUT):
                result["stuck"] = f"turn {turn} ({kind}) didn't finish in {TURN_TIMEOUT:.0f} s"
                break
            turn += 1
        time.sleep(1.0)
        sample()
    stop.set()
    result["turns_done"] = log.turns
    # Ctrl-U first: Ctrl-D quits only at an empty prompt.
    term.write(b"\x15")
    time.sleep(0.3)
    term.write(b"\x04")
    exit_code = None
    end = time.time() + 30
    while time.time() < end:
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            exit_code = os.waitstatus_to_exitcode(status)
            break
        time.sleep(0.1)
    if exit_code is None:
        result["stuck"] = (result.get("stuck") or "") + " / no exit 30 s after Ctrl-D"
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    result["exit_code"] = exit_code
    time.sleep(2.0)
    log.poll()
    table = proc_table()
    result["leftover_processes"] = sorted(p for p, st in seen.items() if p in table and table[p][1] == st)
    result["leftover_tmp"] = temp_left(jtmp, log.tmp)
    result.update({"step_errors": log.step_errors, "model_errors": log.model_errors, "errors": log.errors[:20],
                   "http_hits": Hits.count, "approvals": term.approvals, "resends": resends[0], "session_tmp": log.tmp, "log": log.path,
                   "seconds": round(time.time() - start, 1)})
    server.shutdown()
    shutil.rmtree(jtmp, ignore_errors=True)
    with open(os.path.join(out, "transcript.txt"), "w") as f:
        f.write(term.tail()[-200000:])
        said = collections.others()
        if said:
            f.write("\n\n--- on its standard error ---\n" + said[-200000:] + "\n")
    code = report(out, samples, result)
    if code == 0:
        os.remove(gc_log)
    return code


def report(out, samples, result):
    verdict = analyze(samples, result)
    result["verdict"] = verdict
    with open(os.path.join(out, "result.json"), "w") as f:
        json.dump(result, f, indent=1)
    text = summary(verdict, result, samples)
    with open(os.path.join(out, "summary.md"), "w") as f:
        f.write(text)
    print(text)
    print(f"soak: {'pass' if verdict['pass'] else 'FAIL'}; samples and summary in {out}")
    return 0 if verdict["pass"] else 1


def main(argv=None):
    p = argparse.ArgumentParser(prog="soak.py", description="Soak test for the jharness binary (spec 159).")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run the soak test")
    r.add_argument("binary")
    r.add_argument("--minutes", type=float, default=5.0, help="how long to send turns (default 5); longer, up to twice that, until there are enough for a verdict")
    r.add_argument("--turns", type=int, default=0, help="send this many turns instead of a time")
    r.add_argument("--out", help="an empty or new folder for the results (default: a new temporary one)")
    r.add_argument("--sample-every", type=float, default=5.0, help="seconds between samples (default 5)")
    r.add_argument("--clear-every", type=int, default=25, help="/clear every K turns (default 25)")
    a = sub.add_parser("analyze", help="the verdict again from a run's folder")
    a.add_argument("dir")
    args = p.parse_args(argv)
    if args.cmd == "analyze":
        with open(os.path.join(args.dir, "samples.jsonl")) as f:
            samples = [json.loads(line) for line in f if line.strip()]
        with open(os.path.join(args.dir, "result.json")) as f:
            result = json.load(f)
        return report(args.dir, samples, result)
    if args.minutes <= 0 or args.turns < 0 or args.sample_every <= 0 or args.clear_every < 1:
        p.error("--minutes, --sample-every and --clear-every must be positive")
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
