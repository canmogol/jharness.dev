// Opens the same made-up sessions in the original's terminal UI and in this port's, posts the same random requests to the control link of each, one after
// another, and compares each answer, the state between them, what the log says of it, and the files. WHAT=browser compare/commands/run.sh starts it.
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { parse } from "../../src/config/settings.ts";
import type { openSession as Open } from "../../src/agent/sessionopen.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import type { Tui as Ui } from "../../src/cli/tui.ts";
import type { openViewer as View } from "../../src/cli/browsercontrol.ts";
import { Gen } from "../../test/support/gen.ts";
import { Fake } from "../../test/cli/ui.ts";

const [out = "", classes = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), root = join(import.meta.dir, "../.."),
  tree = join(fs.realpathSync(out), "btree"), home = join(tree, "home"), ws = join(tree, "ws");
const PLANTS: Record<string, [from: string, to: string]> = {
  todo: ["Changed ${agent}'s todo list: ", "Changed ${agent}'s todos: "], status: ["throw notNow(name + \" isn't running.\")",
    "throw bad(name + \" isn't running.\")"], turns: ["turns: s.loop.turns", "turns: s.loop.turns.slice(1)"],
  log: ['this.#logged(action, "done");', ""], queue: ["n < 0 ||", "n <= 0 ||"],
};
const plant = process.env["PLANT"] ?? "";
let src = join(root, "src");
if (plant !== "") {
  const at = join(fs.realpathSync(out), "bplanted"), f = join(at, "src/cli/browsercontrol.ts"), [from, to] = PLANTS[plant]!;
  fs.rmSync(at, { recursive: true, force: true });
  for (const d of ["src", "assets", "examples", "package.json"]) fs.cpSync(join(root, d), join(at, d), { recursive: true });
  const text = fs.readFileSync(f, "utf8");
  if (text.split(from).length !== 2) throw new Error(`plant ${plant} fits ${text.split(from).length - 1} times`);
  fs.writeFileSync(f, text.replace(from, () => to));
  src = join(at, "src");
}
const { Tui } = await import(join(src, "cli/tui.ts")) as { Tui: typeof Ui },
  { openSession } = await import(join(src, "agent/sessionopen.ts")) as { openSession: typeof Open },
    { openViewer } = await import(join(src, "cli/browsercontrol.ts")) as { openViewer: typeof View };

type Obj = Record<string, any>;
const maybe = (one: number): boolean => g.below(one) === 0, js = (code: string): string => "```js\n" + code + "\n```";
interface Request { readonly path: string; readonly body: Obj }
const TEXT = ["go", "", "  ", "/exit", "/c-hi x", "é😀 \u202e", "two\nlines", "x".repeat(300), 7, null, ["a"]],
  NAMES = ["sub-1", "sub-2", "sub-9", "all", "main", "", 3, "constructor"];
function request(): Request {
  const act = (action: unknown, more: Obj = {}): Request => ({ path: "act", body: { action, ...more } }), t = (): unknown => g.of(TEXT), n = (): unknown =>
    g.of(NAMES);
  switch (g.below(24)) {
    case 0: case 1: case 2: return { path: "send", body: { text: maybe(3) ? t() : "do it" } };
    case 3: return { path: "stop", body: {} };
    case 4: case 5: return { path: "answer", body: { id: g.of(["now", "now", "now", 999, "x", null, 1.5]),
      choice: g.of(["y", "a", "n", "yes", "NO", " y ", "z", "", 1]) } };
    case 6: return { path: "mode", body: { mode: g.of(["ask", "accept-edits", "plan", "auto", "turbo", "", 1, "constructor"]) } };
    case 7: case 8: return act("agent.start", { agent: g.of(["jack", "jack", "nobody", "", "../x"]), task: maybe(3) ? t() : "write b" });
    case 9: return act("agent.stop", { name: n() });
    case 10: return act("agent.close", { name: n() });
    case 11: case 12: return act("agent.answer", { name: g.of(["sub-1", "sub-2", "sub-9"]), id: "now", choice: g.of(["y", "n", "a", "z", "yes"]) });
    case 13: return act("agent.talk", { name: g.of(["sub-1", "sub-2", "sub-9"]), text: maybe(3) ? t() : "hello" });
    case 14: case 15: return act("todo", { agent: g.of(["main", "main", "sub-1", "sub-9"]), change: g.of(["add", "add", "done", "remove", "rename"]),
      value: g.of(["item", "1", "2", "0", "x y", "", 5]) });
    case 16: return act("process.stop", { id: g.of(["all", "p1", "", 4]) });
    case 17: return act("model", { name: g.of(["nope", "", 1]) });
    case 18: return act("rewind", { turn: g.of([-1, 0, 1, 2, 99, "1", null, 2 ** 31]) });
    case 19: return act(g.of(["undo", "clear", "diff", "compact"]));
    case 20: return act("command", { name: g.of(["hello", "say", "bad", "nope", ""]), args: g.of(["world", "", undefined, 5, " a  b "]) });
    case 21: return act("plugin.action", { plugin: g.of(["note", "nope"]), id: g.of(["ask", "redo", "no"]) });
    case 22: return act("plugin.toggle", { plugin: g.of(["note", "nope"]), on: g.of([true, false, "yes"]) });
    default: return act(g.of(["rm", "", "toString", 5, "plugins.reload"]));
  }
}
const REPLIES = ["Done.", "Said it.\nTwice.", js("api.writeFile('a.txt', 'new\\n')\n'ok'"), js("api.writeFile('b.txt', 'b')\n'ok'"),
  js("api.todos([{text: 'mine', status: 'done'}]); 'noted'"), js("api.readFile('a.txt')"), js("throw new Error('no')"), ""];

/** One side's control link. */
class Side {
  asked = 0;
  constructor(private readonly url: string) {}
  get #base(): string { return this.url.slice(0, this.url.indexOf("/?")); }
  get #token(): string { return this.url.split("?t=")[1]!; }
  async state(): Promise<Obj> { return await (await fetch(this.#base + "/control/state", { headers: { "X-JHarness-Token": this.#token } })).json() as Obj; }
  /** The state once nothing goes on that a request started: it's idle, or a question waits. */
  async settled(): Promise<Obj> {
    let last = "", same = 0;
    for (let i = 0; i < 400; i++) {
      const s = await this.state(), text = JSON.stringify(shown(s)), quiet = s["questions"].length > 0 || !s["busy"] &&
        !(s["agents"] as Obj[]).some(a => a["status"] === "running" || a["talkedTo"]);
      same = quiet && text === last ? same + 1 : 0;
      last = text;
      if (same >= 5) return s;
      await Bun.sleep(25);
    }
    throw new Error("it never settles: " + last.slice(0, 500));
  }
  async post({ path, body }: Request, state: Obj): Promise<string> {
    const b = { ...body };
    if (b["id"] === "now") {
      const q = (state["questions"] as Obj[]).find(q => path === "answer" ? q["agent"] === undefined : q["agent"] === b["name"]);
      // The original's agents' questions have no id, and it takes no notice of one.
      b["id"] = q?.["id"] ?? (path === "answer" ? 777 : "777");
    }
    const r = await fetch(`${this.#base}/control/${path}`, { signal: AbortSignal.timeout(20_000), method: "POST", body: JSON.stringify(b),
      headers: { "X-JHarness-Token": this.#token, Origin: this.#base, "Content-Type": "application/json" } });
    return `${r.status} ${await r.text()}`;
  }
}
/** What both should show; without times, and ids of questions, which only have to name one. The original lists the commands as the folder does. */
const byName = (l: Obj[]): Obj[] => l.toSorted((a, b) => a["name"] < b["name"] ? -1 : 1);
const shown = (s: Obj): Obj => ({ ...s, commands: byName(s["commands"]), status: String(s["status"]).replace(/~?\d+% of/,
  "N% of").replace(/(working|model) \d+s/, "$1 Ns"), questions: (s["questions"] as Obj[]).map(q => ({ ...q, id: 0 })),
    agents: (s["agents"] as Obj[]).map(a => ({ ...a, durationMs: 0 })) });
const sorted = (v: any): any => Array.isArray(v) ? v.map(sorted) : typeof v === "object" && v !== null
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
/** The original takes the stop of a question that the terminal asks for a no there. */
const plain = (s: string): string => s.replace("Already answered in the terminal: no.", "That question was stopped.").replace(/question \d+/g,
  "question N").replaceAll(/"id":\d+/g, '"id":0');

function build(files: Record<string, string>): void {
  fs.rmSync(tree, { recursive: true, force: true });
  for (const d of [home, ws]) fs.mkdirSync(d, { recursive: true });
  for (const [p, t] of Object.entries(files)) { fs.mkdirSync(dirname(join(tree, p)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(join(tree, p), t, { mode: 0o600 }); }
}
/** What the log says of the browser, and what the workspace holds. */
function left(): string[] {
  const at = join(home, ".jharness/sessions"), log = (fs.readdirSync(at, { recursive: true }) as string[]).find(f => f.endsWith(".jsonl"))!;
  const events = fs.readFileSync(join(at, log), "utf8").trim().split("\n").map(l => JSON.parse(l) as Obj).filter(e => e["type"] === "web.control").map(e =>
    `${e["action"]}:${e["outcome"]}`);
  return [events.join(" "), ...(fs.readdirSync(ws, { recursive: true }) as string[]).sort().map(f =>
    `${f}: ${fs.statSync(join(ws, f)).isFile() ? fs.readFileSync(join(ws, f), "utf8") : ""}`)];
}
interface Ran { answers: string[]; states: Obj[]; left: string[] }
async function play(s: Side, requests: readonly Request[]): Promise<Omit<Ran, "left">> {
  const answers: string[] = [], states: Obj[] = [await s.settled()];
  for (const r of requests) { answers.push(plain(await s.post(r, states.at(-1)!).catch((e: Error) => "no answer: " + e.message)));
    states.push(await s.settled()); }
  // A question that still waits would take the /exit for its answer.
  for (let last = states.at(-1)!; last["questions"].length > 0; last = await s.settled()) {
    const { agent } = last["questions"][0] as Obj;
    await s.post(agent === undefined ? { path: "answer", body: { id: "now", choice: "n" } }
      : { path: "act", body: { action: "agent.answer", name: agent, id: "now", choice: "n" } }, last);
  }
  return { answers, states };
}

// A made-up user, never the real one; the original unpacks its JavaScript there, so it stays between the sessions.
const USER = join(fs.realpathSync(out), "buser");
fs.mkdirSync(USER, { recursive: true });
const java = spawn("java", ["-Duser.home=" + USER, "--enable-native-access=ALL-UNNAMED", "-Dpolyglot.engine.WarnInterpreterOnly=false", "-cp", classes,
  "dev.jharness.cli.Browser"], { stdio: ["pipe", "pipe", fs.openSync(join(out, "browser.err"), "w")], env: { PATH: process.env["PATH"]!, LC_ALL: "C.UTF-8", OWN_HOME: USER } });
const lines = (async function* () { let t = ""; for await (const b of java.stdout!.setEncoding("utf8")) { t += b as string;
  for (let i; (i = t.indexOf("\n")) >= 0; t = t.slice(i + 1)) yield t.slice(0, i); } })();
const line = async (): Promise<string> => { const { value, done } = await lines.next(); if (done) throw new Error("the original ended; see browser.err");
  return value; };

const FILES = { "ws/a.txt": "one\n", "home/.jharness/agents/jack/agent.json": '{"description":"writes things"}',
  "home/.jharness/commands/hello.md": "Say hello to $ARGUMENTS.",
    "home/.jharness/commands/say.js": "// says it\nfunction run(a) { return {print: 'said ' + a}; }",
  "home/.jharness/commands/bad.js": "function run() { throw new Error('broken'); }",
    "home/.jharness/plugins/note/plugin.json": '{"description": "notes", "events": ["turn.completed"]}',
  "home/.jharness/plugins/note/plugin.js": "function init() { return {actions: [{id: 'ask', label: 'Ask', send: 'Summarize'}, {id: 'redo', label: 'Redo'}]}; }\nfunction onAction(id) { return {display: {line: 'ran ' + id}}; }" };
let asked = 0, differ = 0, waits = 0;
const kinds = new Map<string, number>();
for (let i = 0; i < Math.ceil(25 * Number(size)); i++) {
  const requests = Array.from({ length: 6 + g.below(12) }, request), replies = Array.from({ length: 40 }, () => g.of(REPLIES)), settings = maybe(3)
    ? '{"permissions": {"mode": "accept-edits"}}' : "{}";
  build(FILES);
  java.stdin!.write(JSON.stringify({ home, ws, replies, settings }) + "\n");
  const theirs = await play(new Side(await line()), requests);
  java.stdin!.write("end\n");
  await line();
  const theirsLeft = left();
  build(FILES);
  const term = new Fake(false), tui = new Tui(term, null, { env: () => undefined, viewer: openViewer, engine: { program: join(root, "bin/here/jharness-engine"),
    cgroup: "none" } });
  const s = await openSession({ home, workspace: ws, settings: parse(settings, "t"), trusted: true, plugins: true, interactive: true, prompter: op =>
    tui.prompter.ask(op), engine: { program: join(root, "bin/here/jharness-engine"), cgroup: "none" },
    provider: (bus, origin) => new ReplayProvider(replies.map(reply => ({ reply })), bus, origin) });
  const ui = tui.run(s);
  term.input.type("/view\r");
  while (tui.viewer === null) await Bun.sleep(20);
  const ours = await play(new Side(tui.viewer.controlUrl!), requests);
  term.input.type("/exit\r");
  await ui;
  await s.close();
  const oursLeft = left();
  const bad: string[] = [];
  let over = false;
  for (const [k, r] of requests.entries()) {
    asked++;
    // An intended difference: undo waits for background subagents here, so the two sessions go apart from there on.
    if (/^409 .*"\/undo waits for the background subagents/.test(ours.answers[k]!) && theirs.answers[k]!.startsWith("200 ")) { waits++; over = true; break; }
    kinds.set(theirs.answers[k]!.slice(0, 3), (kinds.get(theirs.answers[k]!.slice(0, 3)) ?? 0) + 1);
    const at = `${i}.${k} ${JSON.stringify(r).slice(0, 200)}`;
    if (theirs.answers[k] !== ours.answers[k]) bad.push(`${at}\n  - ${theirs.answers[k]!.slice(0, 500)}\n  + ${ours.answers[k]!.slice(0, 500)}`);
    const [a, b] = [theirs.states[k + 1]!, ours.states[k + 1]!].map(x => { const { ...o } = sorted(shown(x)); return o as Obj; }) as [Obj, Obj];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) bad.push(
      `${at}, then ${key}\n  - ${JSON.stringify(a[key])?.slice(0, 500)}\n  + ${JSON.stringify(b[key])?.slice(0, 500)}`);
    if (bad.length > 0) break;
  }
  if (!over && bad.length === 0 && theirsLeft.join("\n") !== oursLeft.join("\n")) bad.push(
    `${i} left\n  - ${JSON.stringify(theirsLeft).slice(0, 700)}\n  + ${JSON.stringify(oursLeft).slice(0, 700)}`);
  if (process.env["TRACE"]) console.log(`session ${i}: ${requests.length} requests, ${bad.length} differ, ${Math.round(performance.now() / 1000)} s`);
  if (bad.length > 0) { differ++; if (differ <= Number(process.env["SHOW"] ?? 5)) console.log(bad.slice(0, 2).join("\n")); }
}
console.log(`browser: ${asked} requests, ${differ} sessions differ${waits === 0 ? "" : `, ${waits} up to an undo that waits for subagents`}; answers ${[...kinds].sort().map(([k, n]) => `${k}: ${n}`).join(", ")}`);
java.stdin!.end();
fs.rmSync(tree, { recursive: true, force: true });
process.exit(differ === 0 ? 0 : 1);
