// What Java kept apart with locks and threads is kept apart by waiting here, so everything may come in every order: prompts, Esc, answers, other models and modes,
// reloads, compactions, undo and the end of the session, against a model that is slow, fails or never answers. Each seed is one order.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { reloadExtensions, reloadPlugins } from "../../src/agent/extensionreload.ts";
import { plugins } from "../../src/agent/pluginrunner.ts";
import { subagents } from "../../src/agent/subagentrunner.ts";
import { parse as parseState, pathFor } from "../../src/agent/sessionstate.ts";
import { layered, type Layered } from "../../src/config/settings.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { HttpProvider } from "../../src/llm/httpprovider.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import type { Operation } from "../../src/security/operation.ts";
import type { Prompter } from "../../src/security/permissions.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { Gen } from "../support/gen.ts";
import { validLog } from "../support/logcheck.ts";
import * as Streams from "../support/streams.ts";
import { until } from "../support/until.ts";
import { jh, js, open } from "./opened.ts";

afterEach(cleanUp);
const CODE = ["api.readFile('src/App.java')", "api.writeFile('a.txt', String(Math.random()))", "api.editFile('src/App.java', 'class', 'class ')", "while (true) {}", "api.git({op: 'status'})", "api.tool('nap', {op: 'x'})",
  "throw new Error('mine')", "api.todos([{text: 'x', status: 'in_progress'}])", "greeting()", "api.grep({pattern: 'answer'})", "for (let i = 0; i < 20; i++) api.writeFile('n' + i, 'x')"];
/** Known ends of what the user asked for: the session closed under it, or there was nothing to do. */
const FINE = /closed|closing|interrupted|cancelled|stopped|nothing to compact|ended|no turn|changed since|unknown model profile "[ab]"/i;

async function play(seed: number): Promise<void> {
  const g = new Gen(seed), nap = (most: number): Promise<void> => Bun.sleep(g.below(most)), wrong: string[] = [], tag = `seed ${seed}`;
  let requests = 0, answering = 0, asking = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
    if (!r.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
    const { messages } = await r.json() as { messages: { role: string; content: string }[] }, roles = messages.map(m => m.role).join(" ");
    requests++;
    // Two of the user in a row are what a stopped block leaves: its result, and the next prompt.
    if (!/^system( user)+( assistant( user)+)*$/.test(roles)) wrong.push("a request's roles: " + roles);
    answering++;
    r.signal.addEventListener("abort", () => { answering--; }, { once: true });
    // The server hears a little later that the one before was cut off.
    for (let i = 0; i < 50 && answering > 1; i++) await Bun.sleep(20);
    if (answering > 1) wrong.push("a request that was given up is still open");
    const over = (x: Response): Response => { if (!r.signal.aborted) answering--; return x; }, kind = g.below(12);
    await nap(40);
    if (kind === 0) return over(Response.json({ error: { message: "busy" } }, { status: 500 }));
    if (kind === 1) { await Bun.sleep(60_000); return new Response(); }
    return over(new Response(Streams.openAiReply(kind < 9 ? js(g.of(CODE)) : g.of(["Done.", "", "A summary."])), { headers: { "content-type": "text/event-stream" } }));
  } });
  const prompter: Prompter = async () => {
    asking++;
    const cancelled = Cancel.current();
    try {
      await Promise.race([nap(60), new Promise<void>(f => { cancelled?.addEventListener("abort", () => f(), { once: true }); })]);
      return { answer: cancelled?.aborted ? "deny" : g.of(["once", "once", "deny", "always"]) };
    } finally { asking--; }
  };
  const profile = (model: string): Fields => ({ provider: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, model, retries: 1, retryMaxWait: "1s", contextWindow: g.of([32768, 100_000]) });
  // On macOS the list names the program that makes it, which is over by the time it is read.
  const before = new Set(descendants(process.pid).map(p => p.pid)), left = (): number[] => descendants(process.pid).filter(p => !before.has(p.pid) && stillRuns(p)).map(p => p.pid);
  // Spec 267: the profiles are in files, which a reload reads again; now and then the one in use is gone.
  const tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws"), users = (m: Fields): string => file(jh(home, "settings.json"), write({ models: m, agent: { maxSteps: 5 } }));
  users({ a: profile("a"), b: profile("b") });
  const again = (): Layered => layered(home, root, true), first = again();
  const s = await open({ tmp, home, root, provider: null, prompter, trusted: true, profile: "a", settingsOf: () => first.settings, source: { first, again }, before: p => {
    file(jh(p.home, "functions/greeting.js"), "function greeting() { return 'hi'; }");
    file(jh(p.home, "hooks/note.js"), "function postTool(c) { return c.api === 'readFile' ? {message: 'seen'} : null; }");
    file(jh(p.home, "commands/say.js"), "function run(a) { api.readFile('src/App.java'); return {print: a}; }");
    file(jh(p.home, "tools/nap.json"), '{"description": "naps", "executable": "sleep", "proxy": "none", "operations": {"x": {"args": ["0.05"]}}}');
  } });
  let waiting = false;
  s.bus.subscribe(({ type }) => {
    if (type === "model.request") { if (waiting) wrong.push("two requests at once"); waiting = true; }
    if (/^model\.(completed|error|retry)$/.test(type)) waiting = false;
  });
  const { session, loop } = s, asked: Promise<unknown>[] = [], did: string[] = [];
  const act: Record<string, () => unknown> = {
    turn: () => s.turn("go"), turn2: () => s.turn("and this"), esc: () => loop.interrupt(), late: () => { const now = loop.turnGeneration; return nap(80).then(() => loop.interrupt(now)); },
    compact: () => loop.compact(), clear: () => session.clear(), undo: () => loop.undo(g.below(2) === 0), model: () => session.switchModel(g.of(["a", "b"]), g.below(2) === 0),
    mode: () => session.switchMode(g.of(["ask", "accept-edits", "auto", "plan"]), "user"), snapshot: () => loop.snapshot(), commands: () => session.commands(), stopCommands: () => session.stopCommands(),
    command: async () => (await session.commands()).run("say", "x"),
    models: () => { const all = { a: profile(g.of(["a", "a2"])), b: profile("b") }; users(g.of<Fields>([all, all, { b: all.b }, { a: all.a }])); return reloadExtensions(session, "user"); },
    reload: () => { file(jh(s.home, "functions/more.js"), `function more() { return ${g.below(99)}; }`); return reloadExtensions(session, "user"); }, diff: () => loop.lastTurnDiff(),
  };
  const names = [...Object.keys(act), "turn", "turn", "esc"];
  for (let i = 0; i < 14; i++) {
    const name = g.of(names);
    did.push(name);
    asked.push((async () => act[name]!())().catch((e: Error) => { if (!FINE.test(e.message)) wrong.push(`${name}: ${e.stack}`); }));
    if (g.below(3) > 0) await nap(60);
  }
  const all = Promise.all(asked);
  let over = false;
  void all.then(() => { over = true; });
  // Half of the time the end comes in the middle of it all.
  if (g.below(2) === 0) { while (!over) { loop.interrupt(); await Bun.sleep(20); } await session.reloaded();
    const { profile } = session, set = session.models.all.get(profile!), used = (loop.provider as HttpProvider).profile;
    expect(used, `${tag}: what main runs on is what the settings say, unless they have it no more: ${did.join(" ")}`).toEqual(set ?? { ...used, name: profile! });
  }
  const t0 = performance.now(), closing = session.close(), closedAgain = session.close();
  await Promise.all([closing, closedAgain]);
  expect(performance.now() - t0, `${tag}: the close takes no longer than what it stops`).toBeLessThan(8000);
  const events = s.events.length, sent = s.of("model.request").length;
  await until(`${tag}: the end of ${did.join(" ")}`, () => over, 8000);
  await all;
  await until(`${tag}: no process is left`, () => left().length === 0, 5000);
  await Bun.sleep(80);
  expect(wrong, `${tag}: ${did.join(" ")}`).toEqual([]);
  expect([s.events.slice(events).map(e => `${e.agent} ${e.type} ${write(e.body).slice(0, 200)}`), asking], `${tag}: no event or question after the close`).toEqual([[], 0]);
  // The server may hear of one a little after it was sent, but each was announced before the close.
  expect(requests, `${tag}: no request after the close`).toBeLessThanOrEqual(sent);
  validLog(session.logPath);
  const state = pathFor(s.home, s.root, session.id);
  if (existsSync(state)) {
    const roles = (await parseState(readFileSync(state, "utf8"))).conversation.map(m => m.role).join(" ");
    expect(roles, tag).toMatch(/^(user( user)*( assistant( user)+)*( assistant)?)?$/);
  }
  expect(existsSync(join(s.root, ".git/index.lock"))).toBeFalse();
  await server.stop(true);
}
/** Known ends of what the user asked of subagents and plugins. */
const AGENTS_FINE = /clos(ed|ing)|interrupted|cancelled|stopped|nothing|ended|no turn|changed since|running|no subagent|talking|No plugin|is off|no action/i;
/**
 * The same with subagents and plugins. The names of what they write say what the user answers, `yes-` or `no-`, wherever a question goes; so a file named `no-` was
 * written without a yes, or with one that was meant for another question.
 */
async function playAgents(seed: number): Promise<void> {
  const g = new Gen(seed), nap = (most: number): Promise<void> => Bun.sleep(g.below(most)), wrong: string[] = [], tag = `seed ${seed}`,
    names = ["sub-1", "sub-2", "sub-3", "sub-4"], tried = (file: string): string => `try { api.writeFile('${file}', 'x') } catch (e) {}`;
  let n = 0, asking = 0;
  const arrived: number[] = [];
  const sub = (): string => g.of(["api.readFile('src/App.java')", tried(`yes-${++n}`), tried(`no-${++n}`), "while (true) {}", "1 + 1",
    `${tried(`yes-${++n}`)}\n${tried(`no-${++n}`)}`,
    "for (const f of [() => api.spawnAgent({task: 'n'}), () => api.stopAgent('sub-1')]) { let did = true; try { f() } catch (e) { did = false } if (did) api.writeFile('no-nested', 'x') }"]);
  const main = (): string => g.of([`api.spawnAgent({task: 't', background: true, agent: '${g.of(["planner", "loose", "reader"])}'})`,
    "api.spawnAgent({task: 't', background: true})",
    "api.spawnAgent({task: 'fg'})", `api.messageAgent({agent: '${g.of(names)}', message: 'more'})`, `api.stopAgent('${g.of(names)}')`, "api.agents()",
      tried(`no-${++n}`)]);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
    if (!r.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
    const { messages } = await r.json() as { messages: { content: string }[] }, system = messages[0]!.content, kind = g.below(25);
    if (!r.signal.aborted) arrived.push(performance.now());
    await nap(30);
    if (kind === 0) return Response.json({ error: { message: "busy" } }, { status: 500 });
    if (kind === 1) { await Promise.race([Bun.sleep(30_000), new Promise(f => { r.signal.addEventListener("abort", f); })]); return new Response(); }
    // A planner may write nothing, whatever the user would say.
    const code = system.includes("PLANNER") ? tried(`yes-plan-${++n}`) : system.includes("# You are a subagent") ? sub() : main();
    return new Response(Streams.openAiReply(g.below(4) > 0 ? js(code) : g.of(["Done.", "", "ok"])), { headers: { "content-type": "text/event-stream" } });
  } });
  const right = (op: Operation): "once" | "deny" => /yes-/.test(op.summary) ? "once" : "deny";
  const prompter: Prompter = async op => {
    asking++;
    const cancelled = Cancel.current();
    try {
      await Promise.race([nap(60), new Promise<void>(f => { cancelled?.addEventListener("abort", () => f(), { once: true }); })]);
      return { answer: right(op) };
    } finally { asking--; }
  };
  const profile = { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "m", retries: 1, retryMaxWait: "1s",
    contextWindow: 32768 };
  const before = new Set(descendants(process.pid).map(p => p.pid)), left = (): number => descendants(process.pid).filter(p => !before.has(p.pid) &&
    stillRuns(p)).length;
  const plug = (home: string, name: string, v: number): void => {
    file(jh(home, `plugins/${name}/plugin.json`), '{"description": "x", "events": ["*"], "tools": ["writeFile", "readFile"]}');
    file(jh(home, `plugins/${name}/plugin.js`), `function init() { return {display: {line: 'v${v}'}, actions: [{id: 'go', label: 'Go'}]}; }
function onAction(id) { for (;;) {} }
function onEvents(e, s) { s = (s || 0) + 1; try { api.writeFile((s % 3 ? 'yes-' : 'no-') + '${name}-${v}-' + s, 'x') } catch (x) {} return {state: s, display: {line: 'n' + s}}; }`);
  };
  const s = await open({ provider: null, prompter, interactive: true, plugins: true, subagents: subagents({ questionWait: () => 1500 }),
    pluginRunner: plugins({ questionWait: () => 200 }),
    settings: write({ model: "a", models: { a: profile, b: profile }, agent: { maxSteps: 6, subagentMaxSteps: 5, subagentsRunning: 3 },
      plugins: { minInterval: "100ms" } }), before: p => {
      for (const [name, a] of Object.entries({ planner: { plan: true }, loose: { mode: "auto" }, reader: { tools: ["readFile"] } })) {
        file(jh(p.home, `agents/${name}/agent.json`), write({ description: "d", ...a }));
        file(jh(p.home, `agents/${name}/prompt.md`), name.toUpperCase());
      }
      for (const name of ["one", "two"]) plug(p.home, name, 1);
    } });
  const { session, loop } = s, agents = session.subagents!, plugged = session.plugins!, going = new Map<string, number>(), requests = new Map<string, number>(),
    asked: Promise<unknown>[] = [],
    did: string[] = [], talking = new Set<string>();
  s.bus.subscribe(({ type, agent }) => {
    if (type === "model.request") { const k = (requests.get(agent) ?? 0) + 1; requests.set(agent,
      k); if (k > 1) wrong.push("two requests at once of " + agent); }
    if (/^model\.(completed|error|retry)$/.test(type)) requests.set(agent, 0);
    const by = type === "subagent.started" || type === "subagent.continued" ? 1 : type === "subagent.completed" ? -1 : 0, k = (going.get(agent) ?? 0) + by;
    if (by !== 0) { going.set(agent, k); if (k !== (by > 0 ? 1 : 0)) wrong.push(`${agent}: ${type} out of turn`); }
    // The user's talk isn't bound by the limit.
    if (agents.running().filter(a => !talking.has(a)).length > 3) wrong.push("more run than may");
  });
  let v = 1;
  const again = (): Promise<unknown> => reloadPlugins(session, "user");
  const act: Record<string, () => unknown> = {
    turn: () => s.turn("go"), esc: () => loop.interrupt(), attend: () => agents.attend(g.of([...names, null])), subEsc: () => agents.interrupt(g.of(names)),
    talk: async () => { const name = g.of(names); if (talking.has(name)) return; talking.add(name); try { await agents.talk(name,
      "hi"); } finally { talking.delete(name); } },
    stop: () => agents.stop(g.of(names)), stopAll: () => agents.stopAll(), closeIdle: () => agents.closeIdleByUser("x"),
      user: () => agents.startForUser(g.of(["planner", "loose", "reader"]), "do"),
    answer: () => { const h = session.held(); return h.length > 0 ? session.answer(g.of(h)) : null; }, deliver: () => session.deliveryTurn(),
    // As a person does: the answer is for the question that was read, which may be over by then.
    web: async () => { const read = [...session.heldQuestions()]; await nap(80); for (const [a, op] of read) session.answerWith(a, op.id, right(op)); },
    clear: () => session.clear(), undo: () => loop.undo(true), model: () => session.switchModel(g.of(["a", "b"])), mode: () => session.switchMode(g.of(["ask",
      "plan"]), "user"),
    toggle: () => plugged.toggle(g.of(["one", "two"]), g.below(3) > 0, "user"), pick: () => plugged.pick(g.of(["one", "two"]), "go", "user"),
    plug: () => { plug(s.home, g.of(["one", "two", "three"]), ++v); return again(); }, unplug: () => { rmSync(jh(s.home, "plugins/two"), { recursive: true,
      force: true }); return again(); },
    reload: () => reloadExtensions(session, "user"),
  };
  const all = [...Object.keys(act), "turn", "turn", "turn", "web", "web", "answer", "deliver"];
  for (let i = 0; i < 25; i++) {
    const name = g.of(all);
    did.push(name);
    asked.push((async () => act[name]!())().catch((e: Error) => { if (!AGENTS_FINE.test(e.message)) wrong.push(`${name}: ${e.stack}`); }));
    if (g.below(3) > 0) await nap(150);
  }
  const t0 = performance.now();
  await Promise.all([session.close(), session.close()]);
  expect(performance.now() - t0, `${tag}: the close takes no longer than what it stops`).toBeLessThan(4000);
  const events = s.events.length;
  let over = false;
  void Promise.all(asked).then(() => { over = true; });
  await until(`${tag}: the end of ${did.join(" ")}`, () => over, 8000);
  await until(`${tag}: no process is left`, () => left() === 0, 5000);
  await Bun.sleep(80);
  wrong.push(...readdirSync(s.root).filter(f => /^(no-|yes-plan)/.test(f)).map(f => "written: " + f), ...[...going].filter(([,
    k]) => k !== 0).map(([a]) => a + " never ended"));
  // One that was on its way reaches the server a moment after it was given up.
  const late = arrived.filter(t => t > t0 + 250).map(t => `a request ${Math.round(t - t0)} ms after the close began`);
  expect([...wrong, ...late], `${tag}: ${did.join(" ")}`).toEqual([]);
  expect([s.events.length, asking], `${tag}: no event or question after the close`).toEqual([events, 0]);
  validLog(session.logPath);
  await server.stop(true);
}
describe("every order", () => {
  const from = Number(process.env["ORDERS_FROM"] ?? 1), many = Number(process.env["ORDERS"] ?? 12);
  for (let i = 0; i < 4; i++) test(`of what a user can do, part ${i + 1}`,
    async () => { for (let seed = from + i; seed < from + many; seed += 4) await play(seed); }, 60_000 + many * 5000);
  for (let i = 0; i < 4; i++) test(`of what subagents, plugins and the user do, part ${i + 1}`,
    async () => { for (let seed = from + i; seed < from + many; seed += 4) await playAgents(seed); }, 60_000 + many * 5000);
});
