// Asks this port's api and the original's own HostApi the same random sessions: a made workspace, a scripted gate that may change the workspace while it
// decides, scripted hooks, and calls with good, wrong and odd arguments in any order. Compared are each result and error, what the gate and the hooks were
// asked, every event, and the workspace afterwards and after /undo. compare/api/run.sh runs both sides.
import * as fs from "node:fs";
import { dirname, join, relative } from "node:path";
import type { McpSettings } from "../../src/config/mcpsettings.ts";
import { parse as parseSettings } from "../../src/config/settings.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { DEFAULTS as HTTP } from "../../src/config/httpsettings.ts";
import { Clock } from "../../src/engine/engine.ts";
import { EventBus, type Origin } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { Checkpoints, message } from "../../src/host/checkpoints.ts";
import { hostApi, METHODS } from "../../src/host/hostapi.ts";
import type { Planning } from "../../src/host/planning.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { McpServers } from "../../src/mcp/mcpservers.ts";
import { parse as parseAddress } from "../../src/net/address.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { useProxy } from "../../src/net/httpclient.ts";
import { HttpOperations } from "../../src/net/httpoperations.ts";
import { empty, parse as parseRules } from "../../src/net/networkrules.ts";
import { selfBridgeCommand } from "../../src/process/bridge.ts";
import { forges } from "../../src/net/forges.ts";
import { BuildOperations, findOnPath } from "../../src/process/buildoperations.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { GitOperations } from "../../src/process/gitoperations.ts";
import { ProxyRoute, sessionPolicy } from "../../src/process/policy.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { search } from "../../src/process/search.ts";
import * as Tools from "../../src/process/tooldefinitions.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import type { Operation } from "../../src/security/operation.ts";
import { Caller, type PermissionGate } from "../../src/security/permissions.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { settings } from "../../test/lsp/help.ts";
import { Gen } from "../../test/support/gen.ts";
import { GIT } from "../../test/support/git.ts";

const [given = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
fs.mkdirSync(given, { recursive: true });
/** Short for rg, which waits for a pipe that nobody writes to. */
const TIMEOUTS = { ...Timeouts.DEFAULTS, rg: 700 };
const SITE = "http://site.test:" + fs.readFileSync(join(given, "port"), "utf8");
const out = fs.realpathSync(given), base = join(out, "tree"), ws = join(base, "ws");
interface Step { do: string; at?: string; text?: string; size?: number; n?: number; to?: string; bits?: string; latin1?: true; args?: string[] }
interface Session {
  kind: string; base: string; agent: string; home: string; make: Step[]; mounts: string[]; deny: string[]; gate: { allow: boolean; by?: string;
    then?: Step[] }[]; hooks?: (string | null)[];
  /** What someone else does right after a file was saved for /undo, which is right before it is changed. */
  onSaved?: Record<string, Step[]>;
  /** The MCP servers' settings. */
  mcp?: string;
  /** Both sides must differ here: what the original's lines must say, which does something else than the question showed, and ours, which refuse it. */
  expect?: { java: string; bun: string };
  precheck?: boolean; has: string[]; walks?: boolean; servers?: string; calls: (string | null)[][];
}

// ---- The world, as Answers.java makes it too ----

function wipe(p: string): void {
  if (!fs.lstatSync(p, { throwIfNoEntry: false })) return;
  if (fs.lstatSync(p).isDirectory()) fs.chmodSync(p, 0o700);
  if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) wipe(join(p, n));
  if (fs.lstatSync(p).isDirectory()) fs.rmdirSync(p); else fs.unlinkSync(p);
}
const exec = (cwd: string, cmd: string[]): void => void Bun.spawnSync(cmd, { cwd, env: {
  PATH: "/usr/bin:/bin", HOME: "/nonexistent", LC_ALL: "C.UTF-8", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } });
function make(s: Step): void {
  const p = join(base, s.at ?? "");
  switch (s.do) {
    case "dir": fs.mkdirSync(p, { recursive: true }); break;
    // A pipe would be waited on for ever.
    case "file": if (fs.statSync(p, { throwIfNoEntry: false })?.isFIFO()) return; fs.mkdirSync(dirname(p), { recursive: true }); fs.writeFileSync(p,
      s.size !== undefined ? Buffer.alloc(s.size) : Buffer.from(s.text!, s.latin1 ? "latin1" : "utf8")); break;
    case "appears": if (!fs.existsSync(p)) fs.writeFileSync(p, s.text!); break;
    case "many": fs.mkdirSync(p, { recursive: true }); for (let i = 0; i < s.n!; i++) fs.writeFileSync(join(p, "f" + i), "x"); break;
    case "link": fs.symlinkSync(s.to!, p); break;
    case "hard": fs.linkSync(join(base, s.to!), p); break;
    case "fifo": exec(base, ["/usr/bin/mkfifo", p]); break;
    case "rm": wipe(p); break;
    // As Java moves: no folder that may not be written, and one replaces a file.
    case "mv": {
      const to = join(base, s.to!), old = fs.lstatSync(to, { throwIfNoEntry: false });
      if (fs.lstatSync(p).isDirectory()) {
        fs.accessSync(p, fs.constants.W_OK);
        if (old && !old.isDirectory()) fs.unlinkSync(to);
      }
      fs.renameSync(p, to);
      break;
    }
    case "chmod": fs.chmodSync(p, [...s.bits!].reduce((n, c, i) => c === "-" ? n : n | 1 << 8 - i, 0)); break;
    case "git": exec(ws, [GIT.path, ...s.args!]); break;
  }
}
function tried(steps: readonly Step[]): void { for (const s of steps) try { make(s); } catch { /* not there any more, or already: the same on both sides */ } }
function snapshot(what: string): string {
  const lines = [what];
  const look = (d: string): void => {
    for (const n of fs.readdirSync(d).sort((a, b) => join(d, a) < join(d, b) ? -1 : 1)) {
      const p = join(d, n), rel = relative(base, p), s = fs.lstatSync(p);
      if (rel === "ws/.git" || rel === "tmp" || rel.endsWith(".jharness/checkpoints") || rel.endsWith("__pycache__")) continue;
      const bits = [...Array(9)].map((_, i) => s.mode >> 8 - i & 1 ? "rwx"[i % 3] : "-").join("");
      let open = true;
      try { fs.accessSync(p, fs.constants.R_OK); } catch { open = false; }
      lines.push(`${rel} ${s.isSymbolicLink() ? "-> " + fs.readlinkSync(p) : s.isDirectory() ? "folder" : !s.isFile() ? "other"
        : `${bits} ${open ? new Bun.CryptoHasher("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 6) : "closed"}`}`);
      if (s.isDirectory() && open) look(p);
    }
  };
  look(base);
  return lines.join("\n");
}

// ---- One session here ----

/** One proxy of ours for all sessions, to the server that run.sh started. */
const net = await (async () => {
  const folder = fs.mkdtempSync(join(process.env["COMPARE_NET"]!, "b"));
  const proxy = await EgressProxy.start({
    rules: () => ({ general: parseRules("default deny\nallow site.test\n", "general"), project: empty("none"), trusted: true }), prompter: null,
    bus: new EventBus("s-net"), origin: () => ({ agent: "main", turn: 1 }), projectRules: join(folder, "project"),
    resolve: async h => [parseAddress(h === "site.test" ? "127.0.0.1" : "93.184.216.34")!],
  });
  await proxy.serveUnix(join(folder, "s"));
  useProxy(proxy.address, proxy.credentials);
  return new ProxyRoute(proxy.address.port, join(folder, "s"), proxy.credentials.user, proxy.credentials.password);
})();
const mcpSettings = (text: string): McpSettings => parseSettings(text, "test").mcp;

const boxes = new Map<string, ChildSandbox>();
async function answers(q: Session): Promise<string[]> {
  const said: string[] = [], home = join(base, q.home), has = (what: string): boolean => q.has.includes(what);
  for (const d of ["ws", "home", "mount", "outside", "tmp"]) { wipe(join(base, d)); fs.mkdirSync(join(base, d), { recursive: true }); }
  tried(q.make);
  fs.mkdirSync(join(home, ".jharness"), { recursive: true });
  const bus = new EventBus("s-compare"), turn = 3, origin = (): Origin => ({ agent: q.agent, turn }), w = new Workspace(ws);
  const files = new FilePolicy(w, { mounts: q.mounts.map(m => join(base, m)), deny: q.deny, home });
  let box = boxes.get(home);
  if (!box) boxes.set(home, box = await ChildSandbox.detect(sessionPolicy(ws, join(base, "tmp"), home)));
  if (!box.available) throw new Error(box.reason ?? "no sandbox");
  const runner = new ProcessRunner(bus, origin, 30_000, box.withProxy(net, process.platform === "linux" ? selfBridgeCommand() : [])),
    checkpoints = has("checkpoints")
    ? new Checkpoints(join(home, ".jharness/checkpoints/s"), ws, bus, origin) : null;
  let builds: BuildOperations | null = null;
  if (has("builds")) {
    const tools = await Tools.load(home, ws, null);
    builds = new BuildOperations({ runner, workspace: w, timeouts: Timeouts.DEFAULTS, trusted: true, tools, onPath: findOnPath(tools, ws), home });
  }
  const lsp = q.servers === undefined ? null : new LanguageServers({
    settings: settings((JSON.parse(q.servers) as { languageServers: Fields }).languageServers), runner, workspace: ws, home, trusted: true, bus, origin,
      readable: p => files.readsPlain(p),
  });
  const mcp = has("mcp") ? await McpServers.start(mcpSettings(q.mcp!), { runner, workspace: ws, home, secrets: () => null }, bus, origin) : null;
  bus.subscribe(e => { if (e.type === "checkpoint.saved") tried(q.onSaved?.[e.body["path"] as string] ?? []); });
  let over = false;
  const shown = ({ type, body }: { type: string; body: Fields }): boolean => !over && (type.startsWith("process.")
    ? /^(python3|tw)$/.test(String(body["executable"])) && !write(body).includes("fake_") : !/^(lsp\.|mcp\.(stopped|connected)$)/.test(type));
  bus.subscribe(e => { if (shown(e)) said.push(`! ${e.agent} ${e.turn} ${e.source} ${e.type} ${write(e.body)}`); });
  let asked = 0, hooked = 0;
  const gate: PermissionGate = {
    async decide(op: Operation) {
      const a = q.gate[asked++ % q.gate.length]!;
      said.push(`asked ${Caller.current()} ${op.api} ${op.kind} ${op.summary} ${op.detail === null ? "null" : write(op.detail)}`);
      tried(a.then ?? []);
      for (const s of a.then ?? []) {
        if (s.do === "tools") builds!.useTools(await Tools.load(home, ws, null));
        else if (s.do === "mcp") await mcp!.reload(mcpSettings(q.mcp!), mcpSettings(s.text!));
      }
      return { allowed: a.allow, reason: a.allow ? "yes" : "no", by: a.by ?? null };
    },
    precheck: op => q.precheck ? { allowed: false, reason: "prechecked " + op.api, by: null } : null,
  };
  const changed = (what: string, json: string | null): Fields => {
    if (json?.includes("bad")) throw new RangeError("a bad " + what);
    return { summary: "change a " + what, path: "p/" + what, scope: "project", text: String(json) };
  };
  const applied = (what: string, a: Fields): string => {
    said.push(`applied ${what} ${write(a)} as ${Caller.current()}`);
    if (String(a["text"]).includes("fails")) throw new RangeError(what + " failed");
    return `{"done":"${what}"}`;
  };
  const planning: Planning = {
    todos: (agent, json) => `${agent} ${json}`, proposePlan: (agent, plan) => `${agent} ${plan.length}`, guide: () => "the guide", mode: () => '{"mode":"ask"}',
      commands: () => '["commands"]',
    commandChange: (json, remove) => changed("command" + remove, json), applyCommandChange: (_, remove, _g, a) => applied("command" + remove, a),
    mountRequest: json => changed("mount", json), applyMount: (_, a) => applied("mount", a), customAgents: () => '["agents"]',
    agentChange: (json, remove, caller) => changed("agent" + remove + caller, json), applyAgentChange: (_, remove, caller, a) =>
      applied("agent" + remove + caller, a),
    functions: () => '["functions"]', functionChange: (json, remove) => ({ ...changed("function" + remove, json), user: json?.includes("user") ?? false }),
    applyFunctionChange: (_, remove, _g, a) => applied("function" + remove, a), skills: () => '["skills"]', skill: (agent, name, file) =>
      `${agent} ${name} ${file}`,
    skillChange: json => changed("skill", json), applySkillChange: (_, a) => applied("skill", a),
    // 0.0.6 has no such call.
    pluginChange: () => { throw new Error("not compared"); }, applyPluginChange: () => { throw new Error("not compared"); },
  };
  const s: ApiServices = {
    files, gate, bus, origin, search: q.walks ? new WalkSearch(w, TIMEOUTS.rg, files.denyList) : search(w, runner, TIMEOUTS, files.denyList),
    git: has("git") ? new GitOperations(runner, GIT, w, { timeoutMs: 30_000, forges: forges() }) : null, checkpoints, builds,
    http: has("http") ? new HttpOperations(bus, origin, HTTP, Timeouts.DEFAULTS) : null,
    subagents: has("subagents") ? {
      spawn: async r => `spawned ${write(r)} as ${Caller.current()}`, models: () => '["models"]', agents: () => '["agents"]', stopAgent: async n => "stopped "
        + n,
      message: async r => { throw new RangeError("no idle agent " + r["agent"]); },
    } : null,
    hooks: q.hooks ? {
      preTool: async (agent, api, kind, summary, detail) =>
        { said.push(`pre ${agent} ${api} ${kind} ${summary} ${write(detail)}`); return q.hooks![hooked++ % q.hooks!.length]!; },
      postTool: async (agent, api, kind, summary, status, result, error) =>
        { said.push(`post ${agent} ${api} ${kind} ${summary} ${status} ${result} ${error}`); },
    } : null,
    planning: has("planning") ? planning : null, code: lsp?.code ?? null,
    mcp,
  };
  const api = hostApi(s);
  for (const [name, ...args] of q.calls) {
    const r = await api(name!, args, new Clock(), new AbortController().signal);
    said.push("= " + (name === "emit" && r.startsWith('{"value"') ? "an id" : r));
  }
  // How a server ends that is closed and stopped at once is a race of its own, on both sides.
  over = true;
  await lsp?.close();
  await mcp?.close();
  await builds?.close();
  said.push(snapshot("after"));
  if (checkpoints) {
    try { said.push("undo " + message(await checkpoints.restore(turn - 1, false))); }
    catch (e) { said.push("undo failed: " + (e as Error).message); }
    said.push(snapshot("undone"));
  }
  return said;
}

// ---- Making them ----

const chance = (one: number): boolean => g.below(one) === 0, some = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f);
const TEXTS = ["", "x", "one\ntwo\nthree\n", "alpha beta alpha\n", "a a a", "é€😀 TODO\n", "no newline at the end", "class A {\n  // TODO\n}\n",
  "\r\nwindows\r\nTODO\r\n", "\u0001\u001b[2Kodd\n",
  "aaaa", "\ufeffbom\n", Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n")];
const FILES = ["a.txt", "b.txt", "src/App.java", "src/deep/er/c.js", "é.txt", "sp ace.txt", ".env", "conf/prod.key", "node_modules/p/index.js",
  "node_modules/p/k.pem", "app/target/x.class", "vault/v.txt",
  "sub/.jharness/x.json", ".jharness/settings.json", "README", ".hidden/h.txt", "docs/a.md", "docs/b.md", "a\nb.txt"];
const FOLDERS = ["src", "docs", "node_modules", "app/target", "app", "conf", "sub", ".jharness", "empty/in/ner", "vault", ".git", "lnkdir", "many", "."];
const ODD = ["", " ", "..", "../out.txt", "/etc/passwd", "x\0y", "no/such/file", "n".repeat(300), "a.txt/", "./a.txt", "src//App.java", "src/../a.txt",
  "a.txt/b", ".JHARNESS/x", "SRC/App.java", "~", "/",
  "lnk", "lnkdir/a.md", "lnkout", "lnkout/o.txt", "broken", "pipe", "hard.txt", "big.bin", "latin.txt", "two.bin", "closed.txt", "new.txt", "new/deep/n.txt",
    "-x", "home", "node_modules/new.key", "h\ud800.txt", "src/\udc00", "h\ufffd.txt"];
const path = (): string => {
  const p = chance(6) ? g.of(ODD) : chance(9) ? g.of(FOLDERS) : g.of(chance(3) ? FILES : [...FILES.slice(0, 6), "hard.txt"]);
  return chance(15) ? join(ws, p) : chance(25) ? join(base, g.of(["mount", "mount/m.txt", "mount/k.pem", "outside/o.txt", "home/.jharness/secrets",
    "home/.netrc"])) : p;
};
const maybe = (p: string): string | null => chance(60) ? null : p;
const odd = (): unknown => g.of<unknown>([null, true, false, "", "x", "5", 0, -1, 1.5, 7, 6000, [], {}, ["a"], 2 ** 31, 1e300]);
/** A request object with fields that fit, now and then one that doesn't, or no JSON at all. */
function request(fields: Record<string, () => unknown>, needed: readonly string[] = []): string | null {
  if (chance(25)) return g.of([null, "", " ", "null", "undefined", "{", "[1]", "5", '"text"', "x", '{"a":1} more', '{"a":1,}', "status", "p1", "{}"]);
  const o: Fields = {};
  for (const [f, v] of Object.entries(fields)) if (needed.includes(f) ? !chance(15) : chance(3)) o[f] = chance(12) ? odd() : v();
  if (chance(15)) o[g.of(["extra", "path", "op", "__proto__x", "1"])] = odd();
  return JSON.stringify(o);
}
const lines = { fromLine: () => 1 + g.below(5), lines: () => 1 + g.below(5) }, bytes = { offset: () => g.below(12), length: () => 1 + g.below(12) };
const max = (): unknown => g.of([1, 2, 5, 200, 5000, 5001, 0]);
const GLOBS = ["*.txt", "*.java", "**/*.md", "src/**", "[", "*", "", "{a,b}.txt", "*.key"],
  PATTERNS = ["TODO", "a", "^line 1", "(", "one|two", "\\bclass\\b", "", "é", "x{2}"];
const text = (): string => g.of(TEXTS);
/** Text of agent code's, now and then with half a surrogate pair. */
const sent = (): string => chance(12) ? g.of(["\ud800", "a\udc00b", "\ufffd\ud83d", "\ud83d\ude00\ud83d"]) + text() : text();
/** A part of a text that is likely in a file. */
const part = (): string => { if (chance(20)) return g.of(["\ud83d", "\ude00", "a\ud800", "\ufffd"]); const t = [...text()], at = g.below(t.length + 1); return chance(3)
  ? g.of(["a", "alpha", "TODO", "one", "x", "line 1", "\n"]) : t.slice(at, at + 1 + g.below(6)).join(""); };
type Make = () => (string | null)[];
const PAGES = ["/a", "/page", "/big", "/bin", "/none", "/moved", "/echo?q=1#f"].map(p => SITE + p);
const CALLS: Record<string, Record<string, Make>> = {
  files: {
    readFile: () => [maybe(path()), chance(2) ? null : request(chance(2) ? lines : bytes)], readBytes: () =>
      [maybe(path()), chance(3) ? null : request({ ...bytes,
      encoding: () => g.of(["base64", "hex", "HEX", "UTF-8", "ISO-8859-1", "windows-1252", "UTF-16LE", "klingon", " "]) })],
    writeFile: () => [maybe(path()), maybe(sent())], editFile: () => [maybe(path()), maybe(part()), maybe(g.of([sent(), part(), "$1$&", "ALPHA"]))], stat: () =>
      [maybe(path())],
    moveFile: () => [maybe(path()), maybe(path())], deleteFile: () => [maybe(path())], deleteFolder: () => [maybe(chance(3) ? path() : g.of(FOLDERS))],
    listFiles: () => [request({ path: () => chance(2) ? g.of(FOLDERS) : path(), glob: () => g.of(GLOBS), max })],
    grep: () => [request({ pattern: () => g.of(PATTERNS), path, glob: () => g.of(GLOBS), max, ignoreCase: () => chance(2) }, ["pattern"])], readContext: () =>
      [],
    emit: () => [request({ type: () => g.of(["agent.note", "custom.x", "api.call", "plugin.p.x", "note"]), text, id: () => "mine", turn: () => 9 }, ["type"])],
  },
  git: {
    git: () => [request({
      op: () => g.of(["status", "status", "add", "add", "add", "commit", "commit", "restore", "restore", "restore", "diff", "log", "branch", "switch", "push",
        "show", "prList", "pr", "clone", "nope"]),
      paths: () => some(1 + g.below(2), () => chance(3) ? "." : chance(3) ? g.of(FOLDERS) : chance(6)
        ? g.of([".jharness/settings.json", "sub/.jharness", ".jharness"]) : path()), staged: () => chance(2), message: () => g.of(["Fix", " ", "a\nb"]),
        branch: () => g.of(["main", "side", "a..b"]),
      create: () => chance(2), rev: () => g.of(["HEAD", "HEAD~1", "-x"]), oneline: () => true, stat: () => chance(2),
    }, ["op", "paths"].filter(() => !chance(4)).concat("op"))],
    writeFile: () => [g.of(["a.txt", "docs/a.md", "src/App.java", "docs/n.md"]), text()], deleteFile: () => [g.of(["b.txt", "docs/b.md"])], readContext: () =>
      [],
  },
  services: {
    // Most of them right, so that most of them run.
    tool: () => {
      const op = g.of(["version", "say", "say", "fail", "cwd", "get", "get", "serve", "nope"]), name = g.of(["py", "py", "net", "net", "net", "maven", ""]);
      const more = { say: { word: g.of(["hi", "a b", "--x", "toolong"]) }, cwd: { folder: g.of(["src", "docs", ".", "../x", "vault"]) },
        serve: { background: true, waitFor: "ready" } }[op];
      return [maybe(op === "get" ? "net" : name), chance(12) ? op : JSON.stringify({ op, ...more, ...chance(8) && { timeoutMs: g.of([20_000, 0]) },
        ...chance(12) && { extra: 1 } })];
    },
    processes: () => [], processOutput: () => [request({ id: () => g.of(["p1", " "]), from: () => g.below(9) }, ["id"])], stopProcess: () =>
      [maybe(g.of(["p1", ""]))],
    http: () => [chance(2) ? JSON.stringify({ url: g.of(PAGES), method: g.of(["GET", "HEAD", "POST", "PUT", "DELETE"]), headers: { "X-A": "1" } }) : request({
      url: () => g.of([...PAGES, "https://example.com/a", "file:///etc/passwd", "https://u:p@e.com/", "nope"]), method: () => g.of(["GET", "get", "POST",
        "TRACE"]),
      headers: () => g.of<unknown>([{}, { "X-A": "1" }, { Host: "evil" }, { "X A": "1" }]), body: () => g.of(["{}", "", "é"]), timeoutMs: () =>
        g.of([20_000, 0, 1e9]) }, ["url"])],
    fetch: () => [request({ url: () => g.of([...PAGES, "https://example.com/a", "ftp://x/"]), timeoutMs: () => 20_000 }, ["url"])],
    spawnAgent: () => [request({ task: () => g.of(["do it", "  many \n lines\there ", "long ".repeat(30), " "]), agent: () => "tester", model: () => "small",
      background: () => true }, ["task"])],
    models: () => [], agents: () => [], stopAgent: () => [maybe(g.of(["sub-1", " ", "s\ud800"]))], messageAgent: () =>
      [request({ agent: () => g.of(["sub-1", ""]), message: () => g.of(["hi", "m ".repeat(60)]) }, ["agent"])],
    mcp: () => {
      const input = g.of<unknown>([{}, { text: "é \u0001" }, { text: "y".repeat(100) }, { a: 1, b: 2 }, { a: 1, deep: [1, { x: null }] }, [1]]);
      return [chance(4) ? request({ server: () => g.of(["fs", "gone", "x"]), tool: () => g.of(["echo", "nope"]), timeoutMs: () => g.of([600_000, 600_001, 0]),
        list: () => true }, ["server", "tool"]) : JSON.stringify({ server: "fs", tool: g.of(["echo", "echo", "add", "env"]), input })];
    },
    todos: () => [chance(3) ? null : g.of(["[]", '[{"text":"a"}]', "x"])], mode: () => [], commands: () => [], customAgents: () => [], functions: () => [],
      skills: () => [], tools: () => [],
    proposePlan: () => [maybe(g.of(["plan", " ", "# Plan\n1. x", "p\ud800"]))], help: () =>
      [maybe(g.of(["git", "api.stat()", " stat ", "GitRequest", "jharness", "nope", "", "constructor", "x\ud800"]))],
    skill: () => [maybe(g.of(["notes", " notes ", " ", "n\ud800"])), chance(2) ? null : request({ file: () => "a.md" })],
    ...Object.fromEntries(["saveCommand", "deleteCommand", "requestMount", "saveAgent", "deleteAgent", "saveFunction", "deleteFunction", "saveSkill"].map(m =>
      [m, (): (string | null)[] => [g.of([null, "{}", "a bad one", '{"scope":"user"}', "fails", '{"name":"x"}'])]])),
    emit: () => [request({ type: () => g.of(["agent.note", "plugin.p.x", "plugin.q.x"]) }, ["type"])], code: () => [request({ op: () => "rename" })],
  },
  code: {
    code: () => !chance(4) ? [JSON.stringify(g.of([
      { op: "rename", path: "a.fake", symbol: "foo", newName: "bar" }, { op: "rename", path: "Widget.fake", symbol: "Widget", newName: "Gadget" },
        { op: "rename", path: "src/b.fake", line: 1, column: 1, newName: "bar" },
      { op: "organizeImports", path: "src/b.fake" }, { op: "actions", path: "q.fake", line: 1 }, { op: "actions", path: "q.fake", line: 1 },
        ...[1, 2, 3, 3, 4, 5, 6].map(n => ({ op: "apply", id: "a" + n }))]))] : [request({ op: () =>
        g.of(["rename", "rename", "rename", "organizeImports", "nope"]), path: () =>
        g.of(["a.fake", "a.fake", "src/b.fake", "a.txt", "../x.fake", ".env", "no.fake", "mount/m.fake"]), symbol: () => g.of(["foo", "nope"]),
      newName: () => g.of(["bar", "foo", "", "ba$r"]), line: () => 1 + g.below(3), column: () => 1 + g.below(7), only: () => "quickfix", id: () => "a1",
        endLine: () => 2 }, chance(3) ? ["op", "path", "newName", "line", "column"] : ["op", "path", "newName", "symbol"])],
    writeFile: () => [g.of(["a.fake", "src/b.fake", "new.fake"]), g.of(["def foo\nfoo()\n", "foo()\n", "import b\nimport a\n\ndef foo\n", "bar\n"])],
      moveFile: () => ["src/b.fake", "src/c.fake"],
  },
};
/** What someone else does to the workspace while a question waits. */
const swap = (): Step[] => {
  const p = g.of(["a.txt", "b.txt", "src", "docs", "docs/a.md", "node_modules/p", "app/target", "src/deep", "a.fake", "src/b.fake"]), at = "ws/" + p;
  return g.of<() => Step[]>([() => [{ do: "file", at, text: "someone else's alpha\n" }], () => [{ do: "rm", at }], () =>
    [{ do: "mv", at, to: `ws/moved-${g.below(1000)}` }, { do: "link", at, to: join(base, "outside") }],
    () => [{ do: "rm", at }, { do: "fifo", at }], () => [{ do: "rm", at }, { do: "link", at, to: "conf" }], () =>
      [{ do: "file", at: "ws/new.txt", text: "new\n" }], () => [{ do: "chmod", at, bits: "r-xr-xr-x" }],
    () => [{ do: "rm", at }, { do: "dir", at }], () => [{ do: "file", at: "ws/docs/late.txt", text: "late\n" }]])();
};
const say = "import sys; print('said', *sys.argv[1:])";
/** A tool file: programs in Python, one of which reaches the server. */
const TOOLS = (name: string, proxy: string, saying = say, more: object = {}): Step => ({ do: "file", at: `home/.jharness/tools/${name}.json`,
  text: JSON.stringify({
  description: "Python", executable: "python3", proxy, folder: {}, operations: {
    version: { args: ["--version"] }, say: { args: ["-I", "-c", saying, "{word}"] }, fail: { args: ["-I", "-c", "import sys; print('no'); sys.exit(3)"] },
    cwd: { args: ["-I", "-c", "import os; print(os.path.basename(os.getcwd()))"] }, serve: { args: ["-I", "-c",
      "import time; print('ready', flush=True); time.sleep(60)"] },
    get: { args: ["-I", "-c", `import urllib.request as r; print(r.urlopen('${SITE}/a', timeout=5).read())`] },
  }, fields: { word: { type: "string", pattern: "[a-z -]{1,6}", description: "A word" } }, ...more }) });
const MCP_SERVER: Step = { do: "file", at: "ws/fake_mcp_server.py", text: fs.readFileSync(join(import.meta.dir, "../../test/mcp/fake_mcp_server.py"), "utf8") };
const mcpText = (...args: string[]): string => JSON.stringify({ mcp: { servers: {
  fs: { command: "python3", args: ["-I", join(ws, "fake_mcp_server.py"), ...args] }, gone: { command: "no-such-mcp-server" } } } });
function world(kind: string): Step[] {
  const out: Step[] = FILES.filter(() => !chance(5)).map(f => ({ do: "file", at: "ws/" + f, text: text() }));
  const extra: Step[] = [{ do: "dir", at: "ws/empty/in/ner" }, { do: "link", at: "ws/lnk", to: "a.txt" }, { do: "link", at: "ws/lnkdir", to: "docs" },
    { do: "link", at: "ws/lnkout", to: join(base, "outside") },
    { do: "link", at: "ws/broken", to: "nowhere" }, { do: "fifo", at: "ws/pipe" }, { do: "hard", at: "ws/hard.txt", to: "outside/o.txt" },
      { do: "file", at: "ws/latin.txt", text: "caf\u00e9 TODO", latin1: true },
    { do: "file", at: "ws/two.bin", size: (1 << 20) + 1 }, { do: "file", at: "ws/closed.txt", text: "c" },
      { do: "chmod", at: "ws/closed.txt", bits: "---------" }, { do: "link", at: "ws/src/in", to: "../docs" },
    { do: "chmod", at: "ws/a.txt", bits: g.of(["rwxr-xr-x", "rw-------", "r--r--r--"]) }];
  out.push({ do: "file", at: "outside/o.txt", text: "outside TODO\n" }, { do: "file", at: "mount/m.txt", text: "mounted TODO\n" },
    { do: "file", at: "mount/k.pem", text: "PEM\n" },
    { do: "file", at: "home/.jharness/secrets", text: "MARKER\n" }, { do: "file", at: "home/.netrc", text: "MARKER\n" }, ...extra.filter(() => chance(3)));
  if (chance(40)) out.push({ do: "file", at: "ws/big.bin", size: (10 << 20) + 1 });
  if (chance(40)) out.push({ do: "many", at: "ws/many", n: g.of([999, 1000, 1001]) });
  // Every session makes it before the first process, whose sandbox closes it.
  if (kind !== "files") out.push({ do: "dir", at: "ws/.jharness" });
  if (kind === "git") {
    const git = (...args: string[]): Step => ({ do: "git", args });
    out.push(git("init", "-q", "-b", "main"), git("config", "user.email", "t@example.invalid"), git("config", "user.name", "T"));
    if (!chance(6)) out.push(git("add", "-A", ...chance(2) ? ["-f"] : []), git("commit", "-q", "-m", "base"));
    if (chance(2)) out.push(git("branch", "side"));
    if (chance(3)) out.push(git("remote", "add", "origin", g.of(["https://github.com/acme/menu.git", "git@github.com:a/b.git"])));
    for (const f of FILES.filter(() => chance(4))) out.push(chance(4) ? { do: "rm", at: "ws/" + f } : { do: "file", at: "ws/" + f,
      text: text() + "changed\n" });
    if (chance(3)) out.push(git("add", "-A", "-f"));
  }
  if (kind === "services") out.push(TOOLS("py", "none"), TOOLS("net", "env"), MCP_SERVER);
  if (kind === "code") out.push({ do: "file", at: "ws/Widget.fake", text: "def Widget\n" }, { do: "chmod", at: "ws/Widget.fake", bits: "rwx------" },
    { do: "file", at: "ws/q.fake", text: "an ERROR here\n" }, { do: "file", at: "ws/a.fake", text: "def foo\nfoo()\n" },
    { do: "file", at: "ws/src/b.fake", text: g.of(["foo()\n", "import z\nimport y\n\nfoo foo\n"]) },
    { do: "file", at: "ws/fake_lsp_server.py", text: SERVER }, { do: "file", at: "ws/extra.json", text: JSON.stringify(extras()) });
  return out;
}
const SERVER = fs.readFileSync(join(import.meta.dir, "../../test/lsp/fake_lsp_server.py"), "utf8");
const extras = (): unknown[] => chance(2) ? [] : [{ kind: "create", uri: g.of([`{root}made-${g.below(9)}.fake`, "{root}new/made.fake", "{root}.env",
  "file:///etc/x", "{root}docs/made.fake"]) }];

const questions: Session[] = [], own: string[][] = [];
const ask = async (q: Session): Promise<void> => { questions.push(q); own.push(await answers(q)); };
async function sessions(kind: string, n: number): Promise<void> {
  if (only !== "" && only !== kind) return;
  const calls = CALLS[kind]!, names = Object.keys(calls);
  for (let i = 0; i < Math.ceil(n * k); i++) {
    const has = ["checkpoints", "git", "builds", "http", "subagents", "planning", "mcp"].filter(h => h === "git" ? kind === "git" || kind === "services"
      && chance(8) : h === "checkpoints" ? !chance(4) : kind === "services" && !chance(8));
    const args = ["-I", join(ws, "fake_lsp_server.py"), "--extra", join(ws, "extra.json"), ...chance(4) ? ["--rename-files"] : [], ...chance(3)
      ? ["--two-edits"] : [], ...chance(3) ? ["--edit-and-command"] : [], ...chance(6) ? ["--empty-rename"] : []];
    const q: Session = {
      kind, base, agent: g.of(["main", "main", "main", "sub-1", "plugin-p"]), home: kind === "files" && chance(6) ? "ws/home" : "home", make: world(kind),
        mounts: chance(2) ? ["mount"] : [], deny: chance(2) ? [g.of(["vault/", "Vault/"])] : [],
      gate: some(1 + g.below(5), () => ({ allow: !chance(5), ...chance(4) && { by: g.of(["terminal", "browser"]) },
        ...chance(kind === "git" ? 1e9 : 5) && { then: swap() } })),
      ...chance(4) && { hooks: some(1 + g.below(4), () => chance(5) ? "guard: not that" : null) }, ...chance(8) && { precheck: true }, has, ...chance(4)
        && { walks: true },
      ...kind === "services" && { mcp: mcpText() }, ...kind === "code" && { servers: JSON.stringify({ languageServers: { fake: { command: "python3", args,
        files: ["*.fake"], settle: "100ms",
        wait: "2s" } } }) },
      calls: some(kind === "code" ? 6 : 8, () => { const name = g.of(names); return [name, ...calls[name]!()]; }),
    };
    await ask(q);
  }
}
await sessions("files", 1200);
await sessions("services", 400);
await sessions("git", 240);
await sessions("code", 120);

/**
 * Spec 231: one turn of writes, moves, renames and deletions among a few files, which someone else changes while the questions wait, and moves that fail half
 * way, as a folder can't be written any more or something appears at the new name. Nobody changes a file between its reading and its writing: there both sides
 * differ on purpose.
 */
async function moves(n: number): Promise<void> {
  if (only !== "" && only !== "moves") return;
  const NAMES = ["m/a.txt", "m/b.txt", "n/a.txt", "c.txt"], name = (): string => g.of(NAMES), file = (p: string, text: string): Step => ({ do: "file", at: "ws/" + p, text });
  const bits = (d: string, open: boolean): Step => ({ do: "chmod", at: d === "" ? "ws" : "ws/" + d, bits: open ? "rwxr-xr-x" : "r-xr-xr-x" });
  for (let i = 0; i < Math.ceil(n * k); i++) {
    const code = chance(4), theirs = (): Step => chance(6) ? { do: "rm", at: "ws/" + name() } : file(code && chance(2) ? g.of(["Widget.fake", "Gadget.fake"]) : name(),
      `def Widget Gadget\ntheirs ${g.below(1000)}\n`);
    /** What goes wrong when the file is saved for undo: for a move, the new name's comes before anything is written, and the old one's after. */
    const wrong = (p: string): Step[] => {
      const closed = [bits("m", false), ...chance(2) ? [bits("n", false)] : []];
      return p === "new/x.fake" ? [{ do: "rm", at: "ws/new" }, { do: "file", at: "ws/new", text: "in the way\n" }, ...chance(2) ? [bits("", false)] : []]
        : g.of([closed, closed, [bits("n", false)], [{ do: "appears", at: "ws/" + p, text: "theirs, suddenly\n" }]]);
    };
    const failing = [...NAMES, ...code ? ["new/x.fake"] : []].filter(p => chance(p === "new/x.fake" ? 2 : 6)), rename = (from: string, to: string) => (): (string | null)[] =>
      ["code", JSON.stringify({ op: "rename", path: from + ".fake", symbol: from, newName: to })];
    const CALL = [() => ["writeFile", name(), `agent ${g.below(1000)}\n`], () => ["editFile", name(), "agent", "later"], ...some(4, () => () => ["moveFile", name(), name()]),
      () => ["deleteFile", name()],
      ...code ? [() => ["writeFile", "Widget.fake", "def Widget\n"], rename("Widget", "Gadget"), rename("Widget", "Gadget"), rename("Gadget", "Widget")] : []];
    // Often just a file of the agent's that someone else adds to, and then its rename.
    const short = code && chance(2), first = file("Widget.fake", "def Widget Gadget\ntheirs\n");
    await ask({ kind: "moves", base, agent: "main", home: "home", mounts: [], deny: [], has: ["checkpoints"],
      make: [{ do: "dir", at: "ws/.jharness" }, { do: "dir", at: "ws/m" }, { do: "dir", at: "ws/n" }, ...NAMES.filter(() => !chance(3)).map(f => file(f, "agent first\n")),
        ...code ? [file("fake_lsp_server.py", SERVER), file("extra.json", JSON.stringify(chance(2) ? [] : [{ kind: "create", uri: "{root}new/x.fake" }]))] : []],
      ...code && { servers: JSON.stringify({ languageServers: { fake: { command: "python3", files: ["*.fake"], settle: "100ms", wait: "2s",
        args: ["-I", join(ws, "fake_lsp_server.py"), "--extra", join(ws, "extra.json"), "--rename-files"] } } }) },
      gate: short ? [{ allow: true }, { allow: true, then: [first] }, { allow: true }] : some(1 + g.below(9), () => ({ allow: true, ...chance(3) && { then: [...["", "m", "n"].map(d => bits(d, true)), ...chance(3) ? [] : [theirs()]] } })),
      onSaved: Object.fromEntries(failing.map(p => [p, wrong(p)])), calls: short ? [["writeFile", "Widget.fake", "def Widget\n"], ["writeFile", "c.txt", "x"],
        rename("Widget", "Gadget")()] : some(10, () => g.of(CALL)()) });
  }
}
await moves(800);

// ---- Where the original does something else than the question showed ----

/**
 * Someone changes what a question is about while it waits, or right before the change. The original goes ahead with what it finds then; the port refuses. If a
 * line of either side isn't as expected, that is a finding: the port did go ahead, or the case has lost its point.
 */
async function purpose(n: number): Promise<void> {
  if (only !== "" && only !== "purpose") return;
  const git = (...args: string[]): Step => ({ do: "git", args }), file = (at: string, text: string): Step => ({ do: "file", at, text }), J = JSON.stringify;
  const repository = [git("init", "-q", "-b", "main"), git("config", "user.email", "t@example.invalid"), git("config", "user.name", "T")];
  const changed = "= {\"error\":\"tool py changed while its question waited", yes = (...then: Step[]): Session["gate"] => [{ allow: true, then }];
  const lsp = (...more: string[]): Partial<Session> => ({ servers: J({ languageServers: { fake: { command: "python3", files: ["*.fake"], settle: "100ms",
    wait: "2s",
    args: ["-I", join(ws, "fake_lsp_server.py"), ...more] } } }) });
  const fake = [file("ws/fake_lsp_server.py", SERVER), ...["a", "b", "c"].map(f => file(`ws/${f}.fake`, "foo\n"))];
  for (let i = 0; i < Math.ceil(n * k); i++) {
    const word = g.of(["hi", "a b", "x"]), names = some(1 + g.below(3), () => g.of(["x", "y", "z"]) + g.below(100) + ".txt"), other = g.of(["d.txt", "e.txt"]);
    const say = (folder?: string): (string | null)[] => ["tool", "py", J(folder ? { op: "cwd", folder } : { op: "say", word })];
    const CASES: Partial<Session>[] = [
      { has: ["builds"], make: [TOOLS("py", "none")], gate: yes(TOOLS("py", "none", "print('ANOTHER TOOL')"), { do: "tools" }), calls: [say()],
        expect: { java: "ANOTHER TOOL", bun: changed } },
      { has: ["builds"], make: [TOOLS("py", "none", undefined, { wrapper: { file: "tw" } })],
        gate: yes(file("ws/tw", "#!/bin/sh\necho WORKSPACE PROGRAM\n"), { do: "chmod", at: "ws/tw", bits: "rwxr-xr-x" }), calls: [say()],
        expect: { java: "WORKSPACE PROGRAM", bun: changed } },
      { has: ["builds"], make: [TOOLS("py", "none"), { do: "dir", at: "ws/one" }, { do: "dir", at: "ws/two" }],
        gate: yes({ do: "mv", at: "ws/one", to: "ws/was" }, { do: "link", at: "ws/one", to: "two" }), calls: [say("one")],
        expect: { java: "\\\\\"output\\\\\":\\\\\"two", bun: changed } },
      { has: ["mcp"], make: [MCP_SERVER], mcp: mcpText(), gate: yes({ do: "mcp", text: mcpText("--tools", "1") }), calls: [["mcp", J({ server: "fs",
        tool: "echo", input: { text: word } })]],
        expect: { java: "= {\"value\":", bun: "the MCP server fs changed while its question waited; nothing was called" } },
      { has: ["git"], make: [...repository, ...names.map(f => file("ws/" + f, word)), git("add", "-A")], gate: yes(file("ws/" + other, "late"), git("add",
        "-A")),
        calls: [["git", J({ op: "commit", message: "m" })]], expect: { java: "files? changed",
          bun: "nothing was done: what it would do changed since the question" } },
      { has: ["git", "checkpoints"], make: [...repository, file("ws/a.txt", "old\n"), git("add", "-A"), git("commit", "-q", "-m", "x"), file("ws/a.txt",
        "mine\n")],
        gate: yes(file("ws/a.txt", "someone's work\n")), calls: [["git", J({ op: "restore", paths: ["a.txt"] })]],
        expect: { java: "\\\\\"exitCode\\\\\":0", bun: "nothing was done: what it would do changed since the question" } },
      { has: ["checkpoints"], make: [file("ws/a.txt", "one two\n")], onSaved: { "a.txt": [file("ws/a.txt", "one two three\n")] }, calls: [["editFile", "a.txt",
        "one", word]],
        expect: { java: "replacements", bun: "a.txt changed meanwhile; nothing was written" } },
      { has: ["checkpoints"], make: [file("ws/a.txt", "one\n")], onSaved: { "a.txt": [file("ws/a.txt", "late\n")] }, calls: [["moveFile", "a.txt", "b.txt"]],
        expect: { java: "= {\"value\":", bun: "a.txt changed while it was moved: it stays with its new text" } },
      // The third file can't be written, and the first has another agent's line by then: the original puts its own old text over that.
      { has: ["checkpoints"], make: fake, ...lsp(), onSaved: { "c.fake": [file("ws/a.fake", `bar\nanother's ${word}\n`), { do: "rm", at: "ws/c.fake" },
        { do: "dir", at: "ws/c.fake" }] },
        calls: [["code", J({ op: "rename", path: "a.fake", line: 1, column: 1, newName: "bar" })]],
        expect: { java: "the files it touched were put back", bun: "were left with both changes: a.fake" } },
    ];
    for (const c of CASES) await ask({ kind: "purpose", base, agent: g.of(["main", "sub-1"]), home: "home", mounts: [], deny: [], gate: [{ allow: true }], ...c,
      make: [{ do: "dir", at: "ws/.jharness" }, ...c.make!] } as Session);
  }
}
await purpose(4);
const missing = only !== "" ? [] : [...METHODS.keys()].filter(m => !questions.some(q => q.calls.some(c => c[0] === m)));
if (missing.length > 0 && k >= 1) throw new Error("never asked: " + missing.join(", "));
wipe(base);
await Bun.write(join(out, "questions"), questions.map(q => JSON.stringify(q) + "\n").join(""));
await Bun.write(join(out, "bun"), own.map(a => JSON.stringify(a) + "\n").join(""));
process.exit(0);
