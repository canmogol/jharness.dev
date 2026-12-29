// The four parsers of what others wrote, each with the rule that it keeps whatever it is given, and what its input is made of. The `*FuzzTest`s ask them from a
// seed on every run, and scripts/fuzz.ts at night, led by what the input reaches.
import { find, unrun } from "../../src/agent/jsblocks.ts";
import { ConfigError } from "../../src/config/check.ts";
import * as Settings from "../../src/config/settings.ts";
import { write } from "../../src/events/json.ts";
import * as Rules from "../../src/net/networkrules.ts";
import { DefinitionError, describe, parse as definition } from "../../src/process/tooldefinition.ts";
import { DEFAULTS, defaultText } from "../../src/process/tooldefinitions.ts";

export interface Parser {
  /** The files whose lines lead the search. */
  readonly files: readonly string[];
  readonly seeds: readonly string[];
  readonly words: readonly string[];
  /** What the parser made of the input: READ, or why it was refused. It throws when the parser broke its rule. */
  readonly holds: (input: string) => string | Promise<string>;
}
export const READ = "read";
/** The rule of the first three: an input is read, or refused with the parser's own error. */
function read(own: new (...a: never[]) => Error, parse: () => unknown): string {
  try { parse(); return READ; }
  catch (e) { if (e instanceof own) return e.message; throw e; }
}

const SETTINGS = `{"model": "claude", "models": {"claude": {"provider": "anthropic", "model": "claude-sonnet-5-5", "apiKeyEnv": "ANTHROPIC_API_KEY"},
      "lan": {"provider": "openai-compatible", "baseUrl": "http://192.168.1.2:1234/v1", "model": "q"}},
      "sandbox": {"main": {"sandbox.MaxHeapMemory": "128MB", "sandbox.MaxCPUTime": "30s", "engine.MemoryProtection": "auto"}},
      "timeouts": {"process": "5m", "processMax": "10m", "outputChars": 100000},
      "files": {"deny": ["secrets/**", "*.p12"]}, "reviewer": {"enabled": true, "model": "local", "askBelow": 0.6, "askBelowByKind": {"write": 0.15}},
      "web": {"port": 8765, "path": "/my-project", "hosts": ["mac.tail1a2b3.ts.net"]},
      "mcp": {"servers": {"files": {"command": "mcp-files", "args": ["--root", "."], "timeout": "20s"}}}}`;
/** The sections that the first leaves out. */
const MORE_SETTINGS = JSON.stringify({
  agent: { autoCompact: true, compactAt: 0.8 }, permissions: { mode: "plan" }, ui: { thinking: "hide", dictationKey: "Ctrl+T" },
  http: { maxResponseBytes: 1_000_000, logBodies: false }, git: { credentials: { "github.com": "GITHUB_TOKEN" } },
  processes: { outputChars: 1000 }, plugins: { disabled: ["a"], minInterval: "10s" }, offline: false, folderInstructions: true,
  languageServers: { go: { enabled: false } },
  checks: { afterEdit: [{ tool: "npm", op: "run", script: "lint", paths: ["web/**"] }], maxContinues: 2 },
  model: "m", models: { m: { provider: "anthropic", model: "x", contextWindow: 200_000, maxTokens: 8000,
    price: { input: 3, output: 15, tiers: [{ above: 100_000, input: 6, output: 22 }] } } },
});
const RULES = `# ~/.jharness/network.rules
default ask
allow registry.npmjs.org
allow repo.maven.apache.org
allow *.github.com
allow 10.20.0.0/16
allow build.internal.example.com:8443   # trailing comment
deny  169.254.169.254
deny  *.corp.example.com
allow [::1]:11434
deny fc00::/7
`;
/** A tool of a user's own, with a field of every type. */
export const GO = {
  description: "Go", executable: "go", proxy: "env", env: { GOFLAGS: "-mod=readonly", GOTOOLCHAIN: "local" },
  operations: { build: { args: ["build", "{race}", "{packages}"] }, test: { args: ["test", "{race}", "{count}", "{level}", "{run}", "{packages}"] },
    vet: { args: ["vet", "{packages}"] } },
  fields: {
    packages: { type: "string", pattern: "\\./[A-Za-z0-9_./-]*", default: "./..." }, race: { type: "flag", args: ["-race"] },
    count: { type: "integer", min: 1, max: 10, args: ["-count={}"] },
    level: { type: "enum", values: { short: ["-short"], full: [] } }, run: { type: "string", pattern: "[A-Za-z0-9_|^$]{1,100}", args: ["-run", "{}"] },
  },
};
const src = (folder: string, ...names: string[]): string[] => names.map(n => `src/${folder}/${n}.ts`);
const quoted = (names: string): string[] => names.split(" ").map(n => JSON.stringify(n));
const JSON_WORDS = ["{", "}", "[", "]", "\"", ":", ",", "1", "-1", "1.5", "true", "null", "\\"];

export const PARSERS = {
  settings: {
    files: src("config", "settings", "jsonread", "units", "uri", "modelprofiles", "modelprice", "timeouts",
      ..."agent check file git http languageserver mcp permission plugin process reviewer sandbox ui web".split(" ").map(s => s + "settings")),
    seeds: [SETTINGS, MORE_SETTINGS],
    words: [...JSON_WORDS, "\ud800", "\\ud800", "false", "{}", "[]", "1e999", "99999999999999999999", ...quoted("30s 1GB ~/x a/** https://h:1/x"),
      ...Settings.TOP.map(k => JSON.stringify(k)),
      ...quoted("autoCompact autoTurns backgroundQuestionWait backgroundQuestions compactAt mode plan events thinking statusLine waitingLine theme pluginRows "
        + "dictationKey maxResponseBytes maxChars logHeaders logBodies redactSecrets credentials hosts max outputChars readable enabled disabled minInterval "
        + "apiCallsPerRun afterEdit beforeDone subagents maxContinues tool op label paths mounts deny checkpointDays servers command args env secretEnv "
        + "tokenSecret url timeout writable languageId initializationOptions price tiers above input output cacheRead contextWindow maxTokens retries "
        + "promptCacheTtl summaryTokens notes askBelow denyBelow timeoutMs main subagent plugin __proto__")],
    holds: s => read(ConfigError, () => Settings.parse(s, "t")),
  },
  rules: {
    files: src("net", "networkrules", "address"),
    seeds: [RULES, "default deny\nallow 0.0.0.0/0\nallow ::/0"],
    words: ["allow ", "deny", "\n", "[", "]", ":", "::", "%", "/", "*.", "1.2.3.4", "#", " ", "\0", "é", "\ud800", "99999", "default ", "fe80::1%lo"],
    holds: s => read(ConfigError, () => Rules.parse(s, "network-rules")),
  },
  tools: {
    files: [...src("process", "tooldefinition"), ...src("events", "json")],
    seeds: [...DEFAULTS.map(defaultText), JSON.stringify(GO)],
    words: [...JSON_WORDS, ...quoted("args fields pattern ~/ {a} __proto__ type"), "\\ud800", "(", "*", "\0", "é", "1e999", "99999999999999999999"],
    // As the user's own and as a project's; and what was read can be told again.
    holds(s) {
      const as = (from: "user" | "project"): string => read(DefinitionError, () => write(describe(definition("fuzzed", s, from, "fuzzed.json", "h"))));
      const own = as("user"), project = as("project");
      return own === READ ? READ : project;
    },
  },
  replies: {
    files: src("agent", "jsblocks", "javatext"),
    seeds: ["", "```js", "```js\n"],
    words: ["```", "~~~", "````", "js", "json", "\n", "\r\n", " ", "\t", "x", "api.y(", "\u2028", "\u0085", "`", "    "],
    async holds(s) {
      const found = await find(s);
      if (found !== null && !s.includes(found.code)) throw new Error("the code found is no part of the reply");
      const why = await unrun(s);
      return found !== null ? READ : why ?? "no code";
    },
  },
} satisfies Record<string, Parser>;
