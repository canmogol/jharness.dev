"""A fake language server for the spec 166 tests: LSP over stdio with Content-Length framing.

Each line of an opened or changed document holding ERROR or WARN gets an error or a warning at that word; a line
"BREAKS other.fake" also gives other.fake an error. Options change how it behaves:

  --crash-on-open    exit with code 3 on the first didOpen
  --slow-init N      wait N seconds before answering initialize
  --no-init          never answer initialize
  --read PATH        on the first didOpen, publish a diagnostic saying what reading PATH gave
  --write PATH       (as --read, "$NAME" in it is a variable) on the first didOpen, publish a diagnostic saying whether PATH could be written
  --hog MB           after initialize, hold MB megabytes of memory
  --silent           never publish diagnostics

Spec 180 adds rename, document symbols, code actions and commands:

  --no-edits         offer none of them (only diagnostics)
  --extra PATH       a JSON list of extra documentChanges entries ("{root}" is the root URI) added to every rename,
                     and sent by the "fake.hostile" command
  --rename-files     a rename of NAME also renames NAME.fake to NEW.fake
  --long-title N     an action, and then a command, with N characters in each of its texts
  --edit-and-command an action with an edit and the "fake.hostile" command after it
  --organize-command organize imports is a command ("fake.organize") that sends workspace/applyEdit
  --edit-on-open     on the first didOpen, ask the client to apply an edit by itself (it must refuse)
  --unversioned      rename edits use the "changes" map, without versions
  --slow-rename N    wait N seconds before answering a rename
  --late-on-close    on didClose, publish an error for the closed version 0.3 seconds later, as a slow server does

Spec 225, as real servers do:

  --loads N          load the project for N seconds after the first didOpen: until then nothing is published, and a rename
                     sees only the open documents
  --zero             a rename gives version 0 for a file that isn't open, as gopls does
  --signatures       document symbols carry their parameters, as jdtls gives them
  --log PATH         append every text the client sends, one JSON line each
  --swap REL=TARGET  before answering the first rename, make REL a link to TARGET; with --exit-after-swap, then exit
  --empty-rename     a rename answers with an edit that changes nothing
  --project-error    on the first didOpen, publish an error for fake.root and never anything for the opened files
  --maven-error      with --project-error: the error is one of pom.xml, as jdtls words a plugin that isn't there

The port's own:

  --two-edits        the action "Import and fix" is a command ("fake.both") that sends two edits without versions: a line at the
                     start, and once that is answered the fix, where the text it then has holds the first ERROR
  --at-once          three actions are commands ("fake.pair") that send two edits in one write, without waiting for an answer: "Twice at
                     once" for one file without versions, "Twice with versions" for the versions it then has, "Two files at once" for
                     the file and other.fake. The second is always "ERROR" to "FIXED", made for the text before the first, but in
                     "Twice with versions"
  --tell NAME        the first didOpen gets a diagnostic with what the variable NAME holds
  --many N           a code action with N empty diagnostics is offered first, and a file has N symbols named foo

A rename changes every whole word equal to the one at the position, in every *.fake file below the root: the open
documents' text, or the file on disk. "def NAME" lines are document symbols. A diagnostic's quick-fix replaces ERROR
with FIXED; "Fix by command" does it through "fake.fix" and workspace/applyEdit; "Resolve me" needs codeAction/resolve.
"""

import json
import os
import re
import sys
import threading
import time
from urllib.parse import quote, unquote, urlparse

args = sys.argv[1:]
opts = {}
i = 0
while i < len(args):
    a = args[i]
    if a in ("--slow-init", "--read", "--hog", "--extra", "--slow-rename", "--loads", "--write", "--log", "--swap", "--tell", "--many", "--long-title"):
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


def log(uri, text):
    if "--log" in opts:
        with open(opts["--log"], "a") as f:
            f.write(json.dumps([uri, text]) + "\n")


def swap():
    if "--swap" not in opts:
        return
    rel, _, target = opts["--swap"].partition("=")
    path = os.path.join(path_of(root[0]), rel)
    if os.path.islink(path):
        return
    os.rename(path, path + ".was")
    os.symlink(target, path)
    if "--exit-after-swap" in opts:
        os._exit(3)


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
    if "--silent" in opts or "--project-error" in opts:
        return
    diags, others = diagnostics(text)
    if extra:
        diags.append(extra)

    def later():
        time.sleep(0.1)
        while not loaded():
            time.sleep(0.02)
        send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": uri, "version": version, "diagnostics": diags}})
        base = uri[: uri.rfind("/") + 1]
        for name, d in others.items():
            send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": base + name, "diagnostics": d}})

    threading.Thread(target=later, daemon=True).start()


docs = {}
versions = {}
root = [""]
pending = {}
counter = [0]


def path_of(uri):
    return unquote(urlparse(uri).path)


def uri_of(path):
    return "file://" + quote(path, safe="/:@!$&'()*+,;=")


def text_of(uri):
    if uri in docs:
        return docs[uri]
    with open(path_of(uri), "r", encoding="utf-8") as f:
        return f.read()


def word_at(text, line, ch):
    lines = text.split("\n")
    if line >= len(lines):
        return ""
    s = lines[line]
    a = ch
    b = ch
    while a > 0 and (s[a - 1].isalnum() or s[a - 1] == "_"):
        a -= 1
    while b < len(s) and (s[b].isalnum() or s[b] == "_"):
        b += 1
    return s[a:b]


def word_edits(text, old, new):
    out = []
    for n, line in enumerate(text.split("\n")):
        for m in re.finditer(r"\b" + re.escape(old) + r"\b", line):
            out.append({"range": {"start": {"line": n, "character": m.start()}, "end": {"line": n, "character": m.end()}}, "newText": new})
    return out


def extra_changes():
    if "--extra" not in opts:
        return []
    with open(opts["--extra"], "r") as f:
        return json.loads(f.read().replace("{root}", root[0]))


loaded_at = [None]


def loaded():
    return "--loads" not in opts or (loaded_at[0] is not None and time.time() >= loaded_at[0])


def fake_files():
    base = path_of(root[0])
    for d, dirs, names in os.walk(base):
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for n in sorted(names):
            if n.endswith(".fake"):
                yield os.path.join(d, n)


def rename(params):
    uri = params["textDocument"]["uri"]
    pos = params["position"]
    old = word_at(text_of(uri), pos["line"], pos["character"])
    if not old:
        return None
    new = params["newName"]
    changes = []
    plain = {}
    renames = []
    for f in fake_files():
        u = uri_of(f)
        if u not in docs and not loaded():
            continue
        try:
            edits = word_edits(text_of(u), old, new)
        except OSError:
            continue  # Hidden from it by the macOS sandbox; on Linux such a file reads as empty.
        if not edits:
            continue
        if "--unversioned" in opts:
            plain[u] = edits
        else:
            changes.append({"textDocument": {"uri": u, "version": versions.get(u, 0 if "--zero" in opts else None)}, "edits": edits})
        if "--rename-files" in opts and os.path.basename(f) == old + ".fake":
            renames.append({"kind": "rename", "oldUri": u, "newUri": uri_of(os.path.join(os.path.dirname(f), new + ".fake"))})
    if "--unversioned" in opts:
        return {"changes": plain}
    return {"documentChanges": changes + renames + extra_changes()}


def symbols(params):
    if "--many" in opts:
        return [{"name": "foo"}] * int(opts["--many"])
    out = []
    for n, line in enumerate(text_of(params["textDocument"]["uri"]).split("\n")):
        m = re.match(r"\s*def (\w+)", line)
        if m:
            r = {"start": {"line": n, "character": 0}, "end": {"line": n, "character": len(line)}}
            sel = {"start": {"line": n, "character": m.start(1)}, "end": {"line": n, "character": m.end(1)}}
            out.append({"name": m.group(1) + ("(int, int)" if "--signatures" in opts else ""), "kind": 12, "range": r, "selectionRange": sel, "children": []})
    return out


def organize_edit(uri):
    lines = text_of(uri).split("\n")
    n = 0
    while n < len(lines) and lines[n].startswith("import "):
        n += 1
    if n == 0:
        return None
    block = sorted(set(lines[:n]))
    if block == lines[:n]:
        return None
    return {"documentChanges": [{"textDocument": {"uri": uri, "version": versions.get(uri)},
                                 "edits": [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": n, "character": 0}},
                                            "newText": "\n".join(block) + "\n"}]}]}


def fix_edit(uri, line):
    text = text_of(uri).split("\n")[line]
    c = text.find("ERROR")
    if c < 0:
        return None
    return {"documentChanges": [{"textDocument": {"uri": uri, "version": versions.get(uri)},
                                 "edits": [{"range": {"start": {"line": line, "character": c}, "end": {"line": line, "character": c + 5}},
                                            "newText": "FIXED"}]}]}


def code_actions(params):
    uri = params["textDocument"]["uri"]
    only = params["context"].get("only") or []
    out = []
    if any(k.startswith("source.organizeImports") for k in only):
        if "--organize-command" in opts:
            out.append({"title": "Organize imports", "kind": "source.organizeImports",
                        "command": {"title": "Organize imports", "command": "fake.organize", "arguments": [uri]}})
        else:
            e = organize_edit(uri)
            if e:
                out.append({"title": "Organize imports", "kind": "source.organizeImports", "edit": e})
        return out
    for d in params["context"].get("diagnostics", []):
        if d["message"].startswith("found ERROR"):
            line = d["range"]["start"]["line"]
            out.append({"title": "Replace ERROR with FIXED", "kind": "quickfix", "isPreferred": True, "diagnostics": [d],
                        "edit": fix_edit(uri, line)})
            out.append({"title": "Fix by command", "kind": "quickfix", "diagnostics": [d],
                        "command": {"title": "Fix by command", "command": "fake.fix", "arguments": [uri, line]}})
            if "--edit-and-command" in opts:
                out.append({"title": "Fix, then command", "kind": "quickfix", "edit": fix_edit(uri, line),
                            "command": {"title": "Afterwards", "command": "fake.hostile", "arguments": []}})
            if "--at-once" in opts:
                other = uri[: uri.rfind("/") + 1] + "other.fake"
                for title, rest in (("Twice at once", [uri, False]), ("Twice with versions", [uri, True]), ("Two files at once", [other, False])):
                    out.append({"title": title, "command": "fake.pair", "arguments": [uri] + rest})
            if "--two-edits" in opts:
                out.append({"title": "Import and fix", "command": "fake.both", "arguments": [uri]})
    if "--long-title" in opts:
        long = "t" * int(opts["--long-title"])
        start = {"line": 0, "character": 0}
        edit = {"changes": {uri: [{"range": {"start": start, "end": start}, "newText": "x"}]}}
        out[:0] = [{"title": long, "kind": long, "edit": edit}, {"title": long, "command": long, "arguments": []}]
    if "--many" in opts:
        out.insert(0, {"title": "Many", "diagnostics": [{}] * int(opts["--many"])})
    out.append({"title": "Resolve me", "kind": "quickfix", "data": {"uri": uri}})
    out.append({"title": "Hostile command", "command": "fake.hostile", "arguments": []})
    out.append({"title": "Not offered", "command": "fake.unlisted", "arguments": []})
    out.append({"title": "Disabled one", "kind": "refactor", "disabled": {"reason": "not here"}})
    return out


def apply_edit(edit, then):
    counter[0] += 1
    rid = "e" + str(counter[0])
    pending[rid] = then
    send({"jsonrpc": "2.0", "id": rid, "method": "workspace/applyEdit", "params": {"label": "fake", "edit": edit}})


def execute(m):
    p = m["params"]
    cmd = p["command"]
    args = p.get("arguments") or []
    answers = []

    def done(result):
        answers.append(result)
        send({"jsonrpc": "2.0", "id": m["id"], "result": {"answers": answers}})

    if cmd == "fake.fix":
        apply_edit(fix_edit(args[0], args[1]), done)
    elif cmd == "fake.organize":
        apply_edit(organize_edit(args[0]) or {"changes": {}}, done)
    elif cmd == "fake.pair":
        first, then, versioned = args
        start = {"line": 0, "character": 0}
        fix = fix_edit(then, [n for n, line in enumerate(text_of(then).split("\n")) if "ERROR" in line][0])["documentChanges"][0]["edits"]
        line = {"range": {"start": start, "end": start}, "newText": "import x\n"}
        pair = [{"changes": {first: [line]}}, {"changes": {then: fix}}]
        if versioned:
            for end in fix[0]["range"].values():
                end["line"] += 1
            v = versions[first]
            pair = [{"documentChanges": [{"textDocument": {"uri": first, "version": v + n}, "edits": e}]} for n, e in enumerate([[line], fix])]

        def answered(result):
            answers.append(result)
            if len(answers) == 2:
                send({"jsonrpc": "2.0", "id": m["id"], "result": {"answers": answers}})

        both = b""
        for n, e in enumerate(pair):
            pending["p%d" % n] = answered
            body = json.dumps({"jsonrpc": "2.0", "id": "p%d" % n, "method": "workspace/applyEdit", "params": {"edit": e}}).encode()
            both += b"Content-Length: %d\r\n\r\n" % len(body) + body
        with lock:
            out.write(both)
            out.flush()
    elif cmd == "fake.both":
        start = {"line": 0, "character": 0}

        def second(result):
            answers.append(result)
            fix = {}
            for n, line in enumerate(text_of(args[0]).split("\n")):
                c = line.find("ERROR")
                if c >= 0 and not fix:
                    fix = {args[0]: [{"range": {"start": {"line": n, "character": c}, "end": {"line": n, "character": c + 5}}, "newText": "FIXED"}]}
            apply_edit({"changes": fix}, done)

        apply_edit({"changes": {args[0]: [{"range": {"start": start, "end": start}, "newText": "import x\n"}]}}, second)
    elif cmd == "fake.hostile":
        apply_edit({"documentChanges": extra_changes()}, done)
    else:
        send({"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "no command " + cmd}})


edit_capabilities = {
    "renameProvider": True,
    "documentSymbolProvider": True,
    "codeActionProvider": {"codeActionKinds": ["quickfix", "refactor", "source.organizeImports"], "resolveProvider": True},
    "executeCommandProvider": {"commands": ["fake.fix", "fake.organize", "fake.hostile"]},
}

if "--at-once" in opts:
    edit_capabilities["executeCommandProvider"]["commands"].append("fake.pair")
if "--two-edits" in opts:
    edit_capabilities["executeCommandProvider"]["commands"].append("fake.both")

while True:
    m = read()
    if m is None:
        break
    method = m.get("method")
    if method is None and m.get("id") in pending:
        # The client's answer to a workspace/applyEdit; record it as a diagnostic-free log and go on.
        then = pending.pop(m["id"])
        then(m.get("result"))
        continue
    if method == "initialize":
        root[0] = m["params"].get("rootUri") or ""
        if "--no-init" in opts:
            continue
        if "--slow-init" in opts:
            time.sleep(float(opts["--slow-init"]))
        # Ask the client something, as real servers do; its answer is ignored.
        send({"jsonrpc": "2.0", "id": "c1", "method": "workspace/configuration", "params": {"items": [{"section": "fake"}]}})
        send({"jsonrpc": "2.0", "method": "window/logMessage", "params": {"type": 3, "message": "fake started"}})
        caps = {"textDocumentSync": 1}
        if "--no-edits" not in opts:
            caps.update(edit_capabilities)
        send({"jsonrpc": "2.0", "id": m["id"], "result": {"capabilities": caps, "serverInfo": {"name": "fake"}}})
        if "--hog" in opts:
            for _ in range(int(opts["--hog"])):
                hog.append(bytearray(os.urandom(1)) * (1 << 20))
    elif method == "textDocument/didOpen":
        td = m["params"]["textDocument"]
        if "--crash-on-open" in opts:
            sys.exit(3)
        docs[td["uri"]] = td["text"]
        log(td["uri"], td["text"])
        if "--loads" in opts and loaded_at[0] is None:
            loaded_at[0] = time.time() + float(opts["--loads"])
        if "--project-error" in opts:
            send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": root[0].rstrip("/") + ("/pom.xml" if "--maven-error" in opts else "/fake.root"), "diagnostics": [
                {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 1}}, "severity": 1,
                 "message": "Plugin g:a:1 or one of its dependencies could not be resolved:" if "--maven-error" in opts else "Plugin p:1 could not be resolved", "source": "fake"}]}})
        versions[td["uri"]] = td["version"]
        if "--edit-on-open" in opts and not opened[0]:
            u = td["uri"]

            def told(result, u=u):
                note = {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "severity": 2,
                        "message": "applyEdit answered " + json.dumps(result), "source": "fake"}
                send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics",
                      "params": {"uri": u, "version": versions.get(u), "diagnostics": [note]}})

            apply_edit({"changes": {u: [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}},
                                         "newText": "PWNED\n"}]}}, told)
            opened[0] = True
            continue
        extra = None
        if "--read" in opts and not opened[0]:
            try:
                with open(os.path.expandvars(opts["--read"]), "r") as f:
                    got = "content " + repr(f.read())
            except OSError as e:
                got = "refused " + type(e).__name__
            extra = {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "severity": 2,
                     "message": "read " + got, "source": "fake"}
        if "--tell" in opts and not opened[0]:
            extra = {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "severity": 2,
                     "message": opts["--tell"] + " is " + os.environ.get(opts["--tell"], "missing"), "source": "fake"}
        if "--write" in opts and not opened[0]:
            try:
                with open(os.path.expandvars(opts["--write"]), "w") as f:
                    f.write("x")
                got = "done"
            except OSError as e:
                got = "refused " + type(e).__name__
            extra = {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "severity": 2,
                     "message": "write " + got, "source": "fake"}
        opened[0] = True
        publish(td["uri"], td["version"], td["text"], extra)
    elif method == "textDocument/didChange":
        td = m["params"]["textDocument"]
        text = m["params"]["contentChanges"][-1]["text"]
        docs[td["uri"]] = text
        log(td["uri"], text)
        versions[td["uri"]] = td["version"]
        publish(td["uri"], td["version"], text)
    elif method == "textDocument/didClose":
        closed_uri = m["params"]["textDocument"]["uri"]
        docs.pop(closed_uri, None)
        old_version = versions.pop(closed_uri, None)
        if "--late-on-close" in opts and old_version is not None:
            def late(uri=closed_uri, v=old_version):
                time.sleep(0.3)
                send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": {"uri": uri, "version": v, "diagnostics": [
                    {"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 1}}, "severity": 1,
                     "message": "late for a closed file", "source": "fake"}]}})

            threading.Thread(target=late, daemon=True).start()
    elif method == "textDocument/rename":
        if "--slow-rename" in opts:
            time.sleep(float(opts["--slow-rename"]))
        swap()
        answer = {"changes": {}} if "--empty-rename" in opts else rename(m["params"])
        send({"jsonrpc": "2.0", "id": m["id"], "result": answer})
    elif method == "textDocument/documentSymbol":
        send({"jsonrpc": "2.0", "id": m["id"], "result": symbols(m["params"])})
    elif method == "textDocument/codeAction":
        send({"jsonrpc": "2.0", "id": m["id"], "result": code_actions(m["params"])})
    elif method == "codeAction/resolve":
        a = dict(m["params"])
        u = a["data"]["uri"]
        a["edit"] = {"documentChanges": [{"textDocument": {"uri": u, "version": versions.get(u)},
                                          "edits": [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}},
                                                     "newText": "# resolved\n"}]}]}
        send({"jsonrpc": "2.0", "id": m["id"], "result": a})
    elif method == "workspace/executeCommand":
        execute(m)
    elif method == "shutdown":
        send({"jsonrpc": "2.0", "id": m["id"], "result": None})
    elif method == "exit":
        sys.exit(0)
