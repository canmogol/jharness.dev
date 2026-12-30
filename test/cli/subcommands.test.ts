// The subcommands but update (updatecommand.test.ts): log, usage, models, tools and view, run as from the command line.
import { longestWait } from "../support/holds.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { eachLine, exactEvent } from "../../src/cli/logevents.ts";
import { pretty, size } from "../../src/cli/logcommand.ts";
import { CUT, failed, LogFormat, timeOf } from "../../src/cli/logformat.ts";
import { help, type Name } from "../../src/cli/options.ts";
import { StatusState } from "../../src/cli/statusstate.ts";
import { say, type Subcommand } from "../../src/cli/subcommand.ts";
import { usageTable, Tally } from "../../src/cli/usage.ts";
import type { Event } from "../../src/events/bus.ts";
import { instant } from "../../src/events/clock.ts";
import { parseExact, write, type Fields } from "../../src/events/json.ts";
import { pathFor, read } from "../../src/events/sessionlog.ts";
import { project, type Entry } from "../../src/events/sessionlogs.ts";
import { defaultText, DEFAULTS, projectHashes, userFolder } from "../../src/process/tooldefinitions.ts";
import { isProxied } from "../../src/net/httpclient.ts";
import { folderOf, LAYA } from "../../src/net/modelstore.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { EventFeed } from "../../src/web/eventfeed.ts";
import { LogTail } from "../../src/web/logtail.ts";
import type { SessionViewer } from "../../src/web/viewer.ts";
import { check } from "../support/golden.ts";
import { cleanUp, dir, file, Gen, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";

afterEach(cleanUp);
const ESC = "\x1b", UNSAFE = /[\0-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** Subcommands in a home and a workspace of their own. */
class Sub extends Cli {
  sub(command: string, ...args: string[]): Promise<number> { return this.bare([command, "--home", this.home, "--cwd", this.ws, ...args],
    { subcommand: { utc: true, ask: null } }); }
  async log(...args: string[]): Promise<string> { expect(await this.sub("log", ...args), this.err).toBe(0); return this.out; }
  async refused(...args: string[]): Promise<string> { expect(await this.sub("log", ...args)).toBe(2); return this.err; }
  /** A run without a terminal, with recorded replies. */
  async session(prompt: string): Promise<void> {
    expect(await this.run("--replay", this.replay("```js\napi.readFile('a.txt')\n```", "It says hello."), "-p", prompt), this.err).toBe(0);
  }
  /** A log written by hand, under this workspace's folder. */
  hand(id: string, ...lines: readonly (string | Fields)[]): string {
    return file(pathFor(this.home, this.ws, id), lines.map(l => (typeof l === "string" ? l : JSON.stringify(l)) + "\n").join(""));
  }
  get logs(): Entry[] { return project(this.home, this.ws); }
}
const event = (ts: string, turn: number, type: string, body: Fields = {}, more: Fields = {}): Fields =>
  ({ id: "e", ts, session: "s", agent: "main", turn, source: "host", type, ...more, ...body });

describe("LogCommandTest", () => {
  test("listsSessionsNewestFirst", async () => {
    const c = new Sub();
    expect(await c.log()).toBe(`No sessions for ${c.ws}.\n`);
    await c.session("first");
    const ms = Date.now();
    await until("a later millisecond", () => Date.now() > ms);
    await c.session("second");
    const list = await c.log(), [newer, older] = c.logs.map(e => e.id);
    for (const s of ["ID", "STARTED", "TURNS", "replay/"]) expect(list).toContain(s);
    expect(c.logs).toHaveLength(2);
    expect(list.indexOf(newer!)).toBeLessThan(list.indexOf(older!));
    const one = await c.log("--limit", "1");
    expect(one).toContain("1 older");
    expect(one).not.toContain(older!);
    const all = await c.log("--all");
    expect(all).toContain("WORKSPACE");
    expect(all).toContain(c.ws);
    await c.refused("--limit", "0");
  });
  test("showsOneSessionAsATimeline", async () => {
    const c = new Sub();
    await c.session("read a.txt");
    const o = await c.log("last");
    for (const s of ["Session log ", "turn.started  prompt=read a.txt", "loop.result  step=1 status=ok", "model.completed  stopReason="]) expect(
      o).toContain(s);
    expect(o).toMatch(/^── /m);
    const turns = await c.log("last", "--type", "turn.");
    expect(turns).toContain("turn.started");
    expect(turns).toContain("turn.completed");
    expect(turns).not.toContain("loop.result");
    const json = (await c.log("last", "--json", "--type", "session.started")).trimEnd().split("\n");
    expect(json.map(l => (JSON.parse(l) as Fields)["type"])).toEqual(["session.started"]);
    const [{ id, file }] = c.logs as [Entry];
    expect(await c.log(id.slice(0, -4)), "a unique prefix").toContain("turn.started");
    expect(await c.bare(["log", file])).toBe(0);
    expect(c.out, "a path").toContain("turn.started");
  });
  test("cutsLongFieldsUnlessFull", async () => {
    const c = new Sub(), long = "x".repeat(300), id = "s-2026-11-23T100001Z-aaa1";
    c.hand(id, event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: long }), event("2026-11-23T10:00:01Z", 1, "custom.thing", { n: 1 }));
    const o = await c.log(id);
    expect(o).toContain("x".repeat(CUT) + "…");
    expect(o).not.toContain(long);
    expect(o, "a type it doesn't know shows its body").toContain('custom.thing  {"n":1}');
    expect(await c.log(id, "--full")).toContain(long);
  });
  test("controlCharactersAreEscaped", async () => {
    const hostile = "ok\x1b]0;pwned\x07\x9b2J\x7f\u202emoc.txt\nnext", c = new Sub(), id = "s-2026-11-23T100002Z-bbb2";
    c.hand(id, event("2026-11-23T10:00:00Z", 1, "model.completed", { provider: hostile, model: "m", stopReason: "end", text: hostile }, { agent: hostile }),
      "not json \x1b[2J",
      event("2026-11-23T10:00:00Z", 1, hostile, { [hostile]: hostile }), event("2026-11-23T10:00:00Z", 1, "session.started",
        { workspace: hostile, provider: hostile, model: hostile }));
    for (const args of [[id], [id, "--full"], [id, "--json"], ["--all"], []]) expect(await c.log(...args), args.join(" ")).not.toMatch(UNSAFE);
    expect(await c.log(id)).toContain("text=ok\\e]0;pwned\\x07\\x9b2J\\x7f\\u202emoc.txt\\nnext");
    expect((JSON.parse((await c.log(id, "--json", "--type", "model.")).split("\n")[0]!) as Fields)["text"], "--json stays JSON with the same text").toBe(
      hostile);
    for (const args of [["--all"], ["--all", "--json"], [id], [id, "--json"]]) { expect(await c.sub("usage", ...args)).toBe(0);
      expect(c.out).not.toMatch(UNSAFE); }
  });
  test("filtersByAgentAndSource", async () => {
    const c = new Sub(), id = "s-2026-11-23T100004Z-aaa4";
    c.hand(id, event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "go" }), event("2026-11-23T10:00:01Z", 1, "loop.code", { step: 1, lines: 3 },
      { agent: "sub-1" }),
      event("2026-11-23T10:00:02Z", 1, "agent.note", { msg: "from js" }, { source: "guest" }));
    const types = async (...args: string[]): Promise<string[]> => (await c.log(id, ...args)).match(/turn\.started|loop\.code|agent\.note/g) ?? [];
    expect(await types("--agent", "sub-1")).toEqual(["loop.code"]);
    expect(c.out).toContain("[sub-1]  loop.code");
    expect(await types("--agent", "main", "--agent", "sub-1")).toEqual(["turn.started", "loop.code", "agent.note"]);
    expect(await types("--source", "guest")).toEqual(["agent.note"]);
    expect(await types("--source", "host", "--agent", "main")).toEqual(["turn.started"]);
    expect(await c.refused(id, "--source", "model")).toContain("--source must be host or guest");
  });
  test("badArgumentsAndLines", async () => {
    const c = new Sub(), start = event("2026-11-23T10:00:00Z", 0, "session.started", { workspace: "w" });
    c.hand("s-2026-11-23T100003Z-aaaa", start, "{not json", event("2026-11-23T10:00:02Z", 1, "turn.started", { prompt: "after" }));
    c.hand("s-2026-11-23T100003Z-abbb", start);
    const o = await c.log("s-2026-11-23T100003Z-aa");
    expect(o).toContain("line 2: not JSON");
    expect(o).toContain("prompt=after");
    const two = await c.refused("s-2026-11-23T100003Z-a");
    expect(two).toContain("matches 2 sessions");
    expect(two).toContain("s-2026-11-23T100003Z-abbb");
    expect(await c.refused("s-9")).toContain("no session s-9");
    expect(await c.refused("a;b")).toContain("not a session id");
    await c.refused("..%2f");
    expect(await c.refused("../../etc/passwd")).toContain("no such file");
    await c.refused("x".repeat(65));
  });
  test("helpNamesTheCommand", async () => {
    const c = new Sub();
    expect(await c.bare(["--help"])).toBe(0);
    expect(c.out).toContain("log");
    expect(await c.bare(["log", "--help"])).toBe(0);
    expect(c.out).toMatch(/--type[^]*SESSION|SESSION[^]*--type/);
  });
  /** Spec 073. That there are no colors with NO_COLOR or without a terminal is decided for the whole program. */
  test("colorsOnATerminalOnly", async () => {
    const c = new Sub(), id = "s-2026-12-01T100000Z-c0f1";
    c.hand(id, event("2026-12-01T10:00:00Z", 1, "api.call", { api: "writeFile", status: "denied", summary: "write a" }),
      event("2026-12-01T10:00:01Z", 1, "turn.started", { prompt: "hi" }));
    expect(await c.bare(["log", "--home", c.home, "--cwd", c.ws, id], { color: true, subcommand: { utc: true } })).toBe(0);
    expect(c.out, "dim time, red failure").toContain(`${ESC}[2m10:00:00  t1${ESC}[0m  ${ESC}[31mapi.call${ESC}[0m`);
    expect(c.out).toContain("  turn.started  ");
    expect(await c.log(id)).not.toContain(ESC);
  });
  test("lines are found wherever a piece of the file ends, however they end", async () => {
    const g = new Gen(7), at = join(temp(), "x");
    for (let i = 0; i < 60; i++) {
      // A piece of the file is 64 KiB.
      let text = "";
      while (text.length < 140_000) text += g.of(["", "a", "é😀", "x".repeat(g.below(40_000)), "y".repeat(65_535 - text.length % 65_536)])
        + g.of(["\n", "\r\n", "\r", "\n\n"]);
      if (i % 2 === 0) text += "end";
      writeFileSync(at, text);
      const lines: string[] = [], bytes = Buffer.from(text), wanted = text.split(/\r\n|\r|\n/);
      if (wanted.at(-1) === "") wanted.pop();
      await eachLine(at, (b, l) => {
        lines.push(b.toString());
        if (!bytes.subarray(l.at, l.at + l.length).equals(b) || l.number !== lines.length) throw new Error(`line ${l.number} isn't at ${l.at}`);
      });
      expect(lines).toEqual(wanted);
    }
  });
  test("a log that isn't UTF-8 still shows its other lines", async () => {
    const c = new Sub(), at = c.hand("s-2026-11-23T100003Z-aaaa", event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "one" }));
    appendFileSync(at, Buffer.from([0x7b, 0xff, 0x7d, 10]));
    appendFileSync(at, write(event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "two" })));
    expect(await c.log("last")).toMatch(/prompt=one\nline 2: not JSON\n.*prompt=two\n$/);
  });
  // That others have their turn while a log is read is asked of LogTail below. Here each quarter of a megabyte is waited for anyway.
  test("a large log isn't kept in memory", async () => {
    const c = new Sub(), line = JSON.stringify(event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "p".repeat(900) })) + "\n",
      at = c.hand("s-2026-11-23T100003Z-aaaa");
    for (let i = 0; i < 40; i++) appendFileSync(at, line.repeat(1000));
    let held = 0, most = 0, printed = 0;
    // A reader that takes a while for each quarter of a megabyte.
    const out = { write(s: string): void { held += s.length; printed += s.length; most = Math.max(most, held); },
      async flushed(): Promise<void> { await Bun.sleep(1); held = 0; } };
    const { run } = await import("../../src/cli/program.ts");
    expect(await run(["log", "--home", c.home, "--cwd", c.ws, "last"], { out, err: out, color: false })).toBe(0);
    expect(printed).toBeGreaterThan(5_000_000);
    expect(most).toBeLessThan(1_000_000);
  }, 30_000);
});

describe("LogFormatTest", () => {
  test("numbers that aren't whole or finite are read as the original reads them", () => {
    const line = (body: string): string => new LogFormat({ color: true, utc: true }).line(exactEvent(Buffer.from(body))!);
    for (const [allowed, red] of [["0", true], ["false", true], ["-0.0", false], ["0.0", false], ["1", false]] as const)
      expect(line(`{"type":"permission.decided","allowed":${allowed}}`).includes("\x1b[31m"), allowed).toBe(red);
    for (const [turn, shown] of [["1e400", 2147483647], ['"Infinity"', 2147483647], ['"-Infinity"', -2147483648], ['"NaN"', 0]] as const)
      expect(line(`{"type":"x","turn":${turn}}`), turn).toContain(`t${shown}\x1b`);
  });
  const response = (agent: string): Fields => event("2026-12-01T16:55:49Z", 1, "model.response", { status: 200, attempt: 1, durationMs: 3 }, { agent });
  const line = (e: Fields, color = false): string => new LogFormat({ utc: true, color }).line(e), last = (e: Fields): string => line(e).split("\n").at(-1)!;
  test("codeThatDidntRunShows", () => {
    const says = (type: string, body: Fields): string => last(event("2026-12-01T16:55:49Z", 1, type, body));
    expect(says("loop.code", { step: 1, lines: 2, fence: "missing" })).toEndWith("loop.code  step=1 lines=2 fence=missing");
    expect(says("loop.nudged", { reason: "code outside a code block", attempt: 2 })).toEndWith("loop.nudged  reason=code outside a code block attempt=2");
    expect(says("turn.completed", { steps: 0, stopReason: "no_action", error: "the last reply's code didn't run" }))
      .toEndWith("turn.completed  steps=0 stopReason=no_action error=the last reply's code didn't run");
  });
  test("coloredLines", () => {
    expect(line(response("sub-1"), true)).toBe(
      `${ESC}[2m── 2026-12-01 ──${ESC}[0m\n${ESC}[2m16:55:49  t1${ESC}[0m ${ESC}[36m[sub-1]${ESC}[0m  model.response  status=200 attempt=1 durationMs=3`);
  });
  test("plainByDefault", () => {
    const f = new LogFormat({ utc: true });
    expect(f.line(response("sub-1"))).toBe("── 2026-12-01 ──\n16:55:49  t1 [sub-1]  model.response  status=200 attempt=1 durationMs=3");
    expect(f.line(response("main")), "main has no tag, the day once").toBe("16:55:49  t1  model.response  status=200 attempt=1 durationMs=3");
    expect(line(response("sub-1\x1b[31m"), true)).not.toContain("sub-1\x1b[31m");
  });
  test("aRefusalSummaryShowsItsHosts", () => {
    expect(line(event("2026-12-01T16:55:49Z", 1, "network.refused",
      { status: 407, reason: "80 more in a minute weren't logged one by one: the request came without proxy credentials",
      suppressed: 80, hosts: ["x20.test:443", "x21.test:443"] }))).toContain('hosts=["x20.test:443","x21.test:443"]');
  });
  test("aCompletedRequestShowsItsCacheTtl", () => {
    expect(line(event("2026-12-01T16:55:49Z", 1, "model.completed", { stopReason: "end_turn", inputTokens: 2000, outputTokens: 10, cacheWriteTokens: 1000,
      cacheWrite1hTokens: 700, cacheTtl: "1h", costUsd: 0.01 })))
      .toContain("cacheWriteTokens=1000 cacheWrite1hTokens=700 cacheTtl=1h costUsd=0.01");
  });
  test("failures", () => {
    for (const [type, body, is] of [["model.error", {}, true], ["context.compact_failed", {}, true], ["review.failed", {}, true], ["network.blocked", {}, true],
      ["api.call", { status: "denied" }, true],
      ["loop.result", { status: "error" }, true], ["review.verdict", { outcome: "deny" }, true], ["subagent.wait_ended", { outcome: "timeout" }, true],
        ["subagent.completed", { stopReason: "error" }, true],
      ["permission.decided", { allowed: false }, true], ["permission.decided", { allowed: true }, false], ["api.call", { status: "ok" }, false],
        ["subagent.wait_ended", { outcome: "asked" }, false],
      ["turn.completed", { stopReason: "done" }, false]] as const) expect(failed(type, body), `${type} ${JSON.stringify(body)}`).toBe(is);
  });
  test("ruleCheckLine", () => {
    const e = event("2026-12-01T16:55:49Z", 1, "review.check", { api: "git", kind: "git-write", check: "push", outcome: "ask" });
    expect(last(e)).toBe("16:55:49  t1  review.check  api=git check=push outcome=ask");
    expect(failed("review.check", e), "asking is not a failure").toBe(false);
  });
  test("credentialsNeededLine", () => {
    const e = event("2026-12-10T09:12:03Z", 2, "git.credentials_needed", { op: "push", target: "github.com/acme/x", refused: false,
      notice: "git push to github.com/acme/x needs a token" });
    expect(line(e)).toContain("git.credentials_needed  op=push target=github.com/acme/x refused=false");
    expect(failed("git.credentials_needed", e)).toBe(true);
  });
  test("skippedReviewLine", () => {
    const e = event("2026-12-10T09:12:03Z", 2, "review.skipped", { api: "editFile", kind: "write", reason: "saved project rule" });
    expect(last(e)).toBe("09:12:03  t2  review.skipped  api=editFile reason=saved project rule");
    expect(failed("review.skipped", e)).toBe(false);
  });
  test("a time that is none shows as such", () => {
    for (const ts of ["2026-02-30T00:00:00Z", "2026-1-01T00:00:00Z", "yesterday", "", "2026-01-01", "2026-01-01T25:00:00Z"]) expect(timeOf({ ts }),
      ts).toBeNull();
    expect(timeOf({ ts: "2026-01-01T01:00:00.123456789+01:00" })).toBe(Date.UTC(2026, 0, 1));
    expect(line({ type: "x" })).toBe("--:--:--  t0  x");
  });
});

describe("LogBodiesTest", () => {
  test("helpNamesTheFlagAndTheOption", () => {
    expect(help(false)).toContain("--log-model-bodies");
    expect(help(false, "log")).toContain("--bodies");
  });
  test("sizesReadAsPeopleReadThem", () => { expect([12, 1536, 8 << 20].map(size)).toEqual(["12 B", "1.5 KiB", "8.0 MiB"]); });
  test("--bodies shows each exchange under its event, then the others", async () => {
    const c = new Sub(), id = "s-2026-11-23T100001Z-aaa1", at = "2026-11-23T10:00:00Z", KEY = "\x1b[31mred";
    const f = c.hand(id, event(at, 1, "model.request", { bodyId: "b1" }), event(at, 1, "model.response", { bodyId: "b1", status: 200 }),
      event(at, 1, "model.request", { bodyId: "b2" }));
    expect(await c.log(id, "--bodies")).toContain("No model bodies were logged in this session.");
    const request = (id: string): Fields => ({ kind: "request", id, agent: "main", profile: "p", attempt: 1, method: "POST", url: "http://127.0.0.1:1/v1",
      headers: { authorization: "[redacted]" }, body: { messages: [{ content: "say done" }], none: {} } });
    file(f.replace(".jsonl", ".bodies.jsonl"), [request("b1"), { kind: "response", id: "b1", status: 200, headers: {}, stream: KEY, end: "done",
      durationMs: 5 }, request("b2"),
      { kind: "response", id: "b2", status: null, end: "failed", reason: "refused", durationMs: 1 }, { ...request("b3"), truncated: true, size: 9 << 20,
        body: "a\nb" }, { kind: "notice", notice: "full" }].map(x => write(x) + "\n").join("") + "{torn");
    expect((await c.log(id)).split("\n")[1]).toMatch(/^Body log .*\.bodies\.jsonl \(8\d\d B\); --bodies shows it$/);
    const o = await c.log(id, "--bodies"),
      order = ["model.request", "    ▸ request b1  POST http://127.0.0.1:1/v1  (main, profile p, attempt 1)\n      authorization: [redacted]\n\n      {\n",
        '"content" : "say done"',
      '"none" : { }', "model.response", "    ▸ response b1  HTTP 200  5 ms  done\n\n      \\e[31mred\n", "model.request", "    ▸ request b2",
        "    ▸ response b2  no response  1 ms  failed: refused\n",
      "Logged exchanges no event points at (context lookups, the reviewer):\n    ▸ request b3", "attempt 1)  (cut at 8 MiB of 9.0 MiB)", "      a\n      b\n",
        "    ▸ full\n"];
    let from = 0;
    for (const s of order) { const i = o.indexOf(s, from); expect(i, `${s} in ${o}`).toBeGreaterThanOrEqual(from); from = i + s.length; }
    expect(o).not.toMatch(UNSAFE);
    expect((await c.log(id, "--bodies", "--json")).trimEnd().split("\n").map(l => { const e = JSON.parse(l) as Fields; return e["type"] ?? e["id"] ?? e["kind"];
      }))
      .toEqual(["model.request", "b1", "model.response", "b1", "model.request", "b2", "b2", "b3", "notice"]);
    expect(await c.log()).toContain("  bodies 8");
  });
  test("JSON over several lines",
    () => { expect(pretty(parseExact('{"a":[1.0,{"b":[]}],"2":{},"1":null}'))).toBe(
      '{\n  "a" : [ 1.0, {\n    "b" : [ ]\n  } ],\n  "2" : { },\n  "1" : null\n}'); });
});

describe("UsageTest", () => {
  const completed = (agent: string, more: Fields = {}): Fields => event("2026-12-01T00:00:00Z", 1, "model.completed",
    { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 400_000, ...more }, { agent });
  const ids = (): [string, string] => { const now = Date.now(), id = (ms: number): string =>
    `s-${instant(Math.trunc(ms / 1000) * 1000).replace(/(\d\d):(\d\d):(\d\d)/, "$1$2$3")}-aaaa`; return [id(now - 5000), id(now)]; };
  const start = (model: string): Fields => event("2026-12-01T00:00:00Z", 0, "session.started", { provider: "replay", model, workspace: "/w" });
  test("usageCommand", async () => {
    const c = new Sub(), [a, b] = ids();
    c.hand(a, start("m1"), completed("main", { costUsd: 3.42 }));
    c.hand(b, start("m2"), completed("main"));
    expect(await c.sub("usage"), c.err).toBe(0);
    const lines = c.out.split("\n");
    expect(lines[0]).toStartWith(`Usage in ${c.ws}, last 30 days`);
    expect(lines[1]).toMatch(/^SESSION +STARTED +MODEL +REQUESTS +INPUT +OUTPUT +CACHE-READ +CACHE-WRITE +COST$/);
    expect(lines[2], "the newer, unpriced one first").toEndWith("  -");
    expect(lines[3]).toEndWith("$3.42");
    expect(lines[4]).toMatch(/^total.*\$3\.42\+$/);
    expect(c.out).toContain("1 request has no price");
    expect(await c.sub("usage", a)).toBe(0);
    expect(c.out).toContain("Usage of " + a);
    expect(c.out).toContain("main   1");
    expect(await c.sub("usage", "--json")).toBe(0);
    const j = JSON.parse(c.out) as { sessions: { usage: Fields }[]; total: Fields };
    expect(j.sessions).toHaveLength(2);
    expect(j.total).toMatchObject({ costUsd: 3.42, unpricedRequests: 1 });
    expect(j.sessions[0]!.usage, "no cost when nothing was priced").not.toHaveProperty("costUsd");
    expect(await c.sub("usage", "--days", "0")).toBe(2);
    expect(await c.sub("usage", "s-nope")).toBe(2);
    expect(c.err).toContain("jharness usage:");
  });
  test("daysLimitTheList", async () => {
    const c = new Sub();
    c.hand(ids()[0], start("m"), completed("main"));
    expect(await c.bare(["usage", "--home", c.home, "--cwd", c.ws, "--days", "1"],
      { subcommand: { utc: true, now: () => Date.now() + 3 * 86_400_000 } })).toBe(0);
    expect(c.out).toContain("No model requests in the last 1 days");
  });
  test("headlessResultHasTheCost", async () => {
    const c = new Sub(), at = { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model: "q", contextWindow: 32768,
      price: { input: 3, output: 15 } };
    c.settings({ model: "m", models: { m: at } });
    expect(await c.run("--replay", c.replay({ reply: "ok", inputTokens: 1_000_000, outputTokens: 100_000 }), "--output", "json", "-p", "go"), c.err).toBe(0);
    expect(c.result.usage).toMatchObject({ requests: 1, inputTokens: 1_000_000, costUsd: 4.5, unpricedRequests: 0 });
  });
  test("statusLineCost", () => {
    const s = new StatusState(), cost = (agent: string, costUsd: number): void =>
      { s.apply({ agent, type: "model.completed", body: { costUsd } } as unknown as Event); };
    expect(s.line(["cost"]), "nothing until a request has a price").toBe("");
    cost("sub-1", 0.5);
    cost("main", 0.75);
    expect(s.line(["cost"]), "every agent's").toBe("$1.25");
  });
  test("numbers that no request has are only added up", () => {
    const t = new Tally();
    for (const costUsd of [1e308, 1e308, "0.5", null, []]) t.add({ inputTokens: 1e300, outputTokens: "12", cacheReadTokens: {}, costUsd });
    expect(usageTable("AGENT", new Map([["x", t]]), t)[1]).toEndWith("  $Infinity");
    expect(() => write(t.json())).not.toThrow();
    const less = new Tally();
    less.add({ costUsd: -5 });
    expect(usageTable("AGENT", new Map([["x", less]]), less)[1]).toEndWith("  $-5.0000");
  });
});

describe("ModelsCommandTest", () => {
  const models = (c: Sub, args: readonly string[], typed: string | null = null): Promise<number> =>
    c.bare([...args, "--home", c.home], { subcommand: { ask: typed === null ? null : async () => typed } });
  test("listsLaya", async () => {
    const c = new Sub();
    expect(await models(c, ["models"])).toBe(0);
    for (const s of ["laya", "449 MB", "Apache-2.0", "not downloaded", "whisper-base-en", "148 MB", "MIT"]) expect(c.out).toContain(s);
  });
  test("refusesUnknownModelsAndBadUsage", async () => {
    const c = new Sub();
    expect(await models(c, ["models", "pull", "qwen"])).toBe(2);
    expect(c.err).toContain("no model qwen (known: laya, whisper-base-en)");
    for (const a of [["pull"], ["frobnicate"], ["list", "laya"], ["remove"]]) expect(await models(c, ["models", ...a]), a.join(" ")).toBe(2);
  });
  test("asksFirstAndRefusesWithoutATerminal", async () => {
    const c = new Sub();
    expect(await models(c, ["models", "pull", "laya"])).toBe(2);
    expect(c.err).toContain("no terminal to ask on; run with --yes");
    expect(c.out).toContain("449 MB, license Apache-2.0");
    expect(c.out).toContain("allow huggingface.co, allow *.hf.co");
    for (const no of ["n\n", "", "\n", "yes\n", "n\ny\n"]) {
      expect(await models(c, ["models", "pull", "laya"], no)).toBe(2);
      expect(c.out).toContain("Nothing downloaded.");
    }
    expect(existsSync(join(c.home, ".jharness/network.rules")), "a refused pull changes no rules").toBe(false);
    expect(await models(c, ["--offline", "models", "pull", "laya", "--yes"])).toBe(2);
    expect(c.err).toContain("offline mode downloads nothing");
  });
  /** Through the egress proxy and the user's rules file. */
  test("downloadsThroughTheProxyAndKeepsNoWrongFile", async () => {
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("not laya") });
    const c = new Sub(), rules = file(join(c.home, ".jharness/network.rules"), `allow 127.0.0.1:${server.port}\n`),
      url = ["--url", `http://127.0.0.1:${server.port}/laya.gguf`], folder = folderOf(c.home);
    expect(await models(c, ["models", "pull", "laya", ...url], "y\n")).toBe(1);
    expect(c.err).toContain("laya was not downloaded: the download stopped at 8 of 449397600 bytes");
    expect(readFileSync(rules, "utf8")).toMatch(/allow huggingface\.co\n[^]*allow \*\.hf\.co\n/);
    expect(existsSync(join(folder, LAYA.file))).toBe(false);
    expect(isProxied(), "the proxy is gone").toBe(false);
    const types = (read(project(c.home, folder)[0]!.file) as Fields[]).map(e => e["type"]);
    for (const t of ["network.rule_added", "network.allowed", "model.download.started", "model.download.failed"]) expect(types).toContain(t);
    expect(await models(c, ["models", "pull", "laya", "--yes", ...url]), "a second pull adds no rules").toBe(1);
    expect(c.out).not.toContain("This adds to");
  });
  test("removesADownloadedModel", async () => {
    const c = new Sub(), at = file(join(folderOf(c.home), LAYA.file), ""), kernels = join(folderOf(c.home), "kernels");
    file(join(kernels, "0.5.24/libkernel.so"), "what the Java helper unpacked");
    expect(await models(c, ["models", "remove", "laya"])).toBe(0);
    expect(c.out).toContain("Removed laya.");
    expect([at, kernels].filter(p => existsSync(p))).toEqual([]);
    expect(await models(c, ["models", "remove", "laya"])).toBe(0);
    expect(c.out).toContain("laya is not downloaded.");
  });
  test("a download that the user ends, or whose server says nothing, leaves no file", async () => {
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: () =>
      new Response(new ReadableStream({ async pull(o) { o.enqueue(new Uint8Array(1000)); await new Promise(() => {}); } })) });
    const c = new Sub(), end = new AbortController();
    file(join(c.home, ".jharness/network.rules"), `allow 127.0.0.1:${server.port}\n`);
    const pull = c.bare(["models", "pull", "laya", "--yes", "--home", c.home, "--url", `http://127.0.0.1:${server.port}/x`],
      { subcommand: { ask: null, ended: () => end.signal } });
    await until("the first bytes", () => existsSync(folderOf(c.home)) && readdirSync(folderOf(c.home)).some(f => f.endsWith(".part") &&
      statSync(join(folderOf(c.home), f)).size > 0));
    end.abort();
    expect(await pull).toBe(1);
    expect(readdirSync(folderOf(c.home))).toEqual([]);
  });
});

describe("ToolsFlowTest", () => {
  const GO = '{"executable":"go","proxy":"env","operations":{"build":{"args":["build","./..."]},"vet":{"args":["vet"]}}}';
  class ToolsOf extends Sub {
    constructor() { super(); file(join(this.ws, ".jharness/tools/go.json"), GO); }
    async tools(code: number, ...args: string[]): Promise<string> { expect(await this.sub("tools", ...args), this.out + this.err).toBe(code); return this.out; }
    mine(name: string, text: string): string { const f = file(join(userFolder(this.home), name + ".json"), text); chmodSync(f, 0o600); return f; }
  }
  test("a file of JHarness's own that isn't JSON is a line that names it, not a crash", async () => {
    const c = new ToolsOf(), trusted = file(join(c.home, ".jharness/trusted.json"), "{");
    for (const args of [["list"], ["show", "go"]]) {
      await c.tools(2, ...args);
      expect(c.err).toStartWith(`jharness tools: ${trusted}: invalid JSON: `);
      expect(c.err.trimEnd()).not.toContain("\n");
    }
    await c.tools(0, "check");
  });
  /** The header, then rows whose columns start where the header's do. */
  function aligned(o: string): void {
    const lines = o.split("\n"), h = lines.findIndex(l => l.startsWith("NAME ")), header = lines[h]!,
      starts = ["SOURCE", "EXECUTABLE", "STATUS", "OPERATIONS"].map(n => header.indexOf(n));
    expect(header).toMatch(/^NAME +SOURCE +EXECUTABLE +STATUS +OPERATIONS$/);
    const rows = lines.slice(h + 1).filter(l => /^[a-z]/.test(l) && l.length > starts[3]!);
    expect(rows.length).toBeGreaterThanOrEqual(DEFAULTS.length);
    for (const l of rows) for (const s of starts) expect(l.slice(s - 1, s + 1), l).toMatch(/^ \S$/);
  }
  test("checkRefusesAReadsEntryInAServersWritableFolder", async () => {
    const c = new ToolsOf();
    await c.tools(0, "list");
    c.settings({ mcp: { servers: { docs: { command: "npx", writable: ["~/.cache/docs"] } } } });
    c.mine("mine", '{"executable": "mytool", "proxy": "none", "reads": ["~/.cache/docs/token"], "operations": {"x": {"args": ["x"]}}}');
    expect(await c.tools(1, "check")).toContain("mine.json: reads ~/.cache/docs/token lies in ~/.cache/docs, which the MCP server docs may write");
  });
  test("aRealProjectsToolsKeepTheProjectsLimits", async () => {
    const c = new ToolsOf();
    file(join(c.ws, ".jharness/tools/go.json"), GO.replace('"proxy"', '"writable": ["~/x"], "proxy"'));
    expect(await c.tools(1, "check")).toContain("a project's tool can't set \"writable\"");
  });
  test("toolsCommand", async () => {
    const c = new ToolsOf(), o = await c.tools(0), npm = join(userFolder(c.home), "npm.json");
    expect(o).toContain("Wrote the shipped tools to");
    aligned(o);
    expect(o).toMatch(/^maven +user +mvn +(ok|not found on PATH) +compile, test, verify, package, install, clean, native, spring-boot:run, quarkus:dev$/m);
    expect(o).toContain("they count once you trust the project");
    expect(await c.tools(0, "show", "maven")).toContain('"executable": "mvn"');
    await c.tools(2, "show", "nope");
    expect(c.err).toContain("no tool nope");
    c.mine("npm", '{"executable":"bash","proxy":"none","operations":{"x":{"args":["x"]}}}');
    const bad = file(join(c.ws, ".jharness/tools/bad.json"), "{"), checked = await c.tools(1, "check");
    for (const s of ["shells and command runners", "bad.json: not valid JSON", "2 tool file(s) have problems."]) expect(checked).toContain(s);
    const list = await c.tools(0, "list");
    expect(list).toMatch(/^npm +broken$/m);
    expect(list).toContain("npm is broken: ");
    await c.tools(0, "reset", "npm");
    expect(readFileSync(npm, "utf8")).toBe(defaultText("npm"));
    await c.tools(2, "reset", "deno");
    expect(c.err).toContain("deno is not a shipped tool");
    c.mine("maven", defaultText("maven").replace('"clean":', '"cleanup":'));
    file(bad, GO);
    await TrustStore.load(c.home).record(c.ws, true, await projectHashes(c.home, c.ws));
    const trusted = await c.tools(0);
    expect(trusted).toContain("Differs from the shipped default: maven (jharness tools reset NAME writes it again).");
    expect(trusted).toMatch(/^go +project +go +(ok|not found on PATH) +.+$/m);
    for (const a of [["frob"], ["list", "go"], ["show"], ["check", "x"], [""]]) await c.tools(2, ...a);
  });
  test("toolsUpdateAddsTheShippedOperations", async () => {
    const c = new ToolsOf(), t = defaultText("npm"), without = (s: string, from: string, to: string): string =>
      s.replace(s.slice(s.indexOf(from), s.indexOf(to)), "");
    await c.tools(0, "list");
    const npm = c.mine("npm", without(without(t, '    "add":', '    "test":'), '    "package": {', '    "omitDev":').replace('"npm_config_fund": "false"',
      '"npm_config_fund": "false", "MY_X": "1"'));
    const o = await c.tools(0, "update", "npm");
    expect(o).toContain("Added add, remove to ");
    expect(o).toContain("your other changes are kept");
    for (const s of ['"MY_X"', '"add"', '"remove"']) expect(readFileSync(npm, "utf8")).toContain(s);
    expect(await c.tools(0, "update", "npm")).toContain("already has every shipped operation");
    await c.tools(2, "update", "deno");
    c.mine("pip", '{"disabled": true}');
    await c.tools(1, "update", "pip");
    expect(c.err).toContain("was not changed: it turns the tool off");
  });
});

describe("ViewTest", () => {
  /** The types of the first `n` events that a browser gets. */
  async function events(v: SessionViewer, n: number): Promise<string[]> {
    const types: string[] = [], end = new AbortController(), r = await fetch(v.url.replace("/?", "/events?"), { signal: end.signal });
    let text = "";
    for await (const b of r.body!.pipeThrough(new TextDecoderStream())) {
      text += b;
      for (let i; (i = text.indexOf("\n\n")) >= 0;
        text = text.slice(i + 2)) if (text.startsWith("data: {")) types.push((JSON.parse(text.slice(6, i)) as Fields)["type"] as string);
      if (types.length >= n) break;
    }
    end.abort();
    return types;
  }
  test("viewServesASavedSession", async () => {
    const c = new Sub(), { run } = await import("../../src/cli/program.ts");
    await c.session("hello");
    const lines = readFileSync(c.logs[0]!.file, "utf8").trimEnd().split("\n").length;
    const start = async (...args: string[]): Promise<{ v: SessionViewer; text: () => string; stop: () => Promise<number> }> => {
      const viewing = Promise.withResolvers<SessionViewer>(), end = new AbortController();
      let text = "";
      const out = { write: (s: string) => { text += s; }, flushed: async () => {} };
      const code = run(["view", "--home", c.home, "--cwd", c.ws, ...args],
        { out, err: out, color: false, subcommand: { viewing: viewing.resolve, ended: () => end.signal } satisfies Partial<Subcommand> });
      return { v: await viewing.promise, text: () => text, stop: () => { end.abort(); return code; } };
    };
    const a = await start(), types = await events(a.v, lines);
    expect(types[0]).toBe("session.started");
    for (const t of ["turn.started", "model.completed", "turn.completed"]) expect(types).toContain(t);
    expect(a.text()).toContain(`Open http://127.0.0.1:${a.v.port}/?t=`);
    await until("the event in the terminal", () => a.text().includes("  turn.completed"));
    expect(a.text().indexOf("Open http"), "the address first").toBeLessThan(a.text().indexOf("  session.started"));
    for (const s of ["  turn.started", "prompt=hello", "  model.completed"]) expect(a.text()).toContain(s);
    // What is logged from now on shows too.
    appendFileSync(c.logs[0]!.file, write(event("2026-12-01T00:00:00Z", 9, "agent.note", { msg: "late \x1b[2J" })) + "\nnot json \x1b\n");
    await until("the event in the terminal", () => a.text().includes("not JSON: not json \\e\n"));
    expect(a.text()).toContain('t9  agent.note  {"msg":"late \\u001B[2J"}');
    expect(await a.stop()).toBe(0);
    await expect(fetch(a.v.url), "nothing listens any more").rejects.toThrow();
    const q = await start("--quiet");
    expect((await events(q.v, lines)).length).toBeGreaterThanOrEqual(lines);
    expect(await q.stop()).toBe(0);
    expect(q.text().trimEnd().split("\n")).toHaveLength(2);
    expect(await c.sub("view", "s-nope")).toBe(2);
    expect(c.err).toContain("jharness view:");
  });
  test("a large log from before there were levels leaves others their turn, and a stop doesn't wait for its end", async () => {
    const c = new Sub(), line = JSON.stringify(event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "p".repeat(900) })) + "\n",
      at = c.hand("s-2026-11-23T100003Z-aaaa"), feed = new EventFeed();
    for (let i = 0; i < 5; i++) appendFileSync(at, line.repeat(1000));
    const { longest } = await longestWait(async () => (await LogTail.start(at, feed)).close());
    expect(feed.size).toBe(5000);
    // Processor time: 10 in slices, and 130 in one go.
    expect(longest).toBeLessThan(60);
    const cut = new EventFeed();
    await LogTail.start(at, cut, tail => { setTimeout(() => tail.close(), 1); });
    expect(cut.size).toBeLessThan(5000);
  });
  test("a port that is taken is said", async () => {
    using taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const c = new Sub();
    c.hand("s-2026-11-23T100003Z-aaaa", event("2026-11-23T10:00:00Z", 0, "session.started"));
    expect(await c.sub("view", "--port", String(taken.port))).toBe(2);
    expect(c.err).toBe("jharness view: Address already in use\n");
  });
});

describe("HelpLayoutTest", () => {
  const ACTIONS = { models: ["list", "pull NAME", "remove NAME"], tools: ["list", "show NAME", "check", "reset [NAME]", "update [NAME]"] };
  test("actionsAreOnePerLine", () => {
    for (const [name, actions] of Object.entries(ACTIONS)) {
      const h = help(false, name as Name), lines = h.split("\n"), at = lines.indexOf("Actions:");
      expect(lines[at - 1]).toBe("");
      const rows = lines.slice(at + 1, lines.indexOf("", at)).filter(l => /^ {2}\S/.test(l)), column = Math.max(...actions.map(a => a.length)) + 4;
      expect(rows.map(r => r.slice(2, column).trimEnd())).toEqual(actions);
      for (const r of rows) expect(r.slice(column - 1, column + 1)).toMatch(/^ \S$/);
      expect(lines[lines.indexOf("", at) + 1]).toBe("Options:");
      expect(h).not.toContain("Arguments:");
    }
    expect(help(false, "models")).toContain("Usage: jharness models [-hV] [--yes] [ACTION] [NAME]");
  });
  test("everySectionHasAHeading", () => {
    for (const name of ["log", "models", "tools", "update", "usage", "view"] as const) {
      const lines = help(false, name).split("\n");
      expect(lines[lines.indexOf("Options:") - 1]).toBe("");
      expect(lines[lines.indexOf("") + 1]).toMatch(/^[^ ].*[^:]$/);
      if (name in ACTIONS || name === "update") continue;
      const at = lines.indexOf("Arguments:");
      expect(lines[at - 1]).toBe("");
      expect(lines[at + 1]).toContain("[SESSION]");
    }
  });
  test("nothingIsCutOrSplit", () =>
    { for (const name of ["log", "models", "tools", "update", "usage", "view"] as const) for (const l of help(false, name).split("\n")) expect(
      l.length).toBeLessThanOrEqual(80); });
  test("actionsKeepTheColors", () => { expect(help(true, "models")).toContain("\x1b[1mpull\x1b[21m\x1b[0m \x1b[33mNAME\x1b[39m\x1b[0m"); });
});

/**
 * Logs of earlier releases, and one by hand, show as they did (spec 170, D-206): in `jharness log` and on the page, whose script runs on a stand-in for a
 * browser.
 */
describe("a signal to the program", () => {
  const started = (home: string, ws: string, ...args: string[]): Bun.Subprocess<"ignore", "pipe", "pipe"> =>
    Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "../../src/cli/main.ts"), args[0]!, "--home", home, ...args[0] === "view"
      ? ["--cwd", ws] : [],
      ...args.slice(1)], { env: { PATH: process.env["PATH"]! }, stdout: "pipe", stderr: "pipe" });
  test("ends a view, with the port given back", async () => {
    const c = new Sub();
    c.hand("s-2026-11-23T100003Z-aaaa", event("2026-11-23T10:00:00Z", 1, "turn.started", { prompt: "go" }));
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
      await using p = started(c.home, c.ws, "view");
      let said = "";
      const read = (async () => { for await (const b of p.stdout) said += Buffer.from(b).toString(); })();
      await until("its address and the log", () => said.includes("turn.started"));
      const from = performance.now();
      p.kill(signal);
      expect(await p.exited, signal).toBe(code);
      await read;
      expect(performance.now() - from).toBeLessThan(3000);
      await expect(fetch(/http:\S+/.exec(said)![0])).rejects.toThrow();
    }
  }, 30_000);
  test("ends a download, and nothing of it is left", async () => {
    let asked = 0;
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: () => { asked++;
      return new Response(new ReadableStream({ start(s) { s.enqueue(new Uint8Array(1000)); } })); } });
    const c = new Sub(), folder = folderOf(c.home), left = (): string[] => existsSync(folder) ? readdirSync(folder) : [];
    file(join(c.home, ".jharness/network.rules"), "allow 127.0.0.1\n");
    await using p = started(c.home, c.ws, "models", "pull", "laya", "--yes", "--url", `http://127.0.0.1:${server.port}/x`);
    await until("the start of the file", () => asked === 1 && left().length === 1);
    p.kill("SIGTERM");
    expect(await p.exited).toBe(143);
    expect(left()).toEqual([]);
  }, 30_000);
});
test("what a subcommand says has no control characters of others", () => {
  let out = "";
  say({ gone: false, write: (s: string) => { out += s; } } as never, "a\x1b[2Jb", "c\u202ed");
  expect(out).toBe("a\\e[2Jb\nc\\u202ed\n");
});

describe("SessionLogGoldenTest", () => {
  const DIR = join(import.meta.dir, "golden/session-logs"), asset = (name: string): string => readFileSync(join(import.meta.dir, "../../assets/web", name),
    "utf8");
  async function page(log: string): Promise<string> {
    const feed = new EventFeed(), lines: string[] = [], tail = await LogTail.start(log, feed),
      js = createContext({ console: { log() {}, error() {}, warn() {} } });
    try { feed.attach(l => lines.push(l)); } finally { tail.close(); }
    runInContext(readFileSync(join(import.meta.dir, "golden/viewer-dom.js"), "utf8"), js);
    // The page of the link that only watches.
    js["html"] = asset("index.html").replace("__TOKEN__", "test").replace("__CONTROL__", "");
    runInContext("jharnessTestLoad(html)", js);
    for (const f of ["highlight.js", "markdown.js", "app.js"]) runInContext(asset(f), js);
    for (const l of lines) { js["line"] = l; runInContext("jharnessTestFeed(line)", js); }
    return String(runInContext("jharnessTestPage()", js));
  }
  test.each(["v0.0.1", "v0.0.2", "v0.0.3", "v0.1.0-dev", "edge"])("oldLogsRenderAsBefore %s", async name => {
    const c = new Sub(), log = file(join(c.tmp, name + ".jsonl"), readFileSync(join(DIR, name + ".jsonl"), "utf8"));
    const shown = async (...more: string[]): Promise<string> => { const code = await c.sub("log", log, ...more);
      return `${(c.out + c.err).replaceAll(log, "LOG")}exit ${code}\n`; };
    check(DIR, name + ".log.txt", await shown());
    if (name === "edge") check(DIR, name + ".full.txt", await shown("--full"));
    check(DIR, name + ".viewer.txt", await page(log));
  });
});

test("a subcommand looks in the user's own home only without --home", async () => {
  const c = new Sub(), other = dir(c.tmp, "other");
  // `bare` puts a home of the test's in the place of the user's own.
  expect(await c.bare(["tools", "check"])).toBe(0);
  expect(lstatSync(join(c.home, ".jharness/tools")).isDirectory()).toBe(true);
  for (const args of [["tools", "check", "--home", other], ["--home", other, "tools", "check"]]) expect(await c.bare(args)).toBe(0);
  expect(readdirSync(join(other, ".jharness"))).toEqual(["tools"]);
});
