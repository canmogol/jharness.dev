"""A fake language server for the spec 166 tests: LSP over stdio with Content-Length framing.

Each line of an opened or changed document holding ERROR or WARN gets an error or a warning at that word; a line
"BREAKS other.fake" also gives other.fake an error. Options change how it behaves:

  --crash-on-open    exit with code 3 on the first didOpen
  --slow-init N      wait N seconds before answering initialize
  --no-init          never answer initialize
  --read PATH        on the first didOpen, publish a diagnostic saying what reading PATH gave
  --hog MB           after initialize, hold MB megabytes of memory
  --silent           never publish diagnostics
"""

import json
import os
import sys
import threading
import time

args = sys.argv[1:]
opts = {}
i = 0
while i < len(args):
    a = args[i]
    if a in ("--slow-init", "--read", "--hog"):
        opts[a] = args[i + 1]
        i += 2
    else:
        opts[a] = True
        i += 1

out = sys.stdout.buffer
lock = threading.Lock()
hog = []
opened = [False]


def send(msg):
    body = json.dumps(msg).encode("utf-8")
    with lock:
        out.write(b"Content-Length: " + str(len(body)).encode("ascii") + b"\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n")
        out.write(body)
        out.flush()


def read():
    length = None
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        line = line.strip()
        if not line:
            break
        k, _, v = line.decode("ascii").partition(":")
        if k.lower() == "content-length":
            length = int(v.strip())
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def diagnostics(text):
    out = []
    others = {}
    for n, line in enumerate(text.split("\n")):
        for word, sev in (("ERROR", 1), ("WARN", 2)):
            c = line.find(word)
            if c >= 0:
                out.append({"range": {"start": {"line": n, "character": c}, "end": {"line": n, "character": c + len(word)}},
                            "severity": sev, "message": "found " + word + "\nsecond line", "source": "fake", "code": 7})
        if line.startswith("BREAKS "):
            others[line[7:].strip()] = [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 1}},
                                         "severity": 1, "message": "broken by an edit elsewhere", "source": "fake"}]
    return out, others


def publish(uri, version, text, extra=None):
    if "--silent" in opts:
        return
    diags, others = diagnostics(text)
    if extra:
        diags.append(extra)

    def later():
        time.sleep(0.1)
        send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": uri, "version": version, "diagnostics": diags}})
        base = uri[: uri.rfind("/") + 1]
        for name, d in others.items():
            send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": base + name, "diagnostics": d}})

    threading.Thread(target=later, daemon=True).start()


docs = {}
while True:
    m = read()
    if m is None:
        break
    method = m.get("method")
    if method == "initialize":
        if "--no-init" in opts:
            continue
        if "--slow-init" in opts:
            time.sleep(float(opts["--slow-init"]))
        # Ask the client something, as real servers do; its answer is ignored.
        send({"jsonrpc": "2.0", "id": "c1", "method": "workspace/configuration", "params": {"items": [{"section": "fake"}]}})
        send({"jsonrpc": "2.0", "method": "window/logMessage", "params": {"type": 3, "message": "fake started"}})
        send({"jsonrpc": "2.0", "id": m["id"], "result": {"capabilities": {"textDocumentSync": 1}, "serverInfo": {"name": "fake"}}})
        if "--hog" in opts:
            for _ in range(int(opts["--hog"])):
                hog.append(bytearray(os.urandom(1)) * (1 << 20))
    elif method == "textDocument/didOpen":
        td = m["params"]["textDocument"]
        if "--crash-on-open" in opts:
            sys.exit(3)
        docs[td["uri"]] = td["text"]
        extra = None
        if "--read" in opts and not opened[0]:
            try:
                with open(opts["--read"], "r") as f:
                    got = "content " + repr(f.read())
            except OSError as e:
                got = "refused " + type(e).__name__
            extra = {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "severity": 2,
                     "message": "read " + got, "source": "fake"}
        opened[0] = True
        publish(td["uri"], td["version"], td["text"], extra)
    elif method == "textDocument/didChange":
        td = m["params"]["textDocument"]
        text = m["params"]["contentChanges"][-1]["text"]
        docs[td["uri"]] = text
        publish(td["uri"], td["version"], text)
    elif method == "textDocument/didClose":
        docs.pop(m["params"]["textDocument"]["uri"], None)
    elif method == "shutdown":
        send({"jsonrpc": "2.0", "id": m["id"], "result": None})
    elif method == "exit":
        sys.exit(0)
