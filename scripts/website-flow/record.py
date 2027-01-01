#!/usr/bin/env python3
"""Records what the page "JHarness message flow" of jharness.dev shows (spec 266): runs a built JHarness in tmux, in a small
Maven project, against a stand-in for the model (model.py), and keeps the requests, the session log and the screens.

    python3 scripts/website-flow/record.py jharness-linux-amd64/jharness v0.0.9      # everything, about three minutes
    python3 scripts/website-flow/record.py PROGRAM TAG --only main,stop             # some scenarios again
    python3 scripts/website-flow/build.py                                           # then the page's data

PROGRAM is the release's own program, TAG its tag: for the messages on the pipes the tag's source is built once more, with
pipe-log.patch, which writes each message down. Needs Linux, tmux, git, Maven and Java 21 or later, and the Bun of
scripts/setup.sh. Maven's first run downloads from Maven Central. Everything lies in work/website-flow.
"""
import argparse
import datetime
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time

from model import Model

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
WORK = os.path.join(ROOT, "work", "website-flow")
TMUX = ["tmux", "-L", "jharness-website-flow", "-f", "/dev/null"]
RULES = "default ask\nallow repo.maven.apache.org\nallow repo1.maven.org\n"
ASK = "Use a subagent to run the tests of this project and report back."
CART = "What does the class Cart do?"
END = "Nothing was changed"
YES = ["wait:Allow tool", "y"]
# Each scenario: what it needs, then steps. A step is text to type, with Enter; key:K; wait:TEXT on the screen;
# sleep:SECONDS; shot:NAME keeps the screen.
SCENARIOS = {
    "main": ({"trusted": False}, ["wait:Do you trust", "shot:trust", "y", "wait:for commands", "sleep:0.6", "shot:ready", ASK,
                                  "wait:Allow tool", "shot:question", "y", "wait:" + END, "sleep:0.5", "shot:answer"]),
    "background": ({}, ["Run the tests with a subagent in the background and report back when it is done.", "wait:You can go on", "wait:1 waiting",
                        "sleep:0.5", "shot:held", CART, "wait:adds up prices", "sleep:0.5", "/answer sub-1", "wait:Allow tool", "shot:question", "y",
                        "wait:background subagent is done", "sleep:0.5", "shot:report"]),
    "denied": ({}, [ASK, "wait:Allow tool", "n", "wait:Tell me if", "sleep:0.5", "shot:answer"]),
    "stop": ({}, [ASK, *YES, "sleep:2", "key:Escape", "sleep:1.2", "shot:stopped", CART, "wait:adds up prices", "sleep:0.5", "shot:next"]),
    "fresh": ({"repository": False, "rules": "default ask\n"}, [ASK, *YES, "wait:Allow network", "sleep:0.3", "shot:network", "a", "wait:" + END,
                                                                "sleep:0.5", "shot:answer"]),
    "followup": ({}, [ASK, "wait:Allow tool", "a", "wait:" + END, "sleep:0.5", "Ask the same subagent whether pricesAddUp passes on its own.",
                      "wait:That test passes", "sleep:0.5", "shot:answer"]),
    "fix": ({}, ["Yes, change it to >= in Cart.discounted().", "wait:Allow editFile", "sleep:0.3", "shot:question", "y", "wait:the tests again",
                 "sleep:0.5", "/undo", "wait:Restored", "sleep:0.5", "shot:undone"]),
    "custom": ({}, ["/a-code-reviewer Review src/main/java/shop/Cart.java", "wait:fix before you merge", "sleep:0.5", "shot:reply", "/switch code-reviewer",
                    "sleep:0.6", "Did you find anything else?", "wait:that is all I found", "sleep:0.5", "shot:talk", "/switch main", "sleep:0.5"]),
    "letgo": ({"prices": True, "agent": {"letGoAt": 5000}}, ["Which product got the most expensive from 2024 to 2026? The price lists are in prices/.",
                                                            "wait:no price is missing in", "sleep:0.5", "shot:letgo", "What did it cost in 2024?",
                                                            "wait:In 2024 it cost", "sleep:0.5", "shot:answer"]),
    "compact": ({}, [ASK, *YES, "wait:" + END, "sleep:0.5", "/compact", "wait:Compacted the conversation", "sleep:0.5", "shot:compacted", CART,
                     "wait:adds up prices", "sleep:0.5", "shot:next"]),
    "overload": ({"fail": True}, [CART, "wait:retry .* in ", "shot:retry", "wait:adds up prices", "sleep:0.5", "shot:answer"]),
}


def run(*argv, **more):
    return subprocess.run(argv, check=True, **more)


def fixture():
    """The project and a Maven repository that has what it needs, both made once."""
    shop, repo = os.path.join(WORK, "shop"), os.path.join(WORK, "repository")
    shutil.rmtree(shop, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "shop"), shop)
    with open(os.path.join(shop, ".gitignore"), "w", encoding="utf-8") as f:
        f.write("target/\n.mvn/\n")
    for args in (["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=You", "-c", "user.email=you@example.com", "commit", "-qm", "A shop"]):
        run("git", "-C", shop, *args)
    if not os.path.isdir(repo):
        # The test that fails is meant to: its exit code says nothing here.
        subprocess.run(["mvn", "-q", "-B", f"-Dmaven.repo.local={repo}", "test"], cwd=shop, check=False, stdout=subprocess.DEVNULL)
        shutil.rmtree(os.path.join(shop, "target"), ignore_errors=True)
    return shop, repo


def price_lists(folder):
    """Three price lists of about 10,000 characters, the same each time."""
    r = random.Random(266)
    kinds = ["cup", "bowl", "plate", "kettle", "pan", "pot", "knife", "spoon", "jar", "tray", "grinder", "scale"]
    looks = ["blue", "white", "steel", "small", "large", "oak", "glass", "black", "round", "copper"]
    names = [f"{a} {b}" for a in looks for b in kinds]
    rows = [[f"P{i + 1:03}", n.capitalize(), r.randrange(300, 9000), "in stock" if r.random() < 0.8 else "two weeks", f"shelf {r.randrange(1, 40)}"]
            for i, n in enumerate(names * 2)]
    rows[116][1:3] = ["Espresso machine", 24900]
    os.makedirs(folder)
    for year in (2024, 2025, 2026):
        with open(os.path.join(folder, f"{year}.csv"), "w", encoding="utf-8") as f:
            f.write("id,name,price,delivery,place\n")
            f.writelines(f"{i},{n},{p / 100:.2f},{d},{s}\n" for i, n, p, d, s in rows)
        for row in rows:
            row[2] += 3500 if row[0] == "P117" else r.randrange(0, 300)


def home(where, scenario, shop, repo, port):
    """A home folder for one scenario with its own copy of the project."""
    shutil.rmtree(where, ignore_errors=True)
    you = os.path.join(where, "you")
    jh, project = os.path.join(you, ".jharness"), os.path.join(you, "shop")
    os.makedirs(os.path.join(jh, "agents", "code-reviewer"), mode=0o700)
    shutil.copytree(shop, project)
    if scenario.get("prices"):
        price_lists(os.path.join(project, "prices"))
    local = os.path.join(you, ".m2", "repository")
    if scenario.get("repository", True):
        shutil.copytree(repo, local)
    else:
        os.makedirs(local)
    os.makedirs(os.path.join(project, ".mvn"))
    files = {
        os.path.join(project, ".mvn", "maven.config"): f"-Dmaven.repo.local={local}\n",
        os.path.join(jh, "network.rules"): scenario.get("rules", RULES),
        os.path.join(jh, "secrets"): "DEMO_KEY=made-up\n",
        os.path.join(jh, "agents", "code-reviewer", "agent.json"): '{"description":"Reviews changes, read-only"}',
        os.path.join(jh, "agents", "code-reviewer", "prompt.md"): "You review code. You never change files.\n",
        os.path.join(jh, "settings.json"): json.dumps({"model": "opus", "models": {"opus": {
            "provider": "anthropic", "model": "claude-opus-5-6", "baseUrl": f"http://127.0.0.1:{port}", "apiKeyEnv": "DEMO_KEY",
            "contextWindow": 1000000}}, **({"agent": scenario["agent"]} if "agent" in scenario else {})}, indent=2),
    }
    if scenario.get("trusted", True):
        files[os.path.join(jh, "trusted.json")] = json.dumps(
            {"projects": {project: {"trusted": True, "date": datetime.date.today().isoformat(), "tools": {}}}})
    for path, content in files.items():
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
    os.chmod(os.path.join(jh, "secrets"), 0o600)
    return you, project


def visible(screen, history):
    """The screen without the end of a line whose beginning has scrolled away: build.py couldn't tell half a folder's name there."""
    lines = [line.rstrip() for line in screen.rstrip().split("\n")]
    whole = [line.rstrip() for line in history.split("\n")]
    if lines[0] and lines[0] not in whole:
        lines = lines[1:]
    return "\n".join(lines)


class Terminal:
    def __init__(self, name, argv, env):
        self.target = f"={name}:"
        run(*TMUX, "new-session", "-d", "-s", name, "-x", "118", "-y", "46", "env", "-i", *[f"{k}={v}" for k, v in env.items()], *argv)

    def tmux(self, *argv):
        return subprocess.run([*TMUX, *argv], capture_output=True, text=True, check=False).stdout

    def screen(self, *more):
        # -J joins the lines that the terminal broke, so that a path is found in one piece.
        return self.tmux("capture-pane", "-p", "-J", *more, "-t", self.target)

    def wait(self, pattern, seconds=60):
        end = time.time() + seconds
        while time.time() < end:
            if re.search(pattern, self.screen("-S", "-")):
                return
            time.sleep(0.1)
        raise SystemExit(f"{self.target} not seen: {pattern}\n{self.screen()}")

    def step(self, step, shots):
        kind, _, rest = step.partition(":")
        if kind == "wait":
            self.wait(rest)
        elif kind == "sleep":
            time.sleep(float(rest))
        elif kind == "shot":
            shots[rest] = visible(self.screen(), self.screen("-S", "-"))
        elif kind == "key":
            self.tmux("send-keys", "-t", self.target, rest)
        else:
            self.tmux("send-keys", "-t", self.target, "-l", step)
            time.sleep(0.2)
            self.tmux("send-keys", "-t", self.target, "Enter")


def record(name, program, more_env=None):
    """One scenario: its folder then holds recording.json with all that build.py needs."""
    scenario, steps = SCENARIOS["main" if name == "pipe" else name]
    if name == "pipe":
        scenario, steps = {}, [ASK, *YES, "wait:" + END, "sleep:0.5"]
    where = os.path.join(WORK, "runs", name)
    model = Model(scenario.get("fail", False))
    you, project = home(where, scenario, os.path.join(WORK, "shop"), os.path.join(WORK, "repository"), model.port)
    env = {"HOME": you, "PATH": os.environ["PATH"], "TERM": "xterm-256color", "LANG": "C.UTF-8", **(more_env or {})}
    for k in ("JAVA_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"):  # the last two: systemd sets the memory limits
        if k in os.environ:
            env[k] = os.environ[k]
    terminal = Terminal(name, [program, "--home", you, "--cwd", project, "--mode", "ask"], env)
    shots = {}
    try:
        if scenario.get("trusted", True):
            terminal.wait("for commands")
            time.sleep(0.6)
        for step in steps:
            terminal.step(step, shots)
        whole = "\n".join(line.rstrip() for line in terminal.screen("-S", "-").rstrip().split("\n"))
    finally:
        terminal.tmux("kill-session", "-t", f"={name}")
        time.sleep(0.6)
        model.close()
    logs = [os.path.join(p, f) for p, _, fs in os.walk(os.path.join(you, ".jharness", "sessions")) for f in fs if f.endswith(".jsonl")]
    with open(max(logs, key=os.path.getmtime), encoding="utf-8") as f:
        events = [json.loads(line) for line in f]
    version = run(program, "--version", capture_output=True, text=True).stdout.split()[-1]
    with open(os.path.join(where, "recording.json"), "w", encoding="utf-8") as f:
        json.dump({"version": version, "date": datetime.date.today().isoformat(), "you": you, "shots": shots, "screen": whole,
                   "events": events, "requests": model.log}, f, ensure_ascii=False)
    print(f"{name}: {len(model.log)} requests, {len(events)} events", flush=True)


def pipe_program(tag):
    """The tag's source with pipe-log.patch, built into a folder of its own."""
    source = os.path.join(WORK, "source-" + tag)
    program = os.path.join(source, "bin", "here", "jharness")
    if os.path.exists(program):
        return program
    shutil.rmtree(source, ignore_errors=True)
    os.makedirs(source)
    archive = run("git", "-C", ROOT, "archive", tag, stdout=subprocess.PIPE).stdout
    run("tar", "-x", "-C", source, input=archive)
    run("patch", "-p1", "-s", "-i", os.path.join(HERE, "pipe-log.patch"), cwd=source)
    for name in ("tools", "node_modules"):
        os.symlink(os.path.join(ROOT, name), os.path.join(source, name))
    run("./build.sh", cwd=source)
    return program


def main(argv):
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument("program")
    p.add_argument("tag")
    p.add_argument("--only", default=",".join([*SCENARIOS, "pipe"]))
    a = p.parse_args(argv)
    os.makedirs(WORK, exist_ok=True)
    fixture()
    for name in a.only.split(","):
        if name != "pipe":
            record(name, os.path.abspath(a.program))
            continue
        log = os.path.join(WORK, "pipe.jsonl")
        if os.path.exists(log):
            os.remove(log)
        record("pipe", pipe_program(a.tag), {"JHARNESS_PIPE_LOG": log})
    subprocess.run([*TMUX, "kill-server"], check=False, capture_output=True)


if __name__ == "__main__":
    main(sys.argv[1:])
