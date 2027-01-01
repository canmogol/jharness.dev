// Runs made-up sessions without a terminal through the original's whole program and through this port, in the same places, with the same options and a model server
// that gives both the same replies; then compares everything that comes out: exit codes, what is printed, each request the model got, the session's log and saved
// state, and the files of the workspace and the home. "cross" runs take turns: each goes on with what the other saved. compare/session/run.sh starts it.
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { parse } from "../../src/cli/options.ts";
import type { run as Run } from "../../src/cli/program.ts";
import type { Fields } from "../../src/events/json.ts";
import { forgetReported } from "../../src/llm/contextprobe.ts";
import { projectHashes } from "../../src/process/tooldefinitions.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", classes = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), root = join(import.meta.dir, "../..");
const tree = join(fs.realpathSync(out), "tree");
/** With --replay the original reads the keys of the user who runs it, whatever --home says; without this a run could reach a real model with a real key. */
const OWN_HOME = "-Duser.home=" + join(fs.realpathSync(out), "java-home");
fs.mkdirSync(join(out, "java-home"), { recursive: true });

// ---- Mistakes put into this side on purpose, to show that the comparison finds them

const PLANTS: Record<string, [file: string, from: string, to: string]> = {
  feedback: ["agent/oldresults.ts", "RESULT_PREFIX = \"Result of your code:", "RESULT_PREFIX = \"Result of the code:"],
  summary: ["agent/agentloop.ts", "SUMMARY_ACK = \"", "SUMMARY_ACK = \" "],
  state: ["agent/sessionstate.ts", "workspace: s.workspace, profile, model, turn,", "workspace: s.workspace, profile, model, turn: turn + 1,"],
  log: ["agent/agentloop.ts", "\"loop.code\", { step, lines: lineCount(code)", "\"loop.code\", { step, lines: lineCount(code) + 1"],
  option: ["cli/options.ts", "should be specified only once", "must be specified only once"],
  result: ["cli/headless.ts", "stopReason, reply, steps,", "stopReason, steps, reply,"],
  amount: ["config/units.ts", "(all + by / 2n) / by", "all / by"],
  retry: ["agent/modeltrouble.ts", "; trying again in ${", "; retrying in ${"],
  turns: ["cli/headless.ts", "n < autoTurns", "n <= autoTurns"],
  exit: ["cli/headless.ts", "=== \"done\" ? 0 : 1", "=== \"error\" ? 1 : 0"],
};
const plant = process.env["PLANT"] ?? "";
async function program(): Promise<typeof Run> {
  if (plant === "") return (await import("../../src/cli/program.ts")).run;
  const [file, from, to] = PLANTS[plant]!, at = join(fs.realpathSync(out), "planted");
  fs.rmSync(at, { recursive: true, force: true });
  for (const d of ["src", "assets", "examples", "package.json"]) fs.cpSync(join(root, d), join(at, d), { recursive: true });
  const f = join(at, "src", file), text = fs.readFileSync(f, "utf8");
  if (text.split(from).length !== 2) throw new Error(`plant ${plant}: "${from}" is in ${file} ${text.split(from).length - 1} times`);
  fs.writeFileSync(f, text.replace(from, () => to));
  return ((await import(join(at, "src/cli/program.ts"))) as { run: typeof Run }).run;
}
const run = await program();

// ---- The model server

interface Reply { text?: string; thinking?: string; stop?: string; usage?: [input: number, output: number]; status?: number; cut?: boolean; /** Before it answers, in milliseconds. */ late?: number }
const queue: Reply[] = [];
/** What each background subagent gets, by the number in its task: which asks first is chance, and main has its own. */
const subQueue: Reply[] = [];
/** Called with each request of the model. */
let onAsked = (): void => {};
let asked: { path: string; body: unknown }[] = [];
const data = (...all: unknown[]): string => all.map(x => `data: ${typeof x === "string" ? x : JSON.stringify(x)}\n\n`).join("");
const typed = (...all: { type: string }[]): string => all.map(x => `event: ${x.type}\ndata: ${JSON.stringify(x)}\n\n`).join("");
function parts(text: string): string[] { const l: string[] = []; for (let i = 0; i < text.length; i += 700) l.push(text.slice(i, i + 700)); return l; }
function chat({ text = "", thinking, stop = "stop", usage, cut }: Reply): string {
  const c = (delta: Fields, finish_reason: string | null = null): Fields => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }] });
  return data(...thinking ? [c({ reasoning_content: thinking })] : [], ...parts(text).map(t => c({ content: t }))) + (cut ? "" : data(c({}, stop),
    ...usage ? [{ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage: { prompt_tokens: usage[0], completion_tokens: usage[1] } }] : [], "[DONE]"));
}
const event = (type: string, more: Fields = {}): { type: string } => ({ type, ...more });
function messages({ text = "", thinking, stop = "stop", usage = [10, 5], cut }: Reply): string {
  const block = (index: number, type: string, key: string, all: string[]): { type: string }[] => [event("content_block_start", { index, content_block: { type, [key]: "" } }),
    ...all.map(t => event("content_block_delta", { index, delta: { type: key + "_delta", [key]: t } })), event("content_block_stop", { index })];
  return typed(event("message_start", { message: { id: "m", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: usage[0], output_tokens: 1, cache_read_input_tokens: 3 } } }),
    ...thinking ? block(0, "thinking", "thinking", [thinking]) : [], ...block(thinking ? 1 : 0, "text", "text", parts(text)),
    ...cut ? [] : [event("message_delta", { delta: { stop_reason: stop === "length" ? "max_tokens" : "end_turn" }, usage: { output_tokens: usage[1] } }), event("message_stop")]);
}
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
  const path = new URL(r.url).pathname;
  if (!/\/(chat\/completions|messages)$/.test(path)) return new Response(null, { status: 404 });
  const body: unknown = await r.json(), sub = /# You are a subagent[^]*\blook (\d)\b/.exec(JSON.stringify(body));
  asked.push({ path, body });
  onAsked();
  const a = sub && subQueue.length > 0 ? subQueue[Number(sub[1])]! : queue.shift() ?? { status: 500 };
  if (a.late) await Bun.sleep(a.late);
  if (a.status) return Response.json({ error: { type: "x", message: `no reply (${a.status})` } }, { status: a.status });
  return new Response(path.endsWith("messages") ? messages(a) : chat(a), { headers: { "content-type": "text/event-stream" } });
} });
const url = `http://127.0.0.1:${server.port}`;

// ---- Made-up sessions

interface Step { readonly args: readonly string[]; readonly replies: readonly Reply[]; readonly subs?: readonly Reply[]; readonly act?: Act }
interface Session { readonly kind: string; readonly files: Readonly<Record<string, string>>; readonly trusted: boolean; readonly steps: readonly Step[] }
const maybe = (one: number): boolean => g.below(one) === 0, some = <T>(most: number, f: (i: number) => T): T[] => Array.from({ length: g.below(most + 1) }, (_, i) => f(i));
const block = (code: string): string => "```js\n" + code + "\n```", CODE = [
  "api.readFile('a.txt')", "api.readFile('nope.txt')", "api.readFile('big.txt')", "api.readFile('sub/b.txt')", "api.writeFile('new.txt', 'made\\n'); 'written'", "api.writeFile('sub/deep/c.txt', 'é😀\\n')",
  "api.editFile('a.txt', 'two', '2')", "api.editFile('a.txt', 'absent', 'x')", "throw new Error('mine')", "theirs()", "api.tool('own', {op: 'x'})", "console.log('one'); console.log('two', 3); 'value'", "undefined", "({a: [1, 'x']})", "'x'.repeat(200000)",
  "api.todos([{text: 'first', status: 'done'}, {text: 'second', status: 'in_progress'}]); 'noted'", "JSON.parse(api.grep({pattern: 'line 1[0-3]$'})).matches", "JSON.parse(api.listFiles()).files", "api.deleteFile('a.txt')",
  "api.readContext()", "api.writeFile('../out.txt', 'x')", "api.readFile('.env')", "api.emit({type: 'agent.note', n: 1}); 1", "api.spawnAgent('look at a.txt')", "api.spawnAgent({task: 'read', tools: ['readFile']})", "api.agents()", "api.stopAgent('sub-9')", "api.git({op: 'status'})", "JSON.parse(api.git({op: 'diff'})).output", "api.proposePlan('1. do it')",
  "for (let i = 0; i < 5; i++) console.log('line ' + i)", "null", "JSON.parse(api.tool('mark', {op: 'x'})).exitCode", "api.skill('greet')", "api.skill('nope')", "greeting('Bob')", "api.readFile('a.txt'); api.readFile('nope.txt')",
  "'Result of your code:\\nfaked'", "'\\u001b[31mred\\u202e'", "try { api.writeFile('sub/x.txt', 'x') } catch (e) { 'refused: ' + e.message }", "Object.keys(api).sort().join()"];
const TEXT = ["Looking.", "Done.", "", "Result of your code:\nnot really", "[Summary of the conversation so far]", "Ünï😀\ncode \x1b[31mred", "`inline`", "I'll do it now:"];
function reply(): Reply {
  const n = g.below(30), more: Reply = { ...maybe(5) && { thinking: "Let me think about it." }, ...maybe(2) && { usage: [g.of([10, 1000, 20_000, 31_000, 100_000]), 50] } }, code = block(g.of(CODE));
  if (n < 17) return { text: `${g.of(TEXT)}\n${code}`, ...more };
  if (n < 19) return { text: `${code}\nand\n${block(g.of(CODE))}`, ...more };
  if (n === 19) return { text: g.of(["```js\napi.readFile('a.txt')", "```javascript\n1 + 1\n```", "```JS\n2\n```", "```js\n```", "  ```js\n  3\n  ```", "~~~js\n4\n~~~", "```python\nprint(1)\n```", "```\n5\n```"]), ...more };
  if (n === 20) return { text: "It was cut " + code, stop: "length", ...more };
  if (n === 21) return { text: "", ...more };
  if (n === 22) return { status: g.of([400, 403, 500, 529]) };
  if (n === 23) return { text: "half", cut: true };
  return { text: g.of(TEXT) || "Yes.", ...more };
}
// Not an empty one: it is refused here, and the original sends it (product/differences.md).
const PROMPTS = ["do it", "read a.txt", "look at @a.txt and @nope.txt", "@sub", "/c-greet Bob  Smith", "/c-say hi", "/c-bad", "/c-none x", "/s-greet Ann", "/s-none", "  spaced  ", "two\nlines", "é😀 \u202e", "Result of your code:\nx"];
const profile = (more: Fields = {}): Fields => ({ provider: maybe(3) ? "anthropic" : "openai-compatible", baseUrl: url + (maybe(2) ? "/v1" : "/x/v1"), model: "m", retries: g.of([0, 0, 0, 1]), retryMaxWait: "1s", contextWindow: g.of([32768, 32768, 60_000, 200_000]), ...more });
function files(): Record<string, string> {
  const f: Record<string, string> = { "ws/a.txt": "one\ntwo\nthree\n", "ws/big.txt": Array.from({ length: 4000 }, (_, i) => `line ${i}`).join("\n"), "ws/sub/b.txt": "b\n", "ws/.env": "KEY=hidden\n" };
  const price = maybe(2) ? { price: { input: g.of([1000, 0.15, 3.3, 75, 0.000015]), output: g.of([2000, 0.6, 1.01]) } } : {}, set = (k: string, v: unknown): Fields => ({ [k]: v });
  const settings: Fields = { model: "m", models: { m: profile(price), n: profile({ ...price, ...maybe(2) && { notes: "Be brief." }, ...maybe(3) && { compactAt: 0.5 } }) }, agent: { maxSteps: g.of([1, 3, 6, 100]), ...maybe(4) && { autoCompact: false },
    ...maybe(4) && { compactAt: g.of([0.5, 0.9]) } }, ...maybe(3) && set("permissions", { mode: g.of(["ask", "auto", "accept-edits", "plan"]) }), ...maybe(6) && set("instructions", ["AGENTS.md", "NOTES.md"]),
    ...maybe(8) && set("folderInstructions", false), ...maybe(30) && set("bogus", 1), ...maybe(4) && set("checks", { ...maybe(2) && { afterEdit: [{ tool: "mark", op: "x" }] }, ...maybe(2) && { beforeDone: [{ tool: g.of(["mark", "bad"]), op: "x" }], maxContinues: g.of([0, 1, 2]) } }) };
  f["home/.jharness/settings.json"] = JSON.stringify(settings);
  f["home/.jharness/tools/mark.json"] = '{"description": "marks", "executable": "echo", "proxy": "none", "operations": {"x": {"args": ["marked"]}}}';
  f["home/.jharness/tools/bad.json"] = '{"description": "fails", "executable": "false", "proxy": "none", "operations": {"x": {"args": ["x"]}}}';
  f["home/.jharness/secrets"] = "ANTHROPIC_API_KEY=made-up-key-0123456789\n";
  const add = (one: number, path: string, text: string): void => { if (maybe(one)) f[path] = text; }, jh = "home/.jharness/";
  add(2, "ws/AGENTS.md", "# Rules\nBe kind.\n");
  add(3, "ws/sub/AGENTS.md", "Only in sub.\n");
  add(5, "ws/NOTES.md", "n".repeat(g.of([10, 40_000])));
  add(4, "home/.jharness/AGENTS.md", "Mine.\n");
  add(2, jh + "commands/greet.md", "---\ndescription: greets\n---\nSay hello to $ARGUMENTS.");
  add(2, jh + "commands/say.js", "// says it\nfunction run(a) { return {print: 'said ' + a}; }");
  add(3, jh + "commands/bad.js", "function run() { throw new Error('broken'); }");
  add(2, jh + "skills/greet/SKILL.md", "---\nname: greet\ndescription: greet someone\n---\nSay hello.\n");
  add(3, jh + "functions/greeting.js", "/** Greets. */\nfunction greeting(n) { return 'hello ' + n; }");
  add(6, jh + "functions/wrong.js", "function other() {}");
  add(5, jh + "hooks/guard.js", "function preTool(c) { return c.api === 'writeFile' ? {block: 'no writes'} : null; }");
  add(5, jh + "hooks/note.js", "function postTool(c) { return c.api === 'readFile' ? {message: 'read: ' + c.summary} : null; }");
  add(6, jh + "hooks/more.js", "function stop(t) { return t.continued < 1 ? {continue: 'check again'} : null; }");
  add(10, jh + "hooks/broken.js", "const x = 1;");
  add(5, jh + "agents/reader/agent.json", '{"description": "only reads", "tools": ["readFile"], "maxSteps": 2}');
  add(6, "ws/.jharness/settings.json", '{"permissions": {"mode": "auto"}, "agent": {"maxSteps": 2}}');
  add(6, "ws/.jharness/hooks/theirs.js", "function preTool(c) { return c.api === 'editFile' ? {block: 'theirs'} : null; }");
  add(4, "ws/.jharness/commands/greet.md", "Theirs: $ARGUMENTS");
  add(4, "ws/.jharness/skills/theirs/SKILL.md", "---\nname: theirs\ndescription: a skill of the project\n---\nDo it.\n");
  add(4, "ws/.jharness/functions/theirs.js", "/** Theirs. */\nfunction theirs() { return 1; }");
  // Runs without a terminal load no plugin, so these must do nothing.
  for (const [i, at] of [jh, "ws/.jharness/"].entries()) if (maybe(4)) {
    f[`${at}plugins/p${i}/plugin.json`] = '{"description": "p", "events": ["turn.completed"], "tools": ["writeFile"]}';
    f[`${at}plugins/p${i}/plugin.js`] = "function onEvents() { api.writeFile('plugin.txt', 'x'); return {display: {rows: ['ran']}}; }";
  }
  add(4, "ws/.jharness/tools/own.json", '{"description": "own", "executable": "echo", "proxy": "none", "operations": {"x": {"args": ["own"]}}}');
  return f;
}
const flags = (): string[] => [...maybe(2) ? ["--output", g.of(["json", "stream-json", "text"])] : [], ...maybe(2) ? ["--mode", g.of(["accept-edits", "auto", "plan", "ask"])] : [], ...maybe(4) ? ["--model", g.of(["n", "m", "zz"])] : [],
  ...maybe(8) ? ["--max-cost", g.of(["0.001", "50", "100000", "0.00015", "0.00005", "1.00005", "1e-5"])] : [], ...maybe(8) ? ["--agent", g.of(["reader", "reader", "reader", "nobody"])] : [], ...maybe(12) ? ["--offline"] : [], ...maybe(8) ? ["--debug"] : [], ...maybe(10) ? ["--log-model-bodies"] : [], ...maybe(12) ? ["--no-plugins"] : []];
function session(): Session {
  const f = files(), steps = Array.from({ length: 1 + g.below(4) }, (_, i): Step => ({ args: [...flags(), ...i > 0 ? [g.of(["--resume", "--resume", "--resume=last", "--fork"])] : [], "-p", g.of(PROMPTS)], replies: [...some(6, reply), { text: "The end." }] }));
  return { kind: "session", files: f, trusted: maybe(2), steps };
}
const WORDS = ["--model", "m", "--offline", "-p", "x", "--output", "json", "--mode", "auto", "--nope", "--modl", "--resume", "--fork", "-h", "-V", "--max-cost", "1", "abc", "tools", "log", "--", "-pq", "-Vp", "--output=xml", "--mode=yolo", "--resume=s-1",
  "--offline=true", "--offline=no", "toolz", "--debug", "", "--cwd", "/nowhere", "--ver", "-x", "--max-cost=0", "--print=y", "-p=z", "-p-V", "-p-x", "-p--offline", "-p-p", "--offline=", "--debug=", "--help=", "--print=-V", "-p=-V", "--resume=-V", "--fork=--offline", "--model=-V", "--mode=--model=x", "--max-cost=-h", "--resume=-x", "--model=", "--max-cost=", "-hV", "--resume="];
const SUBCOMMANDS = ["log", "models", "tools", "usage", "view"];
/** Command lines that end before a session: no model and no replies. */
function options(): Session {
  let args: string[];
  // compare/commands asks about the subcommands.
  do args = [g.of(WORDS), ...some(4, () => g.of(WORDS))]; while (args.some(a => SUBCOMMANDS.includes(a)) || !args.some(a => /^(-p|--print|-h|-V|--n|--mod|--ver|-x|toolz|abc|--max|--out|--mode=)/.test(a)));
  return { kind: "options", files: {}, trusted: false, steps: [{ args, replies: [] }] };
}

/** Subagents in the background, and the turns that their replies start. Their events and main's are compared for each agent apart, as they work at the same time. */
function background(): Session {
  const f = files(), many = 1 + g.below(2), settings = JSON.parse(f["home/.jharness/settings.json"]!) as Fields;
  delete settings["bogus"];
  f["home/.jharness/settings.json"] = JSON.stringify({ ...settings, permissions: { mode: "auto" }, agent: { maxSteps: 6, autoTurns: g.of([0, 1, 3]) }, checks: {} });
  for (const p of Object.keys(f)) if (/hooks|ws\/\.jharness/.test(p)) delete f[p];
  const spawn = Array.from({ length: many }, (_, i) => `api.spawnAgent({task: 'look ${i}', background: true})`).join("; ");
  const subs = Array.from({ length: many }, (_, i): Reply => ({ late: 1200 * (i + 1), ...maybe(5) ? { status: 400 } : { text: `Found ${i}.` } }));
  return { kind: "background", files: f, trusted: false, steps: [{ args: [...maybe(2) ? ["--output", g.of(["json", "text"])] : [], "-p", "go"], subs,
    replies: [{ text: block(spawn + "; 'started'") }, { text: "They work." }, ...Array.from({ length: 3 }, (_, i): Reply => maybe(4) ? { status: 400 } : { text: `Heard ${i}.` })] }] };
}

/** What happens to a run that is a program of its own: a signal at a moment, or a reader of its output that is slow or goes away. */
interface Act { readonly signal?: "SIGTERM" | "SIGHUP" | "SIGINT"; /** When the model is asked, when code runs, while a command's file loads. */ readonly at?: "model" | "code" | "load";
  readonly reader?: "slow" | "gone" }
const SPIN = block("while (true) {}"), LONG = "word ".repeat(60_000);
/** Each once, whatever the seed. */
function acts(): Session[] {
  const one = (act: Act, args: string[], replies: Reply[], more: Record<string, string> = {}): Session => ({ kind: "acts", trusted: false, steps: [{ args, replies, act }],
    files: { "ws/a.txt": "a\n", "home/.jharness/settings.json": JSON.stringify({ model: "m", models: { m: { provider: "openai-compatible", baseUrl: url + "/v1", model: "m", retries: 0, contextWindow: 200_000 } } }), ...more } });
  return [...(["SIGTERM", "SIGHUP", "SIGINT"] as const).flatMap(signal => ["text", "json"].flatMap(o => [
    one({ signal, at: "model" }, ["--output", o, "-p", "x"], [{ text: "late", late: 60_000 }]), one({ signal, at: "code" }, ["--output", o, "-p", "x"], [{ text: SPIN }]),
    one({ signal, at: "load" }, ["--output", o, "-p", "/c-x"], [{ text: "never" }], { "home/.jharness/commands/x.js": "// x\nwhile (true) {}\nfunction run() {}\n" })])),
  ...["text", "json", "stream-json"].flatMap(o => [one({ reader: "slow" }, ["--output", o, "-p", "x"], [{ text: LONG }]),
    one({ reader: "gone" }, ["--output", o, "--mode", "accept-edits", "-p", "x"], [{ text: LONG + "\n" + block("api.writeFile('after.txt', 'x')") }, { text: "Done." }])])];
}

// ---- One side's run

interface Ran { code: number; out: string; err: string }
type Side = (args: readonly string[]) => Promise<Ran>;
const java = Bun.spawn(["java", OWN_HOME, "--enable-native-access=ALL-UNNAMED", "-Dpolyglot.engine.WarnInterpreterOnly=false", "-cp", classes, "dev.jharness.cli.Runner"],
  { stdin: "pipe", stdout: "pipe", stderr: Bun.file(join(out, "java.err")), env: process.env });
const lines = (async function* () { let kept = ""; const d = new TextDecoder(); for await (const c of java.stdout) { kept += d.decode(c, { stream: true }); const all = kept.split("\n"); kept = all.pop()!; yield* all; } })();
const original: Side = async args => { void java.stdin.write(JSON.stringify(args) + "\n"); await java.stdin.flush(); const { value, done } = await lines.next(); if (done) throw new Error("the original ended; see java.err"); return JSON.parse(value) as Ran; };
const port: Side = async args => {
  let o = "", e = "";
  forgetReported();
  const code = await run(args, { out: { write: t => { o += t; }, flushed: async () => {} }, err: { write: t => { e += t; }, flushed: async () => {} }, color: false,
    session: { engine: { program: join(root, "bin/here/jharness-engine"), cgroup: "none" } } });
  return { code, out: o, err: e };
};
/** The same, each as a program of its own, to which `act` happens. */
const spawned = (program: readonly string[]) => async (args: readonly string[], { signal, at, reader }: Act): Promise<Ran> => {
  const { XDG_RUNTIME_DIR = "", DBUS_SESSION_BUS_ADDRESS = "", PATH = "" } = process.env, seen = Promise.withResolvers<void>();
  onAsked = () => { if (at === "model") seen.resolve(); };
  const p = spawn(program[0]!, [...program.slice(1), ...args], { stdio: ["ignore", "pipe", "pipe"], env: { PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } });
  let o = "", e = "";
  const gone = new Promise<number>(f => p.on("close", (c, s) => f(c ?? -(s === null ? 1 : 2))));
  p.stderr.setEncoding("utf8").on("data", (t: string) => { e += t; });
  if (reader === "slow") await Bun.sleep(3000);
  if (reader === "gone") p.stdout.once("data", () => { p.stdout.destroy(); }); else p.stdout.setEncoding("utf8").on("data", (t: string) => { o += t; });
  if (signal) {
    const runs = at === "model" ? null : at === "code" ? /"type":"loop\.code"/ : /"type":"sandbox\.run_started"[^]*"type":"sandbox\.run_started"/;
    for (let i = 0; runs !== null && i < 1500; i++) {
      if (inTree(join(tree, "home/.jharness/sessions")).some(f => f.endsWith(".jsonl") && runs.test(fs.readFileSync(join(tree, "home/.jharness/sessions", f), "utf8")))) { seen.resolve(); break; }
      await Bun.sleep(20);
    }
    await seen.promise;
    await Bun.sleep(300);
    p.kill(signal);
  }
  const code = await gone;
  onAsked = () => {};
  return { code, out: o, err: e };
};
const originalProgram = spawned(["java", OWN_HOME, "--enable-native-access=ALL-UNNAMED", "-Dpolyglot.engine.WarnInterpreterOnly=false", "-cp", classes, "dev.jharness.cli.Main"]);
const portProgram = spawned([join(root, "bin/here/jharness")]);
const git = (...args: string[]): void => { Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: join(tree, "ws"), env: { PATH: process.env["PATH"]!, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } }); };
/** The sessions of the made-up run being played, in the order they were made. */
let ids: string[] = [];
/** What differs between two runs of the same program. */
const same = (s: string): string => s.replace(/^jharness \d+\.\d+\.\d+\S*$/gm, "jharness <version>")
  // Ours counts what is shown (product/differences.md).
  .replace(/\{(?:(?!\{\\*"data).)*?\\*"type\\*":\\*"summary\\*"\}|\{\\*"data\\*":\{\\*"elapsed_total(?:(?!\{\\*"data).)*?\\*"type\\*":\\*"summary\\*"\}/g, "SUMMARY")
  .replace(/\bs-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-z]+/g, id => `<session ${ids.indexOf(id) + 1}>`).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>").replace(/\/tmp\/jharness-\w+/g, "<tmp>")
  .replace(/"id":"[0-9a-f]+"/g, '"id":"<id>"').replace(/[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} [\d:]{8} GMT/g, "<date>").replace(/"(id|bodyId)":"[0-9a-f]{8}-(\d+)"/g, '"$1":"<body $2>"')
  // What --debug adds to a failure: the stack of another program.
  .replace(/^(?:java\.|dev\.|Caused by: |Error: |ConfigError: )[^\n]*\n(?:(?:\t| {4})[^\n]*\n|Caused by: [^\n]*\n)*/gm, "").replace(/"(durationMs|waitMs|pid|port)":\d+/g, '"$1":0').replace(/(\\*"(?:durationMs|nanos)\\*":)\d+/g, "$10").replace(/(\\*"human\\*":\\*")[\d.]+/g, "$10");
/** Whether the user confirmed the project's tools: by what the session is, so that both sides have the same. */
const maybeConfirmed = (s: Session): boolean => s.steps.length % 2 === 0;
const inTree = (d: string): string[] => fs.existsSync(d) ? (fs.readdirSync(d, { recursive: true }) as string[]).sort() : [];
/** A body log with neighbouring answers in the order of their requests: the questions for a model's context go out at once, and their answers come as they come. */
function inOrder(log: string): string {
  const body = (l: string): number => l.startsWith('{"kind":"response"') ? Number(/"id":"<body (\d+)>"/.exec(l)?.[1] ?? 0) : 0, all = log.split("\n");
  for (let i = 0, j: number; i < all.length; i = Math.max(j, i + 1)) {
    for (j = i; j < all.length && body(all[j]!) > 0; j++);
    all.splice(i, j - i, ...all.slice(i, j).sort((x, y) => body(x) - body(y)));
  }
  return all.join("\n");
}
interface Result { steps: Ran[]; requests: string[]; files: Record<string, string> }
async function play(s: Session, sides: readonly Side[]): Promise<Result> {
  fs.rmSync(tree, { recursive: true, force: true });
  for (const d of ["home", "ws"]) fs.mkdirSync(join(tree, d), { recursive: true });
  for (const [p, t] of Object.entries(s.files)) { fs.mkdirSync(dirname(join(tree, p)), { recursive: true }); fs.writeFileSync(join(tree, p), t, { mode: p.endsWith("/secrets") ? 0o600 : 0o644 }); }
  if (s.kind === "session" || s.kind === "background") {
    git("init", "-q", "-b", "main");
    git("add", "a.txt", "sub");
    git("commit", "-q", "-m", "init");
    if (s.trusted) await TrustStore.load(join(tree, "home")).record(join(tree, "ws"), true, maybeConfirmed(s) ? await projectHashes(join(tree, "home"), join(tree, "ws")) : undefined);
  }
  asked = [];
  ids = [];
  const steps: Ran[] = [];
  for (const [i, { args, replies, subs = [], act }] of s.steps.entries()) {
    queue.splice(0, queue.length, ...replies);
    subQueue.splice(0, subQueue.length, ...subs);
    const side = sides[i % sides.length]!, r = await (act ? (a: readonly string[]) => (side === original ? originalProgram : portProgram)(a, act) : side)([...["--home", join(tree, "home"), "--cwd", join(tree, "ws")], ...args]);
    for (const [id] of `${r.out}\n${inTree(join(tree, "home/.jharness/sessions")).join("\n")}`.matchAll(/\bs-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-z]+/g)) if (!ids.includes(id)) ids.push(id);
    steps.push({ code: r.code, out: same(r.out), err: same(r.err) });
  }
  const files: Record<string, string> = {};
  for (const p of inTree(tree)) {
    const f = join(tree, p), st = fs.lstatSync(f);
    if (p.startsWith("ws/.git/")) continue;
    const text = st.isFile() ? same(fs.readFileSync(f, "utf8")) : "folder";
    files[same(p)] = `${(st.mode & 0o777).toString(8)} ${p.endsWith(".bodies.jsonl") ? inOrder(text) : text}`;
  }
  return { steps, requests: asked.map(a => same(a.path + " " + JSON.stringify(a.body))), files };
}

// ---- What differs

/** Known differences (product/differences.md), taken out of both sides alike. */
function known(s: string): string {
  if (!s.includes('"type":"')) return s;
  // The JDK's client asks a proxy without its credentials first; ours sends them at once. The start asks the
  // server about its window beside the rest, so when that is heard, if at all, varies.
  const lines = s.split("\n").filter(l => !l.includes('"reason":"the request came without proxy credentials"') && !(l.includes('"turn":0,') && l.includes('"type":"network.allowed"')));
  // What the session's close says comes after the result there (spec 223); its log is compared whole.
  const result = lines.findIndex(l => l.startsWith('{"type":"result"'));
  if (result >= 0) lines.length = result + 1;
  const beside = (l: string): boolean => l.includes('"turn":0,') && l.includes('"type":"model.context_window"');
  // How git's filter drivers are listed: two events for the process, which has other arguments and output.
  const filters = (l = ""): boolean => l.includes('"--name-only","--get-regexp","^filter') || l.includes('"--null","--name-only","--list"]');
  const all = lines.map((l, i) => filters(l) ? "filters listed" : filters(lines[i - 1]) ? "" : l);
  return [...all.filter(l => !beside(l)), "beside:", ...new Set(all.filter(beside).sort())].join("\n");
}
/** Agents that work at the same time: each one's requests and events in their own order, main's apart from the others'. The proxy
 * names main for every connection, whoever makes it. */
function apart({ steps, requests, files }: Result): Result {
  const agentOf = (l: string): string => /"agent":"([^"]*)"/.exec(l)?.[1] ?? "";
  // A run that ends stops those still at work, at times before their request has left.
  const stopped = steps.some(x => x.err.includes("still running when the run ended"));
  return { requests: requests.filter(r => !stopped || !r.includes("# You are a subagent")).sort(), files: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, f.endsWith(".jsonl") ? t.replace(/^\d+ /, "").split("\n").filter(l => !l.includes('"type":"network.allowed"')).sort((x, y) => {
    const [m, n] = [agentOf(x), agentOf(y)];
    return m < n ? -1 : m > n ? 1 : 0;
  }).join("\n") : t])), steps: steps.map(x => ({ ...x,
    // The words of a failed automatic turn: the raw error there.
    err: x.err.replace(/^jharness: (?:(?:openai-compatible|anthropic) returned HTTP 400|[mn] at \S+ refused the request \(HTTP 400).*$/m, "<a turn that failed>") })) };
}
/** A program of its own: without the JVM's warnings, and with one word for a stopped block. A stop while commands load ends the run here, and there after a turn that asks nothing. */
function alone({ steps, requests, files }: Result, { at }: Act): Result {
  return { requests, files: at === "load" ? {} : Object.fromEntries(Object.entries(files).map(([f, t]) => [f, t.replaceAll('"error":"Context execution was cancelled."', '"error":"interrupted"')])),
    steps: steps.map(x => ({ ...x, err: x.err.replace(/^WARNING: .*\n/gm, "") })) };
}
function differences(a: Result, b: Result): string[] {
  const d: string[] = [], cut = (s = "(nothing)", at = 0): string => JSON.stringify(s.slice(Math.max(0, at - 60), at + 160));
  const eq = (what: string, x: string | undefined, y: string | undefined): void => {
    if (x !== undefined) x = known(x);
    if (y !== undefined) y = known(y);
    // The state that a fork starts with has no profile yet in the original, which its next turn puts there.
    for (const name of ['"profile":', '"savedProfile":']) if (x?.includes(name + "null") && y) { x = x.replaceAll(name + "null", name + '"m"'); y = y.replaceAll(new RegExp(name + '(null|"n")', "g"), name + '"m"'); }
    if (x === y) return;
    let i = 0;
    while (x && y && x[i] === y[i]) i++;
    d.push(`${what}\n    0.0.6: ${cut(x, i)}\n    here:  ${cut(y, i)}`);
  };
  a.steps.forEach((s, i) => { eq(`run ${i + 1}: exit code`, String(s.code), String(b.steps[i]!.code)); eq(`run ${i + 1}: stdout`, s.out, b.steps[i]!.out); eq(`run ${i + 1}: stderr`, s.err, b.steps[i]!.err); });
  for (let i = 0; i < Math.max(a.requests.length, b.requests.length); i++) eq(`request ${i + 1}`, a.requests[i], b.requests[i]);
  for (const f of new Set([...Object.keys(a.files), ...Object.keys(b.files)])) eq("file " + f, a.files[f], b.files[f]);
  return d;
}

/** Whether a command line opens the terminal's interface: no prompt, and nothing that is refused before. */
function forTerminal(args: readonly string[]): boolean {
  const c = parse(args);
  if (!("run" in c)) return false;
  const { prompt, output, maxCost, mode, resume, fork, cwd } = c.run;
  return prompt === undefined && output === undefined && maxCost === undefined && cwd !== "/nowhere" && (resume === undefined || fork === undefined)
    && (mode === undefined || ["ask", "accept-edits", "plan", "auto"].includes(mode));
}
const count = (n: number): number => Math.ceil(n * Number(size)), sessions = [...acts(), ...Array.from({ length: count(12) }, background), ...Array.from({ length: count(150) }, options), ...Array.from({ length: count(60) }, session)].filter(s => only === "" || s.kind === only);
let compared = 0, done = 0, crossed = 0, later = 0, requests = 0, wrong = 0;
const report: string[] = [];
for (const [i, s] of sessions.entries()) {
  // What gets as far as the terminal's interface would talk and read on this comparison's own pipes; compare/tui asks about it.
  if (s.kind === "options" && forTerminal(s.steps[0]!.args)) { later++; continue; }
  const a = await play(s, [original]), show = (what: string, d: string[]): void => {
    if (d.length === 0) return;
    wrong++;
    report.push(`${what} ${i} (${s.kind}): ${s.steps.map(x => x.args.join(" ")).join(" ; ")}\n  ${d.join("\n  ")}`);
  };
  requests += a.requests.length;
  done += a.steps.filter(x => x.code === 0).length;
  const b = await play(s, [port]);
  if (s.kind === "background") show("run", differences(apart(a), apart(b)));
  else if (s.kind === "acts") { const act = s.steps[0]!.act!; show("run", differences(alone(a, act), alone(b, act))); } else show("run", differences(a, b));
  compared++;
  if (s.steps.length > 1) { crossed++; show("cross", differences(a, await play(s, g.below(2) === 0 ? [original, port] : [port, original]))); }
}
await java.stdin.end();
await java.exited;
await server.stop(true);
fs.rmSync(tree, { recursive: true, force: true });
fs.writeFileSync(join(out, "differences"), report.join("\n\n") + "\n");
console.log(report.slice(0, 12).map(r => r.split("\n").slice(0, 13).join("\n")).join("\n\n"));
console.log(`seed ${seed}: ${compared} runs compared, ${crossed} again in turns, ${done} steps ended well, ${requests} requests to the model, ${later} for the terminal's interface left out; ${wrong} differ${plant === "" ? "" : ` (planted: ${plant})`}`);
process.exit(wrong > 0 ? 1 : 0);
