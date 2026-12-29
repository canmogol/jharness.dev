#!/usr/bin/env python3
"""Load test: one JHarness TUI session under many things at once (spec 169, D-205).

Usage:
  load.py run BINARY [--rounds N] [--running N] [--extra N] [--tools N] [--plugins N] [--out DIR]
  load.py analyze DIR

`run` starts the TUI in a pseudo-terminal, as scripts/soak.py does, against a local model server
that plays recorded replies chosen by a marker in each request (`[[load:ID]]`), so subagents running at once each
get their own replies whatever order their calls arrive in. The session has an MCP server with --tools extra tools
(default 500) and --plugins plugins (default 5) that follow every event. It runs, in order:

  1. start-up and an MCP turn: list the tools, call the last one;
  2. large outputs: rg over a generated tree, a git diff of 19 MB, a 9.5 MB file written (and 19 MB refused) and read in parts,
     a JS run printing 10 MB, a model reply of 2 MB;
  3. N rounds (default 3) of a burst: the main agent starts --running (default 16, the most agent.subagentsRunning
     allows) background subagents plus --extra (default 2) more, which the limit refuses; each subagent writes, reads,
     greps, runs git, calls api.http through the egress proxy and an MCP tool. Meanwhile the driver types at the main
     prompt and times each key's echo;
  4. /view, 8 viewers on its event stream (7 reading, one that never reads), a ninth that must be refused, and N more
     bursts with them connected;
  5. Ctrl-D, then the leftover checks of the soak test (child processes, temporary files, exit code).

Every 0.5 s it samples the process (memory, file descriptors, threads, child processes) and its engines' memory. The verdict compares each
measurement with BOUNDS and makes the checks in analyze(). DIR gets result.json, samples.jsonl, summary.md (for
$GITHUB_STEP_SUMMARY) and transcript.txt. `analyze DIR` prints the verdict again from DIR/result.json.
Exit code: 0 pass, 1 fail, 2 usage error.
"""
import argparse
import datetime
import http.server
import importlib.util
import json
import os
import pty
import random
import re
import shutil
import signal
import socket
import statistics
import struct
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("soak", os.path.join(HERE, "soak.py"))
soak = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(soak)

# metric: (most allowed, unit, what it is). Set from runs with the Bun programs on GitHub's machines and ours, on Linux and macOS
# (docs/testing/load-test.md has the measurements): two to five times the slowest for times, about twice the most for memory and
# counts, so that a slower runner passes and a real slowdown or a leak doesn't; caps a little over the product's own.
BOUNDS = {
    "startup_s": (5.0, "s", "start to the prompt, with the MCP tools and plugins"),
    "mcp_turn_s": (2.5, "s", "list every MCP tool and call the last one"),
    "main_request_kb": (55, "KB", "largest main-agent request before the long reply (the prompt with the tools)"),
    "grep_s": (5.0, "s", "api.grep over the generated tree (tens of MB of rg output)"),
    "diff_s": (6.0, "s", "a 9.5 MB file rewritten, then api.git diff (about 19 MB of output)"),
    "write_s": (4.0, "s", "api.writeFile of 9.5 MB, 19 MB refused, readFile refused and read in parts"),
    "print_s": (2.5, "s", "a JS run printing 10 MB"),
    "long_reply_s": (1.75, "s", "a streamed model reply of 2 MB"),
    "result_chars": (32000, "chars", "largest step result sent to the model in the outputs phase"),
    "log_line_kb": (1536, "KB", "largest session-log line"),
    "outputs_memory_mb": (350, "MB", "most memory of the host in the outputs phase"),
    "round_s": (20.0, "s", "median burst round, spawn to the last subagent's delivery, no viewers"),
    "sub_turn_p95_s": (25.0, "s", "95th percentile subagent run, start to end"),
    "echo_p95_ms": (600, "ms", "95th percentile echo of a key typed during a burst"),
    "echo_max_ms": (1200, "ms", "slowest echo of a key typed during a burst"),
    "model_retries_pct": (3.0, "%", "model calls retried per 100 subagents started (a fresh client's first call, under load)"),
    "burst_memory_mb": (350, "MB", "most memory of the host in the bursts"),
    "burst_engines_mb": (200, "MB", "most memory of all engines in the bursts"),
    "burst_threads": (40, "", "peak threads in the bursts"),
    "viewer_round_ratio": (1.75, "x", "median round with 8 viewers over the median without"),
    "viewer_lag_s": (1.5, "s", "most a reading viewer lagged behind an event's timestamp"),
    "threads_left": (8, "", "threads at the end over the idle count after the first round"),
    "fds_left": (16, "", "file descriptors at the end over the idle count after the first round"),
}
# On macOS the host's memory is the most that was ever in use (soak.COUNTED), and an engine's whole program counts as its own.
MACOS = {"outputs_memory_mb": 620, "burst_memory_mb": 680, "burst_engines_mb": 290}


def bounds_for(platform):
    return {k: (MACOS.get(k, v[0]), *v[1:]) for k, v in BOUNDS.items()} if str(platform).startswith("darwin") else BOUNDS


MAX_VIEWERS = 8
# Event types every reading viewer must have each of, as the session log has them.
CHECKED = ("turn.started", "turn.completed", "subagent.started", "subagent.completed")
TURN_TIMEOUT = 180.0
MODEL_DELAY = 0.25
SUB_FIRST_DELAY = 2.0
SUB_HTTP = "/load/sub/"
ANSI = re.compile(r"\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-9A-Za-z]|[0-9=>A-Za-z])")
# The letters an echo test types; the screen's other characters are dropped before looking for them, since the TUI
# redraws its status rows between the letters it echoes.
ECHO_LETTERS = "bcdfghjkmnpqvwxz"


# ---------------------------------------------------------------- analysis (tested by load-test.py)

def pct(values, q):
    """The q-th percentile (0 to 100) of values, nearest rank; None for no values."""
    if not values:
        return None
    s = sorted(values)
    k = max(0, min(len(s) - 1, -(-len(s) * q // 100) - 1))
    return s[int(k)]


def median(values):
    return statistics.median(values) if values else None


def measurements(result):
    """The values BOUNDS bounds, from result.json's raw data."""
    m = dict(result.get("measured", {}))
    plain = [r["seconds"] for r in result.get("rounds", []) if not r.get("viewers") and not r.get("warmup")]
    viewed = [r["seconds"] for r in result.get("rounds", []) if r.get("viewers") and not r.get("warmup")]
    if plain:
        m["round_s"] = median(plain)
    if plain and viewed:
        m["viewer_round_ratio"] = round(median(viewed) / max(median(plain), 0.001), 3)
    subs = [s for r in result.get("rounds", []) for s in r.get("sub_seconds", [])]
    if subs:
        m["sub_turn_p95_s"] = pct(subs, 95)
    echoes = [e for r in result.get("rounds", []) for e in r.get("echo_ms", [])]
    if echoes:
        m["echo_p95_ms"] = pct(echoes, 95)
        m["echo_max_ms"] = max(echoes)
    started = sum(r.get("started", 0) for r in result.get("rounds", []))
    if "model_retries" in result and started:
        m["model_retries_pct"] = round(100.0 * result["model_retries"] / started, 2)
    return m


def analyze(result, bounds=None):
    """The verdict: one row per bounded measurement (a missing one fails), the checks, pass only if all pass."""
    bounds = bounds or bounds_for(result.get("platform"))
    m = measurements(result)
    rows = []
    for name, (most, unit, what) in bounds.items():
        v = m.get(name)
        rows.append({"metric": name, "value": v, "bound": most, "unit": unit, "what": what, "pass": v is not None and v <= most})
    rounds = result.get("rounds", [])
    running, extra = result.get("running", 0), result.get("extra", 0)
    viewers = result.get("viewers", {})
    plugins = result.get("plugins", {})
    ran = plugins.get("ran") or {}
    checks = {
        "every phase ran": bool(rounds) and not result.get("stuck"),
        "the limit started the most and refused the rest": bool(rounds) and all(
            r.get("started") == running and r.get("refused") == extra for r in rounds),
        "every subagent step succeeded": bool(rounds) and all(r.get("sub_failures", 1) == 0 for r in rounds),
        "every subagent's http call reached the server": result.get("sub_http_hits", 0) >= running * len(rounds) > 0,
        "keys echoed during every burst": bool(rounds) and all(r.get("echo_ms") and not r.get("echo_lost") for r in rounds),
        "all MCP tools listed and the last one answered": result.get("mcp_ok") is True,
        "the outputs' caps held": result.get("outputs_ok") is True,
        "8 viewers connected and a ninth refused": viewers.get("connected") == MAX_VIEWERS and viewers.get("ninth") == 503,
        "every reading viewer got every event": viewers.get("readers_complete") is True,
        "a viewer that stopped reading was cut and its slot freed": viewers.get("stuck_slot_freed") is True,
        "every plugin ran and none failed or turned off": len(ran) == result.get("plugin_count", 0) and all(n > 0 for n in ran.values())
        and not plugins.get("failed") and not plugins.get("off"),
        "no failed model call": result.get("model_errors", 0) == 0,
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
        return f"{v:,.2f}"
    return f"{v:,}"


def summary(verdict, result):
    """Markdown for $GITHUB_STEP_SUMMARY: the run, a row per measurement, then the checks."""
    lines = [f"## Load test ({result.get('platform', '?')}): {'pass' if verdict['pass'] else 'FAIL'}", ""]
    rounds = result.get("rounds", [])
    lines.append(f"{len(rounds)} burst rounds of {result.get('running', 0)} + {result.get('extra', 0)} subagents, "
                 f"{result.get('tools', 0)} extra MCP tools, {result.get('plugin_count', 0)} plugins, "
                 f"{fmt(result.get('seconds'))} s in all.")
    lines += ["", "| Measurement | Value | Bound | Result |", "| --- | --- | --- | --- |"]
    for r in verdict["rows"]:
        lines.append(f"| {r['metric']}: {r['what']} | {fmt(r['value'])} {r['unit']} | {fmt(r['bound'])} {r['unit']} | "
                     f"{'pass' if r['pass'] else 'FAIL'} |")
    lines += ["", "| Check | Result |", "| --- | --- |"]
    for k, v in verdict["checks"].items():
        lines.append(f"| {k} | {'pass' if v else 'FAIL'} |")
    for key in ("stuck", "leftover_processes", "leftover_tmp", "errors"):
        if result.get(key):
            lines += ["", f"{key}: `{json.dumps(result[key])[:2000]}`"]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- the model server

MARKER = re.compile(r"\[\[load:([A-Za-z0-9_.-]+)\]\]")


def text_of(content):
    if isinstance(content, list):
        return " ".join(p.get("text", "") for p in content if isinstance(p, dict))
    return content if isinstance(content, str) else ""


def route(messages):
    """(ID, step) for a chat request: the last marker in the last user message that has one (not a step's result),
    and how many assistant replies came after it."""
    at, rid = None, None
    for i, m in enumerate(messages):
        c = text_of(m.get("content"))
        if m.get("role") == "user" and not c.startswith("Result of your code"):
            found = MARKER.findall(c)
            if found:
                at, rid = i, found[-1]
    if at is None:
        return None, 0
    return rid, sum(1 for m in messages[at + 1:] if m.get("role") == "assistant")


def js(code):
    return "```js\n" + code + "\n```"


LONG = "LONG"
CHUNK = {"id": "chatcmpl-load", "object": "chat.completion.chunk", "created": 1700000000, "model": "load"}


def reply_for(rid, step, ctx):
    """The recorded reply for this ID and step: a code block, or text that ends the turn."""
    port, running, extra = ctx["http_port"], ctx["running"], ctx["extra"]
    if rid is None:
        return "Nothing to do."
    if rid == "mcp" and step == 0:
        return js('const l = JSON.parse(api.mcp({list: true})); const many = l.find(s => s.server === "many");\n'
                  'const last = many.tools[many.tools.length - 1].name;\n'
                  'const r = JSON.parse(api.mcp({server: "many", tool: last, input: {text: "hi"}}));\n'
                  'JSON.stringify({tools: many.tools.length, last, text: r.content[0].text})')
    if rid == "grep" and step == 0:
        return js('const g = JSON.parse(api.grep({pattern: "needle", path: "big", max: 50}));\n'
                  'JSON.stringify({matches: g.matches.length, truncated: g.truncated})')
    if rid == "diff" and step == 0:
        return js('api.writeFile("huge.txt", "changed line of the huge file, long enough to add up quickly\\n".repeat(150000));\n'
                  'const d = JSON.parse(api.git({op: "diff"}));\n'
                  'JSON.stringify({exitCode: d.exitCode, chars: d.output.length, truncated: d.truncated})')
    if rid == "write" and step == 0:
        return js('const big = "0123456789abcdef".repeat(622592); api.writeFile("load/big.txt", big);\n'
                  'let tooBig = "";\ntry { api.writeFile("load/huge.txt", big + big); } catch (e) { tooBig = String(e.message).slice(0, 80); }\n'
                  'let refused = "";\ntry { api.readFile("load/big.txt"); } catch (e) { refused = String(e.message).slice(0, 80); }\n'
                  'let n = 0;\nfor (let off = 0; off < big.length; off += 1048576) {\n'
                  '  n += api.readFile({path: "load/big.txt", offset: off, length: 65536}).length;\n}\n'
                  'JSON.stringify({wrote: big.length, tooBig, refused, partsRead: n})')
    if rid == "print" and step == 0:
        return js('const line = "x".repeat(1023);\nfor (let i = 0; i < 10240; i++) console.log(line);\n"printed"')
    if rid == "long" and step == 0:
        return LONG
    if rid.startswith("burst-") and step == 0:
        r = rid[len("burst-"):]
        return js(f'const started = [], refused = [];\nfor (let k = 0; k < {running + extra}; k++) {{\n'
                  f'  try {{ started.push(JSON.parse(api.spawnAgent({{task: "[[load:sub-{r}-" + k + "]] Load-test subagent {r}-" + k + ": run the steps.", background: true}})).agent); }}\n'
                  '  catch (e) { refused.push(String(e.message).slice(0, 100)); }\n}\n'
                  'JSON.stringify({started: started.length, refused: refused.length, why: refused[0] || ""})')
    if rid.startswith("sub-"):
        n = rid[len("sub-"):]
        if step == 0:
            return js(f'const p = "load/sub/{n}.txt"; api.writeFile(p, "sub {n}\\n" + "line\\n".repeat(500));\n'
                      'const back = api.readFile(p).length;\n'
                      'const g = JSON.parse(api.grep({pattern: "^sub ", path: "load/sub", max: 20}));\n'
                      'const s = JSON.parse(api.git({op: "status"}));\n'
                      f'const h = JSON.parse(api.http("http://127.0.0.1:{port}{SUB_HTTP}{n}"));\n'
                      'JSON.stringify({ok: back > 0 && g.matches.length > 0 && s.exitCode === 0 && h.status === 200, back, git: s.exitCode, http: h.status})')
        if step == 1:
            return js('const f = JSON.parse(api.listFiles({path: "load/sub"}));\n'
                      'const l = JSON.parse(api.git({op: "log", max: 3, oneline: true}));\n'
                      'const m = JSON.parse(api.mcp({server: "fake", tool: "add", input: {a: 2, b: 3}}));\n'
                      'let s = ""; for (let i = 0; i < 20000; i++) s += String.fromCharCode(97 + i % 26);\n'
                      'JSON.stringify({ok: f.files.length > 0 && l.exitCode === 0 && m.content[0].text === "5", files: f.files.length, s: s.length})')
        return f"Subagent {n} finished its steps. [[load:ack]]"
    if rid == "ack":
        return "Noted."
    return f"Done with {rid}."


class Model:
    """An OpenAI-compatible chat server for the session: each request's reply from reply_for(), streamed in chunks
    after MODEL_DELAY; it keeps each step's result (the next request's last message) by ID for the checks."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.lock = threading.Lock()
        self.results = {}
        self.requests = []
        self.errors = []
        model = self

        class Handler(http.server.BaseHTTPRequestHandler):
            # Keep-alive, as model servers do: closing after each reply made the client's pool reuse closed connections.
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                try:
                    req = json.loads(body)
                except ValueError:
                    req = {}
                if not isinstance(req, dict) or "messages" not in req:
                    self.do_GET()
                    return
                model.serve(self, req, len(body))

            def log_message(self, *args):
                pass

        self.server = Server(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def serve(self, h, req, size):
        msgs = req["messages"]
        rid, step = route(msgs)
        with self.lock:
            self.requests.append({"id": rid, "step": step, "bytes": size, "t": time.time()})
            if rid is not None and step > 0:
                self.results.setdefault(rid, {})[step - 1] = text_of(msgs[-1].get("content"))
        text = reply_for(rid, step, self.ctx)
        chunks = [text[i:i + 400] for i in range(0, len(text), 400)] or [""]
        if text == LONG:
            # A 2 MB reply in 2 KB chunks, with no code: the model stream's own size.
            part = "This is a very long reply from the load test's model, line after line of it. " * 26 + "\n"
            chunks = [part] * 1000
        # Each chunk carries the fields the OpenAI contract requires (contracts/models/openai-chat, spec 168).
        pieces = [("data: " + json.dumps({**CHUNK, "choices": [{"index": 0, "delta": {"content": c}, "finish_reason": None}]})
                   + "\n\n").encode() for c in chunks]
        pieces.append(b'data: {"id":"chatcmpl-load","object":"chat.completion.chunk","created":1700000000,"model":"load",'
                      b'"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        # A subagent's first reply waits longer, so the burst's spawns all happen while the first ones still run and the
        # limit is what refuses the extra ones.
        time.sleep(SUB_FIRST_DELAY if rid and rid.startswith("sub-") and step == 0 else MODEL_DELAY)
        try:
            h.send_response(200)
            h.send_header("Content-Type", "text/event-stream")
            h.send_header("Content-Length", str(sum(len(x) for x in pieces)))
            h.end_headers()
            for x in pieces:
                h.wfile.write(x)
            h.wfile.flush()
        except OSError as e:
            with self.lock:
                self.errors.append(f"{rid}/{step}: {e}")

    def result(self, rid, step=0):
        with self.lock:
            return self.results.get(rid, {}).get(step)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Server(http.server.ThreadingHTTPServer):
    # Many agents connect at once: a longer accept queue than socketserver's 5, which reset some connections.
    request_queue_size = 128
    daemon_threads = True


class Hits(http.server.BaseHTTPRequestHandler):
    count = 0
    lock = threading.Lock()

    def do_GET(self):
        with Hits.lock:
            Hits.count += 1
        body = json.dumps({"path": self.path}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


# ---------------------------------------------------------------- the session log

TS = re.compile(r"(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?Z$")


def ts(e):
    """An event's host timestamp (UTC, up to nanoseconds) as seconds since the epoch, or None."""
    m = TS.match(str(e.get("ts", "")) if isinstance(e, dict) else "")
    if not m:
        return None
    whole = datetime.datetime(*map(int, m.groups()[:6]), tzinfo=datetime.timezone.utc).timestamp()
    return whole + (float("0." + m.group(7)) if m.group(7) else 0.0)


class Events:
    """Follows the session log: main turns, subagents, plugins, failures and the largest line."""

    def __init__(self, sessions):
        self.sessions = sessions
        self.path = None
        self.pos = 0
        self.partial = b""
        self.lines = 0
        self.tmp = None
        self.main_started = 0
        self.main_completed = 0
        self.main_turns = []
        self.cleared = 0
        self.subs = {}
        self.plugins_ran, self.plugins_failed, self.plugins_off, self.plugins_limited = {}, [], [], []
        self.model_errors = 0
        self.model_retries = 0
        self.errors = []
        self.max_line = 0
        self.max_line_type = None
        self.types = {}
        self.checked = {}
        self.lock = threading.Lock()

    def poll(self):
        with self.lock:
            if self.path is None:
                found = [os.path.join(r, f) for r, _, fs in os.walk(self.sessions) for f in fs if f.endswith(".jsonl")]
                if not found:
                    return
                self.path = max(found, key=os.path.getmtime)
            with open(self.path, "rb") as f:
                f.seek(self.pos)
                data = f.read()
            self.pos += len(data)
            lines = (self.partial + data).split(b"\n")
            self.partial = lines.pop()
            for line in lines:
                self.line(line)

    def line(self, raw):
        try:
            e = json.loads(raw)
        except ValueError:
            return
        self.lines += 1
        t, agent = e.get("type"), e.get("agent")
        if t in CHECKED:
            self.checked[e.get("id")] = f"{t} {agent} turn {e.get('turn')}"
        if len(raw) > self.max_line:
            self.max_line, self.max_line_type = len(raw), t
        self.types[t] = self.types.get(t, 0) + 1
        if t == "sandbox.os" and self.tmp is None:
            self.tmp = os.path.dirname(e.get("tmp", "")) or None
        elif t == "turn.started" and agent == "main":
            self.main_started += 1
            self.main_turns.append([ts(e), None])
        elif t == "turn.completed" and agent == "main":
            self.main_completed += 1
            for turn in self.main_turns:
                if turn[1] is None:
                    turn[1] = ts(e)
                    break
        elif t == "conversation.cleared":
            self.cleared += 1
        elif t == "subagent.started":
            self.subs.setdefault(e.get("subagent") or e.get("name") or agent, {})["start"] = ts(e)
        elif t == "subagent.completed":
            s = self.subs.setdefault(e.get("subagent") or e.get("name") or agent, {})
            s["end"], s["status"] = ts(e), e.get("status")
        elif t == "plugins.ran":
            p = e.get("plugin")
            self.plugins_ran[p] = self.plugins_ran.get(p, 0) + 1
        elif t == "plugins.failed":
            self.plugins_failed.append({k: e.get(k) for k in ("plugin", "entry", "reason", "error")})
        elif t == "plugins.limited":
            self.plugins_limited.append({k: e.get(k) for k in ("plugin", "limit")})
        elif t == "plugins.toggled" and e.get("on") is False:
            self.plugins_off.append({k: e.get(k) for k in ("plugin", "by", "reason")})
        elif t == "model.retry":
            self.model_retries += 1
        elif t == "model.error":
            self.model_errors += 1
            self.errors.append({k: e.get(k) for k in ("agent", "turn", "message")})

    def main_idle(self):
        with self.lock:
            return self.main_started == self.main_completed


# ---------------------------------------------------------------- viewers

class Viewer:
    """One client of the viewer's event stream on 127.0.0.1: reads it (counting lines and the lag behind each event's
    timestamp) or, with read=False, never reads, as a stuck browser tab."""

    def __init__(self, port, key, read=True):
        self.lines, self.types, self.lag, self.status, self.closed, self.ids = 0, {}, 0.0, None, False, set()
        self.worst = None
        self.connected_at = time.time()
        self.sock = socket.socket()
        if not read:
            self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        self.sock.settimeout(10)
        self.sock.connect(("127.0.0.1", port))
        self.sock.sendall(f"GET /events?t={key} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\n\r\n".encode())
        if read:
            threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        """Reads the response: the status, then the body's chunks (chunked transfer encoding), then its events. Each
        buffer is scanned once per read, so a large backlog doesn't slow the reader behind the stream."""
        raw, body = bytearray(), bytearray()
        self.sock.settimeout(None)
        try:
            while True:
                got = self.sock.recv(262144)
                if not got:
                    break
                raw += got
                if self.status is None:
                    end = raw.find(b"\r\n\r\n")
                    if end < 0:
                        continue
                    self.status = int(bytes(raw[:end]).split(b" ", 2)[1])
                    del raw[:end + 4]
                at = 0
                while True:
                    nl = raw.find(b"\r\n", at)
                    if nl < 0:
                        break
                    size = int(bytes(raw[at:nl]).split(b";")[0] or b"0", 16)
                    if len(raw) < nl + 2 + size + 2:
                        break
                    body += raw[nl + 2:nl + 2 + size]
                    at = nl + 2 + size + 2
                del raw[:at]
                at = 0
                while True:
                    end = body.find(b"\n\n", at)
                    if end < 0:
                        break
                    for line in bytes(body[at:end]).split(b"\n"):
                        if line.startswith(b"data: "):
                            self.event(line[6:])
                    at = end + 2
                del body[:at]
        except (OSError, ValueError):
            pass
        self.closed = True

    def event(self, data):
        try:
            e = json.loads(data)
        except ValueError:
            return
        self.lines += 1
        t = e.get("type")
        self.types[t] = self.types.get(t, 0) + 1
        if t in CHECKED:
            self.ids.add(e.get("id"))
        at = ts(e)
        if at is not None and at > self.connected_at and time.time() - at > self.lag:
            self.lag = time.time() - at
            self.worst = {"type": t, "agent": e.get("agent"), "at": round(at - self.connected_at, 2), "lag": round(self.lag, 2)}

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def refused_status(port, key):
    """The status the server answers one more viewer with."""
    s = socket.create_connection(("127.0.0.1", port), timeout=10)
    try:
        s.sendall(f"GET /events?t={key} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode())
        head = s.recv(4096)
        return int(head.split(b" ", 2)[1]) if head else None
    finally:
        s.close()


# ---------------------------------------------------------------- setup

PLUGIN_JS = """// A load-test plugin (spec 169): counts the events it gets.
function init(ctx) { return {state: {n: 0}, display: {line: "ready"}}; }
function onEvents(events, state) {
  const n = ((state && state.n) || 0) + events.length;
  return {state: {n}, display: {line: n + " events", rows: [String(events.length) + " in the last batch"]}};
}
"""


def setup(out, args, http_port):
    home, ws = os.path.join(out, "home"), os.path.join(out, "ws")
    jh = os.path.join(home, ".jharness")
    os.makedirs(jh)
    os.makedirs(os.path.join(ws, "load", "sub"))
    os.makedirs(os.path.join(ws, "mcp"))
    mcp = os.path.join(ws, "mcp", "fake_mcp_server.py")
    shutil.copyfile(os.path.join(os.path.dirname(HERE), "test", "mcp", "fake_mcp_server.py"), mcp)
    settings = {
        "model": "load",
        "models": {"load": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:1/v1", "model": "m",
                            "contextWindow": 1000000}},
        "agent": {"subagentsRunning": args.running, "subagentsPerTurn": args.running + args.extra + 2, "autoTurns": 100},
        "mcp": {"servers": {"fake": {"command": "python3", "args": ["-I", mcp]},
                            "many": {"command": "python3", "args": ["-I", mcp, "--tools", str(args.tools)]}}},
    }
    for i in range(args.plugins):
        d = os.path.join(jh, "plugins", f"load{i}")
        os.makedirs(d)
        with open(os.path.join(d, "plugin.json"), "w") as f:
            json.dump({"description": f"Load-test plugin {i}: counts every event", "events": ["*"]}, f)
        with open(os.path.join(d, "plugin.js"), "w") as f:
            f.write(PLUGIN_JS)
    with open(os.path.join(jh, "network.rules"), "w") as f:
        f.write(f"allow 127.0.0.1:{http_port}\n")
    with open(os.path.join(jh, "trusted.json"), "w") as f:
        json.dump({"projects": {os.path.realpath(ws): {"trusted": True}}}, f)
    for c in (["init", "-q", "-b", "main"], ["config", "user.email", "load@example.invalid"], ["config", "user.name", "load"],
              ["config", "commit.gpgsign", "false"]):
        subprocess.run(["git", "-C", ws, *c], check=True)
    # The tree rg searches: 2,000 files of 100 matching lines; rg --json prints tens of MB for it.
    for i in range(2000):
        d = os.path.join(ws, "big", f"d{i // 100}")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f"f{i}.txt"), "w") as f:
            f.writelines(f"needle {i} {j} in a haystack of generated text\n" for j in range(100))
    # The 9.5 MB file the diff turn rewrites (writeFile takes at most 10 MB): git diff then prints about 19 MB.
    with open(os.path.join(ws, "huge.txt"), "w") as f:
        f.writelines(f"original line {j:07d} of the huge file, long enough to add up\n" for j in range(150000))
    with open(os.path.join(ws, "README.md"), "w") as f:
        f.write("load\n")
    with open(os.path.join(ws, ".gitignore"), "w") as f:
        f.write("load/\n")
    subprocess.run(["git", "-C", ws, "add", "."], check=True)
    subprocess.run(["git", "-C", ws, "commit", "-q", "-m", "start"], check=True)
    return home, ws, os.path.join(jh, "settings.json"), settings


# ---------------------------------------------------------------- the run

class Run:
    def __init__(self, args):
        self.args = args
        self.out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="jharness-load-"))
        self.samples = []
        self.phase = "start"
        self.result = {"platform": f"{sys.platform}-{os.uname().machine}", "running": args.running, "extra": args.extra,
                       "tools": args.tools, "plugin_count": args.plugins, "rounds": [], "measured": {}}
        self.seen = {}
        self.slow = []

    # -- terminal helpers

    def screen_since(self, mark):
        """The terminal's output after byte `mark` of all it printed, escape codes removed."""
        with self.term.lock:
            keep = self.term.total - mark
            raw = bytes(self.term.buf[-keep:]) if 0 < keep <= len(self.term.buf) else bytes(self.term.buf) if keep > 0 else b""
        return ANSI.sub("", raw.decode("utf-8", "replace"))

    def quiet(self, seconds=0.15, most=5.0):
        end = time.time() + most
        while time.time() < end and time.time() - self.term.last_output < seconds:
            time.sleep(0.02)

    def send(self, text, done):
        """Types a line once the screen is quiet, then waits for done(); one more Enter if nothing started (spec 154)."""
        self.quiet()
        self.term.write(text.encode() + b"\r")
        for _ in range(4):
            end = time.time() + 3
            while time.time() < end:
                self.log.poll()
                if done():
                    return True
                time.sleep(0.02)
            self.term.write(b"\r")
        return False

    def turn(self, text, wait=TURN_TIMEOUT):
        """One main turn: sent, started, completed; returns its seconds from the log's timestamps, or None."""
        n = self.log.main_started
        if not self.send(text, lambda: self.log.main_started > n):
            return None
        end = time.time() + wait
        while time.time() < end:
            self.log.poll()
            if self.log.main_turns[n][1] is not None:
                t = self.log.main_turns[n]
                return round(t[1] - t[0], 3) if t[0] else None
            time.sleep(0.05)
        return None

    def clear(self):
        c = self.log.cleared
        return self.send("/clear", lambda: self.log.cleared > c)

    def echo(self):
        """Types a few letters at the main prompt and returns the milliseconds until they show, or None after 5 s; then
        clears the line."""
        word = "zq" + "".join(random.choice("bcdfghjkmnpvwx") for _ in range(5))
        self.log.poll()
        busy = not self.log.main_idle()
        mark = self.term.total
        t0 = time.time()
        self.term.write(word.encode())
        took = None
        while time.time() - t0 < 5:
            if word in "".join(c for c in self.screen_since(mark) if c in ECHO_LETTERS):
                took = round((time.time() - t0) * 1000, 1)
                break
            time.sleep(0.005)
        if took is None or took > 500:
            # For reading a slow echo: whether a main turn ran when the letters were typed, and what the screen got.
            with self.term.lock:
                keep = self.term.total - mark
                got = bytes(self.term.buf[-keep:])[:600] if 0 < keep <= len(self.term.buf) else b""
            self.slow.append({"ms": took, "main_turn_running": busy, "output": got.decode("utf-8", "replace")})
        self.term.write(b"\x15")
        time.sleep(0.05)
        return took

    # -- sampling

    def sample(self):
        table = soak.proc_table()
        kids = soak.descendants(self.pid, table)
        for k in kids:
            self.seen[k] = table[k][1]
        s = {"t": round(time.time() - self.start, 2), "phase": self.phase, **soak.process_stats(self.pid), "engines_kb": soak.engines_kb(kids), "children": len(kids)}
        self.samples.append(s)
        with open(os.path.join(self.out, "samples.jsonl"), "a") as f:
            f.write(json.dumps(s) + "\n")
        return s

    def sampler(self):
        while not self.stop.wait(0.5):
            try:
                self.sample()
            except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
                if self.stop.is_set():
                    break

    def peak(self, phases, key):
        vals = [s[key] for s in self.samples if s["phase"] in phases]
        return max(vals) if vals else None

    def idle(self, label):
        """Threads and fds when the session is idle: the median of a few samples after a pause. On Linux it also keeps
        the threads' names, by count, to read a growth."""
        time.sleep(2.0)
        got = []
        for _ in range(5):
            time.sleep(0.3)
            got.append(self.sample())
        if sys.platform.startswith("linux"):
            names = {}
            for t in os.listdir(f"/proc/{self.pid}/task"):
                try:
                    with open(f"/proc/{self.pid}/task/{t}/comm") as f:
                        n = re.sub(r"\d+", "N", f.read().strip())
                except OSError:
                    continue
                names[n] = names.get(n, 0) + 1
            self.result.setdefault("thread_names", {})[label] = dict(sorted(names.items(), key=lambda kv: -kv[1])[:25])
        return median([s["threads"] for s in got]), median([s["fds"] for s in got])

    # -- phases

    def phase_mcp(self):
        self.phase = "mcp"
        self.result["measured"]["mcp_turn_s"] = self.turn("Check the MCP tools. [[load:mcp]]")
        r = self.model.result("mcp") or ""
        self.result["mcp_result"] = r[:300]
        self.result["mcp_ok"] = f'"tools":{self.args.tools + 3}' in r and f"tool{self.args.tools - 1}: hi" in r
        main = [q["bytes"] for q in self.model.requests if q["id"] == "mcp"]
        self.result["measured"]["main_request_kb"] = round(max(main) / 1024, 1) if main else None

    def phase_outputs(self):
        self.phase = "outputs"
        m, notes, ok = self.result["measured"], {}, True
        for rid, key in (("grep", "grep_s"), ("diff", "diff_s"), ("write", "write_s"), ("print", "print_s")):
            m[key] = self.turn(f"Run the {rid} step. [[load:{rid}]]")
            r = self.model.result(rid) or ""
            notes[rid] = {"chars": len(r), "head": r[:300]}
            ok = ok and bool(r)
        m["result_chars"] = max(v["chars"] for v in notes.values())
        ok = ok and '"matches":50' in notes["grep"]["head"] and '"exitCode":0' in notes["diff"]["head"]
        write = notes["write"]["head"]
        ok = ok and '"wrote":9961472' in write and '"partsRead":655360' in write and '"refused":""' not in write
        ok = ok and "the limit is 10485760" in write
        m["long_reply_s"] = self.turn("Write a long answer. [[load:long]]")
        self.clear()
        self.log.poll()
        m["log_line_kb"] = round(self.log.max_line / 1024, 1)
        notes["log_line_type"] = self.log.max_line_type
        m["outputs_memory_mb"] = round((self.peak({"outputs"}, "memory_kb") or 0) / 1024, 1)
        self.result["outputs_ok"] = bool(ok) and all(m.get(k) is not None for k in ("grep_s", "diff_s", "write_s", "print_s", "long_reply_s"))
        self.result["outputs_notes"] = notes

    def burst(self, n, viewers):
        """One round: the main agent starts running + extra background subagents; the driver types at the prompt until
        every started one has ended and the main agent is idle again."""
        self.phase = "viewers" if viewers else "burst"
        rid = f"burst-{n}"
        before = set(self.log.subs)
        mark = time.time()
        took = self.turn(f"Start the subagents of round {n}. [[load:{rid}]]")
        res = self.model.result(rid) or ""
        got = {k: int(v) for k, v in re.findall(r'"(started|refused)":(\d+)', res)}
        why = re.search(r'"why":"((?:[^"\\]|\\.)*)"', res)
        r = {"round": n, "viewers": viewers, "spawn_turn_s": took, "started": got.get("started"), "refused": got.get("refused"),
             "why": why.group(1) if why else "", "echo_ms": [], "echo_lost": 0}
        end = time.time() + TURN_TIMEOUT
        settled = None
        while True:
            if time.time() > end:
                self.result["stuck"] = f"round {n}: subagents or their replies didn't end in {TURN_TIMEOUT:.0f} s"
                break
            self.log.poll()
            names = [s for s in self.log.subs if s not in before]
            done = [s for s in names if self.log.subs[s].get("end")]
            if r["started"] is None or len(done) >= r["started"]:
                if self.log.main_idle():
                    settled = settled or time.time()
                    if time.time() - settled > 1.5:
                        break
                else:
                    settled = None
                time.sleep(0.05)
                continue
            e = self.echo()
            if e is None:
                r["echo_lost"] += 1
            else:
                r["echo_ms"].append(e)
            time.sleep(0.2)
        names = [s for s in self.log.subs if s not in before]
        r["sub_seconds"] = [round(self.log.subs[s]["end"] - self.log.subs[s]["start"], 3) for s in names
                            if self.log.subs[s].get("end") and self.log.subs[s].get("start")]
        r["sub_status"] = sorted({str(self.log.subs[s].get("status")) for s in names})
        fails = 0
        for k in range(r["started"] or 0):
            for step in (0, 1):
                fails += '"ok":true' not in (self.model.result(f"sub-{n}-{k}", step) or "")
        r["sub_failures"] = fails
        r["seconds"] = round((settled or time.time()) - mark, 3)
        r["warmup"] = n in (0, self.args.rounds)
        self.result["rounds"].append(r)
        self.clear()
        return r

    def phase_viewers(self, first_round):
        self.phase = "viewers"
        mark = self.term.total
        self.send("/view", lambda: "Watch:" in self.screen_since(mark))
        time.sleep(0.5)
        found = re.search(r"Watch:\s+http://127\.0\.0\.1:(\d+)/\?t=([A-Za-z0-9_-]+)", self.screen_since(mark))
        v = self.result["viewers"] = {"connected": 0}
        if not found:
            self.result["stuck"] = "no viewer address after /view"
            return
        port, key = int(found.group(1)), found.group(2)
        readers = [Viewer(port, key) for _ in range(MAX_VIEWERS - 1)]
        stalled = Viewer(port, key, read=False)
        time.sleep(1.0)
        v["connected"] = sum(1 for x in readers if x.status == 200) + 1
        v["ninth"] = refused_status(port, key)
        for n in range(first_round, first_round + self.args.rounds):
            self.burst(n, True)
        # The viewer that never reads is cut once a write to it was stuck for 15 s and another event comes.
        time.sleep(max(0.0, stalled.connected_at + 17 - time.time()))
        self.turn("One more turn. [[load:ack]]")
        time.sleep(2.0)
        self.log.poll()
        # The feed is this session's events from its start, streamed chunks too: a reader has each the log has.
        with self.log.lock:
            logged = dict(self.log.checked)
        missing = [sorted(logged[i] for i in set(logged) - x.ids) for x in readers]
        v["log_checked"] = len(logged)
        v["reader_missing"] = [m[:5] for m in missing]
        v["readers_complete"] = not any(missing) and not any(x.closed for x in readers)
        v["reader_lines"] = [x.lines for x in readers]
        v["reader_worst_lag"] = [x.worst for x in readers]
        self.result["measured"]["viewer_lag_s"] = round(max(x.lag for x in readers), 3)
        # The one that never reads is cut once a write to it has been stuck for 15 s (spec 169), so with the 7 readers
        # still connected an eighth viewer gets its slot.
        v["stuck_slot_freed"] = refused_status(port, key) == 200
        for x in readers + [stalled]:
            x.close()

    def go(self):
        os.makedirs(self.out, exist_ok=True)
        if os.listdir(self.out):
            print(f"load: {self.out} is not empty", file=sys.stderr)
            return 2
        binary = os.path.abspath(self.args.binary)
        hits = Server(("127.0.0.1", 0), Hits)
        threading.Thread(target=hits.serve_forever, daemon=True).start()
        home, ws, settings_file, settings = setup(self.out, self.args, hits.server_address[1])
        self.model = Model({"http_port": hits.server_address[1], "running": self.args.running, "extra": self.args.extra})
        settings["models"]["load"]["baseUrl"] = f"http://127.0.0.1:{self.model.port}/v1"
        with open(settings_file, "w") as f:
            json.dump(settings, f)
        jtmp = tempfile.mkdtemp(prefix="jhload-")
        argv = [binary, "--home", home, "--cwd", ws, "--mode", "auto"]
        # macOS checks a new binary the first time it runs (about 5 s); run it once so startup_s times JHarness only.
        subprocess.run([binary, "--home", home, "--version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120, check=False)
        self.start = time.time()
        self.pid, fd = pty.fork()
        if self.pid == 0:
            os.environ["TERM"] = "xterm-256color"
            os.environ["TMPDIR"] = jtmp
            os.environ.update(soak.COUNTED)
            os.execv(binary, argv)
        import fcntl
        import termios
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        self.term = soak.Terminal(fd)
        self.log = Events(os.path.join(home, ".jharness", "sessions"))
        self.stop = threading.Event()
        end = time.time() + 60
        while time.time() < end and not self.term.closed and (self.log.path is None or "/help for commands" not in self.term.tail()):
            self.log.poll()
            time.sleep(0.05)
        if self.log.path is None or self.term.closed:
            self.result["stuck"] = "no session log or prompt after 60 s"
        else:
            self.result["measured"]["startup_s"] = round(time.time() - self.start, 2)
            time.sleep(1.0)
            self.sample()
            threading.Thread(target=self.sampler, daemon=True).start()
            try:
                self.phase_mcp()
                self.phase_outputs()
                # The first round is warm-up: its subagents stay open when idle (at most 16, D-071), so the idle count
                # after it is the baseline the end is compared with.
                self.burst(0, False)
                self.phase = "idle"
                threads0, fds0 = self.idle("after the first round")
                for n in range(1, self.args.rounds):
                    self.burst(n, False)
                if not self.result.get("stuck"):
                    self.phase_viewers(self.args.rounds)
                self.phase = "end"
                threads1, fds1 = self.idle("at the end")
                self.result["measured"]["threads_left"] = threads1 - threads0
                self.result["measured"]["fds_left"] = fds1 - fds0
                self.result["idle"] = {"threads": [threads0, threads1], "fds": [fds0, fds1]}
            except Exception as e:  # noqa: BLE001 - a broken phase is a failed run, with its reason in result.json
                self.result["stuck"] = f"{type(e).__name__}: {e}"
        bursts = {"burst", "viewers"}
        if self.samples:
            self.result["measured"]["burst_memory_mb"] = round((self.peak(bursts, "memory_kb") or 0) / 1024, 1) or None
            self.result["measured"]["burst_engines_mb"] = round((self.peak(bursts, "engines_kb") or 0) / 1024, 1) or None
            self.result["measured"]["burst_threads"] = self.peak(bursts, "threads")
            self.result["peak_children"] = self.peak(bursts, "children")
        self.stop.set()
        self.finish(jtmp)
        hits.shutdown()
        self.model.close()
        shutil.rmtree(jtmp, ignore_errors=True)
        with open(os.path.join(self.out, "transcript.txt"), "w") as f:
            f.write(self.term.tail()[-200000:])
        return report(self.out, self.result)

    def finish(self, jtmp):
        self.log.poll()
        self.term.write(b"\x15")
        time.sleep(0.3)
        self.term.write(b"\x04")
        exit_code = None
        end = time.time() + 30
        while time.time() < end:
            done, status = os.waitpid(self.pid, os.WNOHANG)
            if done:
                exit_code = os.waitstatus_to_exitcode(status)
                break
            time.sleep(0.1)
        if exit_code is None:
            self.result["stuck"] = (self.result.get("stuck") or "") + " / no exit 30 s after Ctrl-D"
            os.kill(self.pid, signal.SIGKILL)
            os.waitpid(self.pid, 0)
        self.result["exit_code"] = exit_code
        time.sleep(2.0)
        self.log.poll()
        table = soak.proc_table()
        self.result["leftover_processes"] = sorted(p for p, st in self.seen.items() if p in table and table[p][1] == st)
        self.result["leftover_tmp"] = soak.temp_left(jtmp, self.log.tmp)
        self.result.update({
            "sub_http_hits": Hits.count, "model_errors": self.log.model_errors, "model_retries": self.log.model_retries, "errors": (self.log.errors + self.model.errors)[:20],
            "plugins": {"ran": self.log.plugins_ran, "failed": self.log.plugins_failed[:10], "off": self.log.plugins_off[:10],
                        "limited": len(self.log.plugins_limited)},
            "slow_echoes": self.slow[:20],
            "model_requests": len(self.model.requests), "log_lines": self.log.lines, "log": self.log.path,
            "seconds": round(time.time() - self.start, 1)})


def report(out, result):
    verdict = analyze(result)
    result["verdict"] = verdict
    with open(os.path.join(out, "result.json"), "w") as f:
        json.dump(result, f, indent=1)
    text = summary(verdict, result)
    with open(os.path.join(out, "summary.md"), "w") as f:
        f.write(text)
    print(text)
    print(f"load: {'pass' if verdict['pass'] else 'FAIL'}; results in {out}")
    return 0 if verdict["pass"] else 1


def main(argv=None):
    p = argparse.ArgumentParser(prog="load.py", description="Load test for the jharness binary (spec 169).")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run the load test")
    r.add_argument("binary")
    r.add_argument("--rounds", type=int, default=3, help="burst rounds without and then with viewers (default 3 each)")
    r.add_argument("--running", type=int, default=16, help="agent.subagentsRunning, 1 to 16 (default 16, the most)")
    r.add_argument("--extra", type=int, default=2, help="subagents started past the limit, to be refused (default 2)")
    r.add_argument("--tools", type=int, default=500, help="extra tools on the MCP server (default 500)")
    r.add_argument("--plugins", type=int, default=5, help="plugins following every event (default 5)")
    r.add_argument("--out", help="an empty or new folder for the results (default: a new temporary one)")
    a = sub.add_parser("analyze", help="the verdict again from a run's folder")
    a.add_argument("dir")
    args = p.parse_args(argv)
    if args.cmd == "analyze":
        with open(os.path.join(args.dir, "result.json")) as f:
            return report(args.dir, json.load(f))
    if args.rounds < 2 or not 1 <= args.running <= 16 or args.extra < 1 or args.tools < 1 or args.plugins < 0:
        p.error("--rounds at least 2, --running 1 to 16, --extra and --tools at least 1")
    random.seed(169)
    return Run(args).go()


if __name__ == "__main__":
    sys.exit(main())
