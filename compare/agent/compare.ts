// Asks this port and the original's own classes the same random questions about the agent's parts that need no session: code blocks, front matter, definitions,
// plans, mentions, instruction files and extensions on made-up trees, changes to them, the system prompt, saved states, hooks from rules, checks and stopped
// turns. compare/agent/run.sh runs both sides and compares them.
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import * as AgentStores from "../../src/agent/agentstore.ts";
import * as Checks from "../../src/agent/checks.ts";
import { CommandRunner, commentDescription } from "../../src/agent/commandrunner.ts";
import { CommandStore } from "../../src/agent/commandstore.ts";
import * as Change from "../../src/agent/extensionchange.ts";
import { allErrors, DefinitionDeny, type Definitions } from "../../src/agent/denieddefinitions.ts";
import * as Folders from "../../src/agent/folderinstructions.ts";
import { unified } from "../../src/host/diffs.ts";
import * as Functions from "../../src/agent/functionlibrary.ts";
import * as FunctionStores from "../../src/agent/functionstore.ts";
import * as Head from "../../src/agent/githead.ts";
import * as Rules from "../../src/agent/hookfromrule.ts";
import * as Instructions from "../../src/agent/instructionfiles.ts";
import { find, unrun } from "../../src/agent/jsblocks.ts";
import * as Mentions from "../../src/agent/mentions.ts";
import * as Trouble from "../../src/agent/modeltrouble.ts";
import { MountStore, type Scope } from "../../src/agent/mountstore.ts";
import { PlanState } from "../../src/agent/planstate.ts";
import * as Plugins from "../../src/agent/pluginlibrary.ts";
import * as Result from "../../src/agent/pluginresult.ts";
import * as State from "../../src/agent/sessionstate.ts";
import * as Skills from "../../src/agent/skilllibrary.ts";
import { SkillStore } from "../../src/agent/skillstore.ts";
import * as Prompt from "../../src/agent/systemprompt.ts";
import { GitSteps } from "../../src/agent/gitsteps.ts";
import * as Stop from "../../src/agent/turnstop.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../../test/support/gen.ts";
import { asOneText } from "../promptorder.ts";

const [out = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size),
  base = join(fs.realpathSync(out), "tree");
const questions: string[] = [], answers: string[] = [];
type Question = { kind: string } & Record<string, any>;
const tried = async (f: () => unknown): Promise<string> => { try { return String(await f()); } catch (e) { return "E: " + (e as Error).message; } };
/** As Java shows a list and a map. */
const list = (a: Iterable<unknown>): string => `[${[...a].join(", ")}]`,
  map = (m: ReadonlyMap<string, unknown>): string => `{${[...m].map(([k, v]) => `${k}=${v}`).join(", ")}}`;
/** Asks as many times as `n` says, and more with a larger size. */
async function ask(kind: string, n: number, make: (i: number) => Record<string, any>, answer: (q: any) => unknown): Promise<void> {
  if (only !== "" && only !== kind) return;
  for (let i = 0; i < Math.ceil(n * k); i++) {
    const q: Question = { kind, ...make(i) };
    questions.push(JSON.stringify(q));
    answers.push(JSON.stringify({ a: await tried(() => answer(JSON.parse(questions.at(-1)!))) }));
  }
}
const some = <T>(most: number, f: (i: number) => T): T[] => Array.from({ length: g.below(most + 1) }, (_, i) => f(i)),
  maybe = <T>(one: number, v: () => T): T | undefined => g.below(one) === 0 ? v() : undefined;
const pick = (from: readonly string[], most: number, between = ""): string => some(most, () => g.of(from)).join(between);

// ---- Texts

const BLOCK = ["```", "```", "````", "~~~", "`", "js", "javascript", "JS", "json", "ts", "\n", "\n", "\n", "\r\n", "\r", " ", "    ", "\t", "x", "api.y(",
  "const r = ", "await ", "JSON.parse(", "\u2028", "\u0085", "é", "\ud83d", "let {a, b} =", "\u00a0", "\x0b"];
/** Pieces of code, of prose and of what may be either, for replies whose code may lack its opening line. */
const LOOSE = ["api.readFile('a')", "api.readFile(", "api.get(", "api.readFileX(", "fn.a(", "fn.apply(", "fn.", "call.api.tools()", "[...api.tools()]", "`api.tools()`", "`x`",
  "`", "${", "}", "{", "(", ")", "[", "]", ";", ",", ".", "...", ":", "!", "?", "'", '"', "=", "==", "=>", "+", "-", "--", "->", "/", "//", "// ", "/*", "/* ", "*/", " */ ", "* ",
  "*", "**", "_", "#", "# ", "> ", "1. ", "2) ", "12", "const ", "let ", "var x", "let me look", "const x = ", "if (", "if", "for (", "for await (", "for example", "while(", "switch (",
  "try {", "do {", "do it", "try it", "function ", "function f(", "async function* g(", "async ", "class A {", "class A extends B {", "class ", "await ", "return", "throw ", "delete x",
  "import ", "main", "typescript", "js", "JavaScript", "Ich lösche", "die Datei", "Let me", "look at it", "and then", "a", " ", " ", " ", "  ", "\t", "\u00a0", "\u2003", "\u0085",
  "\u2028", "é", "\u0301", "\ud83d\ude00", "\ud83d", "—", "’", "…", "%", "@", "&", "|", "~", "\\", "$", "\r"];
const LABELS = ["", "", "js", "JS", "ts", "python", "Java", "c++", "c#", "hook", "{.js}", "js:a.js", "tool_code", "text", "{python", ".", "ts\u0085", "é", "{.", "{.ts", "..js", "js\u2028x", "PYTHON", "Hook:x", "js\x0b", "api.readFile('a')", "js api.tools()"];
const FENCE = ["```", "```", "```", "~~~", "````", "``"], DEPTHS = ["", "", "", " ", "   ", "    ", "\t"];
/** Whole lines that a rule of its own is about. */
const LINES = ["api.deleteFile('a')", "const t = api.readFile('a');", "fn.toString(this)", "fn.bind(x)", "fn.call(a)", "fn.fix('src')", "fn.toStringX()", "const x == 1", "let y",
  "var z;", "let a, b", "backup ('a')", "Look here (all of it)", "Look here(all of it)", "one two--three", "count-- now", "see it // here", "'use strict' now", "two words",
  "Now `a.txt` goes", "- First, a", "1. **Delete** it", "word", "it is `${x}` here", "return it now", "/* one", "two */", "// api.tools()", "async function f() {", "class A extends B.C {",
  "for await (const x of y) {", "try {", "await fn.a()", "a é b", "Ünö dös", "x => x + 1", "", "",
  "JSON.parse(api.tools())", "JSON.parse( \tapi.tools())", "var\tx = api.tools()", "let\t x =api.tools()", "await fn.a('b')", "let y\r", "let y\u0085", "let y\u2028", "class A{",
  "1) two words", "12. two words", "yield two words", "import two words", "delete two words", "if\u0301 two words", "if two words", "a50% of it", "one – two", "a\u0301b words", "a1 b2",
  "one two;", "one = two", "say '(x) it", "one --x two", "two words.", "“two” ‘words’", "a_b *c*", "@me #1 two"];
const lineOf = (): string => g.below(3) ? g.of(LINES) : pick(LOOSE, 6), loose = (): string => some(6, lineOf).join("\n");
const fence = (label: string): string => g.of(DEPTHS) + g.of(FENCE) + label;
/** What a model sends that forgot the opening line, or put a fence somewhere else. */
const reply = (): string => [() => `${loose()}\n${fence("")}`, () => `${loose()}\n${fence("")}${g.of(["", "\n", " \n\n", "\r\n", "\u0085"])}`,
  () => `${loose()}\n${fence(g.of(LABELS))}\n${loose()}\n${fence("")}\n${loose()}`, () => `${loose()}${g.of(FENCE)}${g.below(2) ? "\n" + loose() : ""}`,
  () => `${loose()}\n${fence("")}\n${loose()}\n${fence(g.of(LABELS))}`][g.below(5)]!();
await ask("blocks", 6000, () => ({ text: pick(BLOCK, 24) }), blocks);
await ask("replies", 30_000, () => ({ text: reply() }), blocks);
async function blocks({ text }: { text: string }): Promise<string> {
  const f = await find(text);
  return `${f ? `${f.fenceMissing ?? false}|${f.code}` : "none"}|${await unrun(text)}`;
}
const REASONS = ["HTTP 502", "HTTP 404", "HTTP 401", "HTTP 429", "HTTP 529", "HTTP 408", "HTTP 500", "HTTP 400", "HTTP 40", "connection: ConnectException",
  "connection: HttpTimeoutException", "connection: HttpConnectTimeoutException",
  "connection: ", "connection: X", "unreachable: Connection Refused", "unreachable: no", "offline", "stalled", "stream: EOF", "stream", "streaming", "",
    "other"];
const SAID = ["x returned HTTP 404: ", "no such\n model", " (gave up after 3 attempts)", " ", "\t", "\u0085", "y".repeat(90), "returned HTTP 5: ", "\n", "."];
await ask("trouble", 1500, () => {
  const message = g.below(9) ? pick(SAID, 5) : null, reason = g.below(9) ? g.of(REASONS) : null;
  return { reason, message, body: { ...maybe(1 + g.below(2), () => ({ profile: g.of(["qwen", "", " ", "p\u00a0"]) })),
    ...maybe(1 + g.below(2), () => ({ server: g.of(["h:1", ""]) })), ...reason !== null && { reason }, ...message !== null && { message },
    attempt: g.below(5), attempts: g.below(5), waitMs: g.below(5000), ...maybe(2, () => ({ fromServer: g.of([true, false, "true"]) })) } };
}, q => [Trouble.what(q.reason, q.message), Trouble.retryLine(q.body), Trouble.failed(q.body), Trouble.shortCause(q.body)].join("|"));
const WHAT = ["added", "changed", "removed", "broken", "untrusted", "unconfirmed", "start-only"] as const,
  CHANGED = ["plugins", "mcp", "tools", "hooks", "instructions", "commands", "statusline", "new"];
if (k >= 1) await ask("change", 112 / k, i => ({ text: CHANGED[i % 8], what: WHAT[Math.floor(i / 8) % 7], scope: i < 56 ? "user" : "" }), q => {
  const c: Change.ExtensionChange = { kind: q.text, name: "x", scope: q.scope, what: q.what, detail: "why" };
  return `${Change.pending(c)}|${Change.done(c)}`;
});

const FRONT = ["---\n", "---\n", "---\r\n", "name: a\n", "name: \"b\"\n", "description: d\n", "description: 'q'\n", "description:  x: y \n", "description:\n",
  "args: [a, \"b\", 'c']\n", "args: a b, c\n", "args: ,,\n", "# c\n", "\n", "odd\n", "other: 1\n", " name : c\n", "Body\n", "$ARGUMENTS", "\u00a0\n", "\u2028",
  "description: " + "d".repeat(201) + "\n"];
const front = (): string => g.below(4) ? `---\n${pick(FRONT.slice(3), 5)}---\n${pick(FRONT, 4)}` : pick(FRONT, 7);
await ask("front", 3000, () => ({ text: front() }), ({ text }) => { const f = Skills.front(text); return `${f.name}|${f.description}|${f.body}`; });
const CODE = ["// d", "//", "// ", "/// x", "\n", "\n", "\r\n", "\r", "\u0085", " ", "\t", "function a", "function  a (x, {y}) {", "function a(b) {}",
  "function b() {", "async ", "x", "{", "}", ")", "(", "\u2028", "é", "/*", "z".repeat(205)];
const code = (): string => (g.below(3) ? "// says\n" : "") + pick(CODE, 9);
await ask("function", 3000, () => ({ text: code(), name: g.below(9) ? "a" : g.of(["A", "a-b", "b", "a$"]) }), q => {
  const f = Functions.parse(q.name, "user", q.text);
  return `${f.description}|${f.signature}|${Functions.line(f)}|${f.code}`;
});
await ask("comment", 500, () => ({ text: pick(CODE, 5) }), q => commentDescription(q.text));

/** A value of JSON with some of its parts taken out or changed. */
const odd = (): unknown => g.of([null, true, false, 0, 7, -3, 12.75, "12", "", " ", "x", [], {}, [1], { a: 1 }]);
function bent(v: unknown, rate: number): unknown {
  if (g.below(rate) === 0) return odd();
  if (Array.isArray(v)) return v.map(x => bent(x, rate));
  if (typeof v !== "object" || v === null) return v;
  return { ...Object.fromEntries(Object.entries(v).filter(() => g.below(rate) > 0).map(([n, x]) => [n, bent(x, rate)])),
    ...g.below(rate * 2) === 0 && { zz: 1 } };
}
/** Its text, at times cut or with something in it. */
const json = (v: unknown, rate = 14): string => { const t = JSON.stringify(bent(v, rate));
  return g.below(25) ? t : t.slice(0, g.below(t.length + 1)) + g.of(["", "}", "x", "\n", '"']); };
const EVENTS = ["file.*", "turn.completed", "*", "file.changed", "a..b", "x.", "é", "file"];
const pluginJson = (): string => json({ description: g.of(["fine", " two ", "a\nb", "x".repeat(201), "\u00a0"]),
  events: [g.of(EVENTS), ...some(3, () => g.of(EVENTS))], ...maybe(2,
  () => ({ tools: some(4, () => g.of(["readFile", "tool:maven", "stopAgent", "tool:", "9x", "readFile"])) })) });
const manifest = (m: Plugins.Manifest): string =>
  [m.description, list(m.events), list(m.tools), ["file.changed", "turn.completed", "file"].map(t => Plugins.wants(m, t)).join("")].join("|");
await ask("manifest", 2500, () => ({ text: pluginJson() }), q => manifest(Plugins.manifest(q.text)));
const SHOWN = ["a", " b", "\n", "\u202e", "\x1b[1m", "\u00a0", "\u200b", "é", "😀", "\ue000", "\ud800", "\x1f", "x".repeat(50), "\u2028", "\ufffe"];
const shown = (): unknown => g.below(12) ? pick(SHOWN, 6) : g.of([null, 5, true, [], 1.5]);
await ask("result", 5000, () => ({ text: json({
  ...maybe(2, () => ({ state: g.of([null, { n: 1.5, s: "é" }, "x".repeat(70_000), [1, "\u0001"]]) })),
  ...maybe(2, () => ({ display: { line: shown(), badge: g.below(3) ? "ok" : shown(),
    rows: some(g.below(9) ? 4 : 22, () => g.below(2) ? shown() : { text: shown(), ...maybe(2, () => ({ tone: g.of(["ok", "normal", "loud", null]) })) }) } })),
  ...maybe(2, () => ({ emit: some(g.below(9) ? 3 : 12, () => ({ type: g.below(9) ? "plugin.p.x" : g.of(["plugin.q.x", "turn.started", "plugin.p."]),
    v: g.below(9), ts: "x" })) })),
  ...maybe(2, () => ({ actions: some(g.below(9) ? 3 : 6, i =>
    ({ id: g.below(9) ? "a" + i : g.of(["A", "a0", "-"]), label: g.below(9) ? "Go" : shown(),
    ...maybe(2, () => ({ send: g.of(["do it", " ", "x".repeat(4001), null]) })) })) })),
}, 40) }), async q => {
  const r = await Result.parse("p", q.text), or = (v: unknown): string => v === undefined || v === null ? "null" : typeof v === "string" ? v : write(v);
  return [r.state !== undefined, or(r.state), r.display !== undefined, or(r.display), list(r.emit),
    or(r.actions?.map(({ id, label, kind, send }) => ({ id, label, kind, send })))].join("|");
});

// ---- Hooks from rules

const RULE = ["Never push to main.", "Always run it", "- ", "* ", "1. ", "12) ", "1234. ", "You must keep a.md", "don't do that", "Don’t do it", "Avoid",
  "only x", "No tabs here", "plain words here", ". ", "! ", "? A", "\n", "\n", "\n\n", "\r\n", "\r", "\u2028", "\u0085", "\u00a0", "  ", "\t",
  "**", "*", "__", "`x`", "[a](b)", "[", "](", "]", ")", "> ", "# H", "| a |", "---", "```", "~~~", "<!--", "-->", "x".repeat(290), "é", "shall not",
    "MUST NOT stop"];
await ask("rules", 6000, () => ({ texts: some(3, () => pick(RULE, 18, g.of(["", " "]))) }),
  async q => (await Rules.rules(q.texts.map((text: string, i: number) => ({ name: "f" + i, text })))).map(r => `${r.file}: ${r.text}\n`).join(""));
await ask("draft", 60, () => ({ text: pick(RULE, 4), file: g.of([null, "", " ", "A.md"]) }), q => Rules.prompt(q.text, q.file));
const call = (): object => ({ api: g.of(["git", "readFile", "http", "tool", "mcp", "fetch", "deleteFile", "spawnAgent", "emit", ""]),
  ...maybe(3, () => ({ kind: "write" })), ...maybe(3, () => ({ summary: "s" })),
  detail: g.of([{}, { op: "push" }, { op: "log" }, { method: "post" }, { method: "Get" }, { path: "é".repeat(90) }]) });
await ask("reply", 3000, () => {
  const cases = json({ name: g.of(["no-push", " a ", "No"]), cases: [{ expect: "block", call: call() }, { expect: "allow", call: call() },
    ...some(g.below(20) ? 3 : 25, () => ({ expect: g.of(["block", "allow", "x"]), call: call() }))] }, 30);
  const parts = [`\`\`\`hook\n${g.of(["function preTool() {}", " ", "x\n```js", "y".repeat(70_000)])}\n\`\`\`\n`,
    `\`\`\`${g.of(["json", "JSON", "js"])}\n${g.below(8) ? cases : '{"cannot": " no "}'}\n${g.of(["```", "````", ""])}\n`, pick(BLOCK, 4) + "\n"];
  return { text: g.below(3) ? parts.join("") : some(4, () => g.of(parts)).join("") };
}, async q => {
  const r: any = await Rules.parse(q.text), or = (v: unknown): unknown => v ?? null;
  return `${or(r.name)}|${or(r.source)}|${or(r.cannot)}|${or(r.problem)}` +
    (r.cases ?? []).map((c: Rules.Case) => "\n" + [c.expect, c.api, c.kind, c.summary, write(c.detail),
    Rules.line({ c, outcome: "block", reason: "why", passed: true })].join("|")).join("");
});

// ---- The prompt

const TEXT = ["a", " ", "\n", "\u00a0", "\u2028", "{{CONTEXT}}", "{{API}}", "$1", "é", "x".repeat(33_000), "\\", "`"], textOf = (): string => pick(TEXT, 5),
  nullable = <T>(v: () => T): T | null => g.below(3) ? v() : null;
await ask("prompt", 400, () => ({ context: nullable(textOf), files: some(3, () => ({ name: g.of(["AGENTS.md", "docs/a.md"]), text: textOf() })),
  user: nullable(textOf),
  agent: nullable(() => ({ description: "d", tools: nullable(() => some(4, () => g.of(["readFile", "git", "help"]))), mode: g.of([null, "plan", "ask"]),
    prompt: nullable(textOf), helpers: nullable(textOf) })) }),
  q => asOneText(Prompt.build({ context: q.context, files: q.files, userMd: q.user, agent: q.agent && { name: "a", source: "user", dir: "x", model: null,
    maxSteps: null, ...q.agent, tools: q.agent.tools && new Set(q.agent.tools) } })));
const reason = (): string => g.of(["go was not found on PATH outside the workspace", "this project isn't trusted", ""]);
await ask("tools", 1500, () => ({ text: JSON.stringify(some(5,
  () => ({ name: g.of(["go", "cargo"]), available: g.below(3) > 0, reason: reason(), description: g.of(["", "Go."]), source: g.of(["user", "project"]),
  operations: Object.fromEntries(some(4, () => [g.of(["add", "remove", "test", "vet"]), some(3, () => g.of(["a", "b"]))])),
    fields: Object.fromEntries(some(3, i => ["f" + i, g.of<object>([{ type: "string", required: true, description: "x" }, { type: "integer", min: 1, max: 9 },
    { type: "enum", values: ["a", "b"] }])])),
  ...maybe(3, () => ({ folder: true })) }))) }), q => Prompt.tools(q.text));
await ask("mcp", 800, () => ({ text: JSON.stringify(some(3, () =>
  ({ server: "s", available: g.below(4) > 0, error: "gone", tools: some(g.below(6) ? 4 : 45,
  i => ({ name: "t" + i, description: g.of([null, "", " a\nb", "\n\r x\ry", "d".repeat(125), "\u2028z"]) })) }))) }), q => Prompt.mcp(q.text));

// ---- Checks, stopped turns, plans and states

const LINE = ["ok", "error: x", "Tests failed", "src/a.ts:3:7 bad", "a b.c:1", "FAILURE", "[ERROR] y", "✗ z", "  ", "\t", "terror", "panicked", "z".repeat(510),
  "é", "\r", "\u00a0error", "1.x:22", ""];
await ask("trim", 3000, () => ({ text: pick(LINE, 60, g.of(["\n", "\n", "\n ", "\r\n"])), cap: g.of([20, 100, 500, 1000]),
  ms: g.below(4) ? g.below(3000) : g.below(1e7) }), async q => `${await Checks.trim(q.text, q.cap)}|${await Checks.summary(q.text)}|${Checks.seconds(q.ms)}`);
await ask("globs", 2000, () => ({ globs: some(3, () => g.of(["*.ts", "**/*.ts", "src/**", "**/a.ts", "a.{ts,js}", "src/*/a.ts", "[a-c]*", "**", "**/src/**"])),
  paths: some(4, () => g.of(["a.ts", "src/a.ts", "src/x/a.ts", "b/src/c.js", "src", "é.ts"])) }),
  q => Checks.matches(q.globs, q.paths));
await ask("check", 1200, () => ({ tool: g.of(["npm", "a\"b"]), status: g.of(["ok", "ok", "ok", "ok", "error", "limit"]),
  error: g.of([null, "boom", "e".repeat(400)]), limit: g.of([null, "heap"]),
  text: g.below(9) ? JSON.stringify({ ok: g.below(6) > 0, error: g.of(["no", "n".repeat(400), null]),
    result: { exitCode: g.of([0, 0, 1, 137, null, [], undefined]), timedOut: g.below(4) === 0, ...maybe(2, () => ({ durationMs: g.below(9999) })),
    output: pick(LINE, 5, "\n") } }) + g.of(["", "", "x"]) : null }), async q => {
  const c = { label: "l", tool: q.tool, request: '{"op":1}', paths: [] },
    r = await Checks.result({ status: q.status, value: q.text, error: q.error, line: 0, limit: q.limit, output: "", durationMs: 5 }, 7);
  return [Checks.code(c), r.outcome, r.exitCode, r.timedOut, r.durationMs, r.summary, r.output].join("|");
});
const HAPPENS: (() => Fields)[] = [
  () => ({ type: "turn.started", body: {} }), () => ({ type: "model.request",
    body: { ...maybe(2, () => ({ profile: "p" })), ...maybe(2, () => ({ attempt: g.below(4) })) } }),
    () => ({ type: "model.retry", body: { profile: "q", attempt: g.below(4), attempts: 4 } }), () => ({ type: "model.delta", body: {} }),
  () => ({ type: "model.error", body: { ...maybe(2, () => ({ reason: g.of(REASONS) })), message: "m", attempts: 2 } }),
    () => ({ type: "loop.code", body: { step: g.below(5) } }),
    () => ({ type: "process.started", body: { executable: g.of(["/usr/bin/mvn", "a\\b", "x/", ""]), background: g.below(4) === 0 } }),
  () => ({ type: "process.completed", body: {} }), () => ({ type: g.of(["question.waiting", "permission.asked"]),
    body: { api: g.of(["writeFile", " "]), summary: g.of(["", "write  a\n b", "s".repeat(70)]) } }), () => ({ type: "permission.decided", body: {} }),
  () => ({ type: "question.wait_ended", body: { outcome: g.of(["asked", "answered"]) } }), () => ({ type: "file.changed", body: { path: g.of(["a", "b"]) } }),
    () => ({ type: "subagent.started", body: { background: g.below(4) === 0 } }), () => ({ type: "subagent.completed", body: {} }),
    () => ({ type: "STOP", body: {} }), () => ({ type: "subagent.continued", body: { background: g.below(4) === 0 } }),
  ...Array(5).fill(() => ({ type: "api.call", body: { api: "git", status: "ok", ...maybe(9, () => ({ git: { op: g.of(["switch", "pull", "restore", "clone"]),
    stopped: g.below(3) === 0, files: g.below(2) === 0, ...maybe(2, () => ({ left: g.of(["", "HEAD is on a."]), leftForAgent: g.of(["", "HEAD is on b."]) })),
    ...maybe(2, () => ({ restored: some(3, () => g.of(["a", "b", "c"])) })) } })) } })),
];
await ask("stop", 6000, () => ({ events: some(20, () => ({ agent: g.below(4) ? "main" : g.of(["sub-1", "sub-2"]), ...g.of(HAPPENS)() })) }), q => {
  const steps = new GitSteps("main"), t = new Stop.TurnStop("main", steps);
  let b = "";
  for (const e of q.events) { if (e.type === "STOP") t.stopping(); else { steps.onEvent(e); t.onEvent(e); } b += t.where(b.length % 2 === 0) + "\n"; }
  for (const agent of ["main", "sub-1"]) b += steps.ofStoppedStep(agent) + "\n";
  for (const stopReason of ["interrupted", "error", "done"] as const) for (let i = 0; i < 2;
    i++) { const s = t.describe({ stopReason, steps: i }, i === 0, false); b += (s ? Stop.forPrint(write(Stop.fields(s))) : "null") + "\n"; }
  return b;
});
const todo = (): unknown => g.of<unknown>(["a", " b ", "", { text: "c", status: "done" }, { text: "d", status: "later" }, { text: "e" }, { status: "done" }, 5,
  { text: "x".repeat(201) }, { text: 7, status: null }]);
await ask("plan", 2000, () => ({ steps: some(9, () => { const what = g.of(["set", "set", "add", "done", "remove", "remove", "clear", "note", "take", "edit"]);
  return { agent: g.of(["main", "main", "sub-1"]), do: what, arg: what === "set" ? g.below(6)
    ? JSON.stringify(some(g.below(20) ? 5 : 60, () => g.below(3) ? g.of(["a", "b", { text: "c", status: "in_progress" }]) : todo()))
    : g.of([null, "", "undefined", "{", "{}", "null"]) : g.of(["1", " 2", "+1", "0", "-1", "x", "", null, "9", "99999999999"]) }; }) }), async q => {
  const bus = new EventBus("s"), p = new PlanState(bus, null, null, false);
  let b = "";
  bus.subscribe(e => { b += `${e.agent} ${e.type} ${write(e.body)}\n`; });
  for (const s of q.steps) {
    const said = await tried(async () => {
      if (s.do === "set") return p.todos(s.agent, s.arg);
      if (s.do === "clear") { p.clearTodos(s.agent); return ""; }
      if (s.do === "note") { p.addNote(String(s.arg)); return p.drainAgentNotes(s.agent); }
      return s.do === "take" ? p.note() + p.mode(s.agent) : p.userTodo(s.agent, s.do, s.arg);
    });
    b += said + "\n";
  }
  return b;
});
const state = (s: State.SessionState): string => [s.session, s.workspace, s.profile, s.model, s.turn, s.compactedThrough, s.forkedFrom, s.updated,
  s.firstPrompt, list(s.conversation.map(m => `${m.role}:${m.content}`))].map(String).join("|");
const saved = (more: object = {}): object => ({ version: 1, session: g.of(["s-1", "s-12", "s-2b"]), workspace: "BASE/ws", profile: nullable(() => "p"),
  model: nullable(() => "m"), turn: g.below(9), compactedThrough: g.below(3), forkedFrom: nullable(() => "s-0"), updated: "2026-01-0" + g.below(9),
  firstPrompt: nullable(() => "é\u0001\n"), conversation: some(4, i => ({ role: i % 2 ? "assistant" : "user", content: pick(TEXT.slice(0, 9), 4) })),
    ...more });
await ask("state", 1500, () => ({ text: json(saved(), 20) }), async q => state(await State.parse(q.text)));
await ask("names", 2500, () => ({ listed: some(5, () => g.of(["AGENTS.md", "docs/X.md", "JHARNESS.md", "", " ", ".", "a\\b", "C.md"])), max: g.below(12) + 1,
  window: g.of([0, -5, 1000, 32_768, 1e6]),
  text: pick(["a", "/", "/", ".", "..", "\\", "@", " @", "\n@", '@"', '"', "b c", "`", "``", "\u00a0@x", "\n"], 12) }),
  async q => [list(Folders.namesIn(q.listed)), list(Folders.chain(q.text)), list(await Mentions.find(q.text)), Mentions.fenced(q.text),
    Mentions.cut(q.text, q.max), Mentions.budget(q.window)].join("|"));
const HEX = "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f90", head = (): string => g.below(3)
  ? g.of([`ref: refs/heads/${g.of(["main", "a/b", "é", " x "])}`, "ref:refs/tags/v1", "ref: ", HEX, HEX + HEX.slice(0, 24), HEX.toUpperCase()]) +
  g.of(["\n", "", " \n", "\r\n", "\nmore"]) : pick(["ref:", " ", "\n", HEX, "refs/heads/", "x", "\u00a0"], 4);
const headOf = (h: Head.Head | null): string => h === null ? "null" : `Head[name=${h.name}, detached=${h.detached}]`;
await ask("head", 800, () => ({ text: head() }), q => headOf(Head.parse(q.text)));

// ---- Trees

interface Entry { p: string; t?: string; data?: string; link?: string; dir?: true; mode?: string }
function make(tree: readonly Entry[]): void {
  for (const e of tree) {
    const p = join(base, e.p);
    fs.mkdirSync(dirname(p), { recursive: true });
    if (e.link !== undefined) fs.symlinkSync(e.link.replaceAll("BASE", base), p);
    else if (e.dir) fs.mkdirSync(p, { recursive: true });
    else fs.writeFileSync(p, e.data !== undefined ? Buffer.from(e.data, "base64") : e.t!.replaceAll("BASE", base));
    if (e.mode !== undefined) fs.chmodSync(p, parseInt([...e.mode].map(c => c === "-" ? "0" : "1").join(""), 2));
  }
}
/** Every name below, with what it is, its permission bits and its text. */
function show(at: string): string {
  return fs.readdirSync(at).map(n => Buffer.from(n)).sort(Buffer.compare).map(b => {
    const p = join(at, b.toString()), s = fs.lstatSync(p), name = "\n" + p.slice(base.length + 1);
    if (s.isSymbolicLink()) return `${name} -> ${fs.readlinkSync(p)}`;
    return s.isDirectory() ? `${name}/${show(p)}` : `${name} ${[..."rwxrwxrwx"].map((c, i) => s.mode >> (8 - i) & 1 ? c : "-").join("")} ` +
      `${fs.readFileSync(p, "utf8")}`;
  }).join("");
}
/** Each path once, and nothing below what isn't a folder. */
function tidy(tree: Entry[]): Entry[] {
  const out: Entry[] = [], leaves = new Set<string>(), folders = new Set<string>();
  for (const e of tree) {
    const above = e.p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"));
    if (leaves.has(e.p) || folders.has(e.p) || above.some(a => leaves.has(a))) continue;
    (e.dir ? folders : leaves).add(e.p);
    for (const a of above) folders.add(a);
    out.push(e);
  }
  return out;
}
const BYTES = Buffer.from([0x61, 0xff, 0x62]).toString("base64"), NAMES = ["a", "a", "b", "b", "A", ".c", "d-1", "off", "é"];
/** An entry of an extension: its text, or at times something else in its place. */
const entry = (p: string, t: () => string): Entry => { const n = g.below(40);
  return n === 0 ? { p, link: "BASE/elsewhere" } : n === 1 ? { p, dir: true } : n === 2 ? { p, data: BYTES } : n === 3 ? { p, t: t(), mode: "rw-rw-rw-" }
  : n === 4 ? { p, link: "BASE/elsewhere/x" }
  // Or a file that would load.
  : n === 5 ? { p, link: "BASE/elsewhere/" + (p.endsWith(".md") ? "SKILL.md" : p.endsWith(".js") ? "functions/a.js" : "agent.json") } : { p, t: t() }; };
const agentJson = (): string => json({ description: g.of(["reads", " two ", "", "x".repeat(201)]), ...maybe(3, () => ({ model: g.of(["m", "nope"]) })),
  ...maybe(2, () => ({ tools: some(4, () => g.of(["readFile", "grep", "git", "tool:maven", "shell"])) })),
  ...maybe(3, () => ({ maxSteps: g.of([1, 5, 500, 501]) })), ...maybe(4, () => ({ plan: g.below(2) === 0 })),
  ...maybe(4, () => ({ mode: g.of(["ask", "plan", "auto", "x"]) })) }, 25);
const long = (): string => g.of(["Be brief.\n", " ", "", "x".repeat(33_000), "function h() {}\n"]);
function extensions(at: string): Entry[] {
  const all = some(14, (): Entry[] => {
    const n = g.of(NAMES), j = `${at}/.jharness/`;
    switch (g.below(5)) {
      case 0: return [entry(`${j}agents/${n}/agent.json`, agentJson),
        ...maybe(2, () => entry(`${j}agents/${n}/prompt.md`, long)) ? [entry(`${j}agents/${n}/prompt.md`, long)] : [],
        ...g.below(3) ? [] : [entry(`${j}agents/${n}/helpers.js`, long)]];
      case 1: return [entry(`${j}skills/${n}/SKILL.md`, () => g.below(3) ? `---\ndescription: ${g.of(["d", "e".repeat(150)])}\n---\nBody ${n}.\n` : front()),
        ...some(3, () => entry(`${j}skills/${n}/${g.of(["helpers.js", "x.md", "refs/y.md", "refs/.h", "p/q/r/s/t/u", "refs/z"])}`, long))];
      case 2: return [entry(`${j}functions/${n}${g.of([".js", ".js", ".txt"])}`, () => g.below(3) ? `// ${n} it\nfunction ${n}(x) { return 1; }\n` : code())];
      case 3: return [entry(`${j}commands/${n}.md`, () => g.below(2) ? front() : "Do $ARGUMENTS\nnow $ARGUMENTS.\n")];
      default: return [entry(`${j}plugins/${n}/plugin.json`, () => g.below(2) ? '{"description":"d","events":["*"]}' : pluginJson()),
        ...g.below(9) ? [entry(`${j}plugins/${n}/plugin.js`, long)] : []];
    }
  }).flat();
  // At times a folder on the way is a link or open to others.
  const n = g.below(16), kind = g.of(["agents", "skills", "functions", "commands", "plugins"]);
  if (n === 0) all.unshift({ p: `${at}/.jharness`, link: "BASE/elsewhere" });
  if (n === 1) all.unshift({ p: `${at}/.jharness/${kind}`, link: `BASE/elsewhere/${kind}` });
  if (n > 12) all.unshift({ p: `${at}/.jharness/${g.of(["agents/a", "skills/a", "agents/b"])}`,
    link: "BASE/elsewhere/" + g.of(["agents/a", "skills/a", "none"]) });
  if (n === 2) all.push({ p: `${at}/.jharness/${kind}/zz`, dir: true }, { p: `${at}/.jharness/${kind}`, dir: true, mode: "rwxrwxrwx" });
  return all;
}
const ELSEWHERE: Entry[] = [{ p: "elsewhere/x", t: "outside" }, { p: "elsewhere/SKILL.md", t: "---\ndescription: out\n---\nOutside.\n" },
  { p: "elsewhere/agent.json", t: '{"description":"out"}' }, { p: "elsewhere/functions/a.js", t: "// out\nfunction a() {}\n" },
  { p: "elsewhere/agents/a/agent.json", t: '{"description":"out"}' },
  { p: "elsewhere/skills/a/SKILL.md", t: "---\ndescription: out\n---\nOutside.\n" }];
const LISTS = [{ do: "agents" }, { do: "skills", files: ["x.md", "refs/y.md", "../x", "refs/../x.md", "refs//y", "SKILL.md", "p/q/r/s/t/u", "/a", "refs",
  "refs/z", "no/.x", "no/x"] }, { do: "functions" }, { do: "commands" }, { do: "plugins" }];
const scope = (): object => g.below(3) ? {} : { scope: g.of(["user", "project", "team", null]) };
function request(): object {
  const remove = g.below(3) === 0, name = g.of(["a", "b", "n", "B"]), what = g.of(["agent", "agent", "skill", "function", "command"]),
    one = { name: g.below(9) ? name : (what === "function" ? "fn." : "c-") + name, ...scope() };
  const texts = { agent: { description: g.of(["d", "", "x".repeat(201)]), prompt: long(), helpers: long(),
    ...maybe(3, () => ({ tools: some(3, () => g.of(["readFile", "grep", "git"])) })),
    ...maybe(4, () => ({ model: g.of(["m", "nope"]), maxSteps: 3, mode: "plan" })) },
    skill: { description: g.of(["d", '"q"', "a\nb", " s "]), body: g.of(["Do it.", " ", "x".repeat(66_000)]), ...maybe(2, () => ({ helpers: long() })) },
      function: { description: g.of(["d", "a\nb"]), code: g.below(6) ? `function ${name}(x) {\n  return 1;\n}` : code() },
    command: { text: g.below(3) ? "Do $ARGUMENTS." : front(), ...maybe(5, () => ({ kind: g.of(["md", "sh"]) })) } }[what];
  return { do: what, arg: json(remove && what !== "skill" ? one : { ...one, ...texts }, 60), remove: remove && what !== "skill",
    ...maybe(5, () => ({ narrow: true })) };
}
const WS = ["ws", "ws", "ws", "ws", "home"];
/** Deny lists that name definitions, by their path in the folder of their kind or in the workspace, or the folders as a whole. */
const DENIED = ["a", "b", "n", "a.*", "b.md", "a.js", "*.js", "*.md", "SKILL.md", "a/SKILL.md", "b/agent.json", "prompt.md", "helpers.js", "x.md", "refs", "refs/y.md", "/a", "./b/**",
  ".jharness", ".jharness/**", ".jharness/*/*", ".jharness/skills/**", ".jharness/*/a", ".jharness/*/a/**", ".jharness/*/b.*", "**/skills/a/refs/**", "**/agents/a/agent.json", ".jharness/agents/*/helpers.js",
  ".jharness/{skills/*/*,agents/a}", ".jharness/skills/[!a]*", "agents", "{a,b}", "*", "**/*.js", ".jharness/functions/a.js", ".jharness/commands/a.md"];
const denied = (): string[] => g.below(4) === 0 ? [] : Array.from({ length: 1 + g.below(3) }, () => g.of(DENIED));
const under = (deny: string[], steps: readonly object[]): object[] => steps.map(s => ({ ...s, deny }));
const MARKDOWN = ["AGENTS.md", "JHARNESS.md", "CLAUDE.md", "docs/a.md", "web/AGENTS.md", "web/src/AGENTS.md", "web/JHARNESS.md", "web/x.txt", "web/.env",
  ".jharness/x.md", "home/y.md", "big.md", ".git/AGENTS.md", "web/src/deep/CLAUDE.md"];
const files = (): Entry[] => some(16, () => { const p = "ws/" + g.of(MARKDOWN), n = g.below(20);
  return n === 0 ? { p, link: g.of(["BASE/elsewhere/x", "BASE/ws/AGENTS.md", "BASE/none", "../elsewhere", "BASE/home/.jharness/x", "BASE/ws/.jharness/x.md"]) }
  : n === 1 ? { p, data: BYTES } : n === 2 ? { p, dir: true as const }
  : { p, t: g.of(["text", " ", "x".repeat(40_000), "y".repeat(30_000), "a\n```b\n", "z\0", "é".repeat(20_000) + "\n",
    ...g.below(9) ? [] : ["h".repeat((1 << 20) + 1)]]) }; });
const PATHS = [...MARKDOWN, ".", "docs", "../elsewhere/x", "~/x", "BASE/elsewhere/x", "", "web\\AGENTS.md", "a\0b", "docs/../AGENTS.md", "none.md",
  "BASE/ws/AGENTS.md", "web/", "WEB/x.txt"];
const MENTIONED = ["@", " @", ' @"', '"', " ", ...PATHS.filter(p => p !== "" && !p.includes("\0")).map(p => " @" + p), ".", ",", "!)", " @BASE/mount",
  " @BASE/mount/m.md", " @x"], DENY = [[], [], ["web/**"], ["*.txt"]],
  /** In another case too, where the original can be given a policy that ignores it: for instruction files it makes its own. */
  ANY_CASE = [...DENY, ["WEB/**"], ["*.Txt", "claude.md"]];
const settings = (): string => json({ ...maybe(2, () => ({ agent: { maxSteps: 5, z: [1, {}, [], "é"] } })),
  ...maybe(2, () => ({ files: { deny: ["x"], ...maybe(2, () =>
  ({ mounts: some(2, () => g.of(["BASE/mount", "BASE/other", "BASE/none", "BASE/lnk"])) })) } })) }, 30);
function scene(): object {
  const ws = g.of(WS), trusted = g.below(4) > 0;
  switch (g.below(7)) {
    case 0: case 1: return { ws, trusted, tree: tidy([...extensions("home"), ...extensions("ws"), ...ELSEWHERE]), steps: under(denied(), LISTS) };
    case 2: case 3: return { ws, trusted, after: true, tree: tidy([...extensions("home"), ...extensions("ws"), ...ELSEWHERE]), steps: under(denied(), some(4, request)) };
    case 4: return { ws: "ws", trusted, tree: tidy([...files(), ...ELSEWHERE, { p: "home/.jharness/x", t: "secret" }]),
      steps: [{ do: "instructions", deny: g.of(DENY), listed: some(7, () => g.of(PATHS)) },
      { do: "folders", deny: g.of(DENY), listed: some(3, () => g.of(["AGENTS.md", "CLAUDE.md", "docs/a.md", "web/AGENTS.md"])),
        marks: some(4, () => some(3, () => g.of(["web", "web/src", "web/src/deep", ".git", "docs", ".jharness", "web/../x", ".", "none"]))),
        restored: g.of(["", "# Instructions for web/ (web/AGENTS.md)\n\nx",
          "# Instructions for a/ (b)/ (docs/a.md)\r\n# Instructions for / (x)\n# Instructions for q/ ()"]) }] };
    case 5: return { ws: "ws", trusted, tree: tidy([...files(), ...ELSEWHERE, { p: "mount/m.md", t: "mounted\n" }, { p: "mount/sub/.env", t: "K" },
      { p: "ws/logo", data: "AAA=" }]), steps: [{ do: "mentions", deny: g.of(ANY_CASE), arg: pick(MENTIONED, 14), budget: g.of([100, 41_000, 100_000]),
      words: some(4, () => "@" + g.of(["", "w", "web/", "web/s", ".", "../", "BASE/mount/", "none/", "docs/a", "web/.", "d"])) },
        { do: "mentions", deny: [], arg: "@. @web @BASE/mount/sub", budget: 1000, words: ["x", '@"a'] }] };
    default: return { ws, trusted, after: true, tree: tidy([...g.below(3) ? [{ p: "ws/.jharness/settings.json", t: settings() }] : [],
      ...g.below(2) ? [{ p: "home/.jharness/settings.json", t: settings() }] : [],
      ...g.below(6) ? [] : [{ p: "ws/.jharness", link: g.of(["BASE/home/.jharness", "BASE/elsewhere"]) }],
      { p: "mount/a", t: "" }, { p: "other/a", t: "" }, { p: "lnk", link: "BASE/mount" }, { p: "home/.ssh/k", t: "" }, { p: "ws/sub/a", t: "" },
        { p: "ws/.git", t: g.of(["gitdir: ../git", "gitdir: BASE/git\n", "gitdir:", "x"]) }, { p: "git/HEAD", t: head() }]), steps: [
      { do: "mount", scope: g.of(["PROJECT", "USER", "SESSION"]),
        paths: some(4, () => g.of(["BASE/mount", "BASE/other/", "BASE/lnk", "BASE", "BASE/home", "BASE/home/.ssh", "BASE/home/.jharness", "~", "~/.ssh",
        " BASE/mount ", "rel", "", "/", "BASE/ws/sub", "BASE/other/a", "BASE/none"])),
        gone: some(3, () => g.of(["BASE/mount", "BASE/lnk", "BASE/other", "BASE/none"])) },
      { do: "head", arg: g.of(["ws", "ws/sub", "git"]) }, { do: "sessions",
        states: ws === "home" ? [] : some(3, () => JSON.parse(JSON.stringify(saved({ workspace: g.below(4) ? join(base, "ws") : "/x" })))),
        refs: ["last", "s-1", "s-", "s-2", "x"] }] };
  }
}
async function step(s: any, home: string, ws: string, trusted: boolean, bus: EventBus): Promise<string> {
  const at: Definitions = { home, workspace: ws, trusted, deny: new DefinitionDeny({ deny: s.deny ?? [] }) }, origin = () => main(1), arg: string | null = s.arg?.replaceAll("BASE", base) ?? null;
  const agents = new AgentStores.AgentStore(at, m => m === "m", a => a === "narrow" ? new Set(["readFile", "grep"]) : null, bus, origin, () => []);
  // What 0.0.6 asks with: later questions show more (spec 270).
  const asked = ({ path, name, scope, text, what }: { path: string; name: string; scope: string; text: string; what: string }): string => write({ path, name, scope, text }) + what;
  const commands = (): Promise<CommandRunner> => CommandRunner.load(at, () => { throw new Error("no script runs here"); }, new EventBus("quiet"), origin);
  switch (s.do) {
    case "agents": return [await agents.list(), ...await Agents.describe(home, ws, trusted, "a"),
      ...await Promise.all(["a", "b", "none"].map(n => tried(async () => Prompt.agentPart(await Agents.resolve(home, ws, trusted, n))))),
      ...(await Agents.find(home, ws, trusted, at.deny)).map(f => `${f.name} ${f.source} ${f.ignored} ${f.denied !== null}`),
      ...await Promise.all(["a", "b", "none"].flatMap(n => [true, false].map(user => tried(async () => (await Agents.resolve(home, ws, trusted, n, at.deny, user)).source))))].join("\n");
    case "agent": { const c = await agents.check(arg, s.remove, s.narrow ? "narrow" : "main");
      return asked(c) + agents.apply(c); }
    case "skills": {
      const l = new Skills.SkillLibrary(at, bus, origin);
      let b = await l.list() + await l.prompt() + list(await Skills.projectSkills(home, ws));
      for (const n of ["a", "b"]) for (const f of [() => l.load("main", n, null), ...s.files.map((f: string) => () => l.load("main", n, f)),
        () => l.invoke(n, " x ")]) b += "\n" + await tried(f);
      return b + l.helpers("main").map(h => `\n${h.name}${h.code}`).join("") + map(allErrors(await l.read()));
    }
    case "skill": { const st = new SkillStore(at, bus, origin), c = await st.check(arg); return asked(c) + st.apply(c); }
    case "functions": case "function": {
      const l = new Functions.FunctionLibrary(at), st = new FunctionStores.FunctionStore(at, l, async () => "function", bus, origin);
      if (s.do === "functions") return await st.list() + await l.prompt() + list(await l.describe()) + map(allErrors(await l.read()));
      const c = await st.check(arg, s.remove, allowAll);
      const path = Functions.path(c), { name, scope, before: { text: before }, text } = c;
      return write({ path, name, scope, text: text ?? before, ...scope === "project" && { diff: await unified(path, before, text ?? ""), ...text === null && { deleted: true } } }) + c.what + await st.apply(c);
    }
    case "commands": {
      const r = await commands();
      let b = "";
      for (const c of r.commands.values()) b += `${c.name}|${c.source}|${c.description}|${list(c.args)}|${(await r.run(c.name, "x $1")).prompt}\n`;
      return b + r.describe().join("\n") + map(r.errors) + map(allErrors(r));
    }
    case "command": {
      let r = await commands();
      const st = new CommandStore(at, () => r, async () => { r = await commands(); }, bus, origin),
        c = await st.check(arg, s.remove, allowAll);
      return asked(c) + await st.apply(c);
    }
    case "plugins": {
      const l = await Plugins.load(at, ["off"]);
      return [...l.found.values()].map(p => `${Plugins.path(p)}|${manifest(p.manifest)}|${p.code}\n`).join("") + map(l.errors) +
        list(await Plugins.projectPlugins(home, ws)) + list(await Plugins.projectNames(home, ws));
    }
    case "instructions": {
      const l = await Instructions.read(new FilePolicy(new Workspace(ws), { deny: s.deny, home }), s.listed);
      return [l.files.map(f => `File[name=${f.name}, text=${f.text}]`), l.missing,
        l.refused.map(r => `Refused[path=${r.path}, reason=${r.reason}]`)].map(list).join("|");
    }
    case "folders": {
      const f = new Folders.FolderInstructions(new FilePolicy(new Workspace(ws), { deny: s.deny, home }), true);
      f.register("main", () => s.listed);
      f.restored("main", [{ role: "user", content: s.restored }]);
      let b = "";
      for (const marks of s.marks) {
        for (const m of marks) f.touched("main", m);
        const t = await f.take("main");
        b += t.text + t.found.map(x => "\n" + write(Folders.event(x))).join("") + "\n" + f.used("main");
        b += list(f.loaded("main").map(l => `Loaded[folder=${l.folder}, path=${l.path}, chars=${l.chars}, bytes=${l.bytes}, cut=${l.cut}]`));
      }
      return b;
    }
    case "mentions": {
      const p = new FilePolicy(new Workspace(ws), { mounts: [join(base, "mount")], deny: s.deny, home }), r = await Mentions.attach(arg!, p, s.budget);
      let b = `${r.text}|${write(Mentions.event(r))}`;
      for (const w of s.words) b += "\n" + list(await Mentions.complete(w.replaceAll("BASE", base), p));
      return b;
    }
    case "head": return headOf(Head.read(join(base, arg!)));
    case "mount": {
      const notes: string[] = [], m = new MountStore(at, new FilePolicy(new Workspace(ws), { home }), bus, origin, n => notes.push(n)),
        mounts = async (): Promise<string> => list((await m.list()).map(x => `${x.path}=${x.scope}`));
      let b = m.defaultScope() + m.notSavedWhy();
      for (const x of s.paths) b += "\n" + await tried(async () =>
        { const a = await m.add(m.check(x.replaceAll("BASE", base)), s.scope.toLowerCase() as Scope, "user"); return a.scope + a.said + await mounts(); });
      for (const x of s.gone) b += "\n" + await tried(async () => await m.remove(x.replaceAll("BASE", base), "user") + await mounts());
      return b + notes.join("");
    }
    case "sessions": {
      for (const x of s.states) await State.save(await State.parse(write(x)), home, ws);
      let b = "";
      for (const ref of s.refs) b += await tried(async () => state(await State.find(home, ws, ref))) + "\n";
      return b;
    }
  }
  throw new Error("what?");
}
await ask("scene", 2500, scene, async q => {
  fs.rmSync(base, { recursive: true, force: true });
  for (const d of ["home", "ws"]) fs.mkdirSync(join(base, d), { recursive: true });
  make(q.tree);
  const bus = new EventBus("s");
  let b = "";
  bus.subscribe(e => { b += `event ${e.type} ${write(e.body)}\n`; });
  for (const s of q.steps) { const said = await tried(() => step(s, join(base, "home"), join(base, q.ws), q.trusted, bus)); b += `# ${said}\n`; }
  return b + (q.after ? show(base) : "");
});
fs.writeFileSync(join(out, "questions"), questions.map(q => q.replace(/[\u0080-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) +
  "\n").join(""));
fs.writeFileSync(join(out, "bun"), answers.join("\n") + "\n");
