#!/usr/bin/env python3
"""Differential tests: the same recorded session through two JHarness builds; the event streams must match (spec 170, D-206).

Usage:
  differential.py run (--binary BINARY | --jvm CLASSPATH) --out DIR [--no-tui]
  differential.py compare A B [--pair runtime|os|repeat] [--allow FILE] [--summary FILE] [--names A,B]
  differential.py jvm-vs-native BINARY [--classpath CP | --deps-file FILE] [--out DIR] [--no-tui] [--summary FILE]
  differential.py classpath
  differential.py fixture --binary BINARY --out FILE [--mode MODE]

`run` sets up a fixed home and git workspace, starts a local HTTP server and runs a fixed list of scenarios with
recorded model replies (--replay): file operations, rg, git, api.http through the egress proxy, a subagent, an MCP
tool, a hook, a custom agent, JS errors and sandbox limits, each as a headless -p run; then a TUI session in a
pseudo-terminal with the example plugin (plugins don't load in -p). It writes the session logs and DIR/stream.jsonl:
every run's events, normalised (NORMALISE below) and grouped by run and agent, then each run's exit code, stdout and
`jharness log last` text.

`compare` diffs two streams after masking the allow-list's fields for the pair (scripts/differential-allow.json, one
reason per entry) and names the first differing event and its fields. `jvm-vs-native` runs both builds and compares
them; without --classpath it asks Maven for the CLI's class path (`classpath` prints it). Exit code: 0 match, 1
difference or a failed run, 2 usage error.
"""
import argparse
import difflib
import fcntl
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
import termios
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
ALLOW = os.path.join(HERE, "differential-allow.json")
RUN_TIMEOUT = 180
MAIN = "dev.jharness.cli.Main"

# Envelope and body fields whose values differ between any two runs of the same build. Dropped: the event id and time;
# replaced by a placeholder: durations, process ids, ports, sizes that depend on the clock or the build.
DROP = {"id", "ts"}
VOLATILE = re.compile(r"^(duration|durationMs|\w*Ms|\w*Millis|\w*Nanos|elapsed\w*|pid|startedAt|endedAt|at)$")
# Configured limits end in Ms too, but they are what a build must read the same: never a placeholder.
LIMIT = re.compile(r"(?i)(timeout|limit|max|min|wallclock|interval|budget|deadline)")
HASH = re.compile(r"\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b")
# A short hash with no letter or no digit, where git prints one: "[main 1234567] message", a oneline log's
# "1234567 message". Spec 202: CI's commit came out as "ecdadba", letters only, about one commit in a thousand.
DIGIT_HASH = re.compile(r"(?m)(?<=\[main )[0-9a-f]{7,12}\b|^[0-9a-f]{7,12}(?= )")
LOG_TIME = re.compile(r"\b\d\d:\d\d(:\d\d)?\b")
ISO_TIME = re.compile(r"\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z\b")
SESSION = re.compile(r"\bs-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-z]+\b")
JTMP_CHILD = re.compile(r"jharness-\d+")
DURATION_TEXT = re.compile(r"(?<!limit of )\b\d+(\.\d+)? ?(ms|s)\b")
SESSION_DIR = re.compile(r"(?<=sessions/)[^/\s\"]+(?=/)")
# rg --json's timings, inside a process's output.
RG_TIMES = re.compile(r'"(secs|nanos)":\d+|"human":"[0-9.]+s"')
LOG_VOLATILE = re.compile(r"\b(\w*Ms|\w*Millis|pid|port)=\d+")
# What a sandbox limit measured when it stopped a run: the limit itself stays.
LIMIT_MEASURED = re.compile(r"(Time executed |Current memory at least )\d+")
DATE = re.compile(r"\b\d{4}-\d\d-\d\d\b")


# ---------------------------------------------------------------- normalising (tested by differential-test.py)

class Normaliser:
    """Replaces what legitimately differs between runs: paths of this run's folders, session ids (numbered in order of
    appearance), commit hashes, times, durations, process ids and the local server's port."""

    def __init__(self, paths, port=None):
        # Longest first, so a folder inside another is replaced by its own name.
        self.paths = sorted(((p, name) for p, name in paths.items() if p), key=lambda x: -len(x[0]))
        self.port = str(port) if port else None
        self.sessions = {}

    def session(self, sid):
        if sid not in self.sessions:
            self.sessions[sid] = f"<S{len(self.sessions) + 1}>"
        return self.sessions[sid]

    def text(self, s):
        for p, name in self.paths:
            s = s.replace(p, name)
        s = SESSION.sub(lambda m: self.session(m.group()), s)
        s = SESSION_DIR.sub("<DIR>", s)
        s = JTMP_CHILD.sub("jharness-<N>", s)
        s = ISO_TIME.sub("<TIME>", s)
        s = LIMIT_MEASURED.sub(lambda m: m.group(1) + "<N>", s)
        s = HASH.sub("<HASH>", s)
        s = DIGIT_HASH.sub("<HASH>", s)
        s = RG_TIMES.sub(lambda m: f'"{m.group(1) or "human"}":"<N>"', s)
        if self.port:
            s = re.sub(r"(?<=:)" + re.escape(self.port) + r"\b", "<PORT>", s)
        return s

    def value(self, key, v):
        if isinstance(v, dict):
            return {k: self.value(k, x) for k, x in v.items()}
        if isinstance(v, list):
            return [self.value(key, x) for x in v]
        if isinstance(v, bool) or v is None:
            return v
        if isinstance(v, (int, float)) and key == "port":
            return "<PORT>" if self.port and str(v) == self.port else v
        if isinstance(v, (int, float)) and key and VOLATILE.match(key) and not LIMIT.search(key):
            return "<N>"
        if isinstance(v, str):
            inner = self.json_text(key, v)
            return self.text(v) if inner is None else inner
        return v

    def json_text(self, key, s):
        """A string that is JSON text (a custom.result's value): normalised as JSON, since its lines are separated by
        escaped newlines that the line patterns can't see."""
        if s[:1] not in ("[", "{"):
            return None
        try:
            parsed = json.loads(s)
        except ValueError:
            return None
        normalised = self.value(key, parsed)
        # Re-encoded only when something was replaced, so escaping stays compared as written otherwise.
        return s if normalised == parsed else json.dumps(normalised, ensure_ascii=False, separators=(",", ":"))

    def event(self, e):
        """The envelope's id and time differ every run; ids inside the body are the build's and stay."""
        return self.value(None, {k: x for k, x in e.items() if k not in DROP})

    def screen(self, s):
        """Text for people (stdout, `jharness log`): also times of day and durations."""
        s = self.text(s)
        s = LOG_TIME.sub("<HH:MM>", s)
        s = DATE.sub("<DATE>", s)
        s = LOG_VOLATILE.sub(lambda m: m.group(1) + "=<N>", s)
        return DURATION_TEXT.sub("<DUR>", s)


def read_jsonl(path, offset=0):
    out = []
    with open(path, encoding="utf-8") as f:
        f.seek(offset)
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except ValueError:
                    out.append({"type": "unparsable", "line": line})
    return out


def group(run, events, by_turn=False):
    """One run's events, agent by agent (main first, then by name); each agent's own events keep their order. Agents
    run on their own threads (a plugin, a background subagent), so only the order within an agent is compared. With
    by_turn (the TUI, whose status line, git watch and input threads log as main too) each agent's events are sorted
    within a turn, so a turn's events are compared as a set."""
    agents, by = [], {}
    for e in events:
        a = e.get("agent", "")
        if a not in by:
            agents.append(a)
            by[a] = []
        by[a].append(e)
    out = []
    for a in sorted(agents, key=lambda x: (x != "main", x)):
        if by_turn:
            by[a].sort(key=lambda e: (e.get("turn", 0) if isinstance(e.get("turn"), int) else 0, json.dumps(e, sort_keys=True)))
        for i, e in enumerate(by[a]):
            out.append({"run": run, "agent": a, "n": i, "event": e})
    return out


# ---------------------------------------------------------------- comparing (tested by differential-test.py)

def load_allow(path, pair):
    with open(path, encoding="utf-8") as f:
        entries = json.load(f)["entries"]
    for e in entries:
        if not e.get("reason") or not e.get("type") or not e.get("pairs"):
            raise ValueError(f"{path}: every entry needs type, pairs and reason: {e}")
    return [e for e in entries if pair in e["pairs"]]


def type_matches(pattern, t):
    return t == pattern or (pattern.endswith("*") and str(t).startswith(pattern[:-1]))


def mask(record, allow):
    """The record with the allow-list's fields set to "<allowed>"; None when an entry drops the whole event."""
    e = record["event"]
    # The view's copy of an event carries it under data: the same entries apply to it as to the event itself.
    if e.get("type") == "view.event" and isinstance(e.get("data"), dict) and "type" in e["data"]:
        inner = mask(dict(record, agent=e["data"].get("agent", record["agent"]), event=e["data"]), allow)
        if inner is None:
            return None
        e = dict(e, data=inner["event"])
    for a in allow:
        if not type_matches(a["type"], e.get("type")):
            continue
        if a.get("agent") and a["agent"] != record["agent"]:
            continue
        if a.get("run") and a["run"] != record["run"]:
            continue
        if any(e.get(k) != v for k, v in a.get("where", {}).items()):
            continue
        if a.get("match") and not re.search(a["match"], json.dumps(e, sort_keys=True)):
            continue
        field = a.get("field", "*")
        if field == "*":
            return None
        e = json.loads(json.dumps(e))
        node, parts = e, field.split(".")
        for p in parts[:-1]:
            node = node.get(p) if isinstance(node, dict) else None
        if isinstance(node, dict) and parts[-1] in node:
            node[parts[-1]] = "<allowed>"
    return dict(record, event=e)


def fields_differ(a, b, prefix=""):
    if isinstance(a, dict) and isinstance(b, dict):
        out = []
        for k in list(a) + [k for k in b if k not in a]:
            out += fields_differ(a.get(k, "<missing>"), b.get(k, "<missing>"), prefix + k + ".")
        return out
    return [] if a == b else [(prefix.rstrip(".") or "(value)", a, b)]


def key(r):
    return (r["run"], r["agent"], r["n"])


def compare(a, b, allow):
    """The first difference between two streams, or None. Records are matched by run, agent and position."""
    ma = [m for m in (mask(r, allow) for r in a) if m]
    mb = [m for m in (mask(r, allow) for r in b) if m]
    # Number each agent's events again after dropping, so a dropped event doesn't shift the rest.
    for recs in (ma, mb):
        seen = {}
        for r in recs:
            k = (r["run"], r["agent"])
            r["n"] = seen.get(k, 0)
            seen[k] = r["n"] + 1
    ia = {key(r): r for r in ma}
    ib = {key(r): r for r in mb}
    order = [key(r) for r in ma] + [key(r) for r in mb if key(r) not in ia]
    for i, k in enumerate(order):
        ra, rb = ia.get(k), ib.get(k)
        if ra and rb and ra["event"] == rb["event"]:
            continue
        where = f"run {k[0]}, agent {k[1] or '-'}, event {k[2]}"
        if not rb:
            return {"index": i, "where": where, "type": ra["event"].get("type"), "only": "A", "event": ra["event"]}
        if not ra:
            return {"index": i, "where": where, "type": rb["event"].get("type"), "only": "B", "event": rb["event"]}
        return {"index": i, "where": where, "type": ra["event"].get("type") + ("" if ra["event"].get("type") == rb["event"].get("type")
                else " / " + str(rb["event"].get("type"))), "fields": fields_differ(ra["event"], rb["event"])}
    return None


def describe(d, name_a="A", name_b="B"):
    if d is None:
        return "The streams match."
    lines = [f"First difference: {d['where']} ({d['type']})."]
    if "only" in d:
        lines.append(f"Only in {name_a if d['only'] == 'A' else name_b}: {json.dumps(d['event'])[:2000]}")
    for f, va, vb in d.get("fields", [])[:20]:
        if isinstance(va, str) and isinstance(vb, str) and "\n" in va + vb:
            diff = "\n".join(difflib.unified_diff(va.splitlines(), vb.splitlines(), name_a, name_b, lineterm="", n=1))
            lines.append(f"- `{f}`:\n```\n{diff[:4000]}\n```")
        else:
            lines.append(f"- `{f}`: {name_a} {json.dumps(va)[:600]}, {name_b} {json.dumps(vb)[:600]}")
    return "\n".join(lines)


# ---------------------------------------------------------------- the session

def js(code):
    return {"reply": "```js\n" + code + "\n```"}


def res(body):
    """A step whose function body returns its result; the result goes into the log as a custom.result event, since the
    log has no step results of its own."""
    return js("const out = (() => {\n" + body + "\n})();\napi.emit({type: \"custom.result\", value: JSON.stringify(out)});\nout")


def text(t):
    return {"reply": t}


def scenarios(port):
    """(name, home, prompt, replies, extra arguments). Each is one headless run; they share a workspace in order."""
    deep = "[" * 300 + "]" * 300
    return [
        ("files", "home", "files", [res(
            'api.writeFile("notes/a.txt", "alpha\\nbeta\\n"); api.editFile("notes/a.txt", "beta", "gamma");\n'
            'api.moveFile("notes/a.txt", "notes/b.txt"); api.writeFile("notes/c.txt", "gamma ray\\n");\n'
            'const l = JSON.parse(api.listFiles({path: "notes"})); const g = JSON.parse(api.grep({pattern: "gamma", path: "notes"}));\n'
            'const s = JSON.parse(api.stat("notes/b.txt")); api.deleteFile("notes/c.txt");\n'
            'const r = JSON.parse(api.readBytes("cp1252.txt", {encoding: "windows-1252"}));\n'
            'const h = JSON.parse(api.readBytes("cp1252.txt", {offset: 3, length: 1, encoding: "hex"}));\n'
            'return {list: l, grep: g, size: s.size, text: api.readFile("notes/b.txt"), cp: r.content, hex: h.content};'),
            text("Files done.")], ["--mode", "auto"]),
        ("git", "home", "git", [res(
            'const a = JSON.parse(api.git({op: "add", paths: ["notes"]})); const c = JSON.parse(api.git({op: "commit", message: "notes"}));\n'
            'const s = JSON.parse(api.git({op: "status"})); const l = JSON.parse(api.git({op: "log", max: 3, oneline: true}));\n'
            'const d = JSON.parse(api.git({op: "diff", rev: "HEAD~1", stat: true}));\n'
            'return [a.exitCode, c.exitCode, s.output, l.output, d.output];'), text("Git done.")], ["--mode", "auto"]),
        ("http", "home", "http", [res(
            f'const r = JSON.parse(api.http("http://127.0.0.1:{port}/diff/1"));\n'
            'let refused; try { api.http("http://127.0.0.1:1/never"); } catch (e) { refused = e.message; }\n'
            'return {status: r.status, body: r.body, refused};'), text("HTTP done.")], ["--mode", "auto"]),
        ("subagent", "home", "delegate", [res('return JSON.parse(api.spawnAgent("read README.md"));'),
            res('return api.readFile("README.md");'), text("README read."), text("Subagent done.")], []),
        ("mcp", "home-mcp", "mcp", [res(
            'const l = JSON.parse(api.mcp({list: true}));\n'
            'const r = JSON.parse(api.mcp({server: "fake", tool: "add", input: {a: 2, b: 3}}));\n'
            'return {list: l, add: r};'), text("MCP done.")], ["--mode", "auto"]),
        ("hooks", "home-hooks", "hooks", [res(
            'try { api.writeFile("package-lock.json", "{}"); return "written"; } catch (e) { return e.message; }'), text("Hook done.")], []),
        ("agent", "home-agent", "review", [js('typeof changedFiles + " " + api.readFile("README.md")'),
            js('api.writeFile("README.md", "x")'), text("Reviewed.")], ["--agent", "reviewer"]),
        ("errors", "home", "errors", [js('throw new Error("planned failure")'), js('const x = ;'), js('undefined.field'),
            js('JSON.parse("{not json")'), js('api.readFile("no/such/file.txt")'), js('api.writeFile("../outside.txt", "x")'),
            js('api.nothing()'), js('api.readFile({path: 42})'), js('new Array(-1)'), text("Errors done.")], ["--mode", "auto"]),
        # Spec 202: the heap step fills 4 MB arrays, so it passes 64 MB in a few steps; strings of 64 KB grew so slowly
        # that on a slow runner the 2 s CPU limit came first, and the two builds named different limits.
        ("limits", "home-limits", "limits", [js('while (true) {}'), js('const a = []; while (true) a.push(new Array(1 << 20).fill(1));'),
            js(deep), js('for (let i = 0; i < 20000; i++) console.log("line " + i); "printed"'),
            text("Limits done.")], ["--mode", "auto"]),
        ("models", "home", "lists", [res(
            'return {models: JSON.parse(api.models()), tools: JSON.parse(api.tools()), help: api.help("readFile"), mcp: api.help("mcp")};'),
            text("Listed.")], []),
        ("resume", "home", "what was listed?", [text("Models, tools and help.")], ["--resume"]),
        ("output", "home", "json", [res('return 6 * 7;'), text("Forty-two.")], ["--output", "json"]),
    ]


# Scenarios whose `jharness log last` text is compared too (each is another start of the build).
LOGGED = {"files", "subagent", "mcp", "errors", "limits"}
# Commands run once after the scenarios, in the home named.
COMMANDS = [("home", ["--version"]), ("home", ["log"]), ("home", ["usage", "--json"]), ("home", ["tools"])]


class Hits(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"path": self.path}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def write_json(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(value, f)


def setup(out, port):
    ws = os.path.join(out, "ws")
    os.makedirs(os.path.join(ws, "mcp"))
    for c in (["init", "-q", "-b", "main"], ["config", "user.email", "diff@example.invalid"], ["config", "user.name", "diff"],
              ["config", "commit.gpgsign", "false"]):
        subprocess.run(["git", "-C", ws, *c], check=True)
    with open(os.path.join(ws, "README.md"), "w") as f:
        f.write("differential\n")
    with open(os.path.join(ws, "cp1252.txt"), "wb") as f:
        f.write(b"caf\xe9 \x80\n")
    subprocess.run(["git", "-C", ws, "add", "README.md", "cp1252.txt"], check=True)
    env = dict(os.environ, GIT_AUTHOR_DATE="2026-01-01T00:00:00Z", GIT_COMMITTER_DATE="2026-01-01T00:00:00Z")
    subprocess.run(["git", "-C", ws, "commit", "-q", "-m", "start"], check=True, env=env)
    mcp = os.path.join(ws, "mcp", "fake_mcp_server.py")
    shutil.copyfile(os.path.join(REPO, "jharness-agent", "src", "test", "resources", "fake_mcp_server.py"), mcp)
    real_ws = os.path.realpath(ws)
    for name in ("home", "home-mcp", "home-hooks", "home-agent", "home-limits", "home-tui"):
        jh = os.path.join(out, name, ".jharness")
        os.makedirs(jh)
        with open(os.path.join(jh, "network.rules"), "w") as f:
            f.write(f"allow 127.0.0.1:{port}\n")
        write_json(os.path.join(jh, "trusted.json"), {"projects": {real_ws: {"trusted": True}}})
    write_json(os.path.join(out, "home-mcp", ".jharness", "settings.json"),
               {"mcp": {"servers": {"fake": {"command": "python3", "args": ["-I", mcp]}}}})
    os.makedirs(os.path.join(out, "home-hooks", ".jharness", "hooks"))
    shutil.copyfile(os.path.join(REPO, "examples", ".jharness", "hooks", "guard.js"), os.path.join(out, "home-hooks", ".jharness", "hooks", "guard.js"))
    shutil.copytree(os.path.join(REPO, "examples", ".jharness", "agents"), os.path.join(out, "home-agent", ".jharness", "agents"))
    write_json(os.path.join(out, "home-limits", ".jharness", "settings.json"),
               {"sandbox": {"main": {"sandbox.MaxCPUTime": "2s", "sandbox.MaxHeapMemory": "64MB", "sandbox.MaxOutputStreamSize": "4KB"}}})
    shutil.copytree(os.path.join(REPO, "examples", ".jharness", "plugins", "changes"), os.path.join(out, "home-tui", ".jharness", "plugins", "changes"))
    return ws


def launcher(args, jtmp):
    if args.binary:
        return [os.path.abspath(args.binary), f"-Djava.io.tmpdir={jtmp}"]
    java = os.path.join(os.environ.get("JAVA_HOME", ""), "bin", "java") if os.environ.get("JAVA_HOME") else "java"
    return [java, f"-Djava.io.tmpdir={jtmp}", "--enable-native-access=ALL-UNNAMED", "--sun-misc-unsafe-memory-access=allow", "-cp", args.jvm, MAIN]


def session_logs(home):
    root = os.path.join(home, ".jharness", "sessions")
    found = [os.path.join(r, f) for r, _, fs in os.walk(root) for f in fs if f.endswith(".jsonl")] if os.path.isdir(root) else []
    return sorted(found, key=os.path.getmtime)


def child_env(jtmp):
    env = {k: v for k, v in os.environ.items() if not k.startswith("JHARNESS_")}
    env.update({"TMPDIR": jtmp, "TERM": "dumb", "NO_COLOR": "1", "LC_ALL": "C.UTF-8", "TZ": "UTC"})
    return env


def run_tui(cmd, home, ws, replay, jtmp, timeout=90):
    """The TUI with the example plugin: two turns that each write a file, waiting after each for the plugin's event."""
    pid, fd = pty.fork()
    if pid == 0:
        env = child_env(jtmp)
        env["TERM"] = "xterm-256color"
        os.execvpe(cmd[0], cmd + ["--home", home, "--cwd", ws, "--replay", replay, "--mode", "auto"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    buf = bytearray()
    lock = threading.Lock()

    def reader():
        while True:
            try:
                r, _, _ = select.select([fd], [], [], 0.1)
                if r:
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        return
                    with lock:
                        buf.extend(chunk)
            except OSError:
                return
    threading.Thread(target=reader, daemon=True).start()

    def log_events():
        logs = session_logs(home)
        return read_jsonl(logs[-1]) if logs else []

    def wait(pred, seconds):
        end = time.time() + seconds
        while time.time() < end:
            if pred(log_events()):
                return True
            time.sleep(0.1)
        return False

    def count(evs, t, agent=None):
        return sum(1 for e in evs if e.get("type") == t and (agent is None or e.get("agent") == agent))

    ok = wait(lambda evs: count(evs, "plugin.started") >= 1 or count(evs, "plugins.loaded") >= 1, 60)
    end = time.time() + 30
    while time.time() < end and b"/help for commands" not in bytes(buf):
        time.sleep(0.1)
    for i in range(2):
        if not ok:
            break
        time.sleep(0.5)
        os.write(fd, f"write file {i}".encode() + b"\r")
        # Spec 202: and for that turn's display. Displays are held to one a second, so a turn sent before the last one was
        # shown got it merged into its own, or shown in its turn: a run faster than the other had one display fewer.
        ok = wait(lambda evs, n=i + 1: count(evs, "turn.completed", "main") >= n, timeout) and \
            wait(lambda evs, n=i + 1: count(evs, "plugin.changes.count") >= n, 20) and \
            wait(lambda evs, n=i + 2: count(evs, "plugins.display") >= n, 20)
    # Plugin displays are coalesced to one a second: wait until the log has been quiet for 2 s.
    logs, size, quiet = session_logs(home), -1, time.time()
    while ok and logs and time.time() - quiet < 2 and time.time() < end + 60:
        now = os.path.getsize(logs[-1])
        if now != size:
            size, quiet = now, time.time()
        time.sleep(0.1)
    os.write(fd, b"\x15")
    time.sleep(0.3)
    os.write(fd, b"\x04")
    code = None
    end = time.time() + 30
    while time.time() < end:
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            code = os.waitstatus_to_exitcode(status)
            break
        time.sleep(0.1)
    if code is None:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    return code if ok else -1


def view(cmd, home, ws, jtmp, norm, failures):
    """`jharness view` of the last session: the page and every file it links, by digest (resources a native image
    lacks show here), and the events it streams."""
    import hashlib
    import urllib.request
    p = subprocess.Popen(cmd + ["view", "--home", home, "--cwd", ws], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                         env=child_env(jtmp), stdin=subprocess.DEVNULL)
    records, url, end = [], None, time.time() + 60
    try:
        while time.time() < end and url is None:
            line = p.stdout.readline()
            if not line:
                break
            m = re.match(r"Open (http\S+)", line)
            url = m.group(1) if m else None
        if not url:
            failures.append("view: no URL")
            return records
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        base, token = url.split("/?t=")[0], url.split("t=")[1]
        page = opener.open(url, timeout=10).read()
        links = re.findall(rb'(?:src|href)="([^"]+)"', page)
        files = [("/", page)] + [(link.decode(), opener.open(base + "/" + link.decode(), timeout=10).read())
                                 for link in links if not link.startswith(b"data:")]
        for i, (name, body) in enumerate(files):
            records.append({"run": "view", "agent": "-", "n": i, "event": {"type": "view.file", "name": norm.text(name.replace(token, "<TOKEN>")),
                            "bytes": len(body), "sha256": hashlib.sha256(body.replace(token.encode(), b"<TOKEN>")).hexdigest()}})
        try:
            with opener.open(base + "/events?t=" + token, timeout=3) as r:
                data = b""
                while not data.count(b"\n\n") >= 5:
                    chunk = r.read1(65536)
                    if not chunk:
                        break
                    data += chunk
        except OSError:
            pass
        for i, block in enumerate(data.split(b"\n\n")[:5]):
            line = block.decode("utf-8", "replace").removeprefix("data: ")
            try:
                ev = norm.event(json.loads(line))
            except ValueError:
                ev = norm.text(line)
            records.append({"run": "view", "agent": "events", "n": i, "event": {"type": "view.event", "data": ev}})
    finally:
        p.kill()
        p.wait()
    return records


def run(args):
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    if os.listdir(out):
        print(f"differential: {out} is not empty", file=sys.stderr)
        return 2
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Hits)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    ws = setup(out, port)
    # A short private java.io.tmpdir: the session folder and its proxy socket land there (and stay under 104 bytes).
    jtmp = tempfile.mkdtemp(prefix="jhdiff-")
    cmd = launcher(args, jtmp)
    norm = Normaliser({out: "<OUT>", os.path.realpath(out): "<OUT>", jtmp: "<JTMP>", os.path.realpath(jtmp): "<JTMP>",
                       os.path.expanduser("~"): "<USERHOME>", REPO: "<REPO>"}, port)
    stream, failures, started = [], [], time.time()
    for name, home, prompt, replies, extra in scenarios(port):
        h = os.path.join(out, home)
        replay = os.path.join(out, f"replay-{name}.jsonl")
        with open(replay, "w") as f:
            f.writelines(json.dumps(r) + "\n" for r in replies)
        before = {x: os.path.getsize(x) for x in session_logs(h)}
        t0 = time.time()
        p = subprocess.run(cmd + ["--home", h, "--cwd", ws, "--replay", replay, *extra, "-p", prompt], check=False, capture_output=True,
                           text=True, timeout=RUN_TIMEOUT, env=child_env(jtmp), stdin=subprocess.DEVNULL)
        # A new session's log, or the lines a resumed one added.
        grown = [x for x in session_logs(h) if os.path.getsize(x) != before.get(x, 0)]
        events = read_jsonl(grown[-1], before.get(grown[-1], 0)) if grown else []
        for e in events:
            norm.session(e.get("session", ""))
        stream += group(name, [norm.event(e) for e in events])
        try:
            stdout = norm.event(json.loads(p.stdout))
        except ValueError:
            stdout = norm.screen(p.stdout)
        stream.append({"run": name, "agent": "-", "n": 0, "event": {"type": "run.exit", "exitCode": p.returncode, "stdout": stdout}})
        if name in LOGGED:
            # `jharness log last`, a record per line, so the allow-list can mask one line.
            lg = subprocess.run(cmd + ["log", "--home", h, "--cwd", ws, "last"], check=False, capture_output=True, text=True, timeout=RUN_TIMEOUT,
                                env=child_env(jtmp), stdin=subprocess.DEVNULL)
            stream += [{"run": name, "agent": "log", "n": i, "event": {"type": "log.line", "text": line}}
                       for i, line in enumerate(norm.screen(lg.stdout).splitlines() + [f"exit {lg.returncode}"])]
        print(f"differential: {name}: exit {p.returncode}, {len(events)} events, {time.time() - t0:.1f} s", flush=True)
        if not events:
            failures.append(f"{name}: no session log (exit {p.returncode}): {p.stderr[-2000:]}")
    t0 = time.time()
    for i, (home, argv) in enumerate(COMMANDS):
        c = subprocess.run(cmd + argv + ["--home", os.path.join(out, home), "--cwd", ws] if argv[0] != "--version" else cmd + argv,
                           check=False, capture_output=True, text=True, timeout=RUN_TIMEOUT, env=child_env(jtmp), stdin=subprocess.DEVNULL)
        stream.append({"run": "commands", "agent": "-", "n": i, "event": {"type": "command.output", "args": argv, "exitCode": c.returncode,
                       "stdout": norm.screen(c.stdout), "stderr": norm.screen(c.stderr)}})
    stream += view(cmd, os.path.join(out, "home"), ws, jtmp, norm, failures)
    print(f"differential: commands and view: {time.time() - t0:.1f} s", flush=True)
    if not args.no_tui:
        h = os.path.join(out, "home-tui")
        replay = os.path.join(out, "replay-tui.jsonl")
        with open(replay, "w") as f:
            for i in range(2):
                f.write(json.dumps(js(f'api.writeFile("tui/{i}.txt", "turn {i}")')) + "\n" + json.dumps(text(f"Wrote {i}.")) + "\n")
        t0 = time.time()
        code = run_tui(cmd, h, ws, replay, jtmp)
        logs = session_logs(h)
        events = read_jsonl(logs[-1]) if logs else []
        for e in events:
            norm.session(e.get("session", ""))
        stream += group("tui", [norm.event(e) for e in events], by_turn=True)
        stream.append({"run": "tui", "agent": "-", "n": 0, "event": {"type": "run.exit", "exitCode": code}})
        print(f"differential: tui: exit {code}, {len(events)} events, {time.time() - t0:.1f} s", flush=True)
        if code != 0:
            failures.append(f"tui: exit {code} (-1: a turn or the plugin's event didn't come)")
    server.shutdown()
    shutil.rmtree(jtmp, ignore_errors=True)
    with open(os.path.join(out, "stream.jsonl"), "w", encoding="utf-8") as f:
        f.writelines(json.dumps(r, sort_keys=True) + "\n" for r in stream)
    write_json(os.path.join(out, "run.json"), {"command": cmd[:1], "platform": f"{sys.platform}-{os.uname().machine}",
                                               "seconds": round(time.time() - started, 1), "failures": failures})
    for f in failures:
        print(f"differential: FAILED {f}", file=sys.stderr)
    print(f"differential: {len(stream)} records in {os.path.join(out, 'stream.jsonl')} ({time.time() - started:.0f} s)")
    return 1 if failures else 0


def fixture(args):
    """One broad session in a single log, by any build (an old release's binary too), with this machine's paths, the
    port and the temporary folder replaced, for jharness-cli's golden test of old session logs (spec 170)."""
    out = tempfile.mkdtemp(prefix="jhfix-")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Hits)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    ws = setup(out, port)
    jtmp = tempfile.mkdtemp(prefix="jhfix-")
    home = os.path.join(out, "home-mcp")
    shutil.copytree(os.path.join(out, "home-hooks", ".jharness", "hooks"), os.path.join(home, ".jharness", "hooks"))
    replies = [js('api.writeFile("notes/a.txt", "alpha\\nbeta\\n"); api.editFile("notes/a.txt", "beta", "gamma");\n'
                  'JSON.parse(api.grep({pattern: "gamma", path: "notes"})).matches.length + " " + api.readFile("notes/a.txt")'),
               js('api.git({op: "add", paths: ["notes"]}); api.git({op: "commit", message: "notes"}); api.git({op: "status"})'),
               js(f'api.http("http://127.0.0.1:{port}/fixture")'),
               js('JSON.parse(api.spawnAgent("read README.md")).reply'), js('api.readFile("README.md")'), text("It says differential."),
               js('api.mcp({server: "fake", tool: "add", input: {a: 2, b: 3}})'),
               js('try { api.writeFile("package-lock.json", "{}"); } catch (e) { e.message }'),
               js('throw new Error("planned failure")'), text("Done."), text("No tests to run."), text("Done.")]
    replay = os.path.join(out, "replay.jsonl")
    with open(replay, "w") as f:
        f.writelines(json.dumps(r) + "\n" for r in replies)
    cmd = [os.path.abspath(args.binary), f"-Djava.io.tmpdir={jtmp}"]
    p = subprocess.run(cmd + ["--home", home, "--cwd", ws, "--replay", replay, "--mode", args.mode, "-p", "a broad session"], check=False,
                       capture_output=True, text=True, timeout=RUN_TIMEOUT, env=child_env(jtmp), stdin=subprocess.DEVNULL)
    server.shutdown()
    logs = session_logs(home)
    if not logs:
        print(f"differential: no session log (exit {p.returncode}): {p.stderr[-2000:]}", file=sys.stderr)
        return 1
    with open(logs[-1], encoding="utf-8") as f:
        data = f.read()
    for path, name in sorted({os.path.realpath(ws): "/home/user/shop", ws: "/home/user/shop", os.path.realpath(home): "/home/user",
                              home: "/home/user", os.path.realpath(jtmp): "/tmp", jtmp: "/tmp",
                              os.path.realpath(out): "/home/user/work", out: "/home/user/work"}.items(), key=lambda x: -len(x[0])):
        data = data.replace(path, name)
    data = re.sub(r"(?<=127\.0\.0\.1:)" + str(port) + r"\b", "8123", data)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(data)
    shutil.rmtree(out, ignore_errors=True)
    shutil.rmtree(jtmp, ignore_errors=True)
    print(f"differential: {data.count(chr(10))} events from {args.binary} in {args.out}")
    return 0


def do_compare(a, b, pair, allow_file, summary_file=None, names=("A", "B")):
    d = compare(read_jsonl(a), read_jsonl(b), load_allow(allow_file, pair))
    msg = describe(d, *names)
    head = f"## Differential test ({pair}): {'match' if d is None else 'DIFFERENT'}\n\n{names[0]}: `{a}`\n{names[1]}: `{b}`\n\n"
    print(head + msg)
    if summary_file:
        with open(summary_file, "a", encoding="utf-8") as f:
            f.write(head + msg + "\n")
    return 0 if d is None else 1


def classpath():
    """The CLI's runtime class path from Maven: its own classes and every dependency (reactor modules as target/classes)."""
    with tempfile.TemporaryDirectory() as t:
        cp = os.path.join(t, "cp.txt")
        subprocess.run(["mvn", "-q", "-B", "-ntp", "-pl", "jharness-cli", "-am", "compile",
                        "org.apache.maven.plugins:maven-dependency-plugin:build-classpath",
                        "-Dmdep.includeScope=runtime", f"-Dmdep.outputFile={cp}", "-Dcheckstyle.skip", "-Dspotbugs.skip"],
                       cwd=REPO, check=True)
        with open(cp) as f:
            deps = f.read().strip()
    return os.path.join(REPO, "jharness-cli", "target", "classes") + os.pathsep + deps


def main(argv=None):
    p = argparse.ArgumentParser(prog="differential.py", description="Differential tests for JHarness builds (spec 170).")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run the scenarios with one build and write its normalised stream")
    g = r.add_mutually_exclusive_group(required=True)
    g.add_argument("--binary", help="the native jharness binary")
    g.add_argument("--jvm", metavar="CLASSPATH", help="run dev.jharness.cli.Main on this class path")
    r.add_argument("--out", required=True, help="a new or empty folder")
    r.add_argument("--no-tui", action="store_true", help="skip the TUI session with the plugin")
    c = sub.add_parser("compare", help="compare two streams")
    c.add_argument("a")
    c.add_argument("b")
    c.add_argument("--pair", choices=["runtime", "os", "repeat"], default="runtime", help="which allow-list entries apply")
    c.add_argument("--allow", default=ALLOW)
    c.add_argument("--summary", help="append the result to this Markdown file ($GITHUB_STEP_SUMMARY)")
    c.add_argument("--names", default="A,B", help="what to call the two streams in the report (default A,B)")
    j = sub.add_parser("jvm-vs-native", help="run the JVM build and the native binary and compare them")
    j.add_argument("binary")
    j.add_argument("--classpath", help="the CLI's class path (default: from Maven)")
    j.add_argument("--deps-file", help="a file with the CLI's dependency class path (maven-dependency-plugin's build-classpath output); "
                                       "jharness-cli/target/classes goes first")
    j.add_argument("--out", help="a new or empty folder (default: a new temporary one)")
    j.add_argument("--no-tui", action="store_true")
    j.add_argument("--summary")
    sub.add_parser("classpath", help="print the CLI's class path from Maven")
    x = sub.add_parser("fixture", help="write one broad session's log, with neutral paths, for the golden test of old logs")
    x.add_argument("--binary", required=True)
    x.add_argument("--out", required=True, help="the .jsonl file to write")
    x.add_argument("--mode", default="auto", help="the permission mode that runs everything (0.0.1 called it bypass)")
    args = p.parse_args(argv)
    if args.cmd == "run":
        return run(args)
    if args.cmd == "compare":
        names = (args.names.split(",") + ["B"])[:2]
        return do_compare(args.a, args.b, args.pair, args.allow, args.summary, tuple(names))
    if args.cmd == "fixture":
        return fixture(args)
    if args.cmd == "classpath":
        print(classpath())
        return 0
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="jharness-diff-"))
    if args.deps_file:
        with open(args.deps_file) as f:
            cp = os.path.join(REPO, "jharness-cli", "target", "classes") + os.pathsep + f.read().strip()
    else:
        cp = args.classpath or classpath()
    rc = 0
    for name, ns in (("native", argparse.Namespace(binary=args.binary, jvm=None, out=os.path.join(out, "bin"), no_tui=args.no_tui)),
                     ("jvm", argparse.Namespace(binary=None, jvm=cp, out=os.path.join(out, "jvm"), no_tui=args.no_tui))):
        print(f"differential: the {name} build")
        rc |= run(ns)
    rc |= do_compare(os.path.join(out, "jvm", "stream.jsonl"), os.path.join(out, "bin", "stream.jsonl"), "runtime", ALLOW,
                     args.summary, ("JVM", "native"))
    return 1 if rc else 0


if __name__ == "__main__":
    sys.exit(main())
