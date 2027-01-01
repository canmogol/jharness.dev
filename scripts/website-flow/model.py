"""Stands in for Anthropic's Messages API while record.py records (spec 266): scripted answers on 127.0.0.1, and every
request written down as it came. No real model is asked."""
import http.server
import json
import re
import threading
import time

TASK = ('Run the Maven tests of this project with api.tool(\\"maven\\", {op: \\"test\\"}). Don\'t change any file. '
        'Report how many tests ran, which failed, and the likely cause with file and line.')
RUN = '''const r = JSON.parse(api.tool("maven", {op: "test"}));
const lines = r.output.split("\\n").filter(l => /Tests run|FAIL|expected|ERROR.*Test|BUILD/.test(l));
({exitCode: r.exitCode, lines: lines.slice(0, 12)})'''
ONE_TEST = '''const r = JSON.parse(api.tool("maven", {op: "test", tests: "CartTest#pricesAddUp"}));
({exitCode: r.exitCode, summary: r.output.split("\\n").filter(l => /Tests run|BUILD/.test(l)).slice(-2)})'''
BOTH_FILES = 'api.readFile("src/test/java/shop/CartTest.java") + "\\n----\\n" + api.readFile("src/main/java/shop/Cart.java")'
ASK_AGAIN = '''const idle = JSON.parse(api.agents()).find(a => a.idle);
JSON.parse(api.messageAgent({agent: idle.agent, message: "Run only CartTest#pricesAddUp and tell me whether it passes."})).reply'''
REPORT = '''3 tests ran, 1 failed.

- **Failed:** `CartTest.discountStartsAt100Euros` (src/test/java/shop/CartTest.java:9): expected 9000, was 10000.
- **Likely cause:** `Cart.discounted()` (src/main/java/shop/Cart.java:14) compares with `>`, so a cart of exactly 100 euros gets no discount. Its comment says "from 100 euros on", so `>=` would fit.

I changed nothing.'''
SUMMARY = '''## Goal
The user wanted the tests of this Maven project run by a subagent, with a report.

## State
- sub-1 ran `maven test`: 3 ran, 1 failed: `CartTest.discountStartsAt100Euros` (CartTest.java:9), expected 9000, got 10000.
- Likely cause: `Cart.discounted()` in src/main/java/shop/Cart.java:14 uses `>`; its comment says "from 100 euros on".
- No file was changed.

## Open
The user was asked whether to change `>` to `>=` and hasn't answered.'''
ANSWER = '''The subagent ran the tests: **3 ran, 1 failed.**

- `CartTest.discountStartsAt100Euros` expected 9000 but got 10000.
- The cause is most likely `Cart.discounted()` in src/main/java/shop/Cart.java, line 14: it uses `>`, so exactly 100 euros gets no discount.

Nothing was changed. Shall I change it to `>=`?'''
ROWS = '''const rows = (y) => api.readFile("prices/" + y + ".csv").trim().split("\\n").slice(1).map(l => l.split(","));\n'''
# The scenario "letgo": one block after another, each with what it prints. The first three results are long.
PRICES = [
    ("I'll start with the list of 2024.", 'api.readFile("prices/2024.csv")'),
    ("Now 2025.", 'api.readFile("prices/2025.csv")'),
    ("And 2026.", 'api.readFile("prices/2026.csv")'),
    ("The three lists have the same columns. I'll count the products.", ROWS + "[2024, 2025, 2026].map(y => rows(y).length)"),
    ("Are the products the same each year?", ROWS + "const ids = (y) => rows(y).map(r => r[0]).join();\nids(2024) === ids(2026)"),
    ("Then I can compare them row by row.", ROWS + "const a = rows(2024), b = rows(2026);\n"
     "const up = a.map((r, i) => ({id: r[0], name: r[1], by: b[i][2] - r[2]})).sort((x, y) => y.by - x.by);\nup.slice(0, 3)"),
    ("Did it rise in both years?", ROWS + 'rows(2025).find(r => r[0] === "P117")'),
    ("One check: is any price missing?", ROWS + "[2024, 2025, 2026].map(y => rows(y).filter(r => !(r[2] > 0)).length)"),
]


def text(content):
    return content if isinstance(content, str) else "\n".join(b.get("text", "") for b in content)


def js(say, code):
    return f"{say}\n\n```js\n{code}\n```"


def spawn(more=""):
    return f'const r = JSON.parse(api.spawnAgent({{\n  task: "{TASK}"{more}\n}}));\nr'


def subagent(messages, first, last):
    review = first.startswith("Review")
    if review and len(messages) == 1:
        return js("I'll read the class.", 'api.readFile("src/main/java/shop/Cart.java")')
    if re.search("anything else", last, re.I):
        return "No, that is all I found in this file."
    if review:
        return ("One finding.\n\n- **Bug:** src/main/java/shop/Cart.java:14: `>` leaves out exactly 100 euros, although the comment "
                'says "from 100 euros on".\n\nVerdict: fix before you merge.')
    if "Run only" in last:
        return js("Just that one test.", ONE_TEST)
    if re.search("permission denied", last, re.I):
        return ("I couldn't run the tests: you or a rule refused the Maven run (permission denied). Nothing was run and nothing "
                "was changed.")
    if len(messages) == 1:
        return js("I'll run the tests.", RUN)
    if "BUILD SUCCESS" in last:
        return "`CartTest#pricesAddUp` passes: 1 test ran, none failed."
    if "public class Cart" not in last:
        return js("One test fails. I'll look at the test and at the code it checks.", BOTH_FILES)
    return REPORT


def prices(messages, last):
    """The scenario "letgo": eight blocks, an answer, and a question for which an old result is read again."""
    if last.startswith("What did it cost"):
        return js("That list was let go. I'll get it back from JHarness.",
                  'api.oldResult(1).split("\\n").find(l => l.startsWith("P117"))')
    done = sum(1 for m in messages if m["role"] == "assistant")
    if done < len(PRICES):
        return js(*PRICES[done])
    if done == len(PRICES):
        return ("The **espresso machine** (P117) got the most expensive: from 249.00 euros in 2024 to 319.00 in 2026. It rose in "
                "both years, and no price is missing in the lists.")
    return "In 2024 it cost 249.00 euros."


def answer(body):
    messages = body["messages"]
    last, first = text(messages[-1]["content"]), text(messages[0]["content"])
    if text(body["system"]).startswith("You write summaries"):
        return SUMMARY
    if re.match("Run the Maven tests|Review ", first):
        return subagent(messages, first, last)
    if first.startswith("Which product"):
        return prices(messages, last)
    if re.match("Result of your code|Your code", last):
        earlier = "".join(text(m["content"]) for m in messages[-5:-1])
        if "public class Cart" in last:
            return js("Now the one-character change.", 'api.editFile({path: "src/main/java/shop/Cart.java", '
                      'oldText: "total() > 10_000", newText: "total() >= 10_000"})')
        if "Yes, change it" in earlier:
            return ("You refused the change, so Cart.java is as it was." if "denied" in last else
                    "Done: `Cart.discounted()` now uses `>=`, so exactly 100 euros gets the discount. I haven't run the tests again.")
        if re.search(r'"status":\s*"running"|status: running', last):
            return "A subagent runs the tests in the background. You can go on; I'll tell you the result when it's done."
        if "couldn't run the tests" in last:
            return "The tests weren't run: the Maven run was refused. Tell me if I should try again."
        if "pricesAddUp" in last:
            return "That test passes: 1 ran, none failed."
        return ANSWER
    if re.search("background", last, re.I) and not re.search("finished|sub-1", last):
        return js("I'll start a subagent in the background.", spawn(",\n  background: true"))
    if re.search("finished|sub-1", last):
        return ("The background subagent is done: **3 tests ran, 1 failed.** `CartTest.discountStartsAt100Euros` expected 9000 but "
                "got 10000; `Cart.java:14` uses `>` where `>=` would fit.")
    if "same subagent" in last:
        return js("It still has the project in mind, so I'll ask it again.", ASK_AGAIN)
    if last.startswith("Yes, change it"):
        return js("I'll read the file before I change it.", 'api.readFile("src/main/java/shop/Cart.java")')
    if "What does" in last:
        return "`Cart` adds up prices in cents and takes 10 % off large orders."
    return js("I'll hand that to a subagent, so that Maven's output stays out of our conversation.", spawn())


class Model:
    """A server on a free port of 127.0.0.1. Its log has one entry for each request, with the stream that answered it."""

    def __init__(self, fail_first=False):
        self.log, self.fail, self.lock = [], fail_first, threading.Lock()
        model = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_):
                pass

            def do_GET(self):
                self.plain(404, {})

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length") or 0))
                model.post(self, raw)

            def plain(self, status, body, **headers):
                data = json.dumps(body).encode()
                self.send_response(status)
                for k, v in {"content-type": "application/json", "content-length": str(len(data)), **headers}.items():
                    self.send_header(k.replace("_", "-"), v)
                self.end_headers()
                self.wfile.write(data)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def post(self, h, raw):
        body = json.loads(raw)
        if not body.get("stream"):
            return h.plain(404, {})
        headers = {k.lower(): v for k, v in h.headers.items() if not re.search("key|auth", k, re.I)}
        entry = {"body": body, "headers": headers, "length": len(raw), "sse": ""}
        with self.lock:
            entry["n"] = len(self.log) + 1
            self.log.append(entry)
            failing, self.fail = self.fail, False
        if failing:
            entry["status"] = 529
            return h.plain(529, {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}, retry_after="1")
        said = answer(body)
        h.send_response(200)
        h.send_header("content-type", "text/event-stream")
        h.send_header("connection", "close")
        h.end_headers()
        h.close_connection = True

        def event(kind, **data):
            line = f"event: {kind}\ndata: {json.dumps({'type': kind, **data}, ensure_ascii=False)}\n\n"
            entry["sse"] += line
            h.wfile.write(line.encode())
            h.wfile.flush()

        # Four characters for a token, as an estimate: the stand-in has no tokenizer.
        event("message_start", message={"id": f"msg_{entry['n']}", "type": "message", "role": "assistant", "content": [],
                                        "model": body["model"], "stop_reason": None, "stop_sequence": None,
                                        "usage": {"input_tokens": len(raw) // 4, "output_tokens": 1}})
        event("content_block_start", index=0, content_block={"type": "text", "text": ""})
        time.sleep(0.5)
        for i in range(0, len(said), 48):
            event("content_block_delta", index=0, delta={"type": "text_delta", "text": said[i:i + 48]})
            time.sleep(0.025)
        event("content_block_stop", index=0)
        event("message_delta", delta={"stop_reason": "end_turn", "stop_sequence": None}, usage={"output_tokens": len(said) // 4})
        event("message_stop")
        return None
