#!/usr/bin/env python3
"""Drives the jharness TUI through a pseudo-terminal with a recorded model reply (spec 005, AC-03, AC-04).

Usage: tui-pty-check.py <jharness-binary>

Sets up a temporary home and workspace, then types:
  0. "n" Enter                   -> don't trust the new folder (the trust question comes first)
  1. "change a.txt" Enter        -> the recorded reply writes a.txt; on the main chat its approval takes the prompt at once
                                    (spec 067), with no notice and no /answer
  2. "y"                         -> approve once; the step runs and the final reply shows
  3. "/help" Enter               -> the command list
  4. "/undo" Enter               -> a.txt is back to "old"
  5. "spin" Enter, then Esc      -> the recorded reply loops forever; Esc stops it
  6. "/" Tab, then Ctrl-U        -> the command list again, from Tab (spec 024)
  7. Ctrl-D                      -> quit
A ~/.jharness/statusline.js adds " · SL" to the default status line (spec 042), which shows in a scroll region
at the bottom and is reset when JHarness ends.
Then three more runs (spec 228), each with a turn running and its own temporary folder: one quits with Ctrl-D, one gets
SIGTERM, and the terminal of one goes away, as when its window closes. Each must remove its temp folder and end in time,
and SIGTERM must leave the terminal as Ctrl-D does: its settings, and the codes that turn the TUI's modes off.
Exits 0 only if the approval was asked, the file changed, the reply was shown and JHarness exited 0.
"""
import fcntl
import json
import os
import struct
import termios
import pty
import re
import select
import signal
import sys
import tempfile
import time


def read_available(fd, seconds):
    out = b""
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            out += chunk
    return out


MODES = ("\x1b[1;40r", "\x1b[>4m", "\x1b[?2004l")


def temp_folders(pid, temp):
    """The session's temporary folders: in TMPDIR on macOS; on Linux in /tmp whatever TMPDIR says, known by the proxy's socket in them."""
    if sys.platform == "darwin":
        return [os.path.join(temp, n) for n in os.listdir(temp) if n.startswith("jharness-")]
    inodes = set()
    for fd in os.listdir("/proc/%d/fd" % pid):
        try:
            m = re.match(r"socket:\[(\d+)\]", os.readlink("/proc/%d/fd/%s" % (pid, fd)))
        except OSError:
            continue
        if m:
            inodes.add(m.group(1))
    with open("/proc/net/unix") as f:
        rows = [line.split() for line in f]
    return sorted({os.path.dirname(r[7]) for r in rows if len(r) > 7 and r[6] in inodes and r[7].startswith("/tmp/jharness-")})


def end(binary, how):
    """One run that ends as `how` says; its checks, by name."""
    tmp = tempfile.mkdtemp(prefix="jharness-tui-end-")
    folders = {n: os.path.join(tmp, n) for n in ("home", "ws", "temp")}
    for f in folders.values():
        os.makedirs(f)
    os.makedirs(os.path.join(folders["home"], ".jharness"))
    with open(os.path.join(folders["home"], ".jharness", "trusted.json"), "w") as f:
        json.dump({"projects": {os.path.realpath(folders["ws"]): {"trusted": True, "tools": {}}}}, f)
    replay = os.path.join(tmp, "replay.jsonl")
    with open(replay, "w") as f:
        f.write(json.dumps({"reply": "Spinning.\n```js\nwhile (true) {}\n```"}) + "\n")
    # This side stays open here; the settings are read from the master, as macOS takes a side away with its session's leader.
    fd, side = pty.openpty()
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    before = termios.tcgetattr(fd)
    pid = os.fork()
    if pid == 0:
        os.close(fd)
        os.setsid()
        fcntl.ioctl(side, termios.TIOCSCTTY, 0)
        for n in (0, 1, 2):
            os.dup2(side, n)
        os.closerange(3, 256)
        os.environ["TERM"] = "xterm-256color"
        os.environ["TMPDIR"] = folders["temp"]
        os.execv(binary, [binary, "--home", folders["home"], "--cwd",
                          folders["ws"], "--replay", replay])
    out = read_available(fd, 8.0)
    os.write(fd, b"spin\r")
    out += read_available(fd, 3.0)
    there = temp_folders(pid, folders["temp"])
    raw = termios.tcgetattr(fd)[:4] != before[:4]
    start = time.time()
    if how == "quit":
        os.write(fd, b"\x04")
    elif how == "term":
        os.kill(pid, signal.SIGTERM)
    else:
        os.close(side)
        os.close(fd)
    status = None
    tail = b""
    while status is None and time.time() - start < 20:
        if how != "window":
            tail += read_available(fd, 0.1)
        else:
            time.sleep(0.1)
        done, st = os.waitpid(pid, os.WNOHANG)
        status = st if done else None
    took = time.time() - start
    if status is None:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        status = -1
    checks = {"session": len(there) == 1, "in-time": took < 10,
              "folder": not [d for d in there if os.path.exists(d)]}
    if how != "window":
        tail += read_available(fd, 0.5)
        text = tail.decode("utf-8", "replace")
        checks["settings"] = raw and termios.tcgetattr(fd)[:4] == before[:4]
        checks["modes"] = [m for m in MODES if m in text] == list(MODES)
        checks["code"] = os.waitstatus_to_exitcode(status) == (0 if how == "quit" else 143)
        os.close(side)
        os.close(fd)
    else:
        # The end of input may win over the signal.
        checks["code"] = status != -1 and os.waitstatus_to_exitcode(status) in (0, 129)
    if not all(checks.values()):
        print(how + " after %.1f s, status %s: " % (took, status) + repr((out + tail)[-1500:]), file=sys.stderr)
    return {"end-" + how + "-" + k: v for k, v in checks.items()}


def main():
    if len(sys.argv) != 2:
        print("usage: tui-pty-check.py <jharness-binary>", file=sys.stderr)
        return 2
    binary = os.path.abspath(sys.argv[1])
    tmp = tempfile.mkdtemp(prefix="jharness-tui-")
    home = os.path.join(tmp, "home")
    ws = os.path.join(tmp, "ws")
    os.makedirs(home)
    os.makedirs(ws)
    with open(os.path.join(ws, "a.txt"), "w") as f:
        f.write("old")
    os.makedirs(os.path.join(home, ".jharness"))
    script = os.path.join(home, ".jharness", "statusline.js")
    with open(script, "w") as f:
        f.write("function status(s) { return s.line + ' · SL ' + s.mode; }\n")
    os.chmod(script, 0o600)
    replay = os.path.join(tmp, "replay.jsonl")
    with open(replay, "w") as f:
        f.write(json.dumps({"reply": "Changing it.\n```js\napi.writeFile('a.txt', 'new')\n```"}) + "\n")
        f.write(json.dumps({"reply": "Changed a.txt to new."}) + "\n")
        f.write(json.dumps({"reply": "Spinning.\n```js\nwhile (true) {}\n```"}) + "\n")
        # A background subagent that spins; main spins until it has taken its reply (spec 030), without a clock, as agent code sees whole seconds only.
        f.write(json.dumps({"reply": "```js\napi.spawnAgent({task: 'spin', background: true});\n"
                            "while (JSON.parse(api.agents())[0].steps < 1) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }\n"
                            "'started'\n```"}) + "\n")
        f.write(json.dumps({"reply": "```js\nwhile (true) {}\n```"}) + "\n")
        f.write(json.dumps({"reply": "Background started."}) + "\n")
        # After /stop all, the user switches to the stopped subagent and talks to it (spec 032).
        f.write(json.dumps({"reply": "Hello from sub-1."}) + "\n")

    pid, fd = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execv(binary, [binary, "--home", home, "--cwd", ws, "--replay", replay])
    # A real terminal has a size; without one JLine shortens every prompt.
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    transcript = read_available(fd, 8.0)
    steps = [(b"n\r", 2.0), (b"change a.txt\r", 4.0), (b"y\r", 4.0), (b"/help\r", 1.0), (b"/undo\r", 1.5),
             (b"spin\r", 2.5), (b"\x1b", 2.5),
             (b"bg\r", 5.0), (b"/follow\r", 1.5), (b"\x1b", 1.5), (b"/stop all\r", 4.0),
             (b"/switch sub-1\r", 1.0), (b"hi\r", 2.0), (b"/switch main\r", 1.0), (b"/\t", 1.5), (b"\x15", 0.5), (b"\x04", 3.0)]
    content_after_change = None
    help_end = 0
    tab_help = False
    for keys, wait in steps:
        try:
            os.write(fd, keys)
        except OSError:
            break
        transcript += read_available(fd, wait)
        if keys == b"/\t":
            tab_help = "/model NAME" in transcript[help_end:].decode("utf-8", "replace")
        if keys == b"/help\r":
            help_end = len(transcript)
            with open(os.path.join(ws, "a.txt")) as f:
                content_after_change = f.read()
    _, status = os.waitpid(pid, 0)
    text = transcript.decode("utf-8", "replace")
    with open(os.path.join(ws, "a.txt")) as f:
        content = f.read()
    checks = {
        "trust": "Do you trust " in text and "loosen JHarness rules" in text,
        "banner": "/help for commands" in text,
        "at-once": "The main agent asks:" in text and "the main agent is waiting for you" not in text,
        "asked": "Allow writeFile: write a.txt (3 bytes)?" in text,
        "prompt": "> " in text and "[y] once" in text,
        "step": "step 1: ok" in text,
        "reply": "Changed a.txt to new." in text,
        "help": "/model NAME" in text,
        "tab-help": tab_help,
        "file": content_after_change == "new",
        "diff": "-old" in text and "+new" in text,
        "undo": "Restored a.txt." in text and content == "old",
        # Spec 171: Esc says where the turn stood.
        "esc": re.search(r"Stopped (step [0-9]+ )?while ", text) is not None and "[interrupted]" not in text,
        "switch": "Talking to sub-1" in text and "sub-1> " in text and "Hello from sub-1." in text and "Back to the main agent" in text,
        "follow": "Following sub-1" in text and "Stopped following sub-1; it keeps running" in text and "Stopped sub-1." in text,
        "exit": os.waitstatus_to_exitcode(status) == 0,
        "trust-saved": os.path.exists(os.path.join(home, ".jharness", "trusted.json")),
        # The scroll region leaves the bottom row (of 40) to the status line, and is reset to all 40 at the end.
        "status-line": "\x1b[1;39r" in text and "· ws · SL ask" in text and "\x1b[1;40r" in text[-400:],
    }
    for how in ("quit", "term", "window"):
        checks.update(end(binary, how))
    ok = all(checks.values())
    print(json.dumps({"check": "tui-pty", "status": "pass" if ok else "fail", "checks": checks}))
    if not ok:
        print("transcript:\n" + text, file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
