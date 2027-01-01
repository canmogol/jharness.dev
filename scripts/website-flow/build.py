#!/usr/bin/env python3
"""Turns what record.py recorded into the page "JHarness message flow" of jharness.dev (spec 266):

- website/message-flow.json, the recording: a list of strings and, by number, the steps that use them;
- in website/message-flow.html, between `<!-- recording NAME -->` and `<!-- /recording -->`, the first scenario's steps, the
  pipes' and the figures, so that the page says them without the recording.

    python3 scripts/website-flow/build.py            # after record.py
    python3 scripts/website-flow/build.py --check    # whether the page is its recording's; needs no runs

It refuses to write when a request can't be rebuilt to the length that was sent, or when anything private is left in the
recording: another home folder, this machine's or this user's name, an e-mail address, a key, a token.
"""
import datetime
import difflib
import getpass
import hashlib
import html
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
WORK = os.path.join(ROOT, "work", "website-flow")
SITE = os.path.join(ROOT, "website")
PREVIEW = 300
GIT_SETTINGS = re.compile(r"(?:\A|\0)(?:system|global|local|worktree|command|unknown)\0")
# The servers that Maven asked: shown as one address of the range for documentation.
ADDRESS = re.compile(r"(?<![\w.])(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)")

YOU, HOST, MAIN, SUB, MODEL = range(5)
LANES = ["You", "JHarness", "Main agent", "Subagent", "Model"]
P_MAIN, P_HOST, P_SUB, P_MAVEN = range(4)
PIPE_LANES = ["Main agent’s process", "JHarness", "Subagent’s process", "Maven"]

# What a scenario is called, and the sentence above its steps.
ABOUT = {
    "main": ("A subagent runs the tests", "JHarness starts in a Maven project that it hasn't seen before. You ask the main agent to have a subagent run the "
             "tests and to report back."),
    "background": ("In the background", "The main agent starts the subagent with background: true. You go on chatting and answer its question when you like, and "
                   "its report starts a turn by itself."),
    "denied": ("You say no", "You refuse the Maven run. The refusal reaches the subagent's code as an error, and both agents go on from there."),
    "stop": ("Esc during the build", "You press Esc while Maven runs, then ask something else."),
    "fresh": ("First download", "The first scenario with an empty Maven repository and no network rule: Maven has to download its plugins first."),
    "followup": ("A follow-up question", "You answer a, for always, this time. Then the main agent asks the same subagent again, and Maven runs without a question."),
    "fix": ("A change and /undo", "You let the main agent change the code itself. You see the difference before it is written, and take it back afterwards."),
    "custom": ("Your own agent", "You start the custom agent code-reviewer with /a-code-reviewer, read its reply and talk to it with /switch. The main agent takes "
               "no part."),
    "letgo": ("Old results are let go", "The agent reads three long price lists. Once it has used them, JHarness sends only their beginning and end; when one is "
              "needed again, the agent gets it back. For this recording it lets go from 5,000 tokens on (agent.letGoAt) instead of 40,000."),
    "compact": ("/compact", "After the first scenario you compact the conversation. The model writes a summary, which takes the place of the earlier messages."),
    "overload": ("The model is overloaded", "The model's server answers with HTTP 529. JHarness waits and asks again."),
}
CALLS = {"spawnAgent": "api.spawnAgent(…)", "messageAgent": "api.messageAgent(…)", "tool": 'api.tool("maven", …)', "readFile": "api.readFile(…)",
         "editFile": "api.editFile(…)", "agents": "api.agents()", "oldResult": "api.oldResult(…)"}


def website_check():
    spec = importlib.util.spec_from_file_location("website_check", os.path.join(ROOT, "scripts", "website-check.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def text(content):
    return content if isinstance(content, str) else "\n".join(b["text"] for b in content)


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def millis(event):
    return datetime.datetime.fromisoformat(event["ts"]).timestamp() * 1000


def preview(s):
    """The first lines of a text, as the closed row shows them."""
    lines = [line.rstrip() for line in s.split("\n") if line.strip()][:4]
    out = "\n".join(lines)
    return out if len(out) <= PREVIEW else out[:PREVIEW].rstrip() + "…"


class Strings:
    """Every text once; a request repeats the system prompt and the whole conversation each time."""

    def __init__(self):
        self.all, self.at = [], {}

    def ref(self, s):
        if s not in self.at:
            self.at[s] = len(self.all)
            self.all.append(s)
        return self.at[s]

    def pack(self, o, system=False):
        if isinstance(o, str):
            if system and len(o) > 5000:  # by its sections, as another agent's prompt differs in some of them only
                return {"$j": [self.ref(p) for p in re.split(r"(?m)^(?=# )", o) if p]}
            return {"$": self.ref(o)} if len(o) > 60 else o
        if isinstance(o, list):
            return [self.pack(x, system) for x in o]
        if isinstance(o, dict):
            return {k: self.pack(v, system or k == "system") for k, v in o.items()}
        return o

    def unpack(self, o):
        if isinstance(o, dict):
            if "$" in o:
                return self.all[o["$"]]
            if "$j" in o:
                return "".join(self.all[i] for i in o["$j"])
            return {k: self.unpack(v) for k, v in o.items()}
        return [self.unpack(x) for x in o] if isinstance(o, list) else o


def shorten(value, table):
    """The recording with the folders of this machine renamed."""
    if isinstance(value, str):
        for old, new in table:
            value = value.replace(old, new)
        return ADDRESS.sub("192.0.2.1", value)
    if isinstance(value, list):
        return [shorten(x, table) for x in value]
    if isinstance(value, dict):
        return {shorten(k, table): shorten(v, table) for k, v in value.items()}
    return value


def folder_for(path):
    """The name of a project's folder below sessions/ and projects/, as src/events/sessionlog.ts makes it. It ends with a digest of the path, by
    which somebody could confirm a guess at the real one."""
    slug = re.sub(r"^[-.]+|[-.]+$", "", re.sub(r"[^a-z0-9.]+", "-", path.lower()))
    if len(slug) > 80:
        slug = re.sub(r"^[-.]+", "", slug[-80:])
    return f"{slug or 'root'}-{hashlib.sha256(path.encode()).hexdigest()[:7]}"


def folders(you):
    """What is renamed: the name of the session's folder, the scenario's home, and where Maven and Java are."""
    table = [(folder_for(p + "/shop"), folder_for("/home/you/shop")) for p in dict.fromkeys((os.path.realpath(you), you))]
    table += [(p, "/home/you") for p in dict.fromkeys((os.path.realpath(you), you))]
    mvn = shutil.which("mvn")
    for place, name in ((mvn and os.path.dirname(os.path.dirname(os.path.realpath(mvn))), "/opt/maven"), (os.environ.get("JAVA_HOME"), "/opt/java")):
        if place and place not in ("/", "/usr"):
            table += [(p, name) for p in dict.fromkeys((os.path.realpath(place), place))]
    return table


def without_settings(value):
    """A value of the recording without git's settings: where a list of them stands, each after the scope it is from, the whole text goes."""
    if isinstance(value, str):
        return "(the git settings of the machine that recorded: left out)" if GIT_SETTINGS.search(value) else value
    if isinstance(value, list):
        return [without_settings(x) for x in value]
    if isinstance(value, dict):
        return {k: without_settings(v) for k, v in value.items()}
    return value


def home_of(name):
    with open(os.path.join(WORK, "runs", name, "recording.json"), encoding="utf-8") as f:
        return json.load(f)["you"]


def load(name):
    with open(os.path.join(WORK, "runs", name, "recording.json"), encoding="utf-8") as f:
        rec = json.load(f)
    for r in rec["requests"]:
        # Rebuilt from what was parsed it must have the length that was sent: then nothing was lost or reordered.
        if len(compact(r["body"]).encode()) != r["length"]:
            raise SystemExit(f"{name}: request {r['n']} was {r['length']} bytes, rebuilt it has {len(compact(r['body']).encode())}")
    return shorten(without_settings(rec), folders(rec["you"]))


class Flow:
    def __init__(self, name, strings):
        self.name, self.s, self.rec = name, strings, load(name)
        self.events, self.shots = self.rec["events"], self.rec["shots"]
        self.requests = self.rec["requests"]
        self.steps, self.buffer = [], []
        self.used, self.last, self.code, self.asked = set(), {}, {}, {}
        self.start = millis(self.events[0])

    def add(self, event, a, b, title, body="", parts=(), note="", seen=False, at=None, **more):
        step = {"t": round(millis(event) - self.start if at is None else at), "a": a, "b": b, "h": title, "x": preview(body),
                "p": [[n, kind, v if isinstance(v, (dict, list)) else self.s.ref(v)] for n, kind, v in parts], "n": note,
                "e": [self.s.ref(json.dumps(x, ensure_ascii=False)) for x in self.buffer], **more}
        if seen:
            step["u"] = 1
        self.steps.append(step)
        self.buffer = []

    def screen(self, name):
        return [("On your screen", "term", self.shots[name])] if name in self.shots else []

    def held_back(self, event, *args, **more):
        """A step before the one that the newest event makes: the event stays with the later one."""
        self.buffer.pop()
        self.add(event, *args, **more)
        self.buffer.append(event)

    def is_sub(self, request):
        return "# You are a subagent" in text(request["body"]["system"])

    def request_of(self, event, sub):
        """The request that an event `model.request` stands for."""
        return next(r for r in self.requests if r["n"] not in self.used and len(r["body"]["messages"]) == event["messages"] and self.is_sub(r) == sub)

    def next_message(self, i, event, sub):
        """What the agent's next request adds to its conversation, or "" when its turn ends without one."""
        for x in self.events[i + 1:]:
            if x["agent"] == event["agent"] and x["type"] in ("model.request", "turn.started"):
                return text(self.request_of(x, sub)["body"]["messages"][-1]["content"]) if x["type"] == "model.request" else ""
        return ""

    def reply_before(self, i, agent):
        return [x for x in self.events[:i] if x["type"] == "model.completed" and x["agent"] == agent][-1]["text"]

    def build(self):
        started = False
        for i, e in enumerate(self.events):
            lane = MAIN if e["agent"] == "main" else SUB
            self.buffer.append(e)
            if e["type"] == "statusline.ready" and not started:
                started = True
                self.opening(e)
            elif started:
                handler = getattr(self, "on_" + e["type"].replace(".", "_"), None)
                if handler:
                    handler(i, e, lane)
        self.steps[-1]["e"] += [self.s.ref(json.dumps(x, ensure_ascii=False)) for x in self.buffer]
        left = [r["n"] for r in self.requests if r["n"] not in self.used]
        if left:
            raise SystemExit(f"{self.name}: no step shows the requests {left}")
        title, about = ABOUT[self.name]
        return {"id": self.name, "title": title, "about": about, "steps": self.steps, "screen": self.s.ref(self.rec["screen"])}

    def opening(self, e):
        before = self.buffer
        if self.name == "main":
            self.buffer = []
            self.add(e, HOST, YOU, "Asks whether to trust the project", self.shots["trust"].strip(), self.screen("trust"),
                     "Only for a folder it hasn't seen. Without trust nothing is built, and no rule of the project's loosens yours.", True, 0)
            self.add(e, YOU, HOST, "You answer y", note="Saved in ~/.jharness/trusted.json, so it isn't asked again.", seen=True, at=0)
            self.buffer = before
        system = self.requests[0]["body"]["system"]
        self.add(e, HOST, HOST, "Opens the session", "Reads the state of the project and AGENTS.md, looks which build tools there are, tries the sandbox, and "
                 "writes the system prompt. Nothing goes to the model yet.", [("The system prompt, kept in memory", "sys", self.s.pack(system, True)), *self.screen("ready")],
                 "The system prompt stays in memory until the session ends, and goes to the model with every request. A subagent gets the same one with a note at "
                 "its end. The session log on disk doesn't hold it.", True)

    def on_turn_started(self, _, e, lane):
        if lane == MAIN and e.get("auto"):
            self.add(e, HOST, MAIN, "Starts a turn by itself", e["prompt"], [("Added to the conversation", "text", e["prompt"])],
                     "Nobody typed anything: the finished subagent's reply starts this turn. After 10 such turns in a row JHarness waits for you.", True)
        elif lane == MAIN:
            self.add(e, YOU, MAIN, "Your prompt", e["prompt"], seen=True)
        elif e["prompt"].startswith("The user is talking"):
            self.add(e, YOU, SUB, "You talk to it: /switch code-reviewer", e["prompt"].split("\n\n", 1)[1], [("What the subagent gets", "text", e["prompt"])],
                     "JHarness adds the first sentence, so that the subagent knows who speaks.", True)

    def on_subagent_started(self, _, e, __):
        if e["by"] == "user":
            self.add(e, YOU, SUB, "You start it: /a-" + e["customAgent"], f"/a-{e['customAgent']} {e['task']}", [("Its first message", "text", e["task"])],
                     "It starts without the main agent, which never gets this task or the reply.", True)
        else:
            self.add(e, HOST, SUB, "Starts sub-1 with the task", e["task"], [("Its first message", "text", e["task"])],
                     "The task is all that it gets from the main agent: not your prompt, and not what was said before.", True)

    def on_subagent_continued(self, _, e, __):
        self.add(e, HOST, SUB, "Passes the follow-up on", e["message"], [("The message", "text", e["message"])],
                 "It joins sub-1's own conversation, so sub-1 still knows what it read.", True)

    def on_model_request(self, i, e, lane):
        r = self.request_of(e, lane == SUB)
        self.used.add(r["n"])
        self.last[e["agent"]] = r
        body, count = r["body"], len(self.used)
        summary = text(body["system"]).startswith("You write summaries")
        if summary:
            self.held_back(e, YOU, HOST, "/compact", note="JHarness also does this by itself when the context window fills up.", seen=True)
        messages = body["messages"]
        new = text(messages[-1]["content"])
        head = {"x-api-key": "(your key; not recorded)", **{k: v for k, v in r["headers"].items() if k != "host"}}
        size = f"{r['length']:,} bytes: the system prompt and {len(messages)} message{'s' if len(messages) > 1 else ''}. "
        note = ("A request of its own, with a short system prompt of its own." if summary else
                "Above is the newest message." if len(messages) > 1 else
                "The model remembers nothing between requests, so each one carries everything.")
        title = "Asks for a summary" if summary else f"Request {count}" + (", second try" if e["attempt"] > 1 else "")
        self.add(e, HOST if summary else lane, MODEL, title, new, [("Everything in this request", "ctx", self.s.pack(body)),
                                                                  ("The HTTP request", "http", {"head": head})], size + note,
                 z=[len(text(body["system"])), sum(len(text(m["content"])) for m in messages), len(messages), HOST if summary else lane, count])

    def on_model_retry(self, _, e, __):
        self.add(e, MODEL, HOST, "HTTP 529: overloaded", '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', self.screen("retry"),
                 "The agent doesn't learn of it. JHarness waits, here 1 s as the server asked, and sends the same request again: up to 5 tries in all.", True)

    def on_model_completed(self, _, e, lane):
        r, said = self.last[e["agent"]], e["text"]
        summary, block = text(r["body"]["system"]).startswith("You write summaries"), re.search(r"```js\n(.*?)\n```", said, re.S)
        note = "" if summary else "The block of code is the only way in which the model can act." if block else "No block of code means: this agent is done."
        self.add(e, MODEL, HOST if summary else lane, "The summary" if summary else "Reply with a block of code" if block else "Last reply, without code", said,
                 [("The whole reply", "text", said), ("The HTTP stream", "text", r["sse"])], note, lane == MAIN and not summary)
        self.code[e["agent"]] = block.group(1) if block else ""

    def on_sandbox_run_started(self, _, e, lane):
        code = self.code.get(e["agent"])
        if code:
            self.add(e, lane, lane, "The block runs in a locked process", code, [("The code", "code", code)],
                     "It has none of your files, no network and an empty environment. Only calls of api lead out.", lane == MAIN, run=1)

    def called(self, e, lane):
        if self.asked.get(e["api"]) != (e["agent"], e["summary"]):
            self.asked[e["api"]] = (e["agent"], e["summary"])
            self.held_back(e, lane, HOST, "Calls " + CALLS[e["api"]], e["summary"], [("The code that makes the call", "code", self.code.get(e["agent"], ""))])

    def on_permission_asked(self, i, e, lane):
        self.called(e, lane)
        answers = "[y] once  [a] always for this project  [n] no"
        if any(x["type"] == "subagent.waiting" for x in self.events[i:i + 3]):
            self.add(e, HOST, YOU, "Holds the subagent's question", "? 1 waiting: sub-1 (maven test)  /answer sub-1", self.screen("held"),
                     "A subagent in the background never interrupts you. After 10 minutes without an answer the call is denied.", True)
            return
        question = f"Allow {e['api']}: {e['summary']}?  {answers}"
        self.add(e, HOST, YOU, ("sub-1" if lane == SUB else "The main agent") + " asks", question, self.screen("question"),
                 "JHarness asks, not the model. The agent's code waits inside its call.", True)

    def on_permission_decided(self, _, e, lane):
        self.called(e, lane)
        if e.get("by"):
            answer = "n" if not e["allowed"] else "y" if e["reason"] == "approved by the user" else "a, for always"
            self.add(e, YOU, HOST, "You answer " + answer, e["reason"][0].upper() + e["reason"][1:], seen=True)
        elif e["api"] == "tool":
            self.add(e, HOST, HOST, "Allowed without a question", e["reason"], note="Your a from before holds for this project's maven test.")

    def on_subagent_wait_ended(self, _, e, __):
        self.add(e, YOU, HOST, "/answer sub-1", parts=self.screen("question"), seen=True)

    def on_network_asked(self, _, e, __):
        self.add(e, HOST, YOU, "Maven wants the network", f"Allow network: connect {e['host']}:{e['port']} (for sub-1)?  [y] once  [a] always for this project  [n] no",
                 self.screen("network"), "The build's only way out is JHarness's proxy, which holds the connection until you answer.", True)

    def on_network_allowed(self, _, e, __):
        if e["reason"].startswith("allowed by the user"):
            self.add(e, YOU, HOST, "You answer a, for always", note="Saved as a rule: the other downloads from this host need no question.", seen=True)

    def on_process_started(self, _, e, __):
        if e["executable"] == "mvn":
            self.add(e, HOST, HOST, "Starts Maven in a sandbox", "mvn … test", [("Program and arguments", "code", json.dumps(
                {k: e[k] for k in ("path", "args", "sandbox", "network", "loopback")}, indent=2))],
                "A sandbox of another kind, for the project's own build: it can write the project and Maven's repository, and reaches the network only through "
                "the proxy.")

    def on_process_completed(self, i, e, __):
        if e["executable"] != "mvn":
            return
        cancelled = e.get("cancelled")
        if cancelled:
            self.held_back(e, YOU, HOST, "Esc", note="It stops the whole turn: the build, the subagent and the main agent's block.", seen=True)
        seconds = f"{e['durationMs'] / 1000:.1f} s"
        self.add(e, HOST, HOST, "Stops Maven and all it started" if cancelled else f"Maven ends with exit code {e['exitCode']}",
                 f"After {seconds}" if cancelled else e["output"][e["output"].rfind("[ERROR] Tests run:"):] if e["exitCode"] else e["output"][-300:],
                 [("All that Maven printed", "term", e["output"])],
                 "" if cancelled else f"{len(e['output']):,} characters in {seconds}. They go to the code in the block, not to a model.", o=len(e["output"]))

    def on_file_changed(self, _, e, __):
        self.add(e, HOST, HOST, "Changes the file", e["diff"], [("The difference", "code", e["diff"])],
                 "A copy of the old file is kept first, for /undo. How much of a change the terminal shows is up to you: /diffs show, short or hide.", True)

    def on_checkpoint_restored(self, _, e, __):
        self.held_back(e, YOU, HOST, "/undo", note="Takes back what the last turn changed in your files.", seen=True)
        self.add(e, HOST, YOU, "Puts the file back", "Undid turn 1. Restored src/main/java/shop/Cart.java.", self.screen("undone"), "No model is asked.", True)

    def on_context_let_go(self, i, e, lane):
        later = self.request_of(next(x for x in self.events[i:] if x["type"] == "model.request"), lane == SUB)
        short = next(text(m["content"]) for m in later["body"]["messages"] if "api.oldResult(1)" in text(m["content"]))
        self.add(e, HOST, lane, f"Lets go of {e['results']} old results", short, [("What is left of the first one", "text", short), *self.screen("letgo")],
                 f"By JHarness's estimate {e['tokensBefore']:,} tokens become {e['tokensAfter']:,}. The last 5 results stay whole, and JHarness keeps a copy of "
                 "each one that it lets go.", True)

    def on_subagent_completed(self, i, e, __):
        if e["stopReason"] == "interrupted":
            self.add(e, HOST, SUB, "Stops the subagent")
            return
        reply = self.reply_before(i, e["agent"])
        if e["turn"] == 0:
            self.add(e, SUB, YOU, "Its reply comes to you", reply, self.screen("reply"), "The main agent doesn't get it.", True)
        else:
            self.add(e, SUB, HOST, "Hands in its last reply", reply, [("The reply", "text", reply)],
                     "Its code, Maven's output and the files that it read stay in its own conversation. It stays open for a follow-up.", r=len(reply))

    def on_loop_result(self, i, e, lane):
        if e["status"] == "cancelled":
            if lane == MAIN:
                self.add(e, HOST, lane, "The block was stopped", note="The agent learns of it with your next prompt. The model isn't asked now.")
            return
        result = self.next_message(i, e, lane == SUB)
        self.add(e, HOST, lane, "Result of the block", result, [("Added to the conversation", "text", result)], "This is the next message to the model.",
                 c=len(result))

    def on_turn_completed(self, i, e, lane):
        if e["stopReason"] == "interrupted":
            if lane == MAIN:
                self.add(e, HOST, YOU, "Says what was stopped", e["notice"], self.screen("stopped"), seen=True)
        elif lane == MAIN:
            said = self.reply_before(i, "main")
            last = not any(x["type"] == "turn.completed" and x["agent"] == "main" for x in self.events[i + 1:])
            shot = {"stop": "next", "compact": "next", "background": "report"}.get(self.name, "answer") if last else ""
            self.add(e, MAIN, YOU, "You read the answer", said, self.screen(shot), "JHarness prints the reply while it comes in.", True, r=len(said))
        elif self.name == "custom" and e["steps"] == 0:
            said = self.reply_before(i, e["agent"])
            self.add(e, SUB, YOU, "It answers you directly", said, self.screen("talk"), "/switch main goes back. This talk stays in the subagent's conversation.", True)

    def on_context_compacted(self, _, e, __):
        self.add(e, HOST, MAIN, "Replaces the conversation", e["summary"], [("The summary", "text", e["summary"]), *self.screen("compacted")],
                 f"{e['messagesBefore']} messages become {e['messagesAfter']}. In a conversation as short as this one nothing is saved: the count before is the "
                 f"server's ({e['tokensBefore']:,} tokens), the one after JHarness's own estimate ({e['tokensAfter']:,}).", True)


class Pipes:
    """The messages between JHarness and the locked processes of one run."""

    def __init__(self, strings):
        self.s, self.steps, self.state = strings, [], ["none", "idle", "none", "none"]
        rec = load("pipe")
        with open(os.path.join(WORK, "pipe.jsonl"), encoding="utf-8") as f:
            log = [json.loads(line) for line in f]
        # The bytes are counted as they were sent, before a folder's name is shortened.
        for r in log:
            if "text" in r:
                r["bytes"] = len(r["text"].encode())
        self.log, self.events = shorten(log, folders(home_of("pipe"))), rec["events"]

    def add(self, at, a, b, title, body="", parts=(), note="", after=None):
        before = list(self.state)
        for lane, state in (after or {}).items():
            self.state[lane] = state
        self.steps.append({"t": round(at - self.zero), "a": a, "b": b, "h": title, "x": preview(body),
                           "p": [[n, kind, self.s.ref(v)] for n, kind, v in parts], "n": note, "e": [], "s": [before, list(self.state)]})

    def raw(self, r):
        head = r["bytes"].to_bytes(4, "little") + r["kind"].encode()
        body = r["text"].encode()[:11]
        hexes = [" ".join(f"{c:02x}" for c in part) for part in (head[:4], head[4:], body)]
        return [("The message's text", "code", r["text"]),
                ("Its first bytes on the pipe", "code", f"{hexes[0]}   its length: {r['bytes']} bytes, smallest byte first\n{hexes[1]}            its type: "
                 f"{r['kind']}\n{hexes[2]}{' …' if r['bytes'] > 11 else ''}   the text: {body.decode('utf-8', 'replace')}{'…' if r['bytes'] > 11 else ''}")]

    def build(self):
        first = self.log[0]["pid"]
        main = next(r["pid"] for r in self.log if r.get("kind") == "J" and "spawnAgent" in r["text"])
        starts = [r["pid"] for r in self.log if r["dir"] == "start"]
        subs = [p for p in starts if p not in (first, main, starts[-1])]
        self.zero = next(r["t"] for r in self.log if r["pid"] == main and r.get("kind") == "J")
        self.main, self.subs, self.newest, self.waits = main, subs, {}, 0
        items = [(r["t"], 1, n, r) for n, r in enumerate(self.log) if r["pid"] in (main, *subs)]
        items += [(millis(e), 0, n, e) for n, e in enumerate(self.events)]
        for at, pipe, _, r in sorted(items, key=lambda x: x[:3]):
            (self.message if pipe else self.event)(at, r)
        return self.steps

    def message(self, at, r):
        lane = P_MAIN if r["pid"] == self.main else P_SUB
        unused, sub = r["pid"] == self.subs[-1], lane == P_SUB
        kind = r.get("kind")
        if r["dir"] == "start":
            another = self.newest.get(lane) is not None
            self.newest[lane] = r["pid"]
            self.add(at, P_HOST, lane, "Starts a locked process" + (" for the next block" if another else ""), note="JHarness starts it ahead of time, so that the next "
                     "block needn't wait. " + ("This one was started when the session opened." if not sub else "The subagent turns out not to need this one."
                                               if unused else ""), after={lane: "idle"})
        elif r["dir"] == "end":
            self.add(at, P_HOST, lane, "Ends the process", note="It wasn't used." if unused else "Each block gets a process of its own, so nothing is left over for the "
                     "next one.", after={lane: "none"} if self.newest[lane] == r["pid"] else {})
        elif kind == "R":
            self.add(at, lane, P_HOST, "Ready", r["text"], self.raw(r), "The process has locked itself in and says so, with its version. Without the word locked "
                     "JHarness gives it no code.")
        elif kind == "J":
            code = json.loads(r["text"])["code"]
            self.add(at, P_HOST, lane, f"Job: the {'subagent' if sub else 'main agent'}'s block", code, [("The block", "code", code), *self.raw(r)],
                     "JHarness took this code out of the model's reply. With it go saved functions and the limits for output.", {lane: "run"})
        elif kind == "C":
            self.waits += 1
            self.add(at, lane, P_HOST, "Call: api." + json.loads(r["text"])[0], r["text"], self.raw(r), "The method's name and its arguments, as text. " + (
                "The process now stands still inside this call and uses no processor time." + (" So does the main agent's." if sub else "")
                if self.waits < 3 else ""), {lane: "wait"})
        elif kind == "A":
            self.add(at, P_HOST, lane, "Answer", r["text"], self.raw(r), "The call returns, and the code goes on. " + (
                'Had you said no, this would be {"error": "permission denied: …"}, and the call would throw it.' if "exitCode" in r["text"] else
                "" if sub else "All that the subagent did lies between the call and this answer."), {lane: "run"})
        elif kind == "D":
            self.add(at, lane, P_HOST, "Done: the block's result", r["text"], self.raw(r), "Whether it went well, the value of the last line, and where an error was. "
                     "JHarness puts it into the conversation as “Result of your code”.", {lane: "idle"})

    def event(self, at, e):
        kind, sub = e["type"], e["agent"] != "main"
        block = "```js" in e.get("text", "")
        if kind == "model.completed" and (sub or block):
            self.add(at, P_HOST, P_HOST, ("The subagent's" if sub else "The model's") + (" next block arrives" if block else " last reply arrives"), e["text"],
                     [("The model's reply", "text", e["text"])], "Only JHarness talks to the model. The locked process has neither the key nor a network.")
        elif kind == "subagent.started":
            self.add(at, P_HOST, P_HOST, "Checks the call and starts the subagent", e["task"], [("Its task", "text", e["task"])],
                     "JHarness checks the form of the call, the limits and your permissions. You can go on typing: only the locked process stands still.")
        elif kind == "permission.asked":
            self.add(at, P_HOST, P_HOST, "Asks you", "Allow tool: maven test?", note="Both locked processes wait. The time in which they wait for you or for a subagent "
                     "doesn't count toward a block's 15 minutes.")
        elif kind == "permission.decided" and e.get("by"):
            self.add(at, P_HOST, P_HOST, "You answer y", note="The key goes to JHarness. The locked processes learn nothing of the question.")
        elif kind == "process.started" and e["executable"] == "mvn":
            self.add(at, P_HOST, P_MAVEN, "Starts Maven", "mvn … test", [("Program and arguments", "code", json.dumps({k: e[k] for k in ("path", "args", "sandbox")}, indent=2))],
                     "JHarness starts it, in a sandbox of another kind: Maven may write the project and use the network through the proxy.", {P_MAVEN: "run"})
        elif kind == "process.completed" and e["executable"] == "mvn":
            self.add(at, P_MAVEN, P_HOST, "What Maven printed", f"{len(e['output']):,} characters, with exit code {e['exitCode']}",
                     [("All of it", "term", e["output"])], after={P_MAVEN: "none"})


def esc(s):
    return html.escape(s, quote=False)


def kind_of(step):
    """Whose color a step has: the person's, the model's, an agent's, or none for JHarness itself."""
    ends = (step["a"], step["b"])
    return "mod" if MODEL in ends else "you" if YOU in ends else "ma" if MAIN in ends else "su" if SUB in ends else "jh"


def pipe_kind(step):
    ends = (step["a"], step["b"])
    return "ma" if P_MAIN in ends else "su" if P_SUB in ends else "jh"


def row(i, step, kind, names, pipe=False):
    """One step as the page shows it closed, with its sentence. message-flow.js clones such a row for the other scenarios."""
    a, b = step["a"], step["b"]
    when = f"{step['t']:,} ms" if pipe else f"{step['t'] / 1000:.1f} s"
    way = names[a] if a == b else f"{names[a]} → {names[b]}"
    life = "".join(f'<span class="life {state} at{lane} {"low" if half else "top"}"></span>' for half, states in enumerate(step.get("s", ()))
                   for lane, state in enumerate(states) if state != "none")
    arrow = f'<i class="self at{a}"></i>' if a == b else f'<i class="{"r" if b > a else "l"} at{min(a, b)} w{abs(a - b)}"></i>'
    classes = " ".join(["st", kind, *(["run"] if step.get("run") else []), *(["seen"] if step.get("u") else [])])
    return (f'<details class="{classes}" data-i="{i}"><summary><span class="t">{when}</span><span class="wire" aria-hidden="true">{life}{arrow}</span>'
            f'<span class="c"><b>{esc(step["h"])}</b> <span class="way">{way}</span><span class="x">{esc(step["x"])}</span></span></summary>'
            f'<div class="body"><p class="n">{esc(step["n"])}</p></div></details>')


def bar(label, bits, most, end):
    x, rects = 0.0, []
    for kind, n in bits:
        width = max(n / most * 100, 0.4)
        rects.append(f'<rect class="{kind}" x="{x:.2f}%" width="{width:.2f}%" height="100%"/>')
        x += width
    return f'<li><span class="bl">{esc(label)}</span><svg class="trk" aria-hidden="true" focusable="false">{"".join(rects)}</svg><span class="bn">{esc(end)}</span></li>'


def request_bars(flow):
    sizes = [s["z"] for s in flow["steps"] if "z" in s]
    most = max(z[0] + z[1] for z in sizes)
    return "\n".join(bar(f"Request {n}, {'JHarness, for a summary' if lane == HOST else LANES[lane].lower()}", [("sys", system), (("", "jh", "ma", "su")[lane], talk)], most,
                         f"{system:,} + {talk:,}") for system, talk, _, lane, n in sizes)


def funnel(flow):
    """How much of what the build prints reaches whom, in characters."""
    steps = flow["steps"]
    sizes = [("Maven prints", "jh", next(s["o"] for s in steps if "o" in s)),
             ("The subagent’s code returns", "su", next(s["c"] for s in steps if "c" in s and s["b"] == SUB)),
             ("The subagent replies", "su", next(s["r"] for s in steps if "r" in s and s["a"] == SUB)),
             ("You read", "you", next(s["r"] for s in steps if "r" in s and s["a"] == MAIN))]
    return "\n".join(bar(label, [(kind, n)], sizes[0][2], f"{n:,}") for label, kind, n in sizes)


def put(page, name, content):
    pattern = re.compile(rf"(<!-- recording {name} -->\n).*?(<!-- /recording -->)", re.S)
    if not pattern.search(page):
        raise SystemExit(f"message-flow.html has no place for {name}")
    return pattern.sub(lambda m: m.group(1) + content + "\n" + m.group(2), page)


def pieces(table):
    """Every 12 characters in a row of the renamed folders, as where a line broke inside a name only a piece of it is left; and the digests of the
    real paths, which are shorter."""
    digests = {old[-8:] for old, _ in table if re.search(r"-[0-9a-f]{7}$", old)}
    return digests | {old[i:i + 12] for old, new in table for i in range(len(old) - 11) if old[i:i + 12] not in new}


def private(data, table=()):
    """What may not leave this machine, found in the recording. table: the folders that were renamed."""
    check = website_check()
    found = check.private_problems(data, "the recording")
    data = check.readable(data)
    user = getpass.getuser()
    author = [subprocess.run(["git", "-C", ROOT, "config", key], capture_output=True, text=True, check=False).stdout.strip() for key in ("user.name", "user.email")]
    # A user's name can be an ordinary word, such as "dev": one of up to 4 letters counts only where a user is meant.
    names = [("user", rf"\b{re.escape(user)}\b" if len(user) > 4 else rf"(?:\bhome-|\bUsers-|~){re.escape(user)}\b|\b{re.escape(user)}@"),
             ("host", rf"\b{re.escape(socket.gethostname())}\b"), *(("author", re.escape(x)) for x in author if x)]
    found += [f"the recording holds a piece of a folder's name: {piece!r}" for piece in sorted(pieces(table)) if piece in data]
    for what, pattern in names:
        for m in re.finditer(pattern, data):
            found.append(f"the recording names this machine's {what}: …{data[max(0, m.start() - 40):m.end() + 20]!r}")
    return list(dict.fromkeys(found))


def with_recording(page, data):
    """The page with its recorded parts written from the recording, and from nothing else."""
    wrong = website_check().recording_shape(data)
    if wrong:
        raise SystemExit(f"message-flow.json isn't a recording: {wrong}")
    flows, day = data["flows"], datetime.date.fromisoformat(data["date"])
    first = flows[0]
    for name, content in (
        ("pick", "\n".join(f'<button type="button" class="chip" data-id="{f["id"]}" aria-pressed="{str(f is first).lower()}">{esc(f["title"])}</button>' for f in flows)),
        ("steps", "\n".join(row(i, s, kind_of(s), LANES) for i, s in enumerate(first["steps"]))),
        ("pipes", "\n".join(row(i, s, pipe_kind(s), PIPE_LANES, True) for i, s in enumerate(data["pipes"]))),
        ("requests", request_bars(first)),
        ("funnel", funnel(first)),
        ("made", f"<p>JHarness {data['version']} on Linux, recorded on {day.day} {day:%B %Y} in a small Maven project, with real runs of Maven. The steps, the screens "
         "and the log come from those runs. Each request is shown as it was sent.</p>"),
    ):
        page = put(page, name, content)
    return page


def differences(page, data):
    """Where the page isn't what its recording makes of it: the part's name, the page's line and the recording's."""
    out, part = [], ""
    made = with_recording(page, data)
    for line in difflib.ndiff(page.splitlines(), made.splitlines()) if page != made else ():
        part = m.group(1) if (m := re.search(r"<!-- recording (\w+) -->", line)) else part
        if line[0] in "-+":
            out.append(f"{part}: {'the page has' if line[0] == '-' else 'the recording'} {line[2:]}")
    return out


def check():
    """--check: whether the page is its recording's, without the runs. The lint job asks this."""
    texts = []
    for name in ("message-flow.html", "message-flow.json"):
        with open(os.path.join(SITE, name), encoding="utf-8") as f:
            texts.append(f.read())
    found = differences(texts[0], json.loads(texts[1]))
    if found:
        raise SystemExit("\n".join(line[:400] for line in found) + "\nmessage-flow.html isn't what message-flow.json makes of it; run scripts/website-flow/build.py")
    print("message-flow.html is what message-flow.json makes of it")


def main():
    strings = Strings()
    flows, seen = [], set()
    for name in ABOUT:
        f = Flow(name, strings)
        flows.append(f.build())
        seen.add((f.rec["version"], f.rec["date"]))
    pipes = Pipes(strings).build()
    if len(seen) != 1:
        raise SystemExit(f"the scenarios were recorded with different versions or on different days: {sorted(seen)}")
    version, date = seen.pop()
    data = {"version": version, "date": date, "strings": strings.all, "flows": flows, "pipes": pipes}
    out = "{\n" + ",\n".join(f"{json.dumps(k)}:" + ("[\n" + ",\n".join(compact(x) for x in v) + "\n]" if isinstance(v, list) else compact(v)) for k, v in data.items()) + "\n}\n"
    path = os.path.join(SITE, "message-flow.html")
    with open(path, encoding="utf-8") as f:
        page = f.read()
    page = with_recording(page, json.loads(out))
    table = [pair for name in [*ABOUT, "pipe"] for pair in folders(home_of(name))]
    problems = private(out, table) + private(page)  # the page itself links to this folder
    if problems:
        raise SystemExit("\n".join(problems) + "\nnothing was written")
    with open(os.path.join(SITE, "message-flow.json"), "w", encoding="utf-8") as f:
        f.write(out)
    with open(path, "w", encoding="utf-8") as f:
        f.write(page)
    print(f"{len(flows)} scenarios, {sum(len(f['steps']) for f in flows)} steps, {len(pipes)} on the pipes, {len(strings.all)} texts, {len(out.encode()):,} bytes; "
          f"{len(flows[0]['steps'])} steps in the page")
    if "--list" in sys.argv:
        for f in flows:
            print("##", f["id"])
            for s in f["steps"]:
                print(f"  {s['t']:>6} {'YHMSO'[s['a']]}>{'YHMSO'[s['b']]} {s['h']} | {s['x'][:70]!r} | {s['n'][:60]}")


if __name__ == "__main__":
    if "--check" in sys.argv:
        check()
    else:
        main()
