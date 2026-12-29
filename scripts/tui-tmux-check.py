#!/usr/bin/env python3
"""Manual check of the jharness TUI at several terminal sizes, through tmux (spec 053, D-083).

Usage:
  scripts/tui-tmux-check.py path/to/jharness [--out DIR] [--sizes 80x24,120x40,50x16] [--only plugins] [--repeat N]

Not run in CI: it complements scripts/tui-pty-check.py (which CI runs) with real terminal sizes, a resize, and the
screen as tmux draws it. Run it after any change to the terminal UI and before each release; docs/testing/manual-checks.md
says how. For each size it starts jharness in a detached tmux session (its own server, no user config) with a
recorded reply that has Markdown, then:

  1. answers the trust question with "n", and checks that the prompt starts on the row above the status line (spec 058),
     on a cleared screen with the banner and the session log on top (spec 078);
  2. sends a prompt and waits for the reply;
  3. checks the reply's styles in `capture-pane -e`: bold, a highlighted code line (spec 127) and list bullets; the code block's
     fences are a numbered line and a closing line, with nothing before the code (spec 068), and `/copy 1` copies it;
     Shift+Tab cycles the mode through accept-edits and plan back to ask (spec 069);
  4. checks that the status line is on the last row and nothing else is;
  5. resizes the window and checks that the status line moved to the new last row, with one prompt and one thin line
     above it (spec 117), that the conversation's last lines are still on the screen or in the scrollback, a taller
     window included (spec 123), and that /help keeps its words whole at the narrow width;
  6. sends Ctrl-D and checks that jharness exited 0.

At the first size it also checks the row of waiting questions (spec 068): a background subagent's question shows
above the status line until `/answer` answers it; and the waiting line (spec 110): against a model server that waits
6 seconds, an animated `sonnet is thinking` line shows above the status line, the prompt takes typing meanwhile, and
the line is gone once the reply streams; then a thin line stays under the sent message (spec 112). A foreground subagent
shows only its start line on the main view; `/follow sub-1` shows its steps and diff, and `/agents sub-2` its events (spec 141);
`/close idle` closes both, and `/agents` marks them closed (spec 148). In a git repository
the status line ends with the workspace and its branch, `ws-branch (master)`, and follows the agent's `git switch` and
one made outside JHarness (spec 137). Against a fake System One server, one write's review answers and one times out;
`/reviewer` then shows the server, `timeoutMs`, the counts, the times, the last failure and the timeout hint (spec 143).
In a workspace with AGENTS.md and JHARNESS.md, `/context` names both, in that order (spec 144).
With `checks` set (spec 164), a write runs a slow afterEdit check whose lines show while the prompt takes typing and `/checks`
answers at once; a failing beforeDone check ends with `checks still fail`, and `/checks off` turns them off.
A subagent started with `/a-tester Hi` goes by its name: `[tester] started …` and `[tester] done …` on the main view; after
`/switch tester` the line `Talking to tester (sub-1).`, the end of its last reply, a `tester (sub-1)> ` prompt and `tester` in
the status line (spec 152).

Then it checks the plugin rows (spec 128) at 80x24, 120x40, 50x16 and 50x9: two plugins' rows sit between the prompt and
the status line (one `+N more · /plugins` row under 16 rows, none under 10), the prompt takes typing and Enter while they
redraw, and `/plugins alpha ask` puts the action's text in the input without sending it.

Then, at each size, it copies the example plugin into the project while jharness runs (spec 175): `/plugins changes` and
`/extensions plugins` say it was added after start and that `/plugins reload` loads it; `/plugins reload` loads it, and its row
shows right between the prompt and the status line.

At each size, against a fake server that answers HTTP 502, the retries show as one line in place above the status line while
the prompt takes typing, `/model good` during the retry wait switches at once and the other model answers, a `/model` queued
during a turn applies after Esc with a notice of where the turn stood, and running out of retries says what failed and keeps
the message for the up arrow (spec 171).

At each size, `/events` lists the four levels (none, steps, details, all) and Tab offers them, Tab after `/follow ` offers
main and all, and `/follow all` during a turn shows main's reply untagged and a background subagent's steps and reply
tagged `[sub-1]` while the prompt takes typing; Esc goes back to the main view; `/events details` then adds the api call
lines (spec 176).

At each size, with a recorded reply, `/hook-from-rule` lists the rule in the project's AGENTS.md, `/hook-from-rule 1` shows the
drafted hook's test results and where it would be saved, the save question takes the prompt and a typed `y` saves it, and
`/extensions hooks` says to restart; the status line stays on the last row (spec 167).

At the first size, against a fake server whose reply comes in pieces cut inside words, `/mode plan` typed during the reply prints
its notice on a line of its own, and the reply's lines stay whole and in order (spec 226).

`--only` runs just the named checks (comma-separated: tui, waiting, subagent, waiting-line, dictation, dictation-key, plugins,
plugin-reload, branch, reviewer, instructions, named-agent, model-errors, hook-from-rule, events, checks, beside-reply), and `--repeat N` runs them N times, for a stress
run such as `--only plugins --repeat 30` (spec 151); the summary line counts the runs that failed.

Each capture is saved with its escape codes (DIR/tui-WxH-*.ansi; `cat` one to see it) and as plain text.
Exits 0 if every size passes, 1 if any fails, 2 for bad arguments or no tmux.
"""
import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOCKET = "jharness-tui-check-%d" % os.getpid()
REPLY = "\n".join([
    "The TUI check: **bold text** here.",
    "",
    "```java",
    "int answer = 42;",
    "```",
    "",
    "- first item",
    "- second item",
    "",
    "Done.",
])
SGR = re.compile(r"\x1b\[[0-9;]*m")
# A thin line; tmux may show the box-drawing character as "q" (its line-drawing set).
RULE = re.compile(r"^(\u2500|q){20,}$")


def tmux(*args, check=True):
    p = subprocess.run(["tmux", "-u", "-L", SOCKET, "-f", os.devnull, *args], capture_output=True, text=True, check=False)
    if check and p.returncode != 0:
        raise RuntimeError("tmux " + " ".join(args[:2]) + ": " + p.stderr.strip())
    return p.stdout


def capture(escapes):
    args = ["capture-pane", "-p", "-t", "t"]
    if escapes:
        args.insert(1, "-e")
    return tmux(*args)


def wait_for(text, seconds=15):
    """Waits for text on the screen, with wrapped lines joined (-J), so a long path can't split it."""
    end = time.time() + seconds
    while time.time() < end:
        if text in tmux("capture-pane", "-p", "-J", "-t", "t"):
            return True
        time.sleep(0.1)
    return False


def rows(screen, height):
    lines = screen.split("\n")
    lines = (lines + [""] * height)[:height]
    return lines


def status_row_ok(height, fails, when):
    """The status line ("replay · … · turn 1 …") is the last row, and the row above it isn't another copy."""
    plain = rows(capture(False), height)
    last = plain[height - 1]
    if not last.startswith("replay"):
        fails.append("%s: the last row isn't the status line: %r" % (when, last))
    copies = sum(1 for r in plain if r.startswith("replay ·") or r.strip() == "replay")
    if copies > 1:
        fails.append("%s: %d status lines on the screen" % (when, copies))


def prompt_ok(height, fails, when):
    """Spec 117 (F-10): one empty prompt row on the screen, with one thin line right above it and none right below."""
    plain = rows(capture(False), height)
    empty = [i for i, r in enumerate(plain) if r.rstrip() == ">"]
    if len(empty) != 1:
        fails.append("%s: %d empty prompt rows on the screen" % (when, len(empty)))
        return
    i = empty[0]
    if i == 0 or not RULE.match(plain[i - 1].rstrip()):
        fails.append("%s: no thin line right above the prompt" % when)
    elif i > 1 and RULE.match(plain[i - 2].rstrip()):
        fails.append("%s: a second thin line above the prompt" % when)


def conversation():
    """The text above the prompt, from the scrollback and the screen, with wrapped lines joined: no prompt, thin line or status."""
    lines = []
    for r in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "t").split("\n"):
        r = r.rstrip()
        if r and not RULE.match(r) and not r.startswith(">") and not r.startswith("replay"):
            lines.append(r)
    return lines


def kept_ok(before, fails, when):
    """Spec 123 (F-01): the last lines of the conversation are still on the screen or in the scrollback, in order."""
    after = conversation()
    i = 0
    for line in before[-8:]:
        while i < len(after) and after[i] != line:
            i += 1
        if i == len(after):
            fails.append("%s: a conversation line was lost: %r" % (when, line))
            return
        i += 1


def help_ok(height, fails, when):
    """Spec 117 (F-08): /help wraps at word boundaries; each row it shows is indented or a heading, so none is a cut word."""
    plain = rows(capture(False), height)
    if not any(r.startswith("  Shift+Tab") for r in plain):
        fails.append("%s: /help didn't show its commands" % when)
        return
    # The help is taller than the window; what is on the screen is checked, from its "Commands:" row when it shows.
    stripped = [r.rstrip() for r in plain]
    start = stripped.index("Commands:") + 1 if "Commands:" in stripped else 0
    for r in plain[start:]:
        if RULE.match(r.rstrip()) or r.startswith(">"):
            break
        if r.strip() and not r.startswith(" ") and not r.rstrip().endswith(":"):
            fails.append("%s: a /help row starts in the first column, as a cut word does: %r" % (when, r))
            return


def save(out, name, w, h):
    base = os.path.join(out, "tui-%dx%d-%s" % (w, h, name))
    with open(base + ".ansi", "w", encoding="utf-8") as f:
        f.write(capture(True))
    with open(base + ".txt", "w", encoding="utf-8") as f:
        f.write(capture(False))


def check_size(args, w, h, tmp):
    fails = []
    home = os.path.join(tmp, "home-%dx%d" % (w, h))
    ws = os.path.join(tmp, "ws-%dx%d" % (w, h))
    os.makedirs(home)
    os.makedirs(ws)
    replay = os.path.join(tmp, "replay.jsonl")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "t", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question: " + capture(False).strip()[-300:]]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner after the trust answer"]
        time.sleep(0.5)
        start = rows(capture(False), h)
        # Spec 078: the screen was cleared at start, so the banner is the top line and the session log follows it
        # (after the banner's wrapped rows on a narrow window).
        if not start[0].startswith("JHarness in "):
            save(args.out, "start", w, h)
            fails.append("the banner isn't the top line: row 1 is %r" % start[0])
        elif not any(r.startswith("Session log: ") for r in start[1:4]):
            save(args.out, "start", w, h)
            fails.append("the session log doesn't follow the banner")
        if start[h - 2].rstrip() != ">":
            save(args.out, "start", w, h)
            fails.append("the prompt doesn't start at the bottom: row %d is %r" % (h - 1, start[h - 2]))
        tmux("send-keys", "-t", "t", "Show some Markdown.", "Enter")
        if not wait_for("Done."):
            save(args.out, "noreply", w, h)
            return ["no reply"]
        time.sleep(0.5)
        save(args.out, "reply", w, h)
        styled = capture(True)
        if "\x1b[1mbold text" not in styled:
            fails.append("the bold text isn't bold")
        # Spec 127: the java line is highlighted: the keyword and the number each start with a color of their own.
        code = [l for l in styled.split("\n") if "int answer = 42;" in SGR.sub("", l)]
        if not code or not re.search(r"\x1b\[[0-9;]*mint\b", code[0]) or not re.search(r"\x1b\[[0-9;]*m42", code[0]):
            fails.append("the code line isn't highlighted")
        if "**" in SGR.sub("", styled).replace("```", ""):
            fails.append("raw ** left in the reply")
        plain = capture(False).split("\n")
        if not any(l.startswith("── code 1 · java ─") for l in plain):
            fails.append("no numbered line for the code block")
        if not any(l.startswith("int answer = 42;") for l in plain):
            fails.append("something is printed before the code")
        if any(l.startswith("```") for l in plain):
            fails.append("a raw fence is shown")
        tmux("send-keys", "-t", "t", "/copy 1", "Enter")
        if not wait_for("copied code 1 (1 line)", 5):
            fails.append("/copy 1 didn't copy")
        # Spec 069: Shift+Tab cycles the mode, and the status line shows it.
        time.sleep(0.5)
        before = sum(1 for r in rows(capture(False), h) if r.startswith("qqqq") or r.startswith("────"))
        tmux("send-keys", "-t", "t", "BTab")
        if not wait_for("· accept-edits ·", 5):
            fails.append("Shift+Tab didn't switch to accept-edits")
        tmux("send-keys", "-t", "t", "BTab")
        if not wait_for("· plan ·", 5):
            fails.append("a second Shift+Tab didn't turn plan mode on")
        tmux("send-keys", "-t", "t", "BTab")
        end = time.time() + 5
        while time.time() < end and "· ask ·" not in rows(capture(False), h)[h - 1]:
            time.sleep(0.1)
        if "· ask ·" not in rows(capture(False), h)[h - 1]:
            save(args.out, "shifttab", w, h)
            fails.append("a third Shift+Tab didn't go back to ask: %r" % rows(capture(False), h)[h - 1])
        rules = sum(1 for r in rows(capture(False), h) if r.startswith("qqqq") or r.startswith("────"))
        if rules > before:
            save(args.out, "shifttab", w, h)
            fails.append("Shift+Tab left %d more lines above the input" % (rules - before))
        status_row_ok(h, fails, "%dx%d" % (w, h))
        # A resize: wider and taller, then narrower and shorter, then only narrower (spec 117, F-10).
        small = (max(40, w - 20), max(12, h - 6))
        # Spec 123 (F-01): a taller window, then one only taller, keep the conversation's last lines.
        for nw, nh in ((w + 20, h + 6), (w + 20, h + 10), small, (small[0] - 10, small[1])):
            before = conversation()
            tmux("resize-window", "-t", "t", "-x", str(nw), "-y", str(nh))
            time.sleep(0.8)
            save(args.out, "resized-%dx%d" % (nw, nh), w, h)
            status_row_ok(nh, fails, "resized to %dx%d" % (nw, nh))
            prompt_ok(nh, fails, "resized to %dx%d" % (nw, nh))
            kept_ok(before, fails, "resized to %dx%d" % (nw, nh))
        # Spec 117 (F-08): /help at this width keeps its words whole.
        tmux("send-keys", "-t", "t", "/help", "Enter")
        time.sleep(1.0)
        save(args.out, "help-%dx%d" % (nw, nh), w, h)
        help_ok(nh, fails, "/help at %dx%d" % (nw, nh))
        prompt_ok(nh, fails, "after /help at %dx%d" % (nw, nh))
        tmux("send-keys", "-t", "t", "C-d")
        end = time.time() + 10
        while time.time() < end and tmux("display-message", "-p", "-t", "t", "#{pane_dead}").strip() != "1":
            time.sleep(0.1)
        dead = tmux("display-message", "-p", "-t", "t", "#{pane_dead} #{pane_dead_status}").split()
        if dead[:1] != ["1"]:
            fails.append("Ctrl-D didn't end jharness")
        elif dead[1:] != ["0"]:
            fails.append("jharness exited %s" % " ".join(dead[1:]))
        save(args.out, "exit", w, h)
        # Release test finding F-02 (spec 104): quitting clears the status line, so the shell's output isn't printed over it.
        left = [r for r in capture(False).split("\n") if "· ask ·" in r]
        if left:
            fails.append("the status line stayed on screen after quitting: %r" % left[0])
    finally:
        tmux("kill-server", check=False)
    return fails


def runs_until(ok):
    """Agent code that runs until this JavaScript holds. Not by a clock: agent code sees whole seconds only. The counting keeps its api calls few."""
    return "while (!(%s)) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }" % ok


def runs_until_let_go(name):
    """Agent code that runs until let_go makes this file in the workspace."""
    return runs_until("JSON.parse(api.stat('%s')).exists" % name)


def let_go(ws, name):
    with open(os.path.join(ws, name), "w", encoding="utf-8"):
        pass


WAITING = [
    # The main agent starts a background subagent and waits in its step until the subagent's question waits.
    "```js\napi.spawnAgent({task: 'save c', background: true});\n"
    + runs_until("JSON.parse(api.agents())[0].status === 'waiting'") + "\n"
    "JSON.parse(api.agents())[0].status\n```",
    "```js\napi.writeFile('c.txt', 'saved')\n```",
    "Started it.",
    "Saved c.txt.",
    "Noted.",
]


def check_waiting(args, w, h, tmp):
    """Spec 068: a background subagent's question shows in a row above the status line until it is answered."""
    fails = []
    home = os.path.join(tmp, "home-waiting")
    ws = os.path.join(tmp, "ws-waiting")
    os.makedirs(home)
    os.makedirs(ws)
    replay = os.path.join(tmp, "waiting.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        for r in WAITING:
            f.write(json.dumps({"reply": r}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "t", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "t", "go", "Enter")
        if not wait_for("? 1 waiting: sub-1 (write c.txt"):
            save(args.out, "waiting-none", w, h)
            return ["no row of waiting questions"]
        time.sleep(0.5)
        save(args.out, "waiting", w, h)
        plain = rows(capture(False), h)
        if not plain[h - 2].startswith("? 1 waiting: sub-1 (write c.txt"):
            fails.append("the row isn't above the status line: %r" % plain[h - 2])
        if "Esc stops" in plain[h - 2]:
            fails.append("the waiting line took the questions' row (spec 110 goes above it)")
        if not plain[h - 1].startswith("replay"):
            fails.append("the status line isn't the last row: %r" % plain[h - 1])
        tmux("send-keys", "-t", "t", "/answer sub-1", "Enter")
        if not wait_for("Allow writeFile"):
            save(args.out, "waiting-noask", w, h)
            return fails + ["/answer didn't ask"]
        tmux("send-keys", "-t", "t", "y", "Enter")
        end = time.time() + 10
        while time.time() < end and "waiting:" in capture(False):
            time.sleep(0.2)
        save(args.out, "waiting-answered", w, h)
        if "waiting:" in capture(False):
            fails.append("the row stayed after the answer")
        tmux("send-keys", "-t", "t", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


SUBAGENT_MAIN = [
    # Turn 1: a foreground sub-1 runs a step until /follow sub-1 shows it, then writes a.txt.
    "```js\napi.spawnAgent({task: 'write a.txt'})\n```",
    "```js\n" + runs_until_let_go("sub-1.now") + "\n'waited'\n```",
    "```js\napi.writeFile('a.txt', 'from sub-1\\n')\n```",
    "Wrote a.txt.",
    "Sub-1 wrote a.txt.",
    # Turn 2: a foreground sub-2 writes b.txt while no one follows it.
    "```js\napi.spawnAgent({task: 'write b.txt'})\n```",
    "```js\napi.writeFile('b.txt', 'from sub-2\\n')\n```",
    "Wrote b.txt.",
    "Sub-2 wrote b.txt.",
]


def check_subagent_main(args, w, h, tmp):
    """Spec 141: the main view shows a foreground subagent's start line, not its steps or diff; /follow and /agents do."""
    fails = []
    home = os.path.join(tmp, "home-sub-main")
    ws = os.path.join(tmp, "ws-sub-main")
    os.makedirs(home)
    os.makedirs(ws)
    replay = os.path.join(tmp, "sub-main.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        for r in SUBAGENT_MAIN:
            f.write(json.dumps({"reply": r}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay, "--mode", "accept-edits"])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "t", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "t", "go", "Enter")
        if not wait_for("[sub-1] started: write a.txt (/follow sub-1 to watch)"):
            save(args.out, "sub-main-nostart", w, h)
            return ["no start line for sub-1 on the main view"]
        tmux("send-keys", "-t", "t", "/follow sub-1", "Enter")
        if not wait_for("Following sub-1 (write a.txt", 10):
            save(args.out, "sub-main-nofollow", w, h)
            return ["/follow sub-1 didn't follow the foreground subagent"]
        let_go(ws, "sub-1.now")
        if not wait_for("Sub-1 wrote a.txt.", 20):
            save(args.out, "sub-main-nofollow", w, h)
            return ["the first turn didn't end"]
        time.sleep(0.5)
        save(args.out, "sub-main-follow", w, h)
        text = "\n".join(conversation())
        at = text.find("Following sub-1 (write a.txt")
        if at < 0:
            fails.append("/follow sub-1 didn't follow the foreground subagent")
        else:
            if "[sub-1] step" in text[:at]:
                fails.append("sub-1's steps showed on the main view before /follow")
            watched = text[at:]
            if "[sub-1] step 2: ok" not in watched:
                fails.append("no sub-1 step lines while following it")
            if "+from sub-1" not in watched:
                fails.append("no sub-1 diff while following it")
            if "sub-1 has ended" not in watched:
                fails.append("following didn't end with sub-1")
        tmux("send-keys", "-t", "t", "again", "Enter")
        if not wait_for("Sub-2 wrote b.txt.", 20):
            save(args.out, "sub-main-noturn2", w, h)
            return fails + ["the second turn didn't end"]
        time.sleep(0.5)
        save(args.out, "sub-main", w, h)
        text = "\n".join(conversation())
        second = text[text.find("Sub-1 wrote a.txt."):]
        if "[sub-2] started: write b.txt (/follow sub-2 to watch)" not in second:
            fails.append("no start line for sub-2 on the main view")
        if "[sub-2] step" in second or "from sub-2" in second or "[sub-2] done" in second:
            fails.append("sub-2's steps, diff or end showed on the main view")
        tmux("send-keys", "-t", "t", "/agents sub-2", "Enter")
        # Its 20 lines push the header off a 24-row screen, so the scrollback is read.
        end = time.time() + 15
        while time.time() < end and "events of sub-2" not in "\n".join(conversation()):
            time.sleep(0.2)
        time.sleep(0.5)
        save(args.out, "sub-main-agents", w, h)
        listed = "\n".join(conversation())
        listed = listed[listed.find("events of sub-2"):]
        if "file.changed" not in listed or "b.txt" not in listed or "loop.result" not in listed:
            fails.append("/agents sub-2 doesn't show its step and change")
        # Spec 148: /close idle closes both finished subagents; /agents marks them closed.
        tmux("send-keys", "-t", "t", "/close idle", "Enter")
        if not wait_for("Closed sub-1, sub-2.", 10):
            save(args.out, "sub-main-close", w, h)
            fails.append("/close idle didn't close sub-1 and sub-2")
        tmux("send-keys", "-t", "t", "/agents", "Enter")
        end = time.time() + 10
        while time.time() < end and "/close NAME closes an idle one" not in "\n".join(conversation()):
            time.sleep(0.2)
        rows = [r for r in conversation() if re.match(r"^sub-[12] ", r)]
        if len([r for r in rows[-2:] if " closed " in r]) != 2:
            save(args.out, "sub-main-closed", w, h)
            fails.append("/agents doesn't mark sub-1 and sub-2 closed: " + repr(rows[-2:]))
        tmux("send-keys", "-t", "t", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def check_waiting_line(args, w, h, tmp):
    """Spec 110: while the model hasn't answered, an animated line says so above the status line; then it goes."""
    fails = []
    home = os.path.join(tmp, "home-waiting-line")
    ws = os.path.join(tmp, "ws-waiting-line")
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    port_file = os.path.join(tmp, "slow.port")
    server = subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "test", "llm", "servers", "slow_model_server.py"),
                               port_file, "6"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        end = time.time() + 10
        while time.time() < end and not (os.path.exists(port_file) and pathlib.Path(port_file).read_text(encoding="utf-8").strip()):
            time.sleep(0.1)
        port = pathlib.Path(port_file).read_text(encoding="utf-8").strip()
        with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
            json.dump({"model": "sonnet", "models": {"sonnet": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:%s/v1" % port,
                                                                "model": "slow", "contextWindow": 32768}}}, f)
        cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws])
        tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
        tmux("set-option", "-t", "t", "remain-on-exit", "on")
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "t", "Say something.", "Enter")
        if not wait_for("sonnet is thinking", 5):
            save(args.out, "waiting-line-none", w, h)
            return ["no waiting line"]
        tmux("send-keys", "-t", "t", "typed meanwhile")
        time.sleep(1.5)
        save(args.out, "waiting-line", w, h)
        plain = rows(capture(False), h)
        if not re.match(r"^. sonnet is thinking \u00b7 \d+s \u00b7 Esc stops", plain[h - 2]):
            fails.append("the waiting line isn't above the status line: %r" % plain[h - 2])
        if not plain[h - 1].startswith("sonnet (slow)"):
            fails.append("the status line isn't the last row: %r" % plain[h - 1])
        if plain[h - 3].rstrip() != "> typed meanwhile":
            fails.append("the prompt didn't take typing above the waiting line: %r" % plain[h - 3])
        if not RULE.match(plain[h - 4].rstrip()) or plain[h - 5].rstrip() != "> Say something.":
            fails.append("while thinking, one line (the prompt's) should be under the sent message: %r" % plain[h - 6:h - 3])
        first = plain[h - 2][0]
        time.sleep(0.4)
        if rows(capture(False), h)[h - 2][0] == first:
            fails.append("the spinner didn't move")
        if not wait_for("The answer is here.", 15):
            save(args.out, "waiting-line-noreply", w, h)
            return fails + ["no reply"]
        time.sleep(0.6)
        save(args.out, "waiting-line-done", w, h)
        if "is thinking" in capture(False):
            fails.append("the waiting line stayed after the reply")
        done = [r.rstrip() for r in rows(capture(False), h)]
        if "> Say something." not in done:
            fails.append("the sent message isn't on screen after the reply")
        else:
            i = done.index("> Say something.")
            after = done[i + 1:i + 3]
            if len(after) < 2 or not RULE.match(after[0]) or not after[1].startswith("The answer"):
                fails.append("no thin line between the sent message and the reply (spec 112): %r" % after)
        tmux("send-keys", "-t", "t", "C-u")
        tmux("send-keys", "-t", "t", "C-d")
    finally:
        tmux("kill-server", check=False)
        server.kill()
    return fails


def check_dictation(args, w, h, tmp):
    """Spec 111: Ctrl+G says what dictation lacks; with a stand-in whisper-cli and model it records or says why not."""
    fails = []
    home = os.path.join(tmp, "home-dictation")
    ws = os.path.join(tmp, "ws-dictation")
    bindir = os.path.join(tmp, "bin-dictation")
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    os.makedirs(bindir)
    with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
        # Spec 147: a key the terminal owns is refused at the start, naming the allowed keys, and Ctrl+G stays.
        json.dump({"model": "local", "models": {"local": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:9/v1",
                                                          "model": "none", "contextWindow": 32768}},
                   "ui": {"dictationKey": "Ctrl+C"}}, f)
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws])
    path = bindir + ":/usr/bin:/bin"
    try:
        tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color PATH=" + path + " " + cmd)
        tmux("set-option", "-t", "t", "remain-on-exit", "on")
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        if not wait_for("can't be used: Ctrl+C is the interrupt key", 5) or not wait_for("Using Ctrl+G.", 2):
            save(args.out, "dictation-key-warning", w, h)
            fails.append("ui.dictationKey Ctrl+C gave no start-up warning")
        tmux("send-keys", "-t", "t", "C-g")
        if not wait_for("dictation needs whisper.cpp", 5):
            save(args.out, "dictation-no-whisper", w, h)
            fails.append("Ctrl+G without whisper-cli didn't say so")
        # A stand-in whisper-cli and a model file of the right size: now it records, or says why it can't.
        stand_in = os.path.join(bindir, "whisper-cli")
        with open(stand_in, "w", encoding="utf-8") as f:
            # Like whisper-cli: log lines on stderr and stdout, the transcript in the -of file (spec 112).
            f.write("#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do [ \"$1\" = -of ] && out=$2; shift; done\n"
                    "echo 'read_audio_data: reading audio data' >&2\necho 'OMP: Warning #179: log line'\n"
                    "echo ' stand-in transcript' > \"$out.txt\"\n")
        os.chmod(stand_in, 0o755)
        models = os.path.join(home, ".cache", "jharness", "models")
        os.makedirs(models)
        with open(os.path.join(models, "ggml-base.en.bin"), "wb") as f:
            f.truncate(147964211)
        tmux("send-keys", "-t", "t", "C-g")
        time.sleep(1.5)
        screen = capture(False)
        if "recording" in screen:
            save(args.out, "dictation-recording", w, h)
            tmux("send-keys", "-t", "t", "typed while recording")
            time.sleep(0.5)
            if "typed while recording" not in capture(False):
                fails.append("the prompt didn't take typing while recording")
            tmux("send-keys", "-t", "t", "C-g")
            if not wait_for("▸ dictation", 15) and "stand-in transcript" not in capture(False):
                fails.append("stopping the recording said nothing")
        elif "dictation: " not in screen:
            fails.append("Ctrl+G with whisper-cli and a model neither recorded nor said why")
        save(args.out, "dictation-done", w, h)
        if "internal error" in capture(False):
            fails.append("dictation crashed: " + " ".join(l.strip() for l in rows(capture(False), h) if "internal error" in l or "Error" in l))
        print("  dictation: " + " | ".join(l.strip() for l in rows(capture(False), h) if "dictat" in l or "transcript" in l), flush=True)
        tmux("send-keys", "-t", "t", "still live")
        time.sleep(0.5)
        if "still live" not in capture(False):
            fails.append("the prompt stopped taking typing")
        tmux("send-keys", "-t", "t", "C-u")
        tmux("send-keys", "-t", "t", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def check_dictation_key(args, w, h, tmp):
    """Spec 147: ui.dictationKey Ctrl+T dictates, /help names it, and Ctrl+G no longer does."""
    fails = []
    home = os.path.join(tmp, "home-dictation-key")
    ws = os.path.join(tmp, "ws-dictation-key")
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
        json.dump({"model": "local", "models": {"local": {"provider": "openai-compatible", "baseUrl": "http://127.0.0.1:9/v1",
                                                          "model": "none", "contextWindow": 32768}},
                   "ui": {"dictationKey": "Ctrl+T"}}, f)
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws])
    try:
        # No whisper-cli on PATH: the key's answer is the line saying so, which shows it reached dictation.
        tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color PATH=/usr/bin:/bin " + cmd)
        tmux("set-option", "-t", "t", "remain-on-exit", "on")
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "t", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        if "dictationKey" in capture(False):
            fails.append("Ctrl+T was refused: " + " ".join(l.strip() for l in rows(capture(False), h) if "dictationKey" in l))
        tmux("send-keys", "-t", "t", "-l", "typed")
        tmux("send-keys", "-t", "t", "C-g")
        time.sleep(0.8)
        if "dictation needs whisper.cpp" in capture(False):
            fails.append("Ctrl+G still dictates with ui.dictationKey Ctrl+T")
        if "typed" not in capture(False):
            fails.append("Ctrl+G dropped the typed text")
        tmux("send-keys", "-t", "t", "C-u")
        tmux("send-keys", "-t", "t", "C-t")
        if not wait_for("dictation needs whisper.cpp", 5):
            save(args.out, "dictation-key", w, h)
            fails.append("Ctrl+T didn't reach dictation")
        tmux("send-keys", "-t", "t", "/help", "Enter")
        if not wait_for("Ctrl+T          dictate", 5):
            save(args.out, "dictation-key-help", w, h)
            fails.append("/help doesn't name Ctrl+T")
        save(args.out, "dictation-key", w, h)
        tmux("send-keys", "-t", "t", "C-u")
        tmux("send-keys", "-t", "t", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


PLUGIN_JS = """
function init(ctx) { return {state: 0, display: {line: ctx.name + ' ready'}, actions: [{id: 'ask', label: 'Ask', send: 'Summarize the notes'}]}; }
function onEvents(events, n) { n = (n || 0) + 1; return {state: n, display: {line: 'runs ' + n}}; }
"""


def check_plugins(args, w, h, tmp):
    """Spec 128: the plugin rows between the prompt and the status line; a send action only fills the input."""
    fails = []
    home = os.path.join(tmp, "home-plugins-%dx%d" % (w, h))
    ws = os.path.join(tmp, "ws-plugins-%dx%d" % (w, h))
    os.makedirs(ws)
    for name in ("alpha", "bravo"):
        d = os.path.join(home, ".jharness", "plugins", name)
        os.makedirs(d)
        with open(os.path.join(d, "plugin.json"), "w", encoding="utf-8") as f:
            json.dump({"description": "check " + name, "events": ["turn.completed"]}, f)
        with open(os.path.join(d, "plugin.js"), "w", encoding="utf-8") as f:
            f.write(PLUGIN_JS)
    replay = os.path.join(tmp, "replay-plugins-%dx%d.jsonl" % (w, h))
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": "Noted."}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    try:
        tmux("new-session", "-d", "-s", "p", "-x", str(w), "-y", str(h), "env TERM=xterm-256color " + cmd)
        tmux("set-option", "-t", "=p:", "remain-on-exit", "on")
        target = "=p:"

        def screen():
            return tmux("capture-pane", "-p", "-t", target)

        def wait(text, seconds=15):
            end = time.time() + seconds
            while time.time() < end:
                if text in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", target):
                    return True
                time.sleep(0.1)
            return False

        def bottom():
            return rows(screen(), h)

        if not wait("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", target, "n", "Enter")
        if not wait("/help for commands"):
            return ["no banner: %r" % screen()[-300:]]
        if h < 10:
            time.sleep(1.5)
            plain = bottom()
            if any(r.startswith(("alpha \u00b7", "bravo \u00b7", "+")) for r in plain[h - 4:]):
                fails.append("plugin rows in a window under 10 rows: %r" % plain[h - 4:])
        else:
            want = ["alpha \u00b7 alpha ready", "bravo \u00b7 bravo ready"] if h >= 16 else ["+2 more \u00b7 /plugins"]
            # Each plugin's init runs on its own thread, so their rows can arrive in either order, and a redraw under load
            # can show one before the other: poll the visible screen until every row sits above the status line.
            end = time.time() + 15
            while True:
                plain = [r.rstrip() for r in bottom()]
                if plain[h - 1 - len(want):h - 1] == want or time.time() > end:
                    break
                time.sleep(0.2)
            if not any(t in r for t in want for r in plain):
                return ["no plugin rows: %r" % plain[h - 5:]]
            got = plain[h - 1 - len(want):h - 1]
            if got != want:
                fails.append("the plugin rows aren't right above the status line: %r" % plain[h - 5:])
            if plain[h - 2 - len(want)] != ">":
                at = [i for i, r in enumerate(plain) if r == ">"]
                fails.append("the prompt isn't right above the plugin rows (it is on row %s of %d): %r" % (at or "none", h, plain[h - 5:]))
        tmux("send-keys", "-t", target, "Say something.", "Enter")
        if not wait("Noted."):
            return fails + ["no reply"]
        if h >= 16 and not wait("alpha \u00b7 runs 1", 5):
            fails.append("the rows didn't change after the turn: %r" % bottom()[h - 5:])
        tmux("send-keys", "-t", target, "/plugins alpha ask", "Enter")
        if not wait("> Summarize the notes", 5):
            fails.append("the send action didn't fill the input: %r" % bottom()[h - 5:])
        time.sleep(0.5)
        if "no more replies" in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", target):
            fails.append("the send action sent a message")
        with open(os.path.join(args.out, "tui-plugins-%dx%d.txt" % (w, h)), "w", encoding="utf-8") as f:
            f.write(screen())
        with open(os.path.join(args.out, "tui-plugins-%dx%d.ansi" % (w, h)), "w", encoding="utf-8") as f:
            f.write(tmux("capture-pane", "-p", "-e", "-t", target))
        tmux("send-keys", "-t", target, "C-u")
        tmux("send-keys", "-t", target, "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def check_plugin_reload(args, w, h, tmp):
    """Spec 175: a plugin copied into the project while jharness runs: /plugins NAME says so, /plugins reload loads it."""
    fails = []
    home = os.path.join(tmp, "home-reload-%dx%d" % (w, h))
    ws = os.path.join(tmp, "ws-reload-%dx%d" % (w, h))
    os.makedirs(home)
    os.makedirs(ws)
    replay = os.path.join(tmp, "replay-reload-%dx%d.jsonl" % (w, h))
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": "Noted."}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    session = "r%dx%d" % (w, h)
    target = "=" + session + ":"
    try:
        tmux("new-session", "-d", "-s", session, "-x", str(w), "-y", str(h), "env TERM=xterm-256color " + cmd)
        tmux("set-option", "-t", target, "remain-on-exit", "on")

        def joined():
            return tmux("capture-pane", "-p", "-J", "-S", "-", "-t", target)

        def flat():
            # JHarness wraps its own lines at words to the width, so the text is matched with every line break as a space.
            return re.sub(r"\s+", " ", joined())

        def wait(text, seconds=15, times=1):
            end = time.time() + seconds
            while time.time() < end:
                if flat().count(text) >= times:
                    return True
                time.sleep(0.1)
            return False

        if not wait("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", target, "y", "Enter")
        if not wait("/help for commands"):
            return ["no banner: %r" % joined()[-300:]]
        # The user's report: the example copied into the project while jharness runs.
        shutil.copytree(os.path.join(ROOT, "examples", ".jharness", "plugins", "changes"), os.path.join(ws, ".jharness", "plugins", "changes"))
        tmux("send-keys", "-t", target, "/plugins changes", "Enter")
        hint = "New plugin changes (project) added after start, not loaded yet; /plugins reload loads it."
        if not wait(hint):
            fails.append("/plugins changes didn't say it was added after start: %r" % joined()[-400:])
        if "No plugin changes." in flat():
            fails.append("/plugins changes still says \"No plugin changes.\"")
        tmux("send-keys", "-t", target, "/extensions plugins", "Enter")
        if not wait(hint, times=2):
            fails.append("/extensions plugins didn't give the hint: %r" % joined()[-400:])
        tmux("send-keys", "-t", target, "/plugins reload", "Enter")
        if not wait("new plugin changes (project), loaded"):
            fails.append("/plugins reload didn't load it: %r" % joined()[-400:])
        # Its row, between the prompt and the status line: "changes · no git · 0 files changed".
        end = time.time() + 15
        row = None
        while time.time() < end:
            plain = [r.rstrip() for r in rows(tmux("capture-pane", "-p", "-t", target), h)]
            row = plain[h - 2]
            if row.startswith("changes \u00b7"):
                break
            time.sleep(0.2)
        if not row or not row.startswith("changes \u00b7"):
            fails.append("no plugin row right above the status line: %r" % plain[h - 5:])
        elif plain[h - 3] != ">":
            fails.append("the prompt isn't right above the plugin row: %r" % plain[h - 5:])
        tmux("send-keys", "-t", target, "/plugins", "Enter")
        if not wait("1 plugin runs now: changes."):
            fails.append("no count after the reload")
        with open(os.path.join(args.out, "tui-plugin-reload-%dx%d.txt" % (w, h)), "w", encoding="utf-8") as f:
            f.write(tmux("capture-pane", "-p", "-t", target))
        with open(os.path.join(args.out, "tui-plugin-reload-%dx%d.ansi" % (w, h)), "w", encoding="utf-8") as f:
            f.write(tmux("capture-pane", "-p", "-e", "-t", target))
        tmux("send-keys", "-t", target, "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


HOOK_REPLY = "\n".join([
    "A hook for it:",
    "",
    "```hook",
    "function preTool(call) {",
    "  if ((call.api === \"writeFile\" || call.api === \"editFile\") && /(^|\\/)package-lock\\.json$/.test(call.detail.path || \"\")) {",
    "    return {block: \"package-lock.json is written by npm\"};",
    "  }",
    "  return null;",
    "}",
    "```",
    "",
    "```json",
    "{\"name\": \"no-lock-edits\", \"cases\": [",
    "  {\"expect\": \"block\", \"call\": {\"api\": \"writeFile\", \"detail\": {\"path\": \"package-lock.json\"}}},",
    "  {\"expect\": \"allow\", \"call\": {\"api\": \"writeFile\", \"detail\": {\"path\": \"package.json\"}}}",
    "]}",
    "```",
])


def check_hook_from_rule(args, w, h, tmp):
    """Spec 167: /hook-from-rule lists the rule, shows the draft's test, asks, saves after y and says to restart."""
    fails = []
    home = os.path.join(tmp, "home-hook-%dx%d" % (w, h))
    ws = os.path.join(tmp, "ws-hook-%dx%d" % (w, h))
    os.makedirs(home)
    os.makedirs(ws)
    with open(os.path.join(ws, "AGENTS.md"), "w", encoding="utf-8") as f:
        f.write("# Rules\n\n- Never edit package-lock.json by hand.\n- Use clear names.\n")
    replay = os.path.join(tmp, "replay-hook-%dx%d.jsonl" % (w, h))
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": HOOK_REPLY}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    session = "h%dx%d" % (w, h)
    target = "=" + session + ":"
    try:
        tmux("new-session", "-d", "-s", session, "-x", str(w), "-y", str(h), "env TERM=xterm-256color " + cmd)
        tmux("set-option", "-t", target, "remain-on-exit", "on")

        def joined():
            return tmux("capture-pane", "-p", "-J", "-S", "-", "-t", target)

        def flat():
            # JHarness wraps its own lines to the width, so the text is matched with every line break as a space.
            return re.sub(r"\s+", " ", joined())

        def wait(text, seconds=15, times=1):
            end = time.time() + seconds
            while time.time() < end:
                if flat().count(text) >= times:
                    return True
                time.sleep(0.1)
            return False

        if not wait("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", target, "n", "Enter")
        if not wait("/help for commands"):
            return ["no banner: %r" % joined()[-300:]]
        tmux("send-keys", "-t", target, "/hook-from-rule", "Enter")
        if not wait("1. Never edit package-lock.json by hand. (AGENTS.md)"):
            fails.append("/hook-from-rule didn't list the rule: %r" % joined()[-400:])
        if "Use clear names." in flat().split("/hook-from-rule 1")[0].split("Rules in your")[-1]:
            fails.append("a sentence without a rule word was listed")
        tmux("send-keys", "-t", target, "/hook-from-rule 1", "Enter")
        if not wait("Hook no-lock-edits: 2 of 2 cases passed in the hook sandbox."):
            fails.append("no test results: %r" % joined()[-600:])
        if not wait("It would be saved to ~/.jharness/hooks/no-lock-edits.js"):
            fails.append("no path: %r" % joined()[-600:])
        if not wait("[y] yes [n] no:"):
            fails.append("no save question: %r" % joined()[-600:])
        else:
            tmux("send-keys", "-t", target, "y", "Enter")
            if not wait("Saved ~/.jharness/hooks/no-lock-edits.js. Hooks load only at start, so restart jharness to use it."):
                fails.append("not saved after y: %r" % joined()[-600:])
        path = os.path.join(home, ".jharness", "hooks", "no-lock-edits.js")
        if not os.path.isfile(path):
            fails.append("no file at " + path)
        # The worker ends right after the save; keys typed before that wait in the input (spec 154), so let it end first.
        time.sleep(1)
        tmux("send-keys", "-t", target, "C-u")
        tmux("send-keys", "-t", target, "/extensions hooks", "Enter")
        if not wait("restart jharness to use it.", 10, 2):
            fails.append("/extensions hooks didn't name it for a restart: %r" % joined()[-400:])
        time.sleep(0.5)
        plain = [r.rstrip() for r in rows(tmux("capture-pane", "-p", "-t", target), h)]
        if not plain[h - 1].startswith("replay"):
            fails.append("the status line isn't on the last row: %r" % plain[h - 3:])
        with open(os.path.join(args.out, "tui-hook-from-rule-%dx%d.txt" % (w, h)), "w", encoding="utf-8") as f:
            f.write(joined())
        with open(os.path.join(args.out, "tui-hook-from-rule-%dx%d.ansi" % (w, h)), "w", encoding="utf-8") as f:
            f.write(tmux("capture-pane", "-p", "-e", "-t", target))
        tmux("send-keys", "-t", target, "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def git(ws, *args):
    """Test setup only: git in the test repository, with a fixed identity."""
    subprocess.run(["git", "-C", ws, "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
                   check=True, capture_output=True)


def last_row_ends(text, h, seconds=10):
    end = time.time() + seconds
    while time.time() < end:
        if rows(capture(False), h)[h - 1].rstrip().endswith(text):
            return True
        time.sleep(0.2)
    return False


def check_branch(args, w, h, tmp):
    """Spec 137: the status line shows the branch, after the agent's git switch and after one made outside JHarness."""
    fails = []
    if not shutil.which("git"):
        return ["git isn't installed"]
    home = os.path.join(tmp, "home-branch")
    ws = os.path.join(tmp, "ws-branch")
    os.makedirs(home)
    os.makedirs(ws)
    git(ws, "init", "-q", "-b", "master")
    git(ws, "commit", "-q", "--allow-empty", "-m", "init")
    replay = os.path.join(tmp, "branch.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": "```js\napi.git({op: 'switch', branch: 'agent-branch', create: true})\n```"}) + "\n")
        f.write(json.dumps({"reply": "Switched."}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        if not last_row_ends("ws-branch (master)", h):
            save(args.out, "branch-start", w, h)
            return ["the status line doesn't end with ws-branch (master): %r" % rows(capture(False), h)[h - 1]]
        tmux("send-keys", "-t", "=t:", "switch", "Enter")
        if not wait_for("Allow git"):
            save(args.out, "branch-noask", w, h)
            return ["the agent's git switch didn't ask"]
        tmux("send-keys", "-t", "=t:", "y", "Enter")
        if not wait_for("Switched."):
            save(args.out, "branch-noreply", w, h)
            return ["no reply after the switch"]
        if not last_row_ends("ws-branch (agent-branch)", h, 5):
            save(args.out, "branch-agent", w, h)
            fails.append("the agent's switch didn't show: %r" % rows(capture(False), h)[h - 1])
        git(ws, "switch", "-q", "-c", "outside")
        if not last_row_ends("ws-branch (outside)", h, 6):
            save(args.out, "branch-outside", w, h)
            fails.append("a switch outside JHarness didn't show: %r" % rows(capture(False), h)[h - 1])
        save(args.out, "branch", w, h)
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def scroll_wait(text, seconds):
    """Waits for text on the screen or in the scrollback, with wrapped lines joined."""
    end = time.time() + seconds
    while time.time() < end:
        shown = tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:")
        # A line the TUI redrew may not be marked as wrapped, so also look with the rows run together.
        if text in shown or text in "".join(r.rstrip() for r in shown.split("\n")):
            return True
        time.sleep(0.2)
    return False


def check_reviewer(args, w, h, tmp):
    """Spec 143: /reviewer shows a server reviewer's settings, its reviews, their times and a timeout's hint."""
    import http.server
    import threading
    fails = []
    calls = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            calls.append(len(body))
            # The first answers in 0.1 s; the second takes longer than timeoutMs.
            time.sleep(0.1 if len(calls) == 1 else 3.0)
            out = json.dumps({"answers": {"fits": {"type": "noul", "noul": 0.95}}}).encode()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
            except OSError:
                pass

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    home = os.path.join(tmp, "home-reviewer")
    ws = os.path.join(tmp, "ws-reviewer")
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
        json.dump({"reviewer": {"enabled": True, "url": "http://127.0.0.1:%d/v1/systemone" % server.server_address[1], "timeoutMs": 1500}}, f)
    replay = os.path.join(tmp, "reviewer.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        for name in ("a", "b"):
            f.write(json.dumps({"reply": "```js\napi.writeFile('%s.txt', 'x')\n```" % name}) + "\n")
            f.write(json.dumps({"reply": "Wrote %s." % name}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        for name, review in (("a", None), ("b", "reviewer failed on writeFile: no answer within 1500 ms")):
            tmux("send-keys", "-t", "=t:", "write " + name, "Enter")
            if not scroll_wait("api.writeFile('%s.txt'" % name, 5):
                # Typed while the last turn's prompt was still settling: the text is in the input; Enter again sends it.
                tmux("send-keys", "-t", "=t:", "Enter")
            if review and not scroll_wait(review, 15):
                save(args.out, "reviewer-nofail-" + name, w, h)
                return ["the second review didn't time out"]
            if not scroll_wait("Allow writeFile: write %s.txt" % name, 15):
                save(args.out, "reviewer-noask-" + name, w, h)
                return ["writing %s.txt didn't ask" % name]
            tmux("send-keys", "-t", "=t:", "y", "Enter")
            if not scroll_wait("Wrote %s." % name, 15):
                save(args.out, "reviewer-noreply-" + name, w, h)
                return ["no reply after writing %s.txt" % name]
        tmux("send-keys", "-t", "=t:", "/reviewer", "Enter")
        if not scroll_wait("Reviews: ", 5):
            # As above: an Enter right after a turn can be lost under load; the command waits in the input.
            tmux("send-keys", "-t", "=t:", "Enter")
        # The scrollback too (-S -), with wrapped lines joined: the output may scroll at 80x24.
        for text in ("Action reviewer: jev-latest at http://127.0.0.1:%d/v1/systemone\n" % server.server_address[1], "timeoutMs 1500 · onError ask",
                     "Reviews: 2 (1 allowed, 0 asked, 0 refused) · 1 failed", "Time: median",
                     "Last failure: writeFile: no answer within 1500 ms",
                     "1 of 2 reviews timed out (1.5 s)", "Details: jharness log last --type review. --type reviewer."):
            if not scroll_wait(text, 15):
                fails.append("/reviewer doesn't show %r" % text)
        if fails:
            with open(os.path.join(args.out, "tui-%dx%d-reviewer-fail.txt" % (w, h)), "w", encoding="utf-8") as f:
                f.write(tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:"))
        save(args.out, "reviewer", w, h)
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
        server.shutdown()
    return fails


def check_instructions(args, w, h, tmp):
    """Spec 144: /context names the instruction files read, AGENTS.md before JHARNESS.md, in an untrusted project too."""
    home = os.path.join(tmp, "home-instructions")
    ws = os.path.join(tmp, "ws-instructions")
    os.makedirs(home)
    os.makedirs(ws)
    for name in ("AGENTS.md", "JHARNESS.md"):
        with open(os.path.join(ws, name), "w", encoding="utf-8") as f:
            f.write("Notes from " + name + ".\n")
    replay = os.path.join(tmp, "replay.jsonl")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "=t:", "/context", "Enter")
        if not wait_for("Instructions: AGENTS.md, JHARNESS.md"):
            save(args.out, "instructions", w, h)
            return ["/context doesn't name AGENTS.md, JHARNESS.md"]
        save(args.out, "instructions", w, h)
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
    return []


def check_checks(args, w, h, tmp):
    """Spec 164: check lines while the prompt takes typing; /checks during the turn; still failing; /checks off."""
    fails = []
    if not shutil.which("git") or not shutil.which("sleep"):
        return ["git or sleep isn't installed"]
    home = os.path.join(tmp, "home-checks")
    ws = os.path.join(tmp, "ws-checks")
    tools = os.path.join(home, ".jharness", "tools")
    os.makedirs(tools)
    os.makedirs(ws)
    with open(os.path.join(tools, "pause.json"), "w", encoding="utf-8") as f:
        json.dump({"description": "waits 4 s", "executable": "sleep", "proxy": "none", "operations": {"wait": {"args": ["4"]}}}, f)
    with open(os.path.join(tools, "gitv.json"), "w", encoding="utf-8") as f:
        json.dump({"description": "fails", "executable": "git", "proxy": "none",
                   "operations": {"bad": {"args": ["rev-parse", "--verify", "no-such-ref-164"]}}}, f)
    with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
        json.dump({"permissions": {"mode": "auto"}, "checks": {
            "afterEdit": [{"tool": "pause", "op": "wait", "label": "slow check", "paths": ["*.txt"]}],
            "beforeDone": [{"tool": "gitv", "op": "bad", "label": "bad ref"}], "maxContinues": 0}}, f)
    replay = os.path.join(tmp, "checks.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": "```js\napi.writeFile('a.txt', 'x')\n```"}) + "\n")
        f.write(json.dumps({"reply": "Wrote it."}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "y", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "=t:", "write", "Enter")
        if not scroll_wait("check slow check: running", 15):
            save(args.out, "checks-norun", w, h)
            return ["no line for the running check"]
        # The main chat stays live: /checks answers at once, while the check runs.
        tmux("send-keys", "-t", "=t:", "/checks", "Enter")
        if not scroll_wait("slow check (*.txt) · not run yet", 3):
            save(args.out, "checks-busy", w, h)
            fails.append("/checks didn't answer while the check ran")
        tmux("send-keys", "-t", "=t:", "typed meanwhile")
        if not wait_for("> typed meanwhile", 3):
            save(args.out, "checks-typing", w, h)
            fails.append("the prompt didn't take typing while the check ran")
        tmux("send-keys", "-t", "=t:", "C-u")
        if not scroll_wait("check slow check: passed (", 15):
            save(args.out, "checks-nopass", w, h)
            fails.append("no passed line for the slow check")
        if not scroll_wait("check bad ref: failed (exit ", 10) or not scroll_wait("checks still fail: bad ref", 10):
            save(args.out, "checks-nofail", w, h)
            fails.append("no failed line or no still-failing line for the beforeDone check")
        tmux("send-keys", "-t", "=t:", "/checks off", "Enter")
        if not scroll_wait("Checks are off for this session", 5):
            fails.append("/checks off didn't answer")
        save(args.out, "checks", w, h)
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def check_named_agent(args, w, h, tmp):
    """Spec 152: a subagent started with /a-tester goes by its name: its lines, the /switch line, the prompt, the status line."""
    fails = []
    home = os.path.join(tmp, "home-named")
    ws = os.path.join(tmp, "ws-named")
    os.makedirs(os.path.join(home, ".jharness", "agents", "tester"))
    os.makedirs(ws)
    with open(os.path.join(home, ".jharness", "agents", "tester", "agent.json"), "w", encoding="utf-8") as f:
        f.write('{"description": "tests things"}\n')
    replay = os.path.join(tmp, "named.jsonl")
    with open(replay, "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": "Both parts build.\n\nTell me what to run: both parts, or only the backend."}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "=t:", "/a-tester Hi", "Enter")
        if not wait_for("[tester] done after 0 steps (/agents sub-1 shows its events)", 20):
            save(args.out, "named-nodone", w, h)
            return ["no done line naming tester"]
        if "[tester] started in the background: Hi (/follow sub-1 to watch)" not in "\n".join(conversation()):
            fails.append("no start line naming tester")
        tmux("send-keys", "-t", "=t:", "/switch tester", "Enter")
        if not wait_for("Talking to tester (sub-1). Your messages go to it"):
            save(args.out, "named-noswitch", w, h)
            return fails + ["no /switch line naming tester"]
        time.sleep(0.5)
        save(args.out, "named", w, h)
        text = "\n".join(conversation())
        # At 80 columns the line is cut from the left to fit: "Its last reply ended with: …ll me what to run: …".
        if not re.search(r"Its last reply ended with: …?[a-zA-Z ]*me what to run: both parts, or only the backend\.", text):
            fails.append("the /switch line doesn't show the end of its last reply")
        plain = rows(SGR.sub("", capture(True)), h)
        if not any(r.startswith("tester (sub-1)>") for r in plain):
            fails.append("no tester (sub-1)> prompt")
        if not re.match(r"^replay · .*tester · ask", plain[h - 1]):
            fails.append("the status line doesn't name tester: " + repr(plain[h - 1]))
        tmux("send-keys", "-t", "=t:", "/switch main", "Enter")
        if not wait_for("Back to the main agent"):
            fails.append("/switch main didn't go back")
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def check_events(args, w, h, tmp):
    """Spec 176: /events' four levels and Tab; /follow's Tab choices; /follow all during a turn, the prompt live, Esc back
    to the main view; /events details adds the api call lines."""
    fails = []
    home = os.path.join(tmp, "home-events-%dx%d" % (w, h))
    ws = os.path.join(tmp, "ws-events-%dx%d" % (w, h))
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    # No turn by itself when the subagent ends: the replies stay in order.
    with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
        f.write('{"agent": {"autoTurns": 0}}\n')
    replay = os.path.join(tmp, "events-%dx%d.jsonl" % (w, h))
    # Main starts a background subagent and works until its replies were seen; meanwhile the subagent takes the next two (a step until
    # all agents are followed, then its answer), and main the last two.
    replies = [
        "```js\napi.spawnAgent({task: 'count to two', background: true});\n" + runs_until_let_go("main.now") + "\n'ok'\n```",
        "```js\n" + runs_until_let_go("sub-1.now") + "\n'waited'\n```",
        "Sub says hi.\nAll done.",
        "Main done.",
        "```js\napi.readFile('a.txt')\n```",
        "Read the file.",
    ]
    with open(os.path.join(ws, "a.txt"), "w", encoding="utf-8") as f:
        f.write("hello\n")
    with open(replay, "w", encoding="utf-8") as f:
        for r in replies:
            f.write(json.dumps({"reply": r}) + "\n")
    cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws, "--replay", replay])
    tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
    tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
    try:
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "=t:", "/events", "Enter")
        if not flat_wait("Events: steps (none, steps, details, all).", 10):
            fails.append("/events doesn't list the four levels")
        tmux("send-keys", "-t", "=t:", "/events ", "Tab")
        if not flat_wait("details", 5) or not re.search(r"none\s+steps\s+details\s+all|all\s+details\s+none\s+steps", capture(False)):
            save(args.out, "events-tab", w, h)
            fails.append("Tab after /events doesn't offer none, steps, details, all")
        tmux("send-keys", "-t", "=t:", "C-u")
        tmux("send-keys", "-t", "=t:", "/follow ", "Tab")
        time.sleep(0.5)
        if not re.search(r"\ball\s+main\b|\bmain\s+all\b", capture(False)):
            save(args.out, "events-follow-tab", w, h)
            fails.append("Tab after /follow doesn't offer main and all")
        tmux("send-keys", "-t", "=t:", "C-u")
        time.sleep(0.3)
        tmux("send-keys", "-t", "=t:", "go", "Enter")
        if not flat_wait("[sub-1] started in the background", 15):
            save(args.out, "events-nostart", w, h)
            return fails + ["no subagent start line"]
        tmux("send-keys", "-t", "=t:", "/follow all", "Enter")
        if not flat_wait("Following all agents", 10):
            save(args.out, "events-nofollow", w, h)
            return fails + ["/follow all didn't start during the turn"]
        tmux("send-keys", "-t", "=t:", "typed meanwhile")
        let_go(ws, "sub-1.now")
        if not flat_wait("[sub-1] Sub says hi.", 20) or not flat_wait("[sub-1] All done.", 5):
            save(args.out, "events-noreply", w, h)
            fails.append("the subagent's reply didn't show tagged")
        if not flat_wait("[sub-1] step 1: ok", 5):
            fails.append("the subagent's step didn't show tagged")
        let_go(ws, "main.now")
        if not flat_wait("Main done.", 20):
            fails.append("main's reply didn't show")
        time.sleep(0.5)
        save(args.out, "events-follow-all", w, h)
        text = "\n".join(conversation())
        if "[main]" in text or re.search(r"\[sub-1\]\s*Main done", text):
            fails.append("main's lines are tagged")
        if "Main done.Main done." in text:
            fails.append("main's reply printed twice")
        plain = rows(capture(False), h)
        if not any(r.startswith("> typed meanwhile") for r in plain):
            fails.append("the prompt didn't keep what was typed while following all")
        status_row_ok(h, fails, "while following all")
        tmux("send-keys", "-t", "=t:", "C-u")
        tmux("send-keys", "-t", "=t:", "Escape")
        if not flat_wait("Stopped following all agents; back to the main view", 10):
            save(args.out, "events-noesc", w, h)
            fails.append("Esc didn't go back to the main view")
        tmux("send-keys", "-t", "=t:", "/events details", "Enter")
        if not flat_wait("Events: details", 10):
            fails.append("/events details didn't apply")
        tmux("send-keys", "-t", "=t:", "read it", "Enter")
        if not flat_wait("Read the file.", 20):
            fails.append("the second turn didn't end")
        elif not flat_wait("▸ api readFile", 5):
            save(args.out, "events-nodetails", w, h)
            fails.append("details doesn't show the api call line")
        save(args.out, "events-details", w, h)
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
    return fails


def flat_wait(text, seconds):
    """Waits for text on the screen or in the scrollback, ignoring every space and line break: the TUI wraps notices at word
    boundaries for the window, so a long one may span rows at any width."""
    want = re.sub(r"\s+", "", text)
    end = time.time() + seconds
    while time.time() < end:
        if want in re.sub(r"\s+", "", tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:")):
            return True
        time.sleep(0.2)
    return False


def check_model_errors(args, w, h, tmp):
    """Spec 171: against a server that answers HTTP 502, one retry line in place, the prompt live, /model during the
    retry wait switches at once, a queued /model applies after Esc with a notice of where the turn stood, and running out
    of retries says what failed and keeps the message for the up arrow."""
    fails = []
    name = "model-errors-%dx%d" % (w, h)
    home = os.path.join(tmp, "home-" + name)
    ws = os.path.join(tmp, "ws-" + name)
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    port_file = os.path.join(tmp, name + ".port")
    server = subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "test", "llm", "servers", "failing_model_server.py"),
                               port_file], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        end = time.time() + 10
        while time.time() < end and not (os.path.exists(port_file) and pathlib.Path(port_file).read_text(encoding="utf-8").strip()):
            time.sleep(0.1)
        port = pathlib.Path(port_file).read_text(encoding="utf-8").strip()
        base = "http://127.0.0.1:%s/" % port

        def profile(kind, **extra):
            p = {"provider": "openai-compatible", "baseUrl": base + kind + "/v1", "model": kind, "contextWindow": 32768}
            p.update(extra)
            return p
        with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
            json.dump({"model": "flaky", "models": {"flaky": profile("wait", retries=4, retryMaxWait="60s"), "good": profile("good"),
                                                    "slow": profile("slow"), "down": profile("bad", retries=2, retryMaxWait="1s")}}, f)
        cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws])
        tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
        tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        # 1. Retries: one line in place above the status line, counting down; the prompt takes typing meanwhile.
        tmux("send-keys", "-t", "=t:", "What is the status of Group 4?", "Enter")
        if not flat_wait("5 in ", 10):
            save(args.out, name + "-noretry", w, h)
            return ["no retry line"]
        tmux("send-keys", "-t", "=t:", "typed meanwhile")
        time.sleep(1.2)
        save(args.out, name + "-retry", w, h)
        plain = rows(capture(False), h)
        if not re.match(r"^. flaky.*\(HTTP 502\) \u00b7 retry [2-5](/| of )5 in \ds \u00b7 Esc stops", plain[h - 2]):
            fails.append("the retry line isn't above the status line: %r" % plain[h - 2])
        if w >= 120 and "flaky at 127.0.0.1:%s isn't answering properly" % port not in plain[h - 2]:
            fails.append("the wide retry line doesn't name the server and the cause: %r" % plain[h - 2])
        if plain[h - 3].rstrip() != "> typed meanwhile":
            fails.append("the prompt didn't take typing during the retries: %r" % plain[h - 3])
        if "trying again in" in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:"):
            fails.append("a retry printed a line in the conversation")
        # 2. /model during the retry wait switches at once; the good model answers.
        tmux("send-keys", "-t", "=t:", "C-u")
        tmux("send-keys", "-t", "=t:", "/model good", "Enter")
        if not flat_wait("Switched to good; trying again with it.", 6):
            save(args.out, name + "-noswitch", w, h)
            return fails + ["/model during the retry wait didn't switch at once"]
        if not flat_wait("From the good model.", 10):
            save(args.out, name + "-noreply", w, h)
            return fails + ["no reply from the switched-to model"]
        time.sleep(0.8)
        # 3. A /model during another part of a turn is queued; Esc says where the turn stood and applies it.
        tmux("send-keys", "-t", "=t:", "/model slow", "Enter")
        if not flat_wait("Model: slow", 5):
            tmux("send-keys", "-t", "=t:", "Enter")
            if not flat_wait("Model: slow", 5):
                return fails + ["/model slow didn't switch"]
        tmux("send-keys", "-t", "=t:", "Wait for me.", "Enter")
        if not wait_for("slow is thinking", 10):
            save(args.out, name + "-nothinking", w, h)
            return fails + ["no waiting line for the slow model"]
        tmux("send-keys", "-t", "=t:", "/model down", "Enter")
        if not flat_wait("/model down will apply when this turn ends; Esc stops the turn now.", 5):
            fails.append("/model during the turn wasn't queued")
        tmux("send-keys", "-t", "=t:", "Escape")
        if not flat_wait("Stopped while waiting for slow to answer. Now using down.", 8):
            save(args.out, name + "-nostop", w, h)
            return fails + ["Esc didn't say where the turn stood and apply the queued /model"]
        if not flat_wait("Your message is kept: \u2191 brings it back, Enter sends it again.", 3):
            fails.append("Esc before an answer didn't say the message is kept")
        if "[interrupted]" in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:"):
            fails.append("Esc printed [interrupted]")
        time.sleep(0.8)
        # 4. Out of retries: what failed, what to do, the message kept for the up arrow.
        tmux("send-keys", "-t", "=t:", "Fail now.", "Enter")
        if not flat_wait("\u2717 down at 127.0.0.1:%s isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with"
                           " /model NAME." % port, 20):
            save(args.out, name + "-nofail", w, h)
            return fails + ["no final failure in words"]
        time.sleep(0.8)
        save(args.out, name + "-failed", w, h)
        tmux("send-keys", "-t", "=t:", "Up")
        time.sleep(0.6)
        if "> Fail now." not in [r.rstrip() for r in rows(capture(False), h)]:
            fails.append("the up arrow didn't bring the message back")
        tmux("send-keys", "-t", "=t:", "C-u")
        tmux("send-keys", "-t", "=t:", "C-d")
    finally:
        tmux("kill-server", check=False)
        server.kill()
    return fails


def check_beside_reply(args, w, h, tmp):
    """Spec 226: a command's notice during a streaming reply leaves the reply's lines whole and in order."""
    home = os.path.join(tmp, "home-beside")
    ws = os.path.join(tmp, "ws-beside")
    os.makedirs(os.path.join(home, ".jharness"))
    os.makedirs(ws)
    port_file = os.path.join(tmp, "beside.port")
    server = subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "test", "llm", "servers", "failing_model_server.py"),
                               port_file], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        end = time.time() + 10
        while time.time() < end and not (os.path.exists(port_file) and pathlib.Path(port_file).read_text(encoding="utf-8").strip()):
            time.sleep(0.1)
        base = "http://127.0.0.1:%s/words/v1" % pathlib.Path(port_file).read_text(encoding="utf-8").strip()
        with open(os.path.join(home, ".jharness", "settings.json"), "w", encoding="utf-8") as f:
            json.dump({"model": "words", "models": {"words": {"provider": "openai-compatible", "baseUrl": base, "model": "words",
                                                              "contextWindow": 32768}}}, f)
        cmd = " ".join("'" + a.replace("'", "'\\''") + "'" for a in [args.bin, "--home", home, "--cwd", ws])
        tmux("new-session", "-d", "-s", "t", "-x", str(w), "-y", str(h), "env TERM=xterm-256color COLORTERM=truecolor " + cmd)
        tmux("set-option", "-t", "=t:", "remain-on-exit", "on")
        if not wait_for("[y] trust"):
            return ["no trust question"]
        tmux("send-keys", "-t", "=t:", "n", "Enter")
        if not wait_for("/help for commands"):
            return ["no banner"]
        tmux("send-keys", "-t", "=t:", "Say it.", "Enter")
        # The first line is done, so the second is under way.
        if not wait_for("Line 1 alpha", 15):
            save(args.out, "beside-noreply", w, h)
            return ["no first line of the reply"]
        time.sleep(0.5)
        tmux("send-keys", "-t", "=t:", "/mode plan", "Enter")
        if not wait_for("The end.", 15):
            save(args.out, "beside-noend", w, h)
            return ["the reply didn't end"]
        save(args.out, "beside", w, h)
        lines = [r.strip() for r in tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=t:").split("\n")]
        fails = []
        want = ["Line %d alpha bravo charlie delta echo." % i for i in (1, 2, 3)] + ["The end."]
        if [r for r in lines if r in want] != want:
            fails.append("the reply's lines aren't whole and in order")
        notice = [i for i, r in enumerate(lines) if r.startswith("▸ plan mode on")]
        if not notice or not lines.index(want[0]) < notice[0] < lines.index(want[-1]):
            fails.append("the notice isn't on a line of its own during the reply")
        return fails
    finally:
        tmux("kill-server", check=False)
        server.kill()
        server.wait()


CHECKS = ["tui", "waiting", "subagent", "waiting-line", "dictation", "dictation-key", "plugins", "plugin-reload", "branch", "reviewer", "instructions",
          "named-agent", "model-errors", "hook-from-rule", "events", "checks",
          "beside-reply"]


def run_checks(args, sizes, only, tmp, run):
    """One run of the checks named in only; true when all pass. A repeated run's checks get their own folders."""
    tmp = os.path.join(tmp, "run-%d" % run)
    os.makedirs(tmp)
    failed = False
    with open(os.path.join(tmp, "replay.jsonl"), "w", encoding="utf-8") as f:
        f.write(json.dumps({"reply": REPLY}) + "\n")
    if "tui" in only:
        for w, h in sizes:
            try:
                fails = check_size(args, w, h, tmp)
            except RuntimeError as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("tui %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    w, h = sizes[0]
    if "waiting" in only:
        try:
            fails = check_waiting(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("waiting row %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "subagent" in only:
        try:
            fails = check_subagent_main(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("subagent on main %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "waiting-line" in only:
        try:
            fails = check_waiting_line(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("waiting line %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "dictation" in only:
        try:
            fails = check_dictation(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("dictation %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "dictation-key" in only:
        try:
            fails = check_dictation_key(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("dictation key %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "plugins" in only:
        for pw, ph in ((80, 24), (120, 40), (50, 16), (50, 9)):
            try:
                fails = check_plugins(args, pw, ph, tmp)
            except RuntimeError as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("plugins %dx%d %s%s" % (pw, ph, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "plugin-reload" in only:
        for pw, ph in sizes:
            try:
                fails = check_plugin_reload(args, pw, ph, tmp)
            except (RuntimeError, OSError) as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("plugin reload %dx%d %s%s" % (pw, ph, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "branch" in only:
        try:
            fails = check_branch(args, w, h, tmp)
        except (RuntimeError, subprocess.CalledProcessError) as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("branch %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "reviewer" in only:
        try:
            fails = check_reviewer(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("reviewer %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "instructions" in only:
        try:
            fails = check_instructions(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("instructions %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "named-agent" in only:
        try:
            fails = check_named_agent(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("named agent %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "events" in only:
        for ew, eh in sizes:
            try:
                fails = check_events(args, ew, eh, tmp)
            except RuntimeError as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("events %dx%d %s%s" % (ew, eh, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "model-errors" in only:
        for mw, mh in sizes:
            try:
                fails = check_model_errors(args, mw, mh, tmp)
            except RuntimeError as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("model errors %dx%d %s%s" % (mw, mh, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "hook-from-rule" in only:
        for hw, hh in sizes:
            try:
                fails = check_hook_from_rule(args, hw, hh, tmp)
            except (RuntimeError, OSError) as e:
                fails = [str(e)]
            failed = failed or bool(fails)
            print("hook from rule %dx%d %s%s" % (hw, hh, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "beside-reply" in only:
        try:
            fails = check_beside_reply(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("beside reply %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    if "checks" in only:
        try:
            fails = check_checks(args, w, h, tmp)
        except RuntimeError as e:
            fails = [str(e)]
        failed = failed or bool(fails)
        print("checks %dx%d %s%s" % (w, h, "fail" if fails else "pass", "".join("\n  " + f for f in fails)), flush=True)
    return not failed


def main():
    ap = argparse.ArgumentParser(description="Check the jharness TUI at several sizes through tmux.")
    ap.add_argument("bin", help="the jharness binary")
    ap.add_argument("--out", default=os.path.join(ROOT, "work", "tui-check"), help="where captures go (default: work/tui-check)")
    ap.add_argument("--sizes", default="80x24,120x40,50x16", help="WIDTHxHEIGHT list (default: 80x24,120x40,50x16)")
    ap.add_argument("--only", default=",".join(CHECKS), help="checks to run, comma-separated (default: all): " + ", ".join(CHECKS))
    ap.add_argument("--repeat", type=int, default=1, help="run the checks this many times (default: 1)")
    args = ap.parse_args()
    only = [c.strip() for c in args.only.split(",") if c.strip()]
    unknown = [c for c in only if c not in CHECKS]
    if unknown or not only:
        ap.error("--only takes names from: " + ", ".join(CHECKS))
    if args.repeat < 1:
        ap.error("--repeat must be at least 1")
    if not shutil.which("tmux"):
        print("tui-tmux-check: tmux isn't installed (apt install tmux, brew install tmux)", file=sys.stderr)
        return 2
    try:
        sizes = [tuple(int(n) for n in s.lower().split("x")) for s in args.sizes.split(",")]
    except ValueError:
        ap.error("--sizes takes WIDTHxHEIGHT values, such as 80x24")
    if any(w < 40 or h < 12 for w, h in sizes):
        ap.error("each size must be at least 40x12")
    args.bin = os.path.abspath(args.bin)
    if not os.path.exists(args.bin):
        ap.error(args.bin + " doesn't exist")
    os.makedirs(args.out, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="jharness-tui-check-")
    failed_runs = 0
    try:
        for run in range(1, args.repeat + 1):
            if args.repeat > 1:
                print("run %d of %d" % (run, args.repeat), flush=True)
            if not run_checks(args, sizes, only, tmp, run):
                failed_runs += 1
        failed = failed_runs > 0
        if args.repeat > 1:
            print("%d of %d runs failed" % (failed_runs, args.repeat), flush=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("captures in " + args.out + " (cat a .ansi file to see it with colours)")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
