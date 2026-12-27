// Runs the subcommands (log, models, tools, usage, view) with made-up arguments on made-up homes through the original's program and through this port, and
// compares exit codes, what is printed on stdout and stderr, and the files that are left. compare/commands/run.sh starts it.
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import type { run as Run } from "../../src/cli/program.ts";
import { utf8 } from "../../src/events/json.ts";
import { folderFor } from "../../src/events/sessionlog.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", classes = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), root = join(import.meta.dir, "../..");
const tree = join(fs.realpathSync(out), "tree"), home = join(tree, "home"), ws = join(tree, "ws"), user = join(tree, "user");

// ---- Mistakes put into this side on purpose, to show that the comparison finds them

const PLANTS: Record<string, [file: string, from: string, to: string]> = {
  field: ["cli/logformat.ts", '"command.ran": "name kind outcome error"', '"command.ran": "name kind outcome"'],
  cut: ["cli/logformat.ts", "CUT = 120", "CUT = 121"],
  zone: ["cli/logformat.ts", "getTimezoneOffset() * 60_000", "getTimezoneOffset() * 3_600_000 / 60 * 0"],
  row: ["cli/logcommand.ts", "s.model, 32", "s.model, 31"],
  order: ["cli/options.ts", 'throw unknown(unmatched, of)', 'throw unknown(unmatched.reverse(), of)'],
  total: ["cli/usage.ts", "t.requests > t.unpriced", "t.requests >= t.unpriced"],
  tools: ["cli/toolscommand.ts", 'return problems.length === 0 ? 0 : 1', 'return 0'],
  rules: ["cli/modelscommand.ts", 'reason: "jharness models pull "', 'reason: "jharness models "'],
  bodies: ["cli/logcommand.ts", "if (!b.answered.has(id))", "if (b.answered.has(id))"],
  json: ["events/json.ts", "if (v instanceof Num) return v.text;", "if (v instanceof Num) return String(Number(v.text));"],
};
const plant = process.env["PLANT"] ?? "";
let src = join(root, "src");
if (plant !== "") {
  const [file, from, to] = PLANTS[plant]!, at = join(fs.realpathSync(out), "planted");
  fs.rmSync(at, { recursive: true, force: true });
  for (const d of ["src", "assets", "examples", "package.json"]) fs.cpSync(join(root, d), join(at, d), { recursive: true });
  const f = join(at, "src", file), text = fs.readFileSync(f, "utf8");
  if (text.split(from).length !== 2) throw new Error(`plant ${plant}: "${from}" is in ${file} ${text.split(from).length - 1} times`);
  fs.writeFileSync(f, text.replace(from, () => to));
  src = join(at, "src");
}
const { run } = await import(join(src, "cli/program.ts")) as { run: typeof Run };
((await import(join(src, "process/hostpaths.ts"))) as { userHomeForTests(h: string): void }).userHomeForTests(user);

// ---- A server for downloads, as good and as bad as they come

const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: r => {
  const { pathname } = new URL(r.url);
  return pathname === "/short" ? new Response("not a model") : pathname === "/again" ? new Response(null, { status: 302, headers: { location: "/again" } })
    : pathname === "/moved"
    ? new Response(null, { status: 307, headers: { location: "/short" } }) : pathname === "/lost" ? new Response(null, { status: 301 })
      : new Response("no", { status: Number(pathname.slice(1)) || 404 });
} });

// ---- Made-up homes

interface Case { readonly kind: string; readonly files: Readonly<Record<string, string>>; readonly args: readonly string[]; readonly color: boolean;
readonly typed: string | null }
const maybe = (one: number): boolean => g.below(one) === 0, some = <T>(most: number, f: (i: number) => T): T[] => Array.from({ length: g.below(most + 1) },
  (_, i) => f(i));
const FIELDS = fs.readFileSync(join(root, "src/cli/logformat.ts"), "utf8"), TYPES = [...FIELDS.matchAll(/"([a-z_.]+\.[a-z_]+)": "([a-zA-Z ]+)"/g)].map(m =>
  [m[1]!, m[2]!.split(" ")] as const);
const ODD = ["", "a", "é😀", "\x1b[31mred", "\u202eevil", "two\nlines", "tab\tcr\r", "x".repeat(119) + "yz", "x".repeat(300), "\x85\x9b", '"quoted" \\', "日本語",
  " spaced ", "null", "12", "1e3", "true"];
/** A JSON value as text, with numbers written in many ways. */
function json(depth = 2): string {
  const n = g.below(depth > 0 ? 12 : 9);
  if (n < 4) return JSON.stringify(g.of(ODD));
  if (n < 7) return g.of(["0", "1", "-3", "1.0", "0.5", "1e3", "1.5E-7", "12345678901234567890", "2147483648", "99999.95", "0.00015", "1e400", "-0.0",
    "3.14159"]);
  if (n < 9) return g.of(["true", "false", "null"]);
  return n < 10 ? `[${some(4, () => json(depth - 1)).join(",")}]`
    : `{${some(4, () => `${JSON.stringify(g.of([...ODD, "7", "2", "__proto__"]))}:${json(depth - 1)}`).join(",")}}`;
}
const TIMES = ["2026-01-01T00:00:00Z", "2026-01-01T18:14:59.5Z", "2026-01-01T18:15:00.123456789Z", "2026-07-01T12:00:00+02:00", "2026-02-30T00:00:00Z", "nope",
  "2026-06-30T23:59:59Z", "2026-1-1", "2026-01-01T00:00:00"];
let bodyIds: string[] = [];
function event(): string {
  const [type, names] = g.of(TYPES), at = (k: string, v: string): string => maybe(40) ? `"${k}":${json(0)}` : `"${k}":${v}`;
  const t = maybe(6) ? g.of(["custom.thing", "agent.note", "x", "a.error", "b_failed", "c.failed", "constructor", "__proto__", "turn.completed",
    "model.completed"]) : maybe(6) ? g.of(["model.request", "model.response"]) : type;
  const parts = [at("id", '"e"'), at("ts", JSON.stringify(g.of(TIMES))), '"session":"s"',
    at("agent", g.of(['"main"', '"sub-1"', '"sub-2"', '"\\u001b[1mbad"'])), at("turn", String(g.below(5))), at("source", g.of(['"host"', '"guest"'])),
      at("type", JSON.stringify(t))];
  for (const n of names) if (!maybe(4)) parts.push(
    `"${n}":${/Tokens$|Ms$|^(steps|attempt)$/.test(n) && !maybe(8) ? String(g.below(3_000_000)) : n === "costUsd"
      ? g.of(["0.5", "0.00015", "12.345", "1234.5", "1e-7", '"0.25"', "null", "-1"]) : json()}`);
  if (maybe(5)) parts.push(`"more":${json()}`);
  if (/^model\.re/.test(t) && !maybe(3)) parts.push(`"bodyId":"b${g.below(6)}"`);
  if (maybe(8)) parts.push(`"stopReason":"${g.of(["error", "done"])}"`, `"allowed":${g.of(["false", "true", '"false"', "0", "1", "0.5"])}`);
  return `{${parts.join(maybe(20) ? " , " : ",")}}${maybe(40) ? " trailing" : ""}`;
}
/** A log's lines: events, and here and there what isn't one. */
const log = (): string => some(25, () => maybe(15) ? g.of(["{torn", "", "   ", "[1]", "42", '"text"', "\x1b[2J", "nul\0", "{}", "\ufeff{}"])
  : event()).join(maybe(8) ? "\r\n" : "\n") + (maybe(5) ? "" : "\n");
function exchange(): string {
  const id = `"id":"b${g.below(9)}"`, s = (): string => JSON.stringify(g.of(ODD)), headers = `"headers":{${some(3, i => `"h${i}":${json(0)}`).join(",")}}`;
  return maybe(12) ? `{"kind":"notice","notice":${s()}}` : maybe(20) ? "{torn" : maybe(20) ? `{"kind":"other",${id}}` : maybe(2)
    ? `{"kind":"request",${id},"agent":"${g.of(["main", "sub-1"])}","profile":${s()},"attempt":${g.below(3)},"method":"POST","url":${s(
      )},${headers},"body":${json(3)}${maybe(4) ? ',"truncated":true,"size":9000000' : ""}}`
    : `{"kind":"response",${id},"status":${g.of(["200", "500", "null"])},"durationMs":12,"end":${s()},"reason":${g.of(["null",
      s()])},${headers},"stream":${g.of(["null", s(), json(3)])}}`;
}
/** Session ids: some of today, as usage looks at the last days. */
const recent = (days: number): string => `s-${new Date(Date.now() - days * 86_400_000 - 3_600_000).toISOString().slice(0, 19).replace(/:/g, "")}Z-`;
const sessions = (): string[] =>
  some(5, i => `${maybe(2) ? recent(g.of([0, 1, 29, 31, 400])) : g.of(["s-2026-11-23T100001Z-", "s-2026-11-23T100002Z-", "s-2025-01-31T235959Z-"])}${(0xaaa0
    + i).toString(16)}`);
const TOOL = (): string => maybe(5) ? g.of(["{", "[]", "", '{"disabled": true}', '{"executable":"bash","proxy":"none","operations":{"x":{"args":["x"]}}}',
  '{"executable":"go","operations":{}}', "\x1b"])
  : JSON.stringify({ ...maybe(2) && { description: g.of(ODD) }, executable: g.of(["echo", "nope-not-here", "git", "true"]),
    proxy: g.of(["none", "env", "other"]), operations: Object.fromEntries(some(3, i => [`op${i}`, { args: [g.of(["a", "--b", "{x}"])] }])), ...maybe(8) &&
      { writable: ["~/x"] } });
function files(kind: string): Record<string, string> {
  const f: Record<string, string> = { "ws/a.txt": "a\n", "ws2/b.txt": "b\n" }, ids = sessions();
  bodyIds = ids;
  if (kind !== "tools" && kind !== "models") for (const id of ids) {
    const at = `home/.jharness/sessions/${folderFor(maybe(4) ? join(tree, "ws2") : ws)}/${id}`;
    f[at + ".jsonl"] = maybe(12) ? ""
      : (maybe(4) ? "" : `{"id":"0","ts":"2026-01-01T00:00:00Z","session":"${id}","agent":"main","turn":0,"source":"host","type":"session.started","workspace":${JSON.stringify(maybe(5) ? g.of(ODD) : ws)},"provider":"p","model":${JSON.stringify(g.of(["m", "x".repeat(40), "\x1b[1mm"]))}}\n`) + log();
    if (maybe(2)) f[at + ".bodies.jsonl"] = some(12, exchange).join("\n") + "\n";
  }
  if (kind === "tools") {
    if (!maybe(4)) for (const n of ["go", "npm", "mine", "other", "maven"]) if (maybe(2)) f[`home/.jharness/tools/${n}.json`] = maybe(3) ? shipped(n) : TOOL();
    for (const n of ["go", "npm", "theirs", "e\x1bvil"]) if (maybe(3)) f[`ws/.jharness/tools/${n}.json`] = TOOL();
    if (maybe(3)) f["home/.jharness/trusted.json"] = JSON.stringify({ projects: { [ws]: { trusted: !maybe(3), date: "2026-01-01", tools: {} } } });
    if (maybe(4)) f["home/.jharness/settings.json"] = g.of(["{", '{"mcp":{"servers":{"d":{"command":"npx","writable":["~/x"]}}}}', '{"bogus":1}']);
  }
  if (kind === "models") {
    if (maybe(3)) f["home/.jharness/network.rules"] = g.of(["", "allow huggingface.co\n", "allow huggingface.co\nallow *.hf.co\n", "deny huggingface.co\n",
      "bogus line\n", "default ask\n", "allow HuggingFace.co:443\n"]);
    if (maybe(4)) f["home/.cache/jharness/models/laya-q8_0.gguf"] = "short";
    // The rules that let the made-up server through, unless the case is one of a refusal.
    if (!maybe(4) && !f["home/.jharness/network.rules"]?.startsWith("bogus")) f["home/.jharness/network.rules"] = (f["home/.jharness/network.rules"] ?? "")
      + `allow 127.0.0.1:${server.port}\n`;
  }
  return f;
}
const shipped = (n: string): string => { const f = join(root, "examples/.jharness/tools", n + ".json");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").replace(maybe(2) ? '"build"' : "\0", '"mine"') : TOOL(); };

// ---- Made-up command lines

const NAMES = ["--help", "-h", "-V", "--version", "--cwd", "--all", "--limit", "--type", "--agent", "--source", "--full", "--json", "--bodies", "--days",
  "--port", "-q", "--quiet", "--yes", "--url",
  "--offline", "-p", "--resume", "--fork", "--model", "--bogus", "--al", "--li", "-x", "-qh", "-hV", "-qx", "-hx", "--", "-", "-5", "--=", "---", "--max-cost"];
const VALUES = ["", "5", "0", "-1", "x", "+3", "1.5", "99999999999", "true", "false", "log", "a=b", "last", "host", "--all", "-V", "-q5", "main", "\x1bx", "é",
  "TRUE", "list", "tools", "two words"];
function odd(): string[] {
  const word = (): string => maybe(3) ? g.of(VALUES) : maybe(4) ? `${g.of(NAMES)}=${g.of(VALUES)}` : g.of(NAMES);
  // Without a subcommand only what ends at once: anything else would be a session.
  const sub = g.of(["log", "models", "tools", "usage", "view"]), before = maybe(3) ? some(2, word).filter(w => !["-p", "log", "tools", "list"].includes(w) &&
    !/^(--resume|--fork|-p|--model|--cwd|--agent$)/.test(w)) : [];
  // -qh= is a letter with nothing after its "=", which takes the next argument there: see product/differences.md.
  return [...before, sub, ...some(4, word)].filter(w => !/^-\w\w+=$/.test(w));
}
function args(kind: string): string[] {
  const id = (): string => maybe(8) ? g.of(["last", "s-", "s-2026", "a;b", "../x", "x".repeat(65), "none.jsonl", "", join(home, ".jharness/sessions")])
    : maybe(4) ? "last" : g.of([...bodyIds, "last"]).slice(0, maybe(3) ? 20 : undefined);
  switch (kind) {
    case "log": return ["log", ...maybe(5) ? [] : [id()], ...maybe(4) ? ["--full"] : [], ...maybe(3) ? ["--json"] : [], ...maybe(2) ? ["--bodies"] : [],
      ...maybe(4) ? ["--type", g.of(["model.", "x", "turn", ""])] : [], ...maybe(8) ? ["--type=loop."] : [],
      ...maybe(4) ? ["--agent", g.of(["main", "sub-1", "nope"])] : [], ...maybe(6) ? ["--source", g.of(["host", "guest", "Host"])] : [], ...maybe(4)
        ? ["--all"] : [], ...maybe(6) ? ["--limit", g.of(["1", "2", "0", "-3"])] : []];
    case "usage": return ["usage", ...maybe(2) ? [] : [id()], ...maybe(3) ? ["--json"] : [], ...maybe(3) ? ["--all"] : [], ...maybe(3)
      ? ["--days", g.of(["1", "2", "3650", "3651", "0"])] : []];
    case "tools": return ["tools", ...maybe(6) ? [] : [g.of(["list", "list", "show", "check", "reset", "update", "nope", "List"])], ...maybe(2)
      ? [g.of(["go", "npm", "mine", "maven", "theirs", "deno", "e\x1bvil", ""])] : []];
    case "models": return [...maybe(12) ? ["--offline"] : [], "models", ...maybe(8) ? [] : [g.of(["list", "pull", "pull", "pull", "remove", "get"])],
      ...maybe(6) ? [] : [g.of(["laya", "laya", "whisper-base-en", "Laya", "x\x1b"])], ...maybe(2) ? ["--yes"] : [],
      "--url", `http://127.0.0.1:${server.port}/${g.of(["short", "again", "moved", "lost", "404", "403", "500"])}`];
    default: return ["view", ...maybe(3) ? [] : [id()], ...maybe(3) ? ["-q"] : [], ...maybe(9) ? ["--port", g.of(["70000", "-1", "x"])] : []];
  }
}
function made(kind: string): Case {
  const f = files(kind), color = maybe(3), typed = kind === "models" ? g.of([null, "y\n", "n\n", "Y\r\n", "yes\n", "", " y \n"]) : null;
  const a = kind === "args" ? odd() : args(kind), at = ["--home", home, "--cwd", ws].slice(0, kind === "models" ? 2 : 4),
    sub = a.findIndex(x => ["log", "models", "tools", "usage", "view"].includes(x));
  // The places come with jharness itself or with the subcommand; with odd arguments always before them, as they may be told only once.
  return { kind, files: f, color, typed, args: kind === "args" || maybe(4) ? ["--home", home, "--cwd", ws, ...a]
    : [...a.slice(0, sub + 1), ...at, ...a.slice(sub + 1)] };
}

// ---- Both sides

interface Ran { code: number; out: string; err: string }
/** Nothing is asked of another machine: a download names this program's own server, and no prompt is sent. */
function onlyHere({ args, files }: Case): void {
  const text = [...args, ...Object.values(files)].join("\n"), url = args.lastIndexOf("--url");
  const far = [...text.matchAll(/https?:\/\/([^\s/"']*)/g)].map(m => m[1]!).filter(h => !/^127\.0\.0\.1(:\d+)?$/.test(h) && args.some(a => a.includes("//" + h)));
  if (far.length > 0) throw new Error("another machine's address: " + far.join());
  if (args.includes("models") && args.includes("pull") && !args.some(a => a.startsWith("--url=http://127.0.0.1:")) &&
    !args[url + 1]?.startsWith("http://127.0.0.1:")) throw new Error("a download without this program's address: " + args.join(" "));
  // After the subcommand these are only errors.
  const sub = args.findIndex(a => ["log", "models", "tools", "usage", "view"].includes(a));
  if (sub < 0 || args.slice(0, sub).some(a => /^(-p|--prompt|--model|--resume|--fork)/.test(a))) throw new Error("a session: " + args.join(" "));
}
const java = spawn("java", ["-Duser.home=" + user, "--enable-native-access=ALL-UNNAMED", "-cp", classes, "dev.jharness.cli.Runner"],
  { stdio: ["pipe", "pipe", fs.openSync(join(out, "java.err"), "w")], env: { PATH: process.env["PATH"]!, LC_ALL: "C.UTF-8", TZ: process.env["TZ"]!, OWN_HOME: user } });
const answers = (async function* () { let t = ""; for await (const b of java.stdout!.setEncoding("utf8")) { t += b as string;
  for (let i; (i = t.indexOf("\n")) >= 0; t = t.slice(i + 1)) yield t.slice(0, i); } })();
const original = async (c: Case): Promise<Ran> => { onlyHere(c); java.stdin!.write(JSON.stringify(c) + "\n"); const { value, done } = await answers.next();
  if (done) throw new Error("the original ended; see java.err"); return JSON.parse(value) as Ran; };
async function port({ args, color, typed }: Case): Promise<Ran> {
  let o = "", e = "";
  const end = new AbortController();
  const code = await run(args, { out: { write: t => { o += t; }, flushed: async () => {} }, err: { write: t => { e += t; }, flushed: async () => {} }, color,
    subcommand: { ask: typed === null ? null : async q => { o += q; return typed; }, ended: () => end.signal, viewing: () =>
      { setTimeout(() => end.abort(), 50); } } });
  return { code, out: utf8(o).toString(), err: utf8(e).toString() };
}
const same = (s: string): string => s.replace(/^jharness \d+\.\d+\.\d+\S*$/gm, "jharness <version>").replace(/127\.0\.0\.1:\d+\/\?t=[\w-]+/g, "<address>").replaceAll(String(server.port), "<port>");
/** A failure in the system's words, which another runtime chooses. */
const system = (s: string): string => s.replace(/^(jharness \w+: )(java\.\S*Exception: |E[A-Z]+: ).*$/gm, "$1<system>");
function left(): Record<string, string> {
  const all: Record<string, string> = {};
  for (const d of ["home", "user", "ws"]) for (const f of fs.existsSync(join(tree, d))
    ? (fs.readdirSync(join(tree, d), { recursive: true }) as string[]).sort() : []) {
    const at = join(tree, d, f), s = fs.lstatSync(at), name = `${d}/${f}`.replace(/\bs-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-f]{4}(?=\.jsonl$)/,
      id => bodyIds.includes(id) ? id : "<session>");
    // What both logged: the types and bodies, without times and ids.
    all[name] = `${(s.mode & 0o777).toString(8)} ${s.isDirectory() ? "folder" : same(fs.readFileSync(at, "utf8")).replace(/"(id|ts|session)":"[^"]*"/g,
      '"$1":""').replace(/"(durationMs|port)":\d+/g, '"$1":0').replace(/^.*the request came without proxy credentials.*\n/gm, "")}`;
  }
  return all;
}
function build(c: Case): void {
  fs.rmSync(tree, { recursive: true, force: true });
  for (const d of [home, ws, user]) fs.mkdirSync(d, { recursive: true });
  for (const [i, [p, t]] of Object.entries(c.files).entries()) {
    fs.mkdirSync(dirname(join(tree, p)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(join(tree, p), t, { mode: 0o600 });
    // Sessions that started in the same second are in the order of their last write.
    fs.utimesSync(join(tree, p), 1_700_000_000 + i % 3, 1_700_000_000 + i % 3);
  }
}
const COUNTS: Readonly<Record<string, number>> = { args: 1500, log: 700, usage: 500, tools: 400, models: 150, view: 40 };
let differ = 0;
for (const [kind, n] of Object.entries(COUNTS)) {
  if (only !== "" && only !== kind) continue;
  let bad = 0;
  const codes = new Map<number, number>(), count = Math.ceil(n * Number(size));
  for (let i = 0; i < count; i++) {
    const c = made(kind);
    build(c);
    const a = await original(c), aLeft = left();
    build(c);
    const b = await port(c), bLeft = left();
    codes.set(a.code, (codes.get(a.code) ?? 0) + 1);
    const pairs: [string, string, string][] = [["code", String(a.code), String(b.code)], ["out", same(a.out), same(b.out)],
      ["err", system(same(a.err)), system(same(b.err))],
      ...[...new Set([...Object.keys(aLeft), ...Object.keys(bLeft)])].map((f): [string, string, string] => [f, aLeft[f] ?? "(none)", bLeft[f] ?? "(none)"])];
    const wrong = pairs.filter(([, x, y]) => x !== y);
    if (wrong.length === 0) continue;
    if (++bad <= Number(process.env["SHOW"] ?? 5)) for (const [what, x, y] of wrong.slice(0, 3)) {
      const xs = x.split("\n"), ys = y.split("\n"), at = xs.findIndex((l, i) => l !== ys[i]), j = at < 0 ? xs.length : at;
      console.log(`${kind} ${i}: ${JSON.stringify(c.args.slice(0))}\n  ${what}, line ${j + 1}\n  - ${JSON.stringify(xs[j])?.slice(0,
        700)}\n  + ${JSON.stringify(ys[j])?.slice(0, 700)}`);
    }
  }
  differ += bad;
  console.log(`${kind}: ${count} asked, ${bad} differ; exit codes ${[...codes].sort(([a], [b]) => a - b).map(([k, v]) => `${k}: ${v}`).join(", ")}`);
}
java.stdin!.end();
await server.stop(true);
fs.rmSync(tree, { recursive: true, force: true });
process.exit(differ === 0 ? 0 : 1);
