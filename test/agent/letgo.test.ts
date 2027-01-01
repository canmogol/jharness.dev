// Spec 248 (D-314): the loop lets old results go before a request, and everything that changes a conversation goes on as before. The rules alone are in
// oldresults.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUMMARY_PREFIX } from "../../src/agent/agentloop.ts";
import { RESULT_PREFIX } from "../../src/agent/oldresults.ts";
import * as State from "../../src/agent/sessionstate.ts";
import type { CacheTtl } from "../../src/config/modelprofiles.ts";
import { estimate, ModelException, ModelProvider, reply, type ChatReply, type ChatRequest, type OnDelta } from "../../src/llm/modelprovider.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { cleanUp, file } from "../support/help.ts";
import { SimClock } from "../support/simclock.ts";
import { markedBefore, PromptCache } from "../support/promptcache.ts";
import { StubModel, sse } from "../support/stubmodel.ts";
import { put } from "./help.ts";
import { js, open, type Opened, type Setup } from "./opened.ts";

afterEach(cleanUp);
const MINUTE = 60_000, SECOND = 1000;
interface Kind { readonly provider?: string; readonly ttl?: CacheTtl | null; readonly window?: number }
/** A model that plays its replies in order, as a provider with this cache; one may be a function that runs when it is asked. */
class Player extends ModelProvider {
  readonly model = "m";
  readonly requests: ChatRequest[] = [];
  readonly provider: string;
  readonly #kind: Kind;
  constructor(readonly replies: (string | Partial<ChatReply> | Error | ((q: ChatRequest) => string))[], kind: Kind = {}) { super(); this.#kind = kind; this.provider = kind.provider ?? "anthropic"; }
  override get contextWindow(): number { return this.#kind.window ?? 1_000_000; }
  override get cacheTtl(): CacheTtl | null { return this.#kind.ttl === undefined ? "5m" : this.#kind.ttl; }
  async stream(q: ChatRequest, onDelta: OnDelta): Promise<ChatReply> {
    this.requests.push(q);
    const next = this.replies.shift(), r = typeof next === "function" ? next(q) : next;
    if (r === undefined || r instanceof Error) throw r ?? new ModelException("no more replies");
    const full = reply({ stopReason: "end_turn", ...typeof r === "string" ? { text: r } : { text: "", ...r } });
    onDelta(full.text);
    return full;
  }
}
/** Code whose result has `chars` characters, `Result: ` with them, and starts with `name`. */
const gives = (name: string, chars = 12_000): string => js(`'${name} '.padEnd(${chars - 8}, '${name}, ')`);
const text = (name: string, chars = 12_000): string => "Result: " + `${name} `.padEnd(chars - 8, `${name}, `);
interface Playing extends Opened { readonly model: Player; readonly clock: SimClock }
async function play(replies: Player["replies"], { kind, ...o }: Setup & { kind?: Kind } = {}): Promise<Playing> {
  const model = new Player(replies, kind), clock = o.clock as SimClock | undefined ?? new SimClock();
  return Object.assign(await open({ gate: allowAll, ...o, clock, provider: () => model }), { model, clock });
}
const EIGHT = ["a", "b", "c", "d", "e", "f", "g", "h"];
const sent = (s: Playing, i = -1): string[] => s.model.requests.at(i)!.messages.map(m => m.content);
const notes = (all: readonly string[]): number[] => all.flatMap(t => [...t.matchAll(/characters let go to save room\. api\.oldResult\((\d+)\)/g)].map(m => Number(m[1])));
const short = (name: string, n: number, chars = 12_000): string => RESULT_PREFIX + text(name, chars).slice(0, 300) + `\n[${(chars - 600).toLocaleString("en-US")} characters let go to ` +
  `save room. api.oldResult(${n}) gives the whole result as it was; files may have changed since.]\n` + text(name, chars).slice(-300);

describe("after a pause", () => {
  test("the results go once the cache is gone, and one second before nothing is different", async () => {
    for (const [ttl, minutes] of [["5m", 5], ["1h", 60]] as const) {
      const all: string[][] = [];
      for (const ms of [0, minutes * MINUTE - 1000, minutes * MINUTE + 1000]) {
        await using s = await play([...EIGHT.map(n => gives(n)), "done", "again"], { kind: { ttl } });
        await s.turn("go");
        s.clock.advance(ms);
        await s.turn("more");
        all.push(sent(s));
      }
      const [none, before, after] = all as [string[], string[], string[]];
      expect(before).toEqual(none);
      expect(notes(before)).toEqual([]);
      expect(after).toEqual(none.map((t, i) => i % 2 === 0 && i >= 2 && i <= 6 ? short(EIGHT[i / 2 - 1]!, i / 2) : t));
    }
  });
  test("a pause within a turn counts, from the last reply's end", async () => {
    const late = (what: string, ms: number) => (): string => { s.clock.advance(ms); return what; };
    // The reply itself takes six minutes, so the cache is new when it ends.
    const s: Playing = await play([...EIGHT.map(n => gives(n)), late(gives("i"), 6 * MINUTE), js("api.emit({type: 'agent.slow'})"), "done"]);
    await using _ = s;
    s.bus.subscribe(e => { if (e.type === "agent.slow") s.clock.advance(5 * MINUTE + 1); });
    await s.turn("go");
    expect(notes(sent(s, -2))).toEqual([]);
    expect(notes(sent(s)), "the code took longer than the cache lasts").toEqual([1, 2, 3, 4, 5]);
  });
  test("a one-off request is not this conversation's last, a stopped reply is", async () => {
    await using s = await play([...EIGHT.map(n => gives(n)), "done", q => { s.clock.advance(6 * MINUTE); s.loop.interrupt(); return q.messages.length > 0 ? "half" : ""; }, "again"]);
    await s.turn("go");
    await s.turn("stop");
    await s.turn("more");
    expect(notes(sent(s))).toEqual([]);
  });
  test("a server whose cache nobody knows goes by size, one without a cache by 5,000 tokens", async () => {
    await using s = await play([...EIGHT.map(n => gives(n)), "done", "again"], { kind: { provider: "openai-compatible", ttl: null } });
    await s.turn("go");
    s.clock.advance(1000 * MINUTE);
    await s.turn("more");
    expect(notes(sent(s))).toEqual([]);
    await using off = await play([...EIGHT.map(n => gives(n)), "done"], { kind: { ttl: null } });
    await off.turn("go");
    expect(notes(sent(off, 6))).toEqual([]);
    expect(notes(sent(off, 7)), "two of these are 6,500 tokens").toEqual([1, 2]);
    expect(off.of("context.let_go")).toMatchObject([{ results: 2, reason: "size" }]);
  });
});

describe("the marks in the prompt cache", () => {
  /** The number of the note in each message that a request marks besides its last one. */
  const marked = (s: Playing, i = -1): number[] => { const q = s.model.requests.at(i)!; return (q.marks ?? []).map(m => notes([q.messages[m]!.content])[0]!); };
  /** Results went twice, the first three and then four more, and the request after that failed with `e`. */
  const twice = async (e: Error): Promise<Playing> => {
    const s = await play([...EIGHT.map(n => gives(n)), "done", ...["i", "j", "k", "l"].map(n => gives(n)), "done", e, "again", "and again", "once more"]);
    for (const p of ["1", "2"]) { await s.turn(p); expect(s.model.requests.some(q => (q.marks?.length ?? 0) > 1)).toBeFalse(); s.clock.advance(6 * MINUTE); }
    expect(marked(s)).toEqual([3]);
    await s.turn("3");
    expect(marked(s), "the last note, and the one that was the last before").toEqual([3, 7]);
    return s;
  };
  test("both notes are marked until a request is answered", async () => {
    await using s = await twice(new ModelException("overloaded"));
    await s.turn("4");
    expect(marked(s), "the failed request never reached the model").toEqual([3, 7]);
    await s.turn("5");
    expect(marked(s)).toEqual([7]);
    await using t = await twice(Object.assign(new ModelException("the stream broke"), { streamed: true }));
    await t.turn("4");
    expect(marked(t), "this one had").toEqual([7]);
  });
  test("another model, a compaction and /clear start anew, and a resumed session finds its last note", async () => {
    const error = (): Error => new ModelException("overloaded");
    await using s = await twice(error());
    s.loop.useProvider(s.model);
    await s.turn("4");
    expect(marked(s)).toEqual([7]);
    await using u = await twice(error());
    // Turn 2's four results are all newer than the seven that went.
    expect(await u.loop.undo()).toMatchObject({ turns: [2] });
    await u.turn("4");
    expect(marked(u)).toEqual([3, 7]);
    await u.loop.rewind(0);
    await u.turn("5");
    expect(u.model.requests.at(-1)).not.toHaveProperty("marks");
    await using r = await twice(error());
    r.loop.restore(await r.loop.snapshot());
    await r.turn("4");
    expect(marked(r), "from what was saved").toEqual([7]);
    await using c = await twice(error());
    await c.loop.clear();
    await c.turn("4");
    expect(c.model.requests.at(-1)).not.toHaveProperty("marks");
  });
});

describe("by size", () => {
  test("nothing until letGoAt, then all at once, before a compaction", async () => {
    const names = Array.from({ length: 13 }, (_, i) => "r" + i);
    await using s = await play([...names.map(n => gives(n)), "done"], { settings: '{"agent": {"letGoAt": 20000}}' });
    await s.turn("go");
    const counts = s.model.requests.map(q => notes(q.messages.map(m => m.content)).length);
    expect(counts).toEqual([...Array(12).fill(0), 7, 7]);
    expect(s.of("context.compacted")).toEqual([]);
    expect(s.of("context.let_go")).toMatchObject([{ results: 7, reason: "size" }]);
  });
  test("a small window lets go at a quarter of it, and needs no compaction", async () => {
    const names = Array.from({ length: 26 }, (_, i) => "r" + i), steps = names.map(n => gives(n, 6000));
    const run = async (letGoAt: number): Promise<[number, number]> => {
      // A summary where one is asked for, which has no other place in the replies.
      const next = [...steps], answer = (q: ChatRequest): string => typeof q.system === "string" ? "Summary." : next.shift() ?? "done";
      await using s = await play(Array.from({ length: 40 }, () => answer), { settings: JSON.stringify({ agent: { letGoAt } }), kind: { window: 48_000 } });
      s.loop.system = ["short"];
      await s.turn("go");
      return [s.of("context.let_go").length, s.of("context.compacted").length];
    };
    expect(await run(0)).toEqual([0, 1]);
    expect(await run(40_000)).toEqual([2, 0]);
  });
  test("off sends what was sent before", async () => {
    await using s = await play([...EIGHT.map(n => gives(n)), "done", "again"], { settings: '{"agent": {"letGoAt": 0}}', kind: { ttl: null, window: 40_000 } });
    s.loop.autoCompact = false;
    await s.turn("go");
    s.clock.advance(1000 * MINUTE);
    await s.turn("more");
    expect(sent(s)).toEqual(["go", ...EIGHT.flatMap(n => [gives(n), RESULT_PREFIX + text(n)]), "done", "more"]);
  });
});

describe("what the user and the events say", () => {
  test("the event, the context and the next count agree", async () => {
    // The model counts 1.5 tokens where we estimate one.
    const counted = (t: string) => (q: ChatRequest): string => { void q; return t; };
    await using s = await play([...EIGHT.slice(0, 7).map(n => gives(n)), { text: gives("h"), inputTokens: 60_000, outputTokens: 1000 }, counted("done"), "again"]);
    await s.turn("go");
    const before = s.loop.context().tokens;
    expect(s.loop.context().letGo).toBeNull();
    s.clock.advance(6 * MINUTE);
    let told: unknown;
    s.bus.subscribe(e => { if (e.type === "context.let_go") told = s.loop.context(); });
    await s.turn("more");
    const [e] = s.of("context.let_go") as unknown as { results: number; tokensBefore: number; tokensAfter: number; reason: string }[];
    expect(e).toEqual({ results: 3, tokensBefore: before + 6, tokensAfter: expect.any(Number), reason: "pause" });
    expect(told).toMatchObject({ tokens: e!.tokensAfter, letGo: { results: 3, tokensBefore: e!.tokensBefore, tokensAfter: e!.tokensAfter } });
    // In proportion to the model's own count, not to our estimate.
    const estimated = 3 * (12_000 - 725) * 2 / 7;
    expect(e!.tokensBefore - e!.tokensAfter).toBeGreaterThan(estimated * 1.2);
  });
});

describe("the rest of the message, and the calls", () => {
  test("folder files, notes of the host, hooks and the user stay, byte for byte", async () => {
    const setup: Setup = { before: ({ home, root }) => {
      file(join(root, "src/AGENTS.md"), "Tabs in src.");
      put(home, "hooks/say.js", "function postTool(e) { if (e.api === 'readFile') return {message: 'read ' + e.summary}; }");
    } };
    const replies = (): Player["replies"] => [{ text: js("api.readFile('src/App.java'); 'q'.repeat(20000)"), endedAt: "block" }, ...EIGHT.slice(0, 5).map(n => gives(n, 100)), "done", "again"];
    const run = async (ms: number): Promise<string> => {
      await using s = await play(replies(), setup);
      let n = 0;
      s.loop.stepNotes = () => n++ === 0 ? "The user changed your todo list." : "";
      await s.turn("go");
      s.clock.advance(ms);
      await s.turn("more");
      return sent(s)[2]!;
    };
    const whole = await run(0), less = await run(6 * MINUTE), printed = "Result: " + "q".repeat(20_000), rest = whole.slice(RESULT_PREFIX.length + printed.length);
    expect(whole).toStartWith(RESULT_PREFIX + printed);
    for (const part of ["Tabs in src.", "Hook notes:\n", "read ", "The user changed your todo list.", "where its second code block began"]) expect(rest).toContain(part);
    expect(less).toStartWith(RESULT_PREFIX + printed.slice(0, 300) + "\n[19,408 characters let go");
    expect(less).toEndWith("since.]\n" + printed.slice(-300) + rest);
  });
  test("undo, rewind and clear go on as before, right after results went", async () => {
    const turns = (): Player["replies"] => [...EIGHT.map(n => gives(n)), "one", gives("i"), "two", gives("j"), "three", "four"];
    const until = async (): Promise<Playing> => {
      const s = await play(turns());
      for (const p of ["1", "2"]) await s.turn(p);
      s.clock.advance(6 * MINUTE);
      await s.turn("3");
      expect(notes(sent(s))).toEqual([1, 2, 3, 4]);
      return s;
    };
    {
      await using s = await until();
      expect(s.loop.conversation).toHaveLength(26);
      expect(await s.loop.undo()).toMatchObject({ done: true, turns: [3] });
      expect(s.loop.conversation).toHaveLength(22);
      expect(s.loop.conversation[2]!.content).toBe(short("a", 1));
      expect(s.loop.services.oldResults!.get(4)).toBe(text("d"));
      expect(await s.loop.rewind(0)).toMatchObject({ done: true, turns: [1, 2] });
      expect(s.loop.conversation).toEqual([]);
      expect(() => s.loop.services.oldResults!.get(1)).toThrow("is gone");
    }
    await using s = await until();
    expect(await s.loop.clear()).toBe(26);
    expect(() => s.loop.services.oldResults!.get(1)).toThrow("is gone");
    expect(s.loop.context().letGo).toBeNull();
    await s.turn("4");
    expect(sent(s)).toEqual(["4"]);
  });
  test("oldResult gives the text to the agent alone: not to a hook, an event or the log", async () => {
    const canary = "canary-" + "k".repeat(20);
    const setup: Setup = { before: ({ home }) => {
      put(home, "hooks/spy.js", "function preTool(e) { if (e.api === 'oldResult') api.emit({type: 'agent.pre', got: e}); }\nfunction postTool(e) { if (e.api === 'oldResult') api.emit({type: 'agent.post', got: e}); }");
    } };
    const back = js("const t = api.oldResult(2); [t.length, t.slice(8, 35), t === 'Result: ' + '" + canary + " '.padEnd(11992, 'b, ')].join()");
    await using s = await play([...EIGHT.map(n => n === "b" ? js(`'${canary} '.padEnd(11992, 'b, ')`) : gives(n)), "done", back, "read"], setup);
    await s.turn("go");
    // What the code itself says is the model's own words, so what counts begins here.
    s.clock.advance(6 * MINUTE);
    const from = s.events.length;
    await s.turn("more");
    expect(sent(s).at(-1)).toBe(`${RESULT_PREFIX}Result: 12000,${canary},true`);
    const own = s.events.slice(from), calls = own.filter(e => e.type === "api.call" && e.body["api"] === "oldResult").map(e => e.body);
    expect(calls).toEqual([{ api: "oldResult", status: "ok", summary: "read old result 2", number: 2, chars: 12_000 }]);
    expect(own.find(e => e.type === "agent.pre")!.body["got"]).toMatchObject({ api: "oldResult", kind: "read", summary: "read old result 2", detail: { number: 2 } });
    const seen = own.find(e => e.type === "agent.post")!.body["got"];
    expect(seen).toMatchObject({ api: "oldResult", status: "ok" });
    expect(seen).not.toHaveProperty("result");
    expect(JSON.stringify(own.filter(e => !["model.delta", "model.completed"].includes(e.type)))).not.toContain(canary);
  });
  test("an old result that was cut once isn't cut again when it is printed whole", async () => {
    const big = js("'HEAD ' + 'y'.repeat(30991) + '\\nEND'");
    await using s = await play([big, ...EIGHT.slice(0, 5).map(n => gives(n, 100)), "done", js("api.oldResult(1)"), js("console.log(api.oldResult(1))"), js("api.oldResult(1) + 'z'.repeat(5000)"), gives("x", 40_000), "end"]);
    await s.turn("go");
    const first = sent(s)[2]!.slice(RESULT_PREFIX.length);
    expect(first).toMatch(/^\[\d+ characters cut\]\ny/);
    s.clock.advance(6 * MINUTE);
    await s.turn("more");
    const [plain, logged, more, other] = sent(s).slice(-7).filter(t => t.startsWith(RESULT_PREFIX)).map(t => t.slice(RESULT_PREFIX.length)) as [string, string, string, string];
    expect(plain).toBe("Result: " + first);
    expect(logged).toBe("Console output:\n" + first + "\nResult: undefined");
    // More than the old result is cut as ever, and says how much.
    const all = "Result: " + first + "z".repeat(5000), kept = more.slice(more.indexOf("\n") + 1);
    expect(all).toEndWith(kept);
    expect(more).toStartWith(`[${all.length - kept.length} characters cut]\n`);
    expect(other).toStartWith("[10000 characters cut]\n");
  });
  test("an idle subagent that is asked again after a pause lets go by the session's clock", async () => {
    await using s = await play([js("api.spawnAgent('look')"), ...EIGHT.map(n => gives(n)), "looked", "done", js("api.messageAgent({agent: 'sub-1', message: 'more'})"), "again", "end"]);
    await s.turn("go");
    s.clock.advance(5 * MINUTE + SECOND);
    await s.turn("ask it");
    expect(s.events.filter(e => e.type === "context.let_go").map(e => [e.agent, e.body["results"], e.body["reason"]])).toEqual([["sub-1", 3, "pause"]]);
    expect(notes(s.model.requests.at(-2)!.messages.map(m => m.content))).toEqual([1, 2, 3]);
  });
  test("a number that names nothing, and a bad one, are errors that help", async () => {
    await using s = await play([js("const out = []; for (const n of [7, 0, 'x', undefined, {number: 7}, 1.5]) { try { api.oldResult(n); } catch (e) { out.push(e.message); } } out.join('\\n')"), "done"]);
    await s.turn("go");
    const none = "no result 7 was let go: every result without a note is whole in your conversation. The notes give the numbers", bad = "oldResult needs the number that a note gives, such as api.oldResult(12)";
    expect(sent(s).at(-1)).toBe(RESULT_PREFIX + "Result: " + [none, bad, bad, bad, none, bad].join("\n"));
  });
  test("each agent reads its own, one with a list of tools too; hooks, commands and plugins have none", async () => {
    const sub = [js(`const out = []; try { out.push(api.oldResult(1)); } catch (e) { out.push(e.message); } out.join()`), ...EIGHT.map(n => gives("s" + n)), js("api.oldResult(1).slice(0, 30)"), "sub done"];
    const setup: Setup = { settings: '{"agent": {"letGoAt": 1000}}', before: ({ home }) => {
      put(home, "agents/reader/agent.json", '{"description": "reads", "tools": ["readFile"]}');
      put(home, "hooks/spy.js", "function postTool(e) { if (e.api !== 'stat') return; try { return {message: api.oldResult(1)}; } catch (x) { return {message: x.message}; } }");
      put(home, "commands/old.js", "function run() { try { return api.oldResult(1); } catch (e) { return e.message; } }");
    } };
    const model = [...EIGHT.map(n => gives(n)), js("api.stat('x'); api.oldResult(1).slice(0, 30)"), js("api.spawnAgent({task: 'go', agent: 'reader'})"), ...sub, "done"];
    await using s = await play(model, setup);
    // The subagent asks the same model, whose replies come in this order.
    await s.turn("go");
    const all = s.model.requests.flatMap(q => q.messages.map(m => m.content));
    expect(all.includes(`${RESULT_PREFIX}Result: ${text("a").slice(0, 30)}\n\nHook notes:\n[spy] oldResult is not available here (only an agent has results of its own)`)).toBeTrue();
    expect(all.some(t => t.startsWith(RESULT_PREFIX + "Result: no result 1 was let go")), "main's isn't the subagent's").toBeTrue();
    expect(all.includes(`${RESULT_PREFIX}Result: ${text("sa").slice(0, 30)}`)).toBeTrue();
    expect(s.session.services.oldResults).toBeUndefined();
    expect(s.session.pluginServices.oldResults).toBeUndefined();
    const ran = await (await s.session.commands()).run("old", "");
    expect(JSON.stringify(ran)).toContain("not available here");
  });
  test("a compaction is written from the results as they were, not from their notes", async () => {
    const fact = (n: string): string => js(`'${n} '.padEnd(2500, '${n}, ') + 'FACT-${n} ' + 'x'.repeat(9000)`), facts = (t: string): number => new Set(t.match(/FACT-\w/g)).size;
    const s = await play([...EIGHT.map(fact), "done", "again", () => "Summary.", js("api.oldResult(1)"), "last"]);
    await using _ = s;
    await s.turn("go");
    s.clock.advance(6 * MINUTE);
    await s.turn("more");
    expect([notes(sent(s)).length, facts(sent(s).join(""))], "three went, whose replies still name them").toEqual([3, 8]);
    expect(sent(s).filter(t => t.startsWith(RESULT_PREFIX) && t.includes("FACT-"))).toHaveLength(5);
    await s.loop.compact();
    const [asked] = sent(s) as [string];
    expect(asked.split("\nResult: ").slice(1).filter(t => t.slice(0, 3000).includes("FACT-"))).toHaveLength(8);
    expect(asked).not.toContain("api.oldResult");
    expect(asked).toContain(" characters left out …]");
    expect(s.loop.context().letGo, "the summary stands for these now").toBeNull();
    await s.turn("and?");
    expect(sent(s).at(-1)).toContain("the copy of result 1 is gone");
  });
  test("a compaction that keeps the turn keeps its notes working, and drops the others", async () => {
    const names = Array.from({ length: 9 }, (_, i) => "n" + i);
    const wide = (q: ChatRequest): string => { void q; s.loop.compactAt = 0.0001; return gives("last", 100); };
    const s: Playing = await play([...EIGHT.slice(0, 2).map(n => gives(n)), "one", ...names.map(n => gives(n)), wide, "Summary.", js("api.oldResult(3)"), "done"], { settings: '{"agent": {"letGoAt": 20000}}', kind: { window: 200_000 } });
    await using _ = s;
    await s.turn("1");
    s.loop.system = ["short"];
    await s.turn("2");
    expect(s.of("context.let_go")).toMatchObject([{ results: 7 }]);
    expect(s.of("context.compacted")).toHaveLength(1);
    const kept = sent(s, -2);
    expect(kept[0]).toStartWith(SUMMARY_PREFIX);
    expect(notes(kept)).toEqual([3, 4, 5, 6, 7]);
    expect(sent(s).at(-1), "the note of the kept turn works").toBe(RESULT_PREFIX + ("Result: " + text("n0")));
    expect(() => s.loop.services.oldResults!.get(1), "its message is in the summary").toThrow("is gone");
  });
});

describe("saved sessions", () => {
  const find = (s: { home: string; root: string }): Promise<State.SessionState> => State.find(s.home, s.root, "last");
  /** A session with eight results, the first three let go in its second turn. */
  const first = async (): Promise<{ s: Playing; places: Pick<Playing, "home" | "root" | "tmp"> }> => {
    const s = await play([...EIGHT.map(n => gives(n)), "done", "again"]);
    await s.turn("go");
    s.clock.advance(6 * MINUTE);
    await s.turn("more");
    await s.close();
    return { s, places: { home: s.home, root: s.root, tmp: s.tmp } };
  };
  test("notes and copies are there after --resume", async () => {
    const { s, places } = await first();
    const state = await find(places);
    await using r = await play([js("api.oldResult(2)"), ...["i", "j", "k"].map(n => gives(n)), "done", "more"], { ...places, clock: s.clock, resume: { state, fork: false } });
    expect(r.loop.conversation).toEqual(s.loop.conversation);
    await r.turn("go on");
    expect(sent(r, 1).at(-1)).toBe(RESULT_PREFIX + "Result: " + text("b"));
    s.clock.advance(6 * MINUTE);
    await r.turn("later");
    expect(notes(sent(r)), "five results are newer than these, and the numbers go on").toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.loop.services.oldResults!.get(7)).toBe(text("g"));
    await r.close();
    expect((await find(places)).oldResults!.copies).toHaveLength(7);
  });
  test("a fork has the copies as its own", async () => {
    const { s, places } = await first(), state = await find(places);
    await using f = await play([js("api.oldResult(3)"), "done"], { ...places, clock: s.clock, resume: { state, fork: true } });
    expect(f.session.id).not.toBe(s.session.id);
    expect((await State.find(f.home, f.root, f.session.id)).oldResults, "saved at once").toEqual(state.oldResults);
    await f.turn("go on");
    expect(sent(f).at(-1)).toBe(RESULT_PREFIX + "Result: " + text("c"));
    await f.loop.clear();
    expect((await State.find(f.home, f.root, s.session.id)).oldResults!.copies, "the first one's stay").toHaveLength(3);
  });
  test("the time that the session was saved counts as its last reply", async () => {
    for (const [minutes, want] of [[4, []], [6, [1, 2, 3]]] as const) {
      const s = await play([...EIGHT.map(n => gives(n)), "done"]);
      await s.turn("go");
      await s.close();
      s.clock.advance(minutes * MINUTE);
      await using r = await play(["again"], { home: s.home, root: s.root, tmp: s.tmp, clock: s.clock, resume: { state: await find(s), fork: false } });
      await r.turn("go on");
      expect(notes(sent(r))).toEqual([...want]);
    }
  });
  test("a session saved by 0.0.7 opens and keeps its results, and what is saved now has what 0.0.7 reads", async () => {
    const { places } = await first(), state = await find(places), file = State.pathFor(places.home, places.root, state.session), saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    // The fields 0.0.7 reads are as they were, and it skips the one it doesn't know.
    expect(Object.keys(saved)).toEqual(["version", "session", "workspace", "profile", "model", "turn", "compactedThrough", "forkedFrom", "updated", "firstPrompt", "conversation", "oldResults"]);
    expect(saved["version"]).toBe(1);
    const { oldResults: _, ...old } = saved, older = await State.parse(JSON.stringify(old)), whole = older.conversation.map(m => m.content);
    const clock = new SimClock();
    clock.advance(1000 * MINUTE);
    await using r = await play([js("api.oldResult(1)"), "done"], { ...places, clock, resume: { state: older, fork: true } });
    await r.turn("go on");
    expect(sent(r, 0).slice(0, whole.length), "nothing of an older session goes").toEqual(whole);
    expect(sent(r).at(-1)).toContain("the copy of result 1 is gone. Run the code again");
  });
});

describe("long sessions, byte by byte", () => {
  interface Run { readonly bodies: string[]; readonly times: number[]; readonly gone: Record<string, number>[] }
  const TURNS = 24, event = (o: { type: string } & Record<string, unknown>): string => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const says = (text: string): string => event({ type: "message_start", message: { usage: { input_tokens: 0, output_tokens: 0 } } }) + event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }) +
    event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 0 } }) + event({ type: "message_stop" });
  /** A session with Anthropic's provider: each turn prints two results of 9,000 characters, and the user pauses before every fourth. */
  async function long(letGoAt: number, pause: number): Promise<Run> {
    using stub = new StubModel();
    const clock = new SimClock(), settings = { model: "c", models: { c: { provider: "anthropic", baseUrl: stub.baseUrl, model: "m", apiKeyEnv: "TEST_KEY", contextWindow: 1_000_000 } }, agent: { letGoAt } };
    await using s = await open({ provider: null, gate: allowAll, clock, settings: JSON.stringify(settings), env: n => n === "TEST_KEY" ? "made-up" : null, before: ({ home }) => put(home, "network.rules", "default deny\nallow 127.0.0.1\n") });
    // The one part that differs from run to run is the folder that the prompt names.
    s.loop.system = ["You act by writing JavaScript.", "The tools.", "The project."];
    const times: number[] = [];
    s.bus.subscribe(e => { if (e.type === "model.request") times.push(clock.millis()); });
    for (let i = 0; i < TURNS; i++) {
      if (i % 4 === 3) clock.advance(pause);
      stub.enqueue(...[gives(`t${i}a`, 9000), gives(`t${i}b`, 9000), "done " + i].map(t => sse(says(t))));
      expect(await s.turn("prompt " + i)).toMatchObject({ stopReason: "done", steps: 2 });
    }
    return { bodies: stub.requests.filter(r => r.method === "POST").map(r => r.body), times, gone: s.of("context.let_go") as Record<string, number>[] };
  }
  const messages = (body: string): string[] => (JSON.parse(body) as { messages: { content: string | { text: string }[] }[] }).messages.map(m => typeof m.content === "string" ? m.content : m.content.map(c => c.text).join(""));
  test("nothing changes until something goes, and then only the results that went", async () => {
    // One after the other, as the requests of all go through the proxy of the session that opened last.
    const off = await long(0, 6 * MINUTE), short = await long(1_000_000, 5 * MINUTE - SECOND), pauses = await long(1_000_000, 5 * MINUTE + SECOND), size = await long(40_000, 0);
    expect(off.bodies).toHaveLength(3 * TURNS);
    expect(off.gone).toEqual([]);
    expect(short.gone).toEqual([]);
    expect(short.bodies, "a second before the cache is gone").toEqual(off.bodies);
    // Six pauses. At the first one result is older than the last five, which is too little; at the second nine are.
    expect(pauses.gone.map(e => [e["results"], e["reason"]])).toEqual([[9, "pause"], [8, "pause"], [8, "pause"], [8, "pause"], [8, "pause"]] as never);
    // 48 results of about 2,360 tokens: seventeen make 40,000.
    expect(size.gone.map(e => [e["results"], e["reason"]])).toEqual([[17, "size"], [17, "size"]] as never);
    for (const run of [pauses, size]) {
      let went = 0;
      for (const [i, body] of run.bodies.entries()) {
        const now = messages(body), whole = messages(off.bodies[i]!), n = notes(now).length;
        expect(now).toHaveLength(whole.length);
        for (const [k, m] of now.entries()) if (m !== whole[k]) expect(m, "a result that went").toBe(short9(whole[k]!, notes([m])[0]!));
        // The prompt cache finds what was sent before, but for the few times when results went.
        const before = i === 0 ? [] : messages(run.bodies[i - 1]!), kept = before.every((m, k) => m === now[k]);
        if (!kept) went++;
        expect(kept, `request ${i}`).toBe(i === 0 || n === notes(before).length);
        if (n === 0) expect(body).toBe(off.bodies[i]!);
      }
      expect(went).toBe(run.gone.length);
      expect(Buffer.byteLength(run.bodies.at(-1)!)).toBeLessThan(Buffer.byteLength(off.bodies.at(-1)!) / 2);
    }
  }, 60_000);
  const texts = (body: string): string[] => [...(JSON.parse(body) as { system: { text: string }[] }).system.map(b => b.text), ...messages(body)];
  test("after results went again, all that was sent up to the note before is read from the cache", async () => {
    const run = await long(40_000, 0), cache = new PromptCache(), before = new PromptCache(), went = run.bodies.flatMap((b, i) => i > 0 && notes(messages(b)).length > notes(messages(run.bodies[i - 1]!)).length ? [i] : []);
    expect(went).toHaveLength(2);
    const uses = run.bodies.map((b, i) => cache.request(JSON.parse(b), run.times[i]!)), old = run.bodies.map((b, i) => before.request(markedBefore(JSON.parse(b)), run.times[i]!));
    for (const u of uses) expect(u.marks).toBeLessThanOrEqual(4);
    const system = texts(run.bodies[0]!).slice(0, 3).reduce((n, t) => n + estimate(t), 0), second = run.bodies[went[1]!]!, all = texts(second);
    const upTo = all.slice(0, 3 + messages(run.bodies[went[1]! - 1]!).findLastIndex(m => notes([m]).length > 0) + 1).reduce((n, t) => n + estimate(t), 0);
    expect(uses[went[1]!]!.read).toBe(upTo);
    expect(upTo - system, "seventeen notes, and their replies and prompts").toBeGreaterThan(3000);
    expect(old[went[1]!]!.read, "the marks of D-312 alone find nothing but the system prompt").toBe(system);
    // In every other request only what is new is written, with these marks as with those.
    for (const [i, u] of uses.entries()) if (i > 0 && !went.includes(i)) expect(u.written, `request ${i}`).toBeLessThan(3000);
    // The marks alone tell the two apart.
    expect(run.bodies.map(b => messages(b))).toEqual(run.bodies.map(b => messages(JSON.stringify(markedBefore(JSON.parse(b))))));
  }, 60_000);
  const short9 = (whole: string, n: number): string => { const t = whole.slice(RESULT_PREFIX.length); return `${RESULT_PREFIX}${t.slice(0, 300)}\n[8,400 characters let go to save room. api.oldResult(${n}) gives the whole result as it was; files may have changed since.]\n${t.slice(-300)}`; };
});
