// Asks this port and JHarness's own Java classes the same random questions about tool definitions, the requests they take and what goes with them.
// compare/process/run.sh runs both sides and compares them.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import { atOnce } from "../../src/events/slices.ts";
import { BuildOperations, javaToolOptions, keychainHint, mavenSettings, property } from "../../src/process/buildoperations.ts";
import { Executable } from "../../src/process/executables.ts";
import { calibrationRequest, lastLines, signalName } from "../../src/process/modelhelper.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { policy, ProxyRoute } from "../../src/process/policy.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { requirementsError, yarnPlugins } from "../../src/process/projectchecks.ts";
import { reviewBudget } from "../../src/process/reviewbudget.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { DefinitionError, describe, parse, type ToolDefinition } from "../../src/process/tooldefinition.ts";
import * as T from "../../src/process/tooldefinitions.ts";
import { PathError, Workspace } from "../../src/security/workspace.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { Gen } from "../../test/support/gen.ts";

const [given = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(given, { recursive: true });
const out = realpathSync(given), work = join(out, "tree"), ws = join(work, "ws"), home = join(work, "home");
rmSync(work, { recursive: true, force: true });
for (const d of [ws, home, join(work, "tmp")]) mkdirSync(d, { recursive: true });
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i)), chance = (one: number): boolean => g.below(one) === 0;
const questions: unknown[] = [], what: string[] = [], answers: unknown[] = [], counts = new Map<string, [number, number]>();
function ask(q: { kind: string }, answer: unknown): void {
  const c = counts.get(q.kind) ?? [0, 0], s = JSON.stringify(answer);
  counts.set(q.kind, [c[0] + 1, c[1] + (s.includes("refused: ") ? 1 : 0)]);
  questions.push(q);
  const { text, ...rest } = q as { kind: string; text?: string };
  what.push(JSON.stringify({ ...rest, text }).slice(0, 1500));
  answers.push(answer);
}
async function tried(f: () => unknown): Promise<unknown> {
  try { return await f(); }
  catch (e) { if (e instanceof OperationException || e instanceof PathError || e instanceof DefinitionError) return "refused: " + e.message; return "error: "
    + (e as Error).message; }
}

// ---- Definitions with mistakes ----

const ALL = T.DEFAULTS.map(n => [n, T.defaultText(n)] as const);
const OWN = {
  description: "Mine", executable: "mytool", wrapper: { file: "w/run", checksum: "w/sums.properties" }, proxy: "env", javaHome: true,
    env: { A: "1", CACHE: "~/.cache/mine" }, writable: ["~/.cache/mine"], reads: ["~/.config/mine.yml", ".env"], loopback: "macos",
  args: ["--quiet"], offline: { args: ["--offline"], env: { OFF: "1" } }, folder: { description: "Where" }, checks: ["yarn-plugins"],
    conflicts: [["flag", "num"]],
  operations: { run: { args: ["run", "{flag}", "{num}", "--m={mode}", "{text}{more}", "{dir}"], serves: "num", userTemp: true }, other: { args: ["{text}"] } },
  fields: { flag: { type: "flag", args: ["-f"] }, num: { type: "integer", min: 2000, max: 3000, default: 2500, args: ["-n", "{}"] },
    mode: { type: "enum", values: { a: ["x"], b: ["y"] }, default: "a" }, text: { type: "string", pattern: "[a-z -]{1,20}", description: "Some text" },
    more: { type: "string", pattern: ".{0,5}", args: ["@{}"] }, dir: { type: "folder" } },
};
const VALUES: unknown[] = ["", " ", "x", "~/x", "~/", "~/../x", "~/.ssh/x", "~/.JHARNESS/x", "~/a//b", "~/a/./b", "~/Library/Keychains/x", "a/../b", "/abs",
  "../x", "{x}", "{flag}", "{}", "{proxySettings}", "{folder}", "-x", "a\0b", "a\\b", "é", "[a", "a{b", "**/x", ".git", ".git/x", "sh", "node", "env", "go",
  0, 1, -1, 1.5, 80, 1024, 65535, 65536, 1e10, 2 ** 53, true, false, null, [], {}, [""], ["x"], ["{}"], ["{flag}"], [1], [["a", "b"]], [["flag"]],
    [["flag", "nope"]], { a: 1 }, { args: ["x"] }, { args: [] }, { type: "flag", args: ["-a"] }, { type: "string" }, { type: "string", pattern: "a" },
    { type: "string", pattern: "(" },
  { type: "integer", min: 5, max: 1 }, { type: "enum", values: {} }, { type: "enum", values: { "-x": ["a"] } }, { type: "folder" }, { type: "nope" },
    "maven-settings", "java-options", "npm", "yarn", "pnpm", "env", "none", "macos", "linux", "npm-script", "pip-requirements", "yarn-plugins", "user",
    "string", "STRING", "x".repeat(301), "x".repeat(4097)];
const KEYS = ["description", "executable", "wrapper", "file", "checksum", "proxy", "javaHome", "env", "writable", "reads", "loopback", "args", "offline",
  "folder", "checks", "conflicts", "operations", "fields", "type", "pattern", "default", "min", "max", "values", "required", "check", "serves", "userTemp",
  "disabled", "x", "flag", "num",
  "text", "PATH", "HTTPS_PROXY", "LD_PRELOAD", "npm_config_proxy", "A-B", "a b", "constructor", "__proto__", "-x", "Args", "op", "timeoutMs"];
type Node = Record<string, unknown> | unknown[];
/** One change somewhere in it. */
function changed(root: Node): void {
  let at = root;
  for (;;) {
    const keys = Object.keys(at), into = keys.filter(x => typeof (at as Record<string, unknown>)[x] === "object"
      && (at as Record<string, unknown>)[x] !== null);
    if (into.length > 0 && !chance(3)) { at = (at as Record<string, Node>)[g.of(into)]!; continue; }
    const set = (x: string, v: unknown): void => { Object.defineProperty(at, x, { value: v, enumerable: true, configurable: true, writable: true }); };
    const copy = (v: unknown): unknown => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    if (Array.isArray(at)) {
      const i = g.below(at.length + 1);
      if (chance(3)) at.splice(i, 1); else at.splice(i, g.below(2), copy(chance(4) && at.length > 0 ? g.of(at) : g.of(VALUES)));
    } else if (keys.length > 0 && !chance(4)) {
      const x = g.of(keys), kind = g.below(4);
      if (kind === 0) delete at[x];
      else if (kind === 1) { const v = at[x]; delete at[x]; set(g.of(KEYS), v); }
      else set(x, copy(g.of(VALUES)));
    } else set(g.of(KEYS), copy(g.of(VALUES)));
    return;
  }
}
const damaged = (s: string): string => { const i = g.below(s.length + 1); return s.slice(0, i)
  + g.of(["", "{", "}", "[", "]", ",", "\"", ":", "1", "\\", "\\u00", "tru", "\0", "\n", "é", "//"]) + s.slice(i + g.below(3)); };
const obj = (m: ReadonlyMap<string, unknown>): unknown[] => [...m];
const all = (d: ToolDefinition): unknown => [write(describe(d)), d.name, d.executable, d.wrapper && [d.wrapper.file, d.wrapper.checksum], d.proxy, d.javaHome,
  obj(d.env), d.writable, d.reads, d.loopback, d.args, d.offlineArgs, obj(d.offlineEnv), obj(d.operations), d.conflicts, d.checks, d.disabled ?? false,
  [...d.fields.values()].map(f => [f.name, f.type, f.args, f.check])];
let unsupported = 0;
const good: { name: string; text: string; source: "user" | "project" }[] = ALL.map(([name, text]) => ({ name, text, source: "user" }));
async function definition(name: string, text: string, source: "user" | "project"): Promise<void> {
  const a = await tried(() => all(parse(name, text, source, "f.json", "h")));
  if (typeof a === "string" && a.includes("which JHarness doesn't take")) { unsupported++; return; }
  if (typeof a !== "string" && !text.includes("\"disabled\"")) good.push({ name, text, source });
  ask({ kind: "definition", name, text, source } as { kind: string }, a);
}
for (let i = 0; i < 40_000 * k; i++) {
  const [name, text] = chance(3) ? g.of(ALL) : ["mine", JSON.stringify(OWN)] as const, d = JSON.parse(text) as Record<string, unknown>;
  if (chance(4)) for (const x of ["wrapper", "writable", "reads", "loopback"]) delete d[x];
  for (let n = g.below(4); n > 0; n--) changed(d);
  let s = JSON.stringify(d);
  if (chance(8)) s = damaged(s);
  await definition(chance(50) ? g.of(["Mine", "", "a b", "-x", "x".repeat(70)]) : name, s, chance(3) ? "project" : "user");
}

// ---- Requests ----

const put = (p: string, text: string): void => { mkdirSync(P.parent(join(ws, p))!, { recursive: true }); writeFileSync(join(ws, p), text); };
put("package.json", JSON.stringify({ scripts: { test: "x", lint: "y", "a:b": "z", constructor: "c" } }));
put("web/package.json", "{\"scripts\": [1]}");
put("bad/package.json", "{\"scripts\": {");
put("requirements.txt", "six==1.0\n");
put("web/requirements.txt", "-e .\n");
put("api/x/y.txt", "");
put("mvnw", "");
put("yarnish/.yarnrc.yml", "plugins:\n - x\n");
for (const d of [".git/hooks", ".jharness", "-dash", "core"]) mkdirSync(join(ws, d), { recursive: true });
symlinkSync("api", join(ws, "to-api"));
symlinkSync("/usr", join(ws, "to-usr"));
const route = new ProxyRoute(4321, "/none/p.sock", "u", "p<&\">"), workspace = new Workspace(ws), bus = new EventBus("s"),
  box = await ChildSandbox.detect(policy(ws, join(work, "tmp"), []));
const runner = new ProcessRunner(bus, () => ({ agent: "main", turn: 1 }), 30_000, box);
const ops = (d: ToolDefinition, offline: boolean): BuildOperations => new BuildOperations({
  runner, workspace, timeouts: Timeouts.DEFAULTS, trusted: true, home, offline, javaHome: "/usr",
    onPath: new Map([[d.name, new Executable(d.executable, "/opt/bin/" + d.executable)]]),
    tools: { tools: new Map([[d.name, d]]), errors: new Map(), project: [] },
});
const FIELD_VALUES: unknown[] = [true, false, null, "", "a", "a b", "-x", ".", "./", "api", "api/x", "./api", "to-api", "to-usr", "..", "../ws", ".git",
  ".git/hooks", ".jharness", "-dash", "core", "web", "bad", "yarnish", "nope", "mvnw", "/etc", ws, ws + "/api", "lint", "test", "a:b", "constructor",
  "requirements.txt", "missing.txt",
  1, 3, 2, 2500, 8080, 8081, 5180, 1.5, 1e12, "3", [], {}, ["x"], "AppTest#x", ":app", "dev,!ci", "1C", "zod", "@types/node", "^3", "latest", ">=2,<3", "./...",
    "é", "x".repeat(250), "a\n"];
const kinds = new Map<string, BuildOperations>();
for (let i = 0; i < 40_000 * k; i++) {
  const q = chance(2) ? g.of(good) : good[g.below(ALL.length)]!, d = parse(q.name, q.text, q.source, "f.json", "h"), offline = chance(3),
    names = [...d.fields.keys(), "folder"], op = chance(20) ? g.of<unknown>(["nope", "", 1, null, "constructor"]) : g.of([...d.operations.keys()]);
  const req: Fields = { op }, mine = typeof op === "string" && d.operations.has(op)
    ? d.operations.get(op)!.flatMap(a => Array.from(a.matchAll(/\{([a-zA-Z0-9_]+)\}/g), m => m[1]!)) : names;
  for (let n = g.below(4); n > 0; n--) {
    const f = chance(12) ? g.of([...names, "args", "timeoutMs", "constructor"]) : g.of([...mine, "folder"]), t = d.fields.get(f);
    req[f] = t && !chance(3) ? t.type === "flag" ? true : t.type === "integer" ? Number(t.min) + g.below(3) : t.type === "enum" ? g.of([...t.values.keys()])
      : g.of(FIELD_VALUES) : f === "timeoutMs" ? g.of<unknown>([1, 0, 600_000, 600_001, 1.5, "5", null]) : g.of(FIELD_VALUES);
  }
  const settings = chance(2) ? "/s.xml" : null, key = JSON.stringify([q, offline]), o = kinds.get(key) ?? ops(d, offline), fromModel: string[] = [];
  kinds.set(key, o);
  ask({ kind: "request", ...q, offline, req, settings } as { kind: string }, [
    await tried(() => o.check(d.name, req).then(() => "ok")), await tried(() => o.args(d.name, req, settings, fromModel)), fromModel,
      await tried(() => o.summary(d.name, req)), await tried(() => write(o.detail(d.name, req))), await tried(() => o.port(d.name, req)),
    await tried(() => o.serving(d.name, req)), await tried(() => o.dir(d, req)),
      await tried(() => Object.entries(o.env(d, o.executable(d), route, "/t")).sort(([a], [b]) => a < b ? -1 : 1)), o.caches(d),
      [o.reads(d).home, o.reads(d).workspace], o.list(),
  ]);
}

// ---- Hints ----

const SAID = ["read-only file system", "Permission denied", "EPERM: operation not permitted, open", "Failed to create directory", "~/.npmrc", home + "/.npmrc",
  home + "/.m2/settings.xml", "~/.jharness/secrets", ".env", "keychain", "Keyring", "SecItemCopyMatching failed: -25291", "fatal: failed to get: -50", "errSec",
  "ok", "é", "\n", " ", "x"];
const maven = ops(T.defaults().tools.get("maven")!, false);
for (let i = 0; i < 4000 * k; i++) {
  const output = times(1 + g.below(4), () => g.of(SAID)).join(g.of([" ", "\n", ""])), exitCode = g.of([0, 1, 1, 1, -1]), unlisted = chance(4) ? ["/opt/x"] : [],
    mac = chance(2), r = { exitCode, output, truncated: false, full: output, fullTruncated: false, timedOut: chance(9), durationMs: 5, unlisted };
  ask({ kind: "hint", output, exitCode, unlisted, mac, timedOut: r.timedOut } as { kind: string },
    [await maven.hint("maven", r, mac ? "seatbelt" : "bubblewrap"), keychainHint("t", r, mac ? "seatbelt" : "bubblewrap"), await maven.toJson("maven", r)]);
}

// ---- Files of projects ----

const REQ = ["six", "a-b", "x.y", "Django", "_", "-", ".", "[", "]", ",", "==", ">=", "~=", "!=", "===", "<", "1.0", "2.*", "1!2", " ", "  ", "\t", ";",
  "python_version", "'3'", "\"3\"", "and", "or", "(", ")", "not in", "#", " # c", "\\\n", "\n", "\n", "\n", "\r", "\u2028", "\x0b", "\x85", "--hash=sha256:"
  + "ab".repeat(32), " --hash=sha256:ab",
  "-e", "-r x", "@", "http://x", "/", "é", "\u00a0", "\ufeff", "%", "${X}", "\\"];
/** Nearly right ones. */
const requirement = (): string => {
  const hash = (): string => `${g.of([" ", "  ", "\t", " \\\n  ", ""])}--hash=${g.of(["sha256", "sha256", "sha384", "sha512", "md5"])}:${"aB".repeat(g.of([32, 32, 48, 64, 31, 65]))}`;
  return g.of(["six", "zope.interface", "a_b-c", "-x", "x-", "é"]) + g.of(["", "", " ", "[a]", "[a, b-c]", "[]"]) + g.of(["", "==1.0", " >=1, <2", "(>1)", "==1.*", "== 1", "=1"])
    + g.of(["", "", "; python_version < '3.8'", " ; os_name == \"nt\" and extra == 'x'", ";"]) + times(g.below(4), hash).join("") + g.of(["", "", " ", " # why", "#x", " x"]);
};
for (let i = 0; i < 20_000 * k; i++) {
  const text = times(1 + g.below(3), requirement).join("\n");
  ask({ kind: "requirements", text } as { kind: string }, atOnce(requirementsError(text)));
}
for (let i = 0; i < 40_000 * k; i++) { const text = times(g.below(12), () => g.of(REQ)).join("");
  ask({ kind: "requirements", text } as { kind: string }, atOnce(requirementsError(text))); }
const YAML = ["plugins", "\"plugins\"", "'plugins'", "\"plugins'", ":", " :", " ", "\t", "\n", "\r", "\u2028", "\x85", "\x0c", "a: 1", "  ", "- x", "?", "#",
  "x", "\u00a0", "{"];
const yarns = join(work, "yarns");
mkdirSync(yarns);
for (let i = 0; i < 3000 * k; i++) {
  const at = "y" + i, text = times(g.below(8), () => g.of(YAML)).join("");
  put("../yarns/" + at + "/.yarnrc.yml", text);
  ask({ kind: "yarn", at, text } as { kind: string }, await tried(() => { yarnPlugins(new Workspace(yarns), join(yarns, at)); return "ok"; }));
}
const PROPS = ["a", "key", "=", ":", " ", "\t", "\f", "\n", "\n", "\r", "\r\n", "#", "!", "\\", "\\\n", "\\\r\n", "\\u0061", "\\u00zz", "\\u", "\\t", "\\=",
  "\\:", "\\ ", "\\k", "key=1", "\nkey: 2", "é"];
for (let i = 0; i < 30_000 * k; i++) {
  const text = times(g.below(14), () => g.of(PROPS)).join("");
  ask({ kind: "property", text } as { kind: string },
    await tried(() => ["key", "a", ""].map(n => { try { return property(text, n); } catch { return "malformed"; } })));
}

// ---- The user's folder of tools ----

const tmp = mkdtempSync(join(tmpdir(), "bjh-tools-"));
for (let i = 0; i < 1500 * k; i++) {
  const [name] = g.of(ALL), at = join(tmp, String(i)), d = JSON.parse(T.defaultText(name)) as { operations: Record<string, unknown>; fields: Record<string,
    unknown> };
  for (const part of [d.operations, d.fields]) for (const x of Object.keys(part ?? {})) if (chance(5)) delete part[x];
  for (let n = g.below(3); n > 0; n--) changed(d as Node as Record<string, unknown>);
  const text = chance(8) ? T.defaultText(name) : chance(20) ? damaged(JSON.stringify(d)) : JSON.stringify(d, null, chance(2) ? 2 : 0), missing = chance(20);
  mkdirSync(join(at, ".jharness/tools"), { recursive: true });
  const file = join(at, ".jharness/tools", name + ".json");
  if (!missing) writeFileSync(file, text);
  const lines = await tried(() => T.updateLines(T.updates(at))), again = await tried(() => T.updateLines(T.updates(at)));
  const u = await tried(() => { const { added, replaced, error } = T.update(at, name); return [added, replaced, error]; });
  if (JSON.stringify(u).includes("which JHarness doesn't take")) { unsupported++; continue; }
  ask({ kind: "update", name, text: missing ? null : text } as { kind: string }, [lines, again, u, await tried(() => readFileSync(file, "utf8"))]);
}
rmSync(tmp, { recursive: true });

// Where paths through links lead, and which reads entries lie where a process may write.
const NAMES = ["a", "b", "c", ".cache", "d"];
for (let i = 0; i < 300 * k; i++) {
  const at = join(home, "h" + i, "home"); // a link with .. stays in this one
  mkdirSync(at, { recursive: true });
  const some = (): string => times(1 + g.below(3), () => g.of(NAMES)).join("/");
  for (let n = 0; n < 7; n++) {
    const p = join(at, some());
    try { if (chance(2)) mkdirSync(p, { recursive: true });
      else { mkdirSync(P.parent(p)!, { recursive: true }); symlinkSync(chance(3) ? some() : chance(3) ? "../" + some() : join(at, some()), p);
      } } catch { /* something is there */ }
  }
  for (let n = 0; n < 12; n++) {
    const p = join(at, some()), reads = "~/" + some(), writes = times(1 + g.below(2), j => ({ who: "w" + j, folder: "~/" + some() })),
      d = parse("r", JSON.stringify({ executable: "x", proxy: "none", reads: [reads], operations: { x: { args: ["x"] } } }), "user", "f", "h");
    ask({ kind: "place", home: at, p, reads, writes } as { kind: string }, [await tried(() => T.forms(p)), await tried(() => T.readsConflict(d, at, writes))]);
  }
}

// ---- The model helper ----

for (let i = 0; i < 4000 * k; i++) {
  const s = g.below(4000), l = chance(5) ? null : g.below(8000),
    stderr = times(g.below(9), () => g.of(["x", " ", "\n", "\r", "\n\n", "y".repeat(299), "z".repeat(320), "é", "\u00a0", "\u2003"])).join(""),
    b = reviewBudget(s, l), code = g.below(220) - 5, chars = g.below(500);
  ask({ kind: "helper", short: s, long: l ?? -1, stderr, code, chars } as { kind: string },
    [b.chars, b.reached, b.fixedMs, lastLines(stderr), signalName(code), calibrationRequest(chars)]);
}
ask({ kind: "proxy" }, [javaToolOptions(route, "/t"), mavenSettings(route)]);

writeFileSync(join(out, "questions.json"), JSON.stringify({ ws, home, tmp: join(work, "tmp"), questions }));
writeFileSync(join(out, "bun"), answers.map(a => JSON.stringify(a)).join("\n") + "\n");
writeFileSync(join(out, "what"), what.join("\n") + "\n");
console.log([...counts].map(([kind, [asked, refused]]) => `${asked} ${kind} (${refused} refused)`).join(", ")
  + `; ${unsupported} definitions whose pattern isn't taken here`);
process.exit(0);
