#!/usr/bin/env python3
"""Chaos pass for the native jharness binary (spec 163): model servers that fail at the socket.

Usage: chaos-check.py <jharness-binary>

Starts a local server on 127.0.0.1 that answers each model request with the next fault, points a model
profile at it and runs `jharness -p` once per case. Each case must end within its bound, exit with the
expected code, name the failure on stderr, and leave a session log whose every line is a JSON event with
each turn.started paired with a turn.completed. The JVM tests (`*ChaosTest`) cover the same faults in detail;
this pass checks them in the binary, where the HTTP client, sockets and timers are native code.
Prints one "chaos <case> pass|fail" line per case and exits 1 if any case fails.
"""
import glob
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

PROBES = {"/v1/models", "/props", "/api/v0/models", "/api/v1/models", "/api/ps", "/api/show"}

OK = (
    'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"Recovered."},"finish_reason":null}]}\n\n'
    'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
    "data: [DONE]\n\n"
)
HALF = 'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"delta":{"content":"half"},"finish_reason":null}]}\n\n'
STREAM_HEAD = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"


def respond(conn, status, body, kind="application/json"):
    data = body.encode()
    head = f"HTTP/1.1 {status} Chaos\r\nContent-Type: {kind}\r\nContent-Length: {len(data)}\r\nConnection: close\r\n\r\n"
    conn.sendall(head.encode() + data)


def reset(conn):
    conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    conn.close()


class Server:
    """Serves the queued faults, one per model request; the context probes get 404."""

    def __init__(self):
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.port = self.sock.getsockname()[1]
        self.faults = []
        self.stop = threading.Event()
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while not self.stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self.serve, args=(conn,), daemon=True).start()

    def serve(self, conn):
        try:
            head = b""
            while b"\r\n\r\n" not in head:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                head += chunk
            text = head.decode("latin-1")
            length = 0
            for line in text.split("\r\n"):
                if line.lower().startswith("content-length:"):
                    length = int(line.split(":", 1)[1])
            got = len(head) - head.index(b"\r\n\r\n") - 4
            while got < length:
                chunk = conn.recv(65536)
                if not chunk:
                    return
                got += len(chunk)
            path = text.split(" ")[1].split("?")[0]
            if path in PROBES:
                respond(conn, 404, "")
                return
            fault = self.faults.pop(0) if self.faults else ("reset",)
            self.do(conn, fault)
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass

    def do(self, conn, fault):
        kind = fault[0]
        if kind == "status":
            respond(conn, fault[1], fault[2])
        elif kind == "sse":
            respond(conn, 200, fault[1], "text/event-stream")
        elif kind == "drop":
            conn.sendall(STREAM_HEAD + fault[1].encode())
            time.sleep(0.1)
            reset(conn)
        elif kind == "stall":
            conn.sendall(STREAM_HEAD + fault[1].encode())
            self.stop.wait(120)
        elif kind == "flood":
            conn.sendall(STREAM_HEAD)
            chunk = b"x" * 65536
            for _ in range(fault[1] // len(chunk)):
                conn.sendall(chunk)
        else:
            reset(conn)

    def close(self):
        self.stop.set()
        self.sock.close()


def log_ok(home):
    """Every line a JSON event; per agent, as many turn.completed as turn.started. Returns an error or None."""
    logs = glob.glob(os.path.join(home, ".jharness", "sessions", "*", "*.jsonl"))
    if len(logs) != 1:
        return f"expected one session log, found {len(logs)}"
    started = {}
    with open(logs[0], encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            try:
                e = json.loads(line)
            except ValueError:
                return f"line {n} is not JSON: {line[:120]!r}"
            for key in ("id", "ts", "session", "agent", "turn", "source", "type"):
                if key not in e:
                    return f"line {n} has no {key}"
            if e["type"] == "turn.started":
                started[e["agent"]] = started.get(e["agent"], 0) + 1
            elif e["type"] == "turn.completed":
                started[e["agent"]] = started.get(e["agent"], 0) - 1
    open_turns = {a: n for a, n in started.items() if n != 0}
    return f"turns not completed: {open_turns}" if open_turns else None


def case(binary, name, faults, profile, code, expect, bound, refused=False):
    """Runs one -p turn against the faults; returns an error or None."""
    root = tempfile.mkdtemp(prefix="jh-chaos-")
    server = Server()
    try:
        home = os.path.join(root, "home")
        ws = os.path.join(root, "ws")
        os.makedirs(os.path.join(home, ".jharness"))
        os.makedirs(ws)
        port = server.port
        if refused:
            server.close()
        server.faults = list(faults)
        settings = {"model": "chaos", "models": {"chaos": dict(
            {"provider": "openai-compatible", "baseUrl": f"http://127.0.0.1:{port}/v1", "model": "m",
             "contextWindow": 32768}, **profile)}}
        with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
            json.dump(settings, f)
        t0 = time.monotonic()
        try:
            p = subprocess.run([binary, "--home", home, "--cwd", ws, "-p", "hi"], capture_output=True, text=True,
                               timeout=bound + 30, check=False)
        except subprocess.TimeoutExpired:
            return f"still running after {bound + 30} s"
        took = time.monotonic() - t0
        out = p.stdout + p.stderr
        if took > bound:
            return f"took {took:.1f} s, more than {bound} s"
        if p.returncode != code:
            return f"exit {p.returncode}, expected {code}: {out[-400:]}"
        if expect not in out:
            return f"no {expect!r} in: {out[-400:]}"
        return log_ok(home)
    finally:
        server.close()
        shutil.rmtree(root, ignore_errors=True)


CASES = [
    ("server-error-retried", [("status", 503, '{"error":{"message":"overloaded"}}'), ("sse", OK)], {"retries": 1}, 0,
     "Recovered.", 30),
    ("server-error", [("status", 500, '{"error":{"message":"it broke"}}')], {"retries": 0}, 1, "had an internal error (HTTP 500)", 30),
    ("rate-limit-retry-after", [("status", 429, '{"error":{"message":"slow down"}}'), ("sse", OK)], {"retries": 1}, 0,
     "Recovered.", 30),
    ("dropped-before-text", [("drop", ": hello\n\n"), ("sse", OK)], {"retries": 1}, 0, "Recovered.", 30),
    ("dropped-mid-reply", [("drop", HALF)], {"retries": 3}, 1, "stream from http://127.0.0.1", 30),
    ("malformed-chunk", [("sse", 'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1700000000,"model":"m-1","choices":[{"index":0,"del\n\n')], {"retries": 3}, 1, "stream chunk from", 30),
    ("stalled-stream", [("stall", HALF)], {"retries": 0, "responseTimeout": "5s"}, 1, "stopped sending for longer than responseTimeout", 40),
    ("endless-line", [("flood", 64 << 20)], {"retries": 0}, 1, "longer than 4 MiB", 60),
]


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    binary = os.path.abspath(sys.argv[1])
    failed = 0
    for name, faults, profile, code, expect, bound in CASES:
        err = case(binary, name, faults, profile, code, expect, bound)
        print(f"chaos {name} {'pass' if err is None else 'fail: ' + err}", flush=True)
        failed += err is not None
    err = case(binary, "refused", [], {"retries": 0}, 1, "is the server running? (connection refused)", 30, refused=True)
    print(f"chaos refused {'pass' if err is None else 'fail: ' + err}", flush=True)
    failed += err is not None
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
