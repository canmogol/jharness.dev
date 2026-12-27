// Asks this port and the original's own classes the same random questions about settings, themes, prices, units, git
// credentials and secrets. compare/config/run.sh runs both sides and compares them.
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError } from "../../src/config/check.ts";
import * as Credentials from "../../src/config/gitcredentials.ts";
import * as J from "../../src/config/jsonread.ts";
import { ModelProfiles } from "../../src/config/modelprofiles.ts";
import * as Price from "../../src/config/modelprice.ts";
import * as ProjectFolder from "../../src/config/projectfolder.ts";
import { Profile } from "../../src/config/sandboxsettings.ts";
import * as Secrets from "../../src/config/secrets.ts";
import * as S from "../../src/config/settings.ts";
import * as Theme from "../../src/config/theme.ts";
import * as Themes from "../../src/config/themes.ts";
import * as Units from "../../src/config/units.ts";
import * as Uri from "../../src/config/uri.ts";
import { pathFor } from "../../src/config/websettings.ts";
import { Gen } from "../../test/support/gen.ts";
import { garble, mutate, type Raw, toRaw, toText } from "./docs.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size), ROOT = join(import.meta.dir, "../..");
mkdirSync(out, { recursive: true });
const base = realpathSync(out) + "/tree";
type Question = { kind: string; text?: string } & Record<string, unknown>;
const questions: Question[] = [], answers: string[] = [];
const times = (n: number, f: (i: number) => void): void => { for (let i = 0; i < n * k; i++) f(i); };

// --- the answers' form

/** The original's name for what has another here, and what it keeps of the other kind of server. */
function shape(v: object): Record<string, unknown> {
  const o = { ...v } as Record<string, unknown>;
  if ("settle" in o) { o["maxWait"] = o["wait"]; delete o["wait"]; }
  if ("timeout" in o && "tokenSecret" in o) return { args: [], env: {}, secretEnv: {}, writable: [], ...o };
  if ("timeout" in o && "secretEnv" in o) return { tokenSecret: null, ...o };
  if ("languageServers" in o && "checks" in o) return { ...o, mcp: { servers: o["mcp"] }, languageServers: { servers: o["languageServers"] } };
  return o;
}
function show(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "bigint") return J.doubleText(Number(v));
  if (typeof v === "string" || typeof v === "boolean") return J.write(v);
  if (Array.isArray(v)) return `[${v.map(show).join(",")}]`;
  if (v instanceof Profile) return show(v.values);
  if (v instanceof ModelProfiles) return show({
    all: v.all, defaultName: v.defaultName, instructions: new Map([...v.all.keys()].map(n => [n, v.instructions(n)])), names: [...v.all.keys()].join(" "), top: v.instructions(null),
  });
  const entries = v instanceof Map ? [...v] : Object.entries(shape(v as object));
  return `{${entries.map(([key, x]) => [String(key), show(x)] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, x]) => `${J.write(key)}:${x}`).join(",")}}`;
}
const theme = (t: Theme.Theme): string => show({ name: t.name, title: t.title, dark: t.dark, builtIn: t.builtIn, colors: t.colors });
function tried(f: () => string): string {
  try { return f(); }
  catch (e) {
    const { message } = e as Error;
    // The original dies of a mount like that; here the setting is refused.
    if (/: path (contains a NUL character|isn't valid Unicode)$/.test(message)) return "bad path";
    if (e instanceof ConfigError || e instanceof J.JsonError || e instanceof RangeError || (e as Error).constructor === Error) return "no: " + message;
    return "crash: " + (e as Error).stack;
  }
}
const ask = (q: Question, answer: () => string): void => {
  questions.push(q);
  answers.push(tried(answer));
};

// --- documents

const read = (f: string): Raw => toRaw(JSON.parse(readFileSync(join(ROOT, "examples", f), "utf8")));
const FULL: Record<string, unknown> = {
  instructions: ["AGENTS.md", "docs/STYLE.md"], offline: true, folderInstructions: false,
  models: {
    claude: { provider: "anthropic", model: "claude-opus-5-6", notes: "n", maxTokens: 1000, retries: 3, retryMaxWait: "5m", responseTimeout: "10m", contextWindow: 200000, promptCache: true, promptCacheTtl: "1h",
      summaryTokens: 8000, compactAt: 0.7, compactBelowTier: false, logBodies: true, instructions: ["CLAUDE.md"],
      price: { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 7, cacheWrite1h: 9, tiers: [{ above: 100000, input: 8, output: 40 }, { above: 150000, input: 9, output: 41, cacheRead: 1, cacheWrite: 2, cacheWrite1h: 3 }] } },
    local: { provider: "openai-compatible", baseUrl: "http://localhost:11434/v1/", model: "q", apiKeyEnv: "K", price: { input: 0.5, output: 1.25 } },
  },
  sandbox: { main: { "engine.MaxIsolateMemory": "1GB", "engine.MemoryProtection": "auto", "sandbox.MaxHeapMemory": "300MB", "sandbox.MaxCPUTime": "20s", "sandbox.MaxASTDepth": 200, "sandbox.MaxOutputStreamSize": "1MB",
    "sandbox.MaxErrorStreamSize": "64KB", wallClock: "10m", "watchdog.engineCloseAfter": "5s", "watchdog.failAfter": "20s" }, subagent: { "sandbox.MaxCPUTime": "5s" }, plugin: { "sandbox.MaxASTDepth": "50" } },
  timeouts: { process: "5m", processMax: "10m", rg: "30s", outputChars: 100000, http: "10s", httpMax: "1m" },
  agent: { maxSteps: 50, subagentsPerTurn: 20, subagentMaxSteps: 40, subagentsRunning: 8, backgroundQuestions: "deny", backgroundQuestionWait: "5m", autoCompact: false, compactAt: 0.6, autoTurns: 0 },
  permissions: { mode: "accept-edits" }, files: { mounts: ["/usr/share", "/tmp"], deny: ["secrets/**", "*.p12"], checkpointDays: 7 },
  ui: { events: "all", thinking: "show", statusLine: ["turn", "model"], waitingLine: false, theme: "dracula", pluginRows: 1, dictationKey: "F5" },
  http: { maxResponseBytes: 65536, maxChars: 2000, logHeaders: true, logBodies: true, redactSecrets: false },
  git: { credentials: { "GitHub.com": "T1", "github.com/Acme": "T2", "github.com/acme/menu.stream": "T3" }, hosts: { "Git.Acme.Corp": "gitlab", "code.acme.corp:3000": "gitea" } },
  mcp: { servers: { files: { command: "npx", args: ["-y", "."], env: { A: "b" }, secretEnv: { T: "TOKEN" }, writable: ["~/.npm"], timeout: "20s" }, docs: { url: "https://mcp.example.com/mcp", tokenSecret: "DOCS_TOKEN" } } },
  reviewer: { enabled: true, url: "http://localhost:8000/v1/systemone", model: "jev", apiKeyEnv: "K", askBelow: 0.8, askBelowByKind: { write: 0.5, mcp: 0.9 }, denyBelow: 0.1, timeoutMs: 5000, onError: "deny", checks: false },
  processes: { max: 2, outputChars: 5000, readable: ["~/.sdkman/", "/data/sdk"] }, web: { port: 8765, path: "/a/b-c", hosts: ["Mac-Mini.tail1a2b3.ts.net"] },
  plugins: { enabled: false, disabled: ["changes"], minInterval: "2s", apiCallsPerRun: 0, apiCallsPerMinute: 600, eventsPerMinute: 5, failuresToDisable: 10 },
  languageServers: {
    go: { args: ["serve"], memory: "1GB", wait: "2s", editFiles: 5, editCount: 20, editBytes: "64KB", request: "2m", env: { GOPROXY: "https://proxy.example" } }, python: { enabled: false },
    typescript: { initializationOptions: { tsserver: { path: "/x" }, locale: "en", n: 5.5 } },
    rust: { command: "rust-analyzer", files: ["*.rs"], rootMarkers: ["Cargo.toml"], network: true, writable: ["~/.cache/ra"], env: { RA_LOG: "error" }, programs: ["cargo"], settle: "1s", start: "2m", idle: "1h", cpu: "30m",
      maxDiagnostics: 50, languageId: "rust", initializationOptions: { a: [1, 2.5, { b: null }] } } },
  checks: { afterEdit: [{ tool: "npm", op: "run", script: "lint", folder: "web", paths: ["web/**"] }, { tool: "maven", op: "compile", label: " compile ", n: 2.5 }], beforeDone: [{ tool: "maven", op: "test", skipTests: true, threads: 2 }],
    subagents: true, maxContinues: 5, outputChars: 500 },
};
const FIXED: Raw[] = [read("settings.json"), ...["go", "maven", "node", "python"].map(n => read(`checks/${n}.json`))];
const LOCAL_REVIEWER = toRaw({ reviewer: { enabled: true, model: "local", askBelow: 0.6, askBelowByKind: { write: 0.15 } } });
/** Some sections of the full document, or an example, with a few changes. */
function settings(changes: number, sections = 3): Raw {
  let r: Raw = g.of([...FIXED, LOCAL_REVIEWER]);
  if (g.below(6) !== 0) {
    const names = Object.keys(FULL), some = Object.fromEntries(Array.from({ length: 1 + g.below(sections) }, () => g.of(names)).map(n => [n, FULL[n]]));
    r = toRaw(g.below(3) === 0 && "models" in some ? { model: "claude", ...some } : some);
  }
  for (let i = g.below(changes + 1); i > 0; i--) r = mutate(g, r);
  return r;
}
const space = (): string => g.of(["", "", " ", "\n", "\r\n", "\r", "\t"]);
/** Bytes of a file as text with one unit each, sometimes not valid UTF-8. */
const bytes = (text: string): string => {
  const s = Buffer.from(text.toWellFormed(), "utf8").toString("latin1"), at = g.below(s.length + 1);
  return g.below(40) === 0 ? s.slice(0, at) + g.of(["\xff", "\xc3", "\xe2\x82", "\xed\xa0\x80", "\xf0\x9f", "\xc0\xaf", "\xf4\x90\x80\x80"]) + s.slice(at) : s;
};

// --- text and values

const ask1 = (text: string): void => ask({ kind: "json", text }, () => {
  const n = J.parse(text), first = Array.isArray(n) && n.length > 0 ? n[0]! : null;
  const int = J.isNumber(first) ? J.asInt(first) : typeof first === "boolean" ? Number(first) : /^[+-]?\d{1,9}$/.test(String(first)) ? Number(first) : 0;
  return `${J.write(n)} ${J.writeIndented(n)} ${Array.isArray(n) && n.length > 0 ? `${J.asText(first)} ${int} ${J.fitsInt(first)}` : ""}`;
});
times(20_000, () => ask1(garble(g, toText(settings(3, 1), space()))));
times(8000, () => ask1(garble(g, garble(g, g.of(["", " ", "[1]", "{\"a\":1}", "[1, 2.5e3, -4]", "[[], {}]", "true", "-12", "{\"a\" : [ {\"b\":\n null} ]}", "\"x\"", "[true,false,null]"])))));
times(6000, () => {
  const float = new Float64Array(new BigUint64Array([BigInt(g.below(2 ** 32)) << 32n | BigInt(g.below(2 ** 32))]).buffer)[0]!;
  const d = g.of([float, g.below(1e9) / 10 ** g.below(12), g.below(100) * 10 ** (g.below(40) - 20), 5e-324 * g.below(2000), g.below(20) / 10]);
  ask1(`[${Number.isFinite(d) ? d : 0}${g.of(["", "", "e0", ".0"])}]`);
});
for (const n of [999, 1000, 1001]) { ask1("[".repeat(n) + "]".repeat(n)); ask1('{"a":'.repeat(n)); }
times(25_000, () => {
  const text = toText(settings(4), space());
  ask({ kind: "settings", text }, () => show(S.parse(text, "s")));
});
// One small change in a whole section finds what a value's limits are.
for (const [name, section] of Object.entries(FULL)) times(1500, () => {
  const text = toText(mutate(g, toRaw({ [name]: section })));
  ask({ kind: "settings", text }, () => show(S.parse(text, "s")));
});

// Whole numbers at each limit and beyond what an int and a long hold; thresholds that meet.
const LIMITS: [string, string, number[]][] = [["agent", "maxSteps", [1, 500]], ["agent", "autoTurns", [0, 100]], ["agent", "subagentsPerTurn", [1, 1000]], ["plugins", "apiCallsPerRun", [0, 100]], ["plugins", "failuresToDisable", [1, 10]],
  ["processes", "max", [0, 16]], ["processes", "outputChars", [1000, 2000000]], ["checks", "maxContinues", [0, 5]], ["ui", "pluginRows", [0, 3]], ["http", "maxChars", [1000, 1000000]], ["timeouts", "outputChars", [1, 150000]],
  ["files", "checkpointDays", [0, 3650]], ["web", "port", [1024, 65535]], ["reviewer", "timeoutMs", [500, 60000]]];
const PROFILE_LIMITS: [string, number[]][] = [["maxTokens", [1, 32767]], ["retries", [0, 10]], ["contextWindow", [2048, 10000000]], ["summaryTokens", [512, 16384, 32768]]];
times(4000, () => {
  const number = (at: number[]): string => String(BigInt(g.of(at) + g.below(3) - 1) + g.of([0n, 0n, 0n, 1n << 32n, 1n << 64n, -(1n << 32n), 1n << 31n])) + g.of(["", "", "", ".0", ".5", "e0"]);
  const [section, key, at] = g.of(LIMITS), [own, limits] = g.of(PROFILE_LIMITS), share = (): string => g.of(["0.1", "0.15", "0.2", "0.5", "0.6", "1", "0"]);
  const text = g.of([`{"${section}":{"${key}":${number(at)}}}`, `{"models":{"m":{"provider":"openai-compatible","baseUrl":"http://h","model":"q","${own}":${number(limits)}}}}`,
    `{"reviewer":{"model":"${g.of(["local", "x"])}","askBelow":${share()},"denyBelow":${share()}${g.of(["", `,"askBelowByKind":{"mcp":${share()},"build":${share()}}`])}}}`]);
  ask({ kind: "settings", text }, () => show(S.parse(text, "s")));
});
// A language server gets its options digit by digit.
times(500, () => {
  const n = (): string => g.of(["5.0", "5", "-0", "-0.0", "1e3", "1E400", "12345678901234567890", "9007199254740993", "0.1", "1.10", '{"2":1,"1":2.0}', '"\\u00e9\\u001f/"', "null", "[ ]"]);
  const text = `{"languageServers":{"${g.of(["go", "typescript", "java"])}":{"initializationOptions":{"a":${n()},"settings":{"java":${n()}},"tsserver":{"x":${n()}}}}}}`;
  ask({ kind: "settings", what: "options", text }, () => show(S.parse(text, "s")));
});
times(6000, () => {
  const glob = Array.from({ length: 1 + g.below(6) }, () => g.of(["a", "b", "a-[", "-", "!", "^", "[", "]", "[", "]", "{", "}", ",", "*", "**", "?", "\\", "/", "&&", "\t", "é", "😀", "\n", ".", "[a-c]", "[!b]", "{a,b}", "$", "("])).join("");
  const text = JSON.stringify({ checks: { afterEdit: [{ tool: "go", op: "vet", paths: [glob] }] } });
  ask({ kind: "settings", what: "glob", text }, () => show(S.parse(text, "s")));
});

const roles = [...Theme.ROLES], color = (): string => g.of(["#12345", "#ABCDEF", "red", "#1234567", "#00000g"]);
const themeText = (name: string, changes: number): Raw => {
  const colors = Object.fromEntries(roles.filter(() => g.below(3) === 0).map(r => [r, g.below(30) === 0 ? color() : "#" + g.below(0x1000000).toString(16).padStart(6, "0")]));
  const t = { name, kind: g.of(["dark", "light"]), colors, ...g.below(3) === 0 ? { base: g.of([...Themes.builtIn().keys(), "nope"]) } : {}, ...g.below(3) === 0 ? { title: "T", source: "x" } : {} };
  let r = toRaw(t);
  for (let i = g.below(changes + 1); i > 0; i--) r = mutate(g, r);
  return r;
};
times(8000, () => {
  const text = g.below(10) === 0 ? garble(g, toText(themeText("x", 0))) : toText(themeText("x", 2));
  ask({ kind: "theme", text }, () => theme(Theme.parse(text, "t", false, Themes.builtIn())));
});

const amount = (): string => g.of([String(g.below(3000)), String(8589934590 + g.below(5)), "999999999999", "0".repeat(g.below(4)) + g.below(99), "1000000000000", "", "-1", "1.5", "\u0661"]);
times(8000, () => {
  const text = g.of(["", "", "", " ", "\t", "\u00a0"]) + amount() + g.of(["", "", "", " "]) + g.of(["B", "KB", "MB", "GB", "TB", "kb", "Mb", "ms", "s", "m", "h", "H", "d", "", "\u212ab"]) + g.of(["", "", "", " \n", "x"]);
  ask({ kind: "units", text }, () => [() => `${Units.size(text)} ${Units.duration(text)}`, () => String(Units.bytes(text)), () => { const ms = Units.millis(text); return `${show(ms)} ${ms <= 2 ** 53 ? Units.text(ms) : ""}`; }].map(tried).join(" "));
});

const HOSTS = ["github.com", "GitHub.com", "git.test:8443", "h", "a.b.c", "-x", "x-", "a..b", "a_b.c", "1.2.3.4", "1.2.3", "256.1.1.1", "01.2.3.4", "[::1]", "[::1%eth0]", "[1:2:3:4:5:6:7:8]", "[::1.2.3.4]", "[1::2::3]", "[1:2]", "[12345::]", "[::", "x:443", "x:0443", "x:", "x:abc",
  "x:99999", "x:99999999999", "é.example", "e%41", "%zz", "a.1b", "1b", "a.", "x.y.", "u@h", "u:p@h", "@h", "u@@h", "", "a b", "h\\", "~h", "h;x", "h,x", "[::1]x", "[::1]:80", "[1:2:3:4:5:6:7::8]", "[1:2:3:4:5:6::1.2.3.4]", "[1:2:3:4:5:6:1.2.3.4]"];
const NAMES = ["a", "A", "acme", "Acme", "x", "X", "x.git", "x.GIT", ".git", "menu.stream", "", ".", "..", "~jane", "~", "~~j", "ja~ne", "%61", "a b", "é", "a?b", "a#b", "n".repeat(100), "n".repeat(101), "sub", "a;b", "a|b", "_", "-"];
const some = (from: readonly string[], min: number, max: number): string[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(from));
times(12_000, () => {
  const text = g.of(["", "", "", "", "https://", "/"]) + [g.of(HOSTS), ...some(NAMES, 0, 3)].join("/") + g.of(["", "", "", "/"]);
  ask({ kind: "key", text }, () => { const key = Credentials.parseKey(text); return `${show(key)} ${Credentials.text(key)} ${J.doubleText(Credentials.rank(key)).slice(0, 1)}`; });
});
times(16_000, () => {
  const text = g.below(3) === 0 ? "https://" + [g.of(["github.com", "GitHub.com:443", "git.test:8443", "a.b.c", "h"]), ...some(["a", "A", "acme", "x", "x.git", "menu.stream", "~jane"], 0, 3)].join("/")
    : g.of(["https://", "https://", "https://", "https://", "HTTPS://", "http://", "ssh://", "https:", "https:/", "//", "", "1s://", "a+b.c-d://", ":", "é://"]) + [g.of(HOSTS), ...some(NAMES, 0, 4)].join("/")
    + g.of(["", "", "", "/", "//", ".git", ".git/", "?q=1", "?a b", "#f", "#", "?", "#%", "?[x]", "[", "\u00a0", "€", "\u007f"]);
  ask({ kind: "uri", text }, () => { const u = Uri.parse(text); return u ? `${u.scheme} ${u.userInfo} ${u.host} ${u.port} ${u.path}` : "not one"; });
  const keys = ["github.com", "github.com/a", "github.com/a/x", "github.com/acme", "github.com/acme/menu.stream", "git.test:8443/a/x", "a.b.c/~jane", "h/a"].filter(() => g.below(2) === 0);
  ask({ kind: "url", text, keys }, () => {
    const t = Credentials.targetOf(text), b = Credentials.best(keys.map(key => [Credentials.parseKey(key), key] as const), t);
    return `${show(t)} ${show(Credentials.keysFor(t))} ${Credentials.text(t)} ${b?.[1] ?? null}`;
  });
});
times(3000, () => {
  const price = (more: object): object => ({ input: g.below(1000) / 100, output: g.below(5000) / 100, ...g.below(2) === 0 ? { cacheRead: g.below(100) / 100 } : {}, ...g.below(2) === 0 ? { cacheWrite: g.below(900) / 100 } : {},
    ...g.below(2) === 0 ? { cacheWrite1h: g.below(900) / 100 } : {}, ...more });
  let above = 0;
  const tiers = Array.from({ length: g.below(5) }, () => price({ above: above += 1 + g.below(80_000) })), claude = g.below(3) !== 0;
  const model = g.of(["claude-", "us.anthropic.claude-", "x", ""]) + g.of(["opus", "sonnet", "haiku", "fable", "mythos", "Opus"]) + g.of(["-5", "-4", "5"]) + g.of(["", "-5", ".5", "-6", "-1", "-0", "-55", "-20261001", ".9", "-5@20261101", "-5-v1:0"]);
  const text = JSON.stringify({ model: "m", models: { m: { ...claude ? { provider: "anthropic" } : { provider: "openai-compatible", baseUrl: "http://h/" }, model, price: price(tiers.length > 0 ? { tiers } : {}) } } });
  const tokens = Array.from({ length: 6 }, () => [g.below(300_000), g.below(9000), g.below(200_000), g.below(50_000), g.below(60_000)] as const);
  ask({ kind: "cost", text, tokens }, () => {
    const p = S.parse(text, "s").models.resolve(null).price!;
    return show(tokens.flatMap(t => [Price.cost(p, ...t), Price.tier(p, t[0]), Price.tierLimit(t[0])]));
  });
});
times(500, () => {
  const text = some(["a", "Z", "é", "İ", " ", ".", "-", "~", "_", "😀", "\n", "9", "x".repeat(40)], 0, 6).join("");
  ask({ kind: "folder", text }, () => pathFor(S.defaults().web, text));
});

// --- files

const file = (path: string, latin1: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, Buffer.from(latin1, "latin1")); };
const askFile = (q: Record<string, unknown>, answer: (home: string, ws: string) => string): void => {
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });
  ask({ kind: "file", ...q }, () => answer(base + "/home", base + "/ws"));
};
const document = (changes: number, sections: number): string => { const t = toText(settings(changes, sections), space()); return bytes(g.below(25) === 0 ? garble(g, t) : t); };
const mode = (f: string): string => [..."rwxrwxrwx"].map((c, i) => lstatSync(f).mode >> (8 - i) & 1 ? c : "-").join("");
const SESSIONS = [null, null, null, {}, { offline: true }, { permissions: { mode: "plan" }, agent: { maxSteps: 3 } }, { model: "local" }, { agent: { compactAt: 0.7 }, files: { deny: ["x", "*.p12"] } }];
const TIGHT = [{ permissions: { mode: "plan" } }, { permissions: { mode: "ask" }, offline: true }, { files: { deny: ["a/**", "*.p12"] }, folderInstructions: false }, { offline: false, permissions: { mode: "auto" } },
  { models: { claude: { instructions: ["X.md"] }, local: { logBodies: true } } }, { models: { claude: { logBodies: false, notes: "x" } }, web: { hosts: ["a.b"], port: 0 } }, { processes: { readable: ["~/x"], max: 1 } }];
times(9000, () => {
  const user = g.below(12) === 0 ? null : document(1, 6), tight = toRaw(g.of(TIGHT));
  const project = g.below(12) === 0 ? null : g.below(3) === 0 ? bytes(toText(g.below(2) === 0 ? mutate(g, tight) : tight)) : document(1, 5);
  const link = g.of(["", "", "", "", "", "", "file", "file", "folder", "folder", "users", "users", "plain", "through"]), trusted = g.below(3) !== 0, session = g.of(SESSIONS);
  askFile({ what: "layered", user, project, link, trusted, session }, (home, ws) => {
    const uf = S.userFile(home), pf = S.projectFile(ws), other = base + "/other/settings.json";
    if (user !== null) file(uf, user);
    mkdirSync(ws, { recursive: true });
    if (link === "plain") file(dirname(pf), "{}"); else if (link === "folder") symlinkSync(dirname(other), dirname(pf)); else mkdirSync(dirname(pf));
    if (link === "through") { file(ws + "/file", "{}"); symlinkSync(ws + "/file/settings.json", pf); }
    if (link === "file") symlinkSync(other, pf);
    if (link === "users") symlinkSync(uf, pf); else if (project !== null && link !== "plain" && link !== "through") file(link === "" ? pf : other, project);
    return show(S.layered(home, ws, trusted, session));
  });
});
times(300, () => { const user = document(2, 4); askFile({ what: "load", user }, home => { file(S.userFile(home), user); return show(S.load(home)); }); });
for (const what of ["load", "theme"]) askFile({ what, plain: true, user: null, name: "mine" }, home => {
  file(home + "/.jharness", "x");
  return what === "load" ? show(S.load(home)) : `${Themes.resolve(home, "mine").problem} ${show(Themes.list(home).problems)} ${show(Secrets.load(home, () => null).get("A"))}`;
});
times(3000, () => {
  const user = g.below(8) === 0 ? null : document(1, 6), [section, key, value] = g.of([["ui", "theme", '"dracula"'], ["ui", "theme", '"Bad"'], ["agent", "maxSteps", "7"], ["agent", "compactAt", "0.5"], ["model", "x", "1"], ["files", "deny", '["\u00e9"]']]);
  askFile({ what: "set", user, section, key, value }, home => {
    const f = S.userFile(home);
    if (user !== null) file(f, user);
    S.setUserValue(home, section!, key!, JSON.parse(value!));
    return readFileSync(f, "utf8") + mode(f);
  });
});
times(1500, () => {
  const name = g.of(["mine", "x", "x", "dracula", "a-b"]), user = bytes(toText(themeText(g.below(8) === 0 ? "other" : name, 1)));
  askFile({ what: "theme", user, name }, home => {
    file(join(Themes.dir(home), name + ".json"), user);
    const r = Themes.resolve(home, name), l = Themes.list(home);
    return `${r.problem} ${theme(r.theme)} ${J.doubleText(l.themes.length).replace(".0", "")} ${show(l.problems)}`;
  });
});
const SECRET_LINES = ["A=1", " B = two words ", "export C=3", "# comment", "", "  ", "D=", "=x", "E", "F=a=b", "9G=1", "A=again", "\u00a0H=1", "I=\u00a0v\u2003", "J=é", "ENV=file", "BLANK=file", "K\u0000=1", "L=\u000bv\u001f", "#=", "M =1"];
times(3000, () => {
  const user = bytes(Array.from({ length: g.below(5) }, () => g.of(g.below(3) === 0 ? SECRET_LINES : SECRET_LINES.slice(0, 2)) + g.of(["\n", "\n", "\r\n", "\r", ""])).join("")), rights = g.of(["rw-------", "rw-------", "rw-------", "rw-------", "r--------", "rw-r-----", "rwx------", "--------x", "---------"]);
  const names = ["A", "B", "C", "D", "F", "I", "J", "K", "L", "M", "ENV", "BLANK", "toString", ""];
  askFile({ what: "secrets", user, mode: rights, names }, home => {
    const f = Secrets.fileFor(home);
    file(f, user);
    chmodSync(f, parseInt([...rights].map(c => c === "-" ? 0 : 1).join(""), 2));
    const s = Secrets.load(home, n => n === "ENV" ? "from env" : n === "BLANK" ? " \t" : null);
    return show(names.map(n => s.get(n)));
  });
});

// Links in projects: the trees stay for the other side.
times(400, i => {
  const root = `${realpathSync(out)}/links/${i}`, ws = g.below(12) === 0 ? "home" : "ws", at = join(root, ws, ".jharness"), nowhere = join(root, "nowhere");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "home/.jharness/tools"), { recursive: true });
  if (ws === "ws") mkdirSync(join(root, ws));
  const whole = g.below(10);
  if (ws === "ws" && whole < 2) symlinkSync(whole === 0 ? "../home/.jharness" : nowhere, at);
  else for (let j = g.below(16); j >= 0; j--) {
    const kind = g.of(["tools", "agents", "skills", "functions", "hooks", "commands", "plugins", "settings.json", "network.rules", "other"]);
    const p = join(at, kind, ...some(["a", "b", ".hid", "x.json", "agent.json", "prompt.md", "helpers.js", "plugin.js", "plugin.json", "c.md", "h.js", "é.js", "\n"], 0, kind === "skills" ? 7 : 3));
    try {
      mkdirSync(dirname(p), { recursive: true });
      if (g.below(4) === 0) writeFileSync(p, "x"); else symlinkSync(g.of([nowhere, join(root, "home/.jharness/tools"), "."]), p);
    } catch { /* something is there already */ }
  }
  const home = join(root, "home"), w = join(root, ws);
  ask({ kind: "links", text: root, ws }, () => `${show(ProjectFolder.links(home, w))} ${ProjectFolder.linkNotice(home, w)} ` + ["tools", "agents", "skills", "settings.json", "network.rules"]
    .map(n => [ProjectFolder.isUsers(home, w, n), ProjectFolder.loads(home, w, n), ProjectFolder.savesToUsers(home, w, n), ProjectFolder.linkOf(w, n)].join(",").replace(/,$/, ",null")).join(" "));
});

rmSync(base, { recursive: true, force: true });
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(a => a.replace(/[\\\n\r\ud800-\udfff]/g, c => "\\" + c.charCodeAt(0).toString(16))).join("\n") + "\n");
writeFileSync(join(out, "what"), questions.map(q => JSON.stringify(q)).join("\n") + "\n");
const kinds = Map.groupBy(questions.keys(), i => String(questions[i]!["what"] ?? questions[i]!.kind));
console.log(`seed ${seed}: ${questions.length} questions: ` + [...kinds].map(([n, is]) => `${is.length} ${n} (${is.filter(i => answers[i]!.startsWith("no: ")).length} refused)`).join(", "));
