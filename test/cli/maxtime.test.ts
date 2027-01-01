// --max-time (spec 223): when a run stops, what it stops, what its result says, and that the program is gone before the limit. The test says when time passes;
// only the last part, with the built program, takes real time.
import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Opening } from "../../src/agent/opening.ts";
import type { Session } from "../../src/agent/session.ts";
import { CLOSE, Ending, FINISH } from "../../src/cli/ending.ts";
import { HeadlessResult } from "../../src/cli/headless.ts";
import { help } from "../../src/cli/options.ts";
import { Kept } from "../../src/cli/output.ts";
import { margin, millisOf, TimeLimit } from "../../src/cli/timelimit.ts";
import { EventBus, type Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import * as Kin from "../../src/events/kin.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { js } from "../agent/opened.ts";
import { cleanUp, file } from "../support/help.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";

afterEach(cleanUp);
const PROGRAM = join(import.meta.dir, "../../bin/here/jharness"), SPIN = js("while (true) {}");
const NAP = { description: "d", executable: "sleep", proxy: "none", operations: { nap: { args: ["600"] } } };
const LIMIT = "300", UP = 297_000, ERROR = "stopped after 297.0 s, to end within --max-time 300";

const chunk = (delta: Fields, end: string | null = null, usage?: Fields): string =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "q", choices: [{ index: 0, delta, finish_reason: end }], ...usage && { usage } })}\n\n`;
/** What the server says to one request: a whole reply, the start of one that never goes on, or a failure that asks to wait for 30 s. */
type Said = string | { readonly says: string; readonly tokens: number } | { readonly begins: string } | typeof HANGS | typeof BUSY;
const HANGS = Symbol("hangs"), BUSY = Symbol("busy");
/** A model server that answers each agent's requests in turn; a subagent's name is in its task. */
class Model implements Disposable {
  asked = 0;
  readonly #said: Map<string, Said[]>;
  constructor(said: Readonly<Record<string, Said[]>>) { this.#said = new Map(Object.entries(said)); }
  readonly #server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
    if (!r.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
    const body = await r.text(), who = /TASK-\w+/.exec(body.includes("PROMPT") ? "" : body)?.[0] ?? "main";
    this.asked++;
    const a = this.#said.get(who)?.shift() ?? HANGS, headers = { "content-type": "text/event-stream" };
    if (a === HANGS) return new Promise<Response>(() => {});
    if (a === BUSY) return new Response('{"error":{"message":"busy"}}', { status: 503, headers: { "retry-after": "30" } });
    const { says, tokens } = typeof a === "string" ? { says: a, tokens: 1000 } : "says" in a ? a : { says: null, tokens: 0 };
    if (says !== null) return new Response(chunk({ content: says }) + chunk({}, "stop", { prompt_tokens: tokens, completion_tokens: 100, total_tokens: tokens + 100 }) + "data: [DONE]\n\n", { headers });
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(chunk({ content: (a as { begins: string }).begins }))); } }), { headers });
  } });
  settings(more: Fields = {}, profile: Fields = {}): Fields {
    return { model: "l", models: { l: { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${this.#server.port}/v1`, model: "q", contextWindow: 32768, price: { input: 10, output: 0 }, ...profile } }, ...more };
  }
  [Symbol.dispose](): void { void this.#server.stop(true); }
}
interface Ran { readonly c: Cli; readonly code: number; readonly events: Event[]; readonly model: Model }
interface Case {
  readonly said?: Readonly<Record<string, Said[]>>;
  /** Whether the time is up: asked after each event. */
  readonly when: (e: Event, all: readonly Event[]) => boolean;
  /** In the event itself, and not in what follows it as a timer would. */
  readonly atOnce?: boolean;
  readonly prompt?: string;
  readonly settings?: Fields;
  readonly profile?: Fields;
  readonly args?: readonly string[];
  readonly before?: (c: Cli) => unknown;
  readonly afterOpen?: (s: Session, clock: SimClock) => void;
}
/** A run whose time is up right after an event. */
async function cut({ said = {}, when, atOnce = false, prompt = "PROMPT", settings, profile, args = [], before, afterOpen }: Case): Promise<Ran> {
  using model = new Model(said);
  const c = new Cli(), clock = new SimClock(), events: Event[] = [];
  c.settings(model.settings(settings, profile));
  await before?.(c);
  let up = false;
  const code = await c.bare(["--home", c.home, "--cwd", c.ws, "--max-time", LIMIT, "--output", "stream-json", ...args, "-p", prompt], { clock, afterOpen: s => {
    s.bus.subscribe(e => {
      events.push(e);
      if (up || !when(e, events)) return;
      up = true;
      if (atOnce) clock.advance(UP); else queueMicrotask(() => clock.advance(UP));
    });
    afterOpen?.(s, clock);
  } });
  return { c, code, events, model };
}
const is = (type: string, n = 1) => (e: Event, all: readonly Event[]): boolean => e.type === type && all.filter(x => x.type === type).length === n;
/** What holds for each run that its time limit cut off. */
function stopped({ c, code, events, model }: Ran, what: string): void {
  expect(code, `${what}: ${c.err}`).toBe(1);
  expect(c.result, what).toMatchObject({ type: "result", stopReason: "max_time", exitCode: 1, error: ERROR });
  const at = events.findIndex(e => e.type === "time.limit_reached");
  expect(events.filter(e => e.type === "time.limit_reached").map(e => e.body), what).toEqual([{ limitMs: 300_000, elapsedMs: UP }]);
  expect(events.slice(at).filter(e => ["model.request", "process.started", "subagent.started"].includes(e.type)), `${what}: nothing new starts`).toEqual([]);
  expect(events.filter(e => e.type === "model.request").length, what).toBeGreaterThanOrEqual(model.asked);
}

describe("the option", () => {
  test("takes seconds, minutes and hours", () => {
    for (const [given, ms] of [["90", 90_000], ["90s", 90_000], ["10m", 600_000], ["1.5h", 5_400_000], [".5", 500], ["0.001", 1], ["1000h", 3.6e9]] as const) expect(millisOf(given), given).toBe(ms);
    for (const bad of ["0", "0s", "-1", "+5", "", " 5", "5 ", "5 m", "m", "1h30m", "5M", "5ms", "5d", "1e3", "0x10", "NaN", "Infinity", "1.", "1,5", "٣", "9".repeat(400)]) expect(millisOf(bad), bad).toBeNull();
    expect(help(false)).toContain("--max-time=TIME");
  });
  test("a wrong one, or one without -p, is refused", async () => {
    const c = new Cli();
    expect(await c.run("--max-time", "10m")).toBe(2);
    expect(c.err).toBe("jharness: --max-time works with -p\n");
    for (const bad of ["0", "soon", "-5"]) {
      expect(await c.run("--max-time", bad, "-p", "x"), bad).toBe(2);
      expect(c.err).toBe("jharness: --max-time must be a positive number of seconds, or a number with s, m or h, such as 90, 90s, 10m or 1.5h\n");
    }
  });
  test("the stop leaves 3 seconds, and a quarter of a short limit", () => {
    for (const [ms, left] of [[3_600_000, 3000], [12_000, 3000], [10_000, 2500], [1000, 250], [1, 0.25]] as const) expect(margin(ms)).toBe(left);
  });
  test("the time counts from the program's start", () => {
    const clock = new SimClock(), ups: string[] = [], began = clock.now();
    clock.advance(5000);
    const limit = new TimeLimit("1m", 60_000, clock, began, () => { ups.push("stop"); });
    limit.onUp(() => { ups.push("said"); });
    clock.advance(51_999);
    expect(ups).toEqual([]);
    clock.advance(1);
    expect(ups, "said before anything stops").toEqual(["said", "stop"]);
    expect(limit.fields).toEqual({ limitMs: 60_000, elapsedMs: 57_000 });
    limit.onUp(() => { ups.push("late"); });
    expect(ups.at(-1), "who asks later hears it at once").toBe("late");
    const gone = new TimeLimit("1", 1000, clock, began, () => { ups.push("never"); });
    gone.cancel();
    clock.advance(10_000);
    expect(ups).not.toContain("never");
  });
  test("a run that is done in time ends as usual, also with a limit longer than a timer", async () => {
    const c = new Cli();
    expect(await c.run("--replay", c.replay("Done."), "--max-time", "1000h", "--output", "json", "-p", "x")).toBe(0);
    expect(c.result).toMatchObject({ stopReason: "done", exitCode: 0 });
    expect(c.result.usage).not.toHaveProperty("unfinishedRequests");
    expect(c.logged("time.limit_reached")).toEqual([]);
  });
});

describe("a run is stopped", () => {
  test("in a request, before and in its answer", async () => {
    const sent = await cut({ said: { main: [HANGS] }, when: is("model.request") });
    stopped(sent, "no answer yet");
    expect(sent.c.result).toMatchObject({ steps: 0, usage: { requests: 0, unfinishedRequests: 1 } });
    const partly = await cut({ said: { main: [js("1"), { begins: "I am" }] }, when: is("model.delta", 2) });
    stopped(partly, "half an answer");
    expect(partly.c.result).toMatchObject({ reply: "I am", steps: 1, usage: { requests: 1, costUsd: 0.01, unfinishedRequests: 1 } });
  });
  test("in its code, whose conversation says why, and --resume goes on", async () => {
    const r = await cut({ said: { main: [SPIN] }, when: is("sandbox.run_started") });
    stopped(r, "code");
    expect(r.c.result).toMatchObject({ steps: 1, notice: expect.stringContaining("Stopped step 1 while its code ran."), usage: { requests: 1 } });
    expect(r.c.result.usage).not.toHaveProperty("unfinishedRequests");
    expect(await r.c.run("--replay", r.c.replay("Going on."), "--resume", "--output", "json", "-p", "go on")).toBe(0);
    const state = readFileSync(join(r.c.home, ".jharness/sessions", readdirSync(join(r.c.home, ".jharness/sessions"))[0]!, `${r.c.result["session"] as string}.state.json`), "utf8");
    expect(state).toContain("The run's time limit (--max-time) stopped this code.");
    expect(state).toContain("Going on.");
    expect(state).not.toContain("with Esc");
  });
  test("in a build", async () => {
    const r = await cut({ said: { main: [js("api.tool('slow', {op: 'nap'})")] }, settings: { permissions: { mode: "auto" } }, when: e => e.type === "process.started" && String(e.body["executable"]).endsWith("sleep"),
      before: c => { file(join(c.home, ".jharness/tools/slow.json"), JSON.stringify(NAP)); return TrustStore.load(c.home).record(c.ws, true); } });
    stopped(r, "a build");
    expect(r.c.result["notice"]).toContain("Stopped step 1 while sleep ran; sleep was stopped.");
  });
  test("in the wait between two tries", async () => {
    const r = await cut({ said: { main: [BUSY] }, when: is("model.retry") });
    stopped(r, "a retry");
    expect(r.model.asked).toBe(1);
    expect(r.c.result.usage, "the server refused it").not.toHaveProperty("unfinishedRequests");
  });
  test("in a compaction", async () => {
    // The first request nearly filled the window, so the second is the summary's.
    const r = await cut({ said: { main: [{ says: js("1"), tokens: 30_000 }, HANGS] }, when: is("model.request", 2) });
    stopped(r, "a compaction");
    expect(r.events.map(e => e.type)).toContain("context.compact_failed");
  });
  test("while a command loads, and while it runs", async () => {
    for (const [code, n] of [["// x\nwhile (true) {}\nfunction run() {}\n", 1], ["// x\nfunction run() { while (true) {} }\n", 2]] as const) {
      const r = await cut({ prompt: "/c-x", when: is("sandbox.run_started", n), before: c => file(join(c.home, ".jharness/commands/x.js"), code) });
      stopped(r, `run ${n} of a command`);
      expect(r.c.result).toMatchObject({ steps: 0, usage: { requests: 0 } });
      expect(r.c.err, "no internal error").not.toContain("internal error");
    }
  });
  test("while it waits for background subagents, whose requests count too", async () => {
    const spawn = js("for (const n of ['TASK-a', 'TASK-b']) api.spawnAgent({task: n, background: true});");
    const r = await cut({ said: { main: [spawn, "They work."], "TASK-a": [{ begins: "a" }], "TASK-b": [{ begins: "b" }] },
      when: (_, all) => all.some(e => e.type === "turn.completed" && e.agent === "main") && new Set(all.filter(e => e.type === "model.delta").map(e => e.agent)).size === 3 });
    stopped(r, "the wait");
    expect(r.c.result).toMatchObject({ reply: "They work.", subagents: ["sub-1", "sub-2"], usage: { requests: 2, unfinishedRequests: 2 } });
  });
  test("in a stop hook, whose word is still missing; after Esc the turn is done as before", async () => {
    const hook = (c: Cli): string => file(join(c.home, ".jharness/hooks/x.js"), "function stop(turn) { while (true) {} }"),
      runs = (e: Event): boolean => e.type === "sandbox.run_started" && e.agent === "hook-x";
    const r = await cut({ said: { main: ["Done."] }, when: runs, before: hook });
    stopped(r, "a stop hook");
    expect(r.c.result).toMatchObject({ reply: "Done.", notice: "Stopped while a Stop hook ran.", usage: { requests: 1 } });
    const esc = await cut({ said: { main: ["Done."] }, when: () => false, before: hook,
      afterOpen: s => s.bus.subscribe(e => { if (runs(e)) queueMicrotask(() => s.loop.interrupt()); }) });
    expect([esc.code, esc.c.result["stopReason"]]).toEqual([0, "done"]);
  });
  test("between its look and the next request", async () => {
    for (const type of ["turn.started", "loop.result"]) {
      const r = await cut({ said: { main: [js("1"), "Done."] }, when: is(type), atOnce: true });
      stopped(r, type);
      expect(r.model.asked).toBe(type === "turn.started" ? 0 : 1);
    }
  });
  test("right as its session opens, before a first request", async () => {
    const r = await cut({ said: { main: ["Done."] }, when: () => false, afterOpen: (_, clock) => clock.advance(UP) });
    stopped(r, "just open");
    expect(r.model.asked).toBe(0);
  });
  test("between the opening's end and the first turn", async () => {
    using model = new Model({ main: ["Done."] });
    const c = new Cli(), clock = new SimClock();
    c.settings(model.settings());
    // The time is up when nothing can break the opening off any more, and the program doesn't have the session yet.
    class Late extends Opening { override finish(): void { super.finish(); clock.advance(UP); } }
    expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--max-time", LIMIT, "--output", "json", "-p", "PROMPT"], { clock, session: { opening: new Late() } })).toBe(1);
    expect(c.result).toMatchObject({ stopReason: "max_time", error: ERROR, session: expect.stringMatching(/^s-/) });
    expect(model.asked).toBe(0);
    expect(c.logged("time.limit_reached")).toHaveLength(1);
  });
  test("while its session opens", async () => {
    using silent = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } });
    for (const format of ["json", "stream-json", "text"]) {
      const c = new Cli(), clock = new SimClock();
      c.settings({ mcp: { servers: { slow: { url: `http://127.0.0.1:${silent.port}/mcp` } } } });
      const run = c.bare(["--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi."), "--max-time", LIMIT, "--output", format, "-p", "x"], { clock });
      await until("the opening", () => existsSync(join(c.home, ".jharness/sessions")) && c.logged("tools.loaded").length > 0);
      clock.advance(UP);
      expect(await run, format).toBe(1);
      if (format === "text") expect([c.out, c.err]).toEqual(["", `jharness: stopped: max_time (${ERROR})\n`]);
      else expect(c.result).toMatchObject({ type: "result", session: null, stopReason: "max_time", error: ERROR, exitCode: 1, reply: "", steps: 0, usage: { requests: 0, inputTokens: 0 }, filesChanged: [] });
    }
  });
  test("and says so in text", async () => {
    const c = new Cli(), clock = new SimClock();
    using model = new Model({ main: [SPIN] });
    c.settings(model.settings());
    expect(await c.bare(["--home", c.home, "--cwd", c.ws, "--max-time", LIMIT, "-p", "PROMPT"], { clock, afterOpen: s => s.bus.subscribe(e => { if (e.type === "sandbox.run_started") queueMicrotask(() => clock.advance(UP)); }) })).toBe(1);
    expect(c.err).toContain(`jharness: stopped: max_time (${ERROR})\n`);
  });
});

describe("what came first is named", () => {
  test("a turn that had ended is done", async () => {
    const r = await cut({ said: { main: ["Done."] }, when: is("turn.completed") });
    expect([r.code, r.c.result["stopReason"], r.c.result["exitCode"]]).toEqual([0, "done", 0]);
    expect(r.c.result).not.toHaveProperty("error");
  });
  test("the cost, then the time", async () => {
    const r = await cut({ said: { main: [SPIN] }, args: ["--max-cost", "0.005"], when: is("sandbox.run_started") });
    expect(r.code).toBe(1);
    expect(r.c.result).toMatchObject({ stopReason: "max_cost", error: expect.stringContaining("--max-cost"), notice: expect.stringContaining("Stopped step 1") });
    expect(r.events.filter(e => e.type.endsWith(".limit_reached")).map(e => e.type)).toEqual(["cost.limit_reached", "time.limit_reached"]);
  });
  test("the time, then the cost", async () => {
    // The answer is complete as the time is up: its cost is the last thing that is heard.
    const r = await cut({ said: { main: ["Done."] }, args: ["--max-cost", "0.005"], when: is("model.delta") });
    expect(r.c.result["stopReason"]).toBe("max_time");
    expect(r.events.filter(e => e.type.endsWith(".limit_reached")).map(e => e.type)).toEqual(["time.limit_reached"]);
  });
  test("a signal's exit code counts, whenever it comes; and the end is bounded", async () => {
    const ended = async (act: (e: Ending) => void): Promise<number[]> => {
      const exits: number[] = [], e = new Ending(() => null, new Opening(), () => {}, c => { exits.push(c); }, 50, 50);
      act(e);
      await until("the exit", () => exits.length > 0);
      return exits;
    };
    expect(await ended(e => { e.timeUp(); })).toEqual([1]);
    expect(await ended(e => { e.timeUp(); e.end(143); expect([e.code, e.byTime]).toEqual([143, true]); })).toEqual([143]);
    expect(await ended(e => { e.end(143); e.timeUp(); expect(e.byTime).toBeFalse(); })).toEqual([143]);
    expect(await ended(e => { e.timeUp(); e.end(130); e.end(130); })).toEqual([130]);
  });
});

describe("unfinished requests", () => {
  const count = (...events: [agent: string, type: string, body?: Fields][]): unknown => {
    const bus = new EventBus("s"), r = new HeadlessResult("s");
    bus.subscribe(r.onEvent);
    for (const [agent, type, body = {}] of events) bus.publish({ agent, turn: 1 }, type as never, { provider: "p", model: "m", stopReason: "stop", attempt: 1, attempts: 2, waitMs: 1, reason: "r", durationMs: 1, message: "x", ...body });
    return (r.result({ reply: "", stopReason: "done", steps: 0, error: null }, "", 0)["usage"] as Fields)["unfinishedRequests"];
  };
  const SENT = ["main", "model.request"] as [string, string], BEGUN: [string, string, Fields] = ["main", "model.response", { status: 200 }],
    fails = (type: string, message = "x", reason?: string): [string, string, Fields] => ["main", type, { message, reason }];
  test("are those that gave no whole answer and may be billed", () => {
    const table: [what: string, events: [string, string, Fields?][], n: number | undefined][] = [
      ["none", [], undefined],
      ["answered", [SENT, BEGUN, ["main", "model.completed"]], undefined],
      ["still under way", [SENT], 1],
      ["stopped before an answer", [SENT, fails("model.error", "interrupted")], 1],
      ["stopped in the answer", [SENT, BEGUN, fails("model.error", "interrupted")], 1],
      ["the stream broke", [SENT, BEGUN, fails("model.error", "x", "stream: IOException")], 1],
      ["the stream broke and it was sent again", [SENT, BEGUN, fails("model.retry", "x", "stream error"), SENT, BEGUN, ["main", "model.completed"]], 1],
      ["no connection was made", [SENT, fails("model.error", "cannot reach p at u: ConnectException Connection refused", "connection: ConnectException")], undefined],
      ["never sent, as for want of a key", [SENT, fails("model.error")], undefined],
      ["no answer in time", [SENT, fails("model.error", "x", "connection: HttpTimeoutException")], 1],
      ["the connection broke before an answer, twice", [SENT, fails("model.retry", "x", "connection: IOException"), SENT, fails("model.error", "x", "connection: IOException")], 2],
      ["the proxy got no tunnel", [SENT, fails("model.error", "cannot reach p at u: IOException Tunnel failed, got: 502", "connection: IOException")], undefined],
      ["the proxy found nobody there", [SENT, ["main", "model.response", { status: 502 }], fails("model.error", "x", "unreachable: Connection refused")], undefined],
      ["the server hung up on the proxy", [SENT, ["main", "model.response", { status: 502 }], fails("model.error", "x", "unreachable: the server closed the connection without an answer")], 1],
      ["the server's own 502", [SENT, ["main", "model.response", { status: 502 }], fails("model.error", "x", "HTTP 502")], undefined],
      ["refused, then answered", [SENT, ["main", "model.response", { status: 503 }], fails("model.retry", "x", "HTTP 503"), SENT, BEGUN, ["main", "model.completed"]], undefined],
      ["stopped in the wait between tries", [SENT, ["main", "model.response", { status: 503 }], fails("model.retry", "x", "HTTP 503"), fails("model.error", "interrupted")], undefined],
      ["declined, which is a whole answer", [SENT, BEGUN, ["main", "model.completed"], fails("model.error")], undefined],
      ["two agents", [SENT, ["sub-1", "model.request"], ["main", "model.completed"]], 1],
    ];
    for (const [what, events, n] of table) expect(count(...events), what).toBe(n as never);
  });
});

test("a server that took a request and never answered may bill it, one that nobody reached doesn't", async () => {
  using hangs = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } });
  using closes = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data(s) { s.end(); } } });
  const free = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { data() {} } }), nobody = free.port;
  free.stop(true);
  // One after the other: a program has one session, and one proxy for it.
  for (const [port, n] of [[hangs.port, 1], [closes.port, 1], [nobody, undefined]] as const) {
    const c = new Cli();
    c.settings({ model: "l", models: { l: { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${port}/v1`, model: "q", contextWindow: 32768, retries: 0, responseTimeout: "5s" } } });
    expect(await c.run("--output", "json", "-p", "x")).toBe(1);
    expect(c.result, c.err).toMatchObject({ stopReason: "error", usage: { requests: 0 } });
    expect(c.result.usage["unfinishedRequests"], c.err).toBe(n as never);
  }
}, 20_000);

test("once the time is up, the last processes are waited for, but not past the limit", async () => {
  for (const [limit, goes] of [["300", true], ["0.8", false]] as const) {
    using model = new Model({ main: [SPIN] });
    const c = new Cli(), clock = new SimClock(), out = new Kept(), process = Promise.withResolvers<void>();
    c.settings(model.settings());
    let over = false;
    const run = c.bare(["--home", c.home, "--cwd", c.ws, "--max-time", limit, "--output", "json", "-p", "PROMPT"], { clock, out, afterOpen: s => {
      Kin.started(-1, process.promise, () => false);
      s.bus.subscribe(e => { if (e.type === "sandbox.run_started") queueMicrotask(() => clock.advance(Number(limit) * 1000 - margin(Number(limit) * 1000))); });
    } }).then(code => { over = true; return code; });
    await until("the result", () => out.text.includes('"max_time"'));
    if (goes) {
      await Bun.sleep(300);
      expect(over, "it waits").toBeFalse();
      process.resolve();
    }
    expect(await run, limit).toBe(1);
    process.resolve();
  }
});

test("the result is the last line of stream-json, though the close says more", async () => {
  using model = new Model({ main: [js("api.tool('slow', {op: 'nap', background: true})"), "Done."] });
  const c = new Cli();
  c.settings(model.settings({ permissions: { mode: "auto" } }));
  file(join(c.home, ".jharness/tools/slow.json"), JSON.stringify(NAP));
  await TrustStore.load(c.home).record(c.ws, true);
  expect(await c.run("--output", "stream-json", "-p", "PROMPT"), c.err).toBe(0);
  expect(c.result).toMatchObject({ type: "result", stopReason: "done" });
  expect(c.out).not.toContain('"type":"process.completed"');
  expect(c.logged("process.completed"), "the log has it").toHaveLength(1);
});

describe("the built program", () => {
  const start = (c: Cli, args: readonly string[], stdout: "pipe" | number = "pipe"): Bun.Subprocess<"ignore", "pipe" | number, "ignore"> =>
    Bun.spawn([PROGRAM, "--home", c.home, "--cwd", c.ws, ...args], { env: { PATH: process.env["PATH"]! }, stdio: ["ignore", stdout, "ignore"] });
  test("is gone before the limit with all it started, and its result is out", async () => {
    using model = new Model({ main: [js("api.tool('slow', {op: 'nap', background: true}); api.spawnAgent({task: 'TASK-a', background: true}); while (true) {}")], "TASK-a": [{ begins: "a" }] });
    const c = new Cli();
    c.settings(model.settings({ permissions: { mode: "auto" } }));
    file(join(c.home, ".jharness/tools/slow.json"), JSON.stringify(NAP));
    await TrustStore.load(c.home).record(c.ws, true);
    const t0 = performance.now(), p = start(c, ["--max-time", "12", "--output", "json", "-p", "PROMPT"]), out = new Response(p.stdout as ReadableStream).text();
    try {
      await until("its processes", () => existsSync(join(c.home, ".jharness/sessions")) && c.logged("process.started").length > 0 && c.logged("model.response").length > 1, 9000);
      const children = descendants(p.pid);
      expect(children.length).toBeGreaterThan(1);
      expect(await p.exited).toBe(1);
      const took = performance.now() - t0;
      expect(took).toBeGreaterThan(8900);
      expect(took).toBeLessThan(12_000);
      expect(JSON.parse(await out)).toMatchObject({ stopReason: "max_time", usage: { requests: 1, unfinishedRequests: 1 } });
      // A busy machine may take longer over them than the limit leaves.
      await until("the end of its processes", () => !children.some(stillRuns));
    } finally { p.kill("SIGKILL"); }
  }, 30_000);
  test("ends when nobody reads its output", async () => {
    const c = new Cli(), pipe = join(c.tmp, "pipe");
    Bun.spawnSync(["mkfifo", pipe]);
    const fd = openSync(pipe, "r+"), t0 = performance.now(), p = start(c, ["--replay", c.replay("word ".repeat(100_000)), "--max-time", "8", "-p", "x"], fd);
    try {
      expect(await p.exited).toBe(1);
      const took = performance.now() - t0;
      expect(took, "not before the stop").toBeGreaterThan(5900);
      expect(took).toBeLessThan(6000 + FINISH + CLOSE + 4000);
    } finally { p.kill("SIGKILL"); closeSync(fd); }
  }, 40_000);
});
