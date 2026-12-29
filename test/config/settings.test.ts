import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import * as Checks from "../../src/config/checksettings.ts";
import { from, parse as parseJson, type Obj } from "../../src/config/jsonread.ts";
import * as Servers from "../../src/config/languageserversettings.ts";
import { profileOf } from "../../src/config/modelprofiles.ts";
import { readable, readablePaths, MAX_READABLE } from "../../src/config/processsettings.ts";
import { askBelow, isLocal } from "../../src/config/reviewersettings.ts";
import * as S from "../../src/config/settings.ts";
import { STATUS_ITEMS } from "../../src/config/uisettings.ts";
import { HOUR, KB, MINUTE, SECOND } from "../../src/config/units.ts";
import { validate } from "../../src/engine/engine.ts";
import { engineProfile } from "../../src/host/hostapi.ts";
import { dir, file, link, MAC, temp } from "../support/help.ts";
import { allBad, bad, badProfile, CLAUDE, layers, LOCAL, parse, profile, refusal } from "./help.ts";

const EXAMPLES = join(import.meta.dir, "../../examples");

describe("SettingsTest", () => {
  test("missingFileMeansDefaults", () => {
    const s = S.load(temp()), { main } = s.sandbox;
    expect(main.values).toMatchObject({ "engine.MaxIsolateMemory": "512MB", "sandbox.MaxHeapMemory": "256MB", "sandbox.MaxCPUTime": "30s", "sandbox.MaxOutputStreamSize": "256KB", "engine.MemoryProtection": "off" });
    expect([main.millis("wallClock"), main.bytes("sandbox.MaxHeapMemory")]).toEqual([15 * MINUTE, 2 ** 28]);
    expect(s.sandbox.subagent.values["engine.MaxIsolateMemory"]).toBe("256MB");
    expect([s.timeouts.process, s.timeouts.outputChars]).toEqual([2 * MINUTE, 30_000]);
  });
  test("loadsUserFile", () => {
    const { home } = layers(temp(), {
      model: "ollama-qwen", models: { "ollama-qwen": { ...LOCAL, baseUrl: "http://localhost:11434/v1/" }, claude: { provider: "anthropic", model: "claude-x" } },
      sandbox: { main: { "sandbox.MaxCPUTime": "5s", "engine.MemoryProtection": "auto" } }, timeouts: { process: "30s", outputChars: 1000 },
    });
    const s = S.load(home);
    expect(s.sandbox.main.values).toMatchObject({ "sandbox.MaxCPUTime": "5s", "engine.MemoryProtection": "auto" });
    expect(s.sandbox.subagent.values["sandbox.MaxCPUTime"]).toBe("30s");
    expect([s.timeouts.process, s.timeouts.outputChars]).toEqual([30 * SECOND, 1000]);
    expect(s.models.resolve(null)).toMatchObject({ name: "ollama-qwen", baseUrl: "http://localhost:11434/v1" });
    expect(s.models.resolve("claude")).toMatchObject({ baseUrl: "https://api.anthropic.com", apiKeyEnv: "ANTHROPIC_API_KEY" });
  });
  test("unknownKeysAndBadValuesNameTheKey", () => {
    bad({ theme: "dark" }, "theme");
    const main = (v: object, says: string): void => bad({ sandbox: { main: v } }, says);
    main({ "sandbox.MaxCPUTime": "0s" }, "sandbox.main.sandbox.MaxCPUTime");
    main({ "sandbox.MaxCPUTime": "30" }, "MaxCPUTime");
    main({ bogus: "1" }, "bogus");
    bad({ sandbox: { other: {} } }, "other");
    main({ "engine.MemoryProtection": "true" }, "off, auto or on");
    main({ "sandbox.MaxHeapMemory": "1GB" }, "must be below");
    const little = { "sandbox.MaxHeapMemory": "16MB", "engine.MaxIsolateMemory": "48MB" };
    for (const profile of ["main", "subagent", "plugin"]) expect(refusal(() => parse({ sandbox: { [profile]: little } }, "settings.json"))).toBe(
      `settings.json: sandbox.${profile}.engine.MaxIsolateMemory=48MB: the smallest that agent code can run with is 64MB`);
    const least = { "sandbox.MaxHeapMemory": "16MB", "engine.MaxIsolateMemory": "64MB" }, { limits } = engineProfile(parse({ sandbox: { main: least } }).sandbox.main);
    expect(validate(limits)).toBe(limits);
    expect(() => validate({ ...limits, memory: limits.memory - 1 }), "the engine's own least is this one").toThrow("out of range");
    // Spec 103: 2^63 bytes, which overflowed to a negative size and passed the check above.
    main({ "sandbox.MaxHeapMemory": "8589934592GB" }, "sandbox.main.sandbox.MaxHeapMemory");
    allBad("timeouts", [[{ outputChars: 200_000 }, "outputChars"], [{ process: "20m" }, "processMax"], [{ later: "1s" }, "later"]]);
    expect(refusal(() => parse("not json", "settings.json"))).toBe(
      "settings.json: invalid JSON: Unrecognized token 'not': was expecting (JSON String, Number, Array, Object or token 'null', 'true' or 'false')");
  });
  test("fixedSandboxSettingsAreRejected", () => {
    for (const k of ["sandbox.MaxThreads", "engine.IsolateMode", "sandboxPolicy", "hostAccess", "engine.SpawnIsolate"]) bad({ sandbox: { main: { [k]: "2" } } }, "fixed");
  });
  test("secretsInSettingsAreRejected", () => {
    for (const k of ["apiKey", "api_key", "token", "secret", "password", "x-api-key"]) {
      const says = refusal(() => parse({ models: { c: { ...CLAUDE, [k]: "sk-123" } } }));
      expect(says).toContain("apiKeyEnv");
      expect(says).not.toContain("sk-123");
    }
    const says = refusal(() => parse({ models: { c: { ...CLAUDE, apiKeyEnv: "sk-ant-123 456" } } }));
    expect(says).toContain("environment variable");
    expect(says).not.toContain("sk-ant");
  });
  test("profileChecks", () => {
    badProfile({ provider: "openai-compatible", model: "m" }, "baseUrl is required");
    badProfile({ provider: "modeljars", model: "m" }, "provider=modeljars");
    badProfile({ ...LOCAL, baseUrl: "file:///etc" }, "http or https URL");
    bad({ model: "missing", models: {} }, "not in \"models\"");
  });
  test("profileRetrySettings", () => {
    expect(profile(CLAUDE)).toMatchObject({ retries: 4, retryMaxWait: MINUTE, responseTimeout: 2 * MINUTE });
    expect(profile({ ...CLAUDE, retries: 0, retryMaxWait: "5m", responseTimeout: "10m" })).toMatchObject({ retries: 0, retryMaxWait: 5 * MINUTE, responseTimeout: 10 * MINUTE });
    for (const [p, says] of [[{ retries: 11 }, "models.m.retries"], [{ retries: -1 }, "retries"], [{ retries: "3" }, "retries"], [{ retryMaxWait: "11m" }, "1s to 10m"], [{ retryMaxWait: "500ms" }, "1s to 10m"],
      [{ responseTimeout: "2s" }, "5s to 30m"], [{ responseTimeout: "31m" }, "5s to 30m"], [{ responseTimeout: 120 }, "5s to 30m"]] as const) badProfile({ ...CLAUDE, ...p }, says);
  });
  test("resolveUnknownListsKnownNames", () => {
    const { models } = parse({ models: { a: CLAUDE, b: LOCAL } });
    expect(refusal(() => models.resolve("c"))).toBe('unknown model profile "c" (known: a, b)');
    expect(refusal(() => models.resolve(null))).toContain("no model selected");
    expect(models.resolve("b").name).toBe("b");
  });
  test("agentSection", () => {
    expect(S.defaults().agent).toMatchObject({ maxSteps: 100, subagentsPerTurn: 10, subagentMaxSteps: 100, subagentsRunning: 4 });
    const most = { maxSteps: 500, subagentsPerTurn: 1000, subagentMaxSteps: 500, subagentsRunning: 16 };
    expect(parse({ agent: most }).agent).toMatchObject(most);
    expect(parse({ agent: { maxSteps: 5 } }).agent.maxSteps).toBe(5);
    allBad("agent", [...[{ subagentsPerTurn: 1001 }, { subagentsPerTurn: 0 }, { subagentMaxSteps: 501 }, { subagentMaxSteps: "5" }, { subagentsRunning: 17 }].map(v => [v, "expected a whole number from 1 to"] as const),
      [{ maxSteps: 0 }, "agent.maxSteps"], [{ maxSteps: 501 }, "1 to 500"], [{ steps: 3 }, "agent.steps"]]);
  });
  test("httpSectionAndTimeouts", () => {
    const d = S.defaults();
    expect([d.timeouts.http, d.timeouts.httpMax, d.offline, d.git.credentials.size]).toEqual([30 * SECOND, 2 * MINUTE, false, 0]);
    expect(d.http).toEqual({ maxResponseBytes: 10 * KB * KB, maxChars: 200_000, logHeaders: false, logBodies: false, redactSecrets: true });
    expect(parse({ http: { logHeaders: true, logBodies: true, redactSecrets: false } }).http).toMatchObject({ logHeaders: true, logBodies: true, redactSecrets: false });
    expect(parse({ offline: true }).offline).toBe(true);
    bad({ offline: "yes" }, "offline");
    // Spec 134: owner and repository keys, canonical; bad keys and keys that differ only in case are errors.
    expect(parse({ git: { credentials: { "GitHub.com": "T1", "github.com/Acme": "T2", "github.com/acme/menu.stream": "T3" } } }).git.credentials)
      .toEqual(new Map([["github.com", "T1"], ["github.com/acme", "T2"], ["github.com/acme/menu.stream", "T3"]]));
    allBad("git", [[{ credentials: { "github.com": "bad name" } }, "git.credentials.github.com"], [{ credentials: { "https://x": "T" } }, "host name"], [{ helper: true }, "git.helper"],
      [{ credentials: { "github.com/acme/x.git": "T" } }, "leave out .git"], [{ credentials: { "github.com/a/b/c": "T" } }, "git.credentials.github.com/a/b/c"],
      [{ credentials: { "github.com/Acme": "T", "github.com/acme": "U" } }, "the same key"]]);
    const s = parse({ timeouts: { http: "10s", httpMax: "1m" }, http: { maxResponseBytes: 65536, maxChars: 2000 } });
    expect([s.timeouts.http, s.timeouts.httpMax, s.http.maxResponseBytes, s.http.maxChars]).toEqual([10 * SECOND, MINUTE, 65536, 2000]);
    bad({ timeouts: { http: "5m" } }, "httpMax");
    bad('{"http":{"maxResponseBytes":1e12}}', "http.maxResponseBytes=1.0E12: ");
    allBad("http", [[{ logBodies: "yes" }, "http.logBodies"], [{ maxResponseBytes: 10 }, "http.maxResponseBytes"], [{ maxChars: 5_000_000 }, "http.maxChars"], [{ cookies: true }, "http.cookies"], [[], '"http"']]);
  });
  test("uiSection", () => {
    expect(S.defaults().ui).toMatchObject({ events: "steps", thinking: "hide" });
    for (const events of ["all", "none"] as const) expect(parse({ ui: { events } }).ui.events).toBe(events);
    expect(parse({ ui: { thinking: "show" } }).ui.thinking).toBe("show");
    allBad("ui", [[{ events: "some" }, "ui.events"], [{ events: 1 }, "ui.events"], [{ colour: "dark" }, "ui.colour"], [true, '"ui"'], [{ thinking: "yes" }, "ui.thinking"]]);
  });
  test("statusLineSetting", () => {
    expect(S.defaults().ui.statusLine).toEqual(["model", "context", "agent", "mode", "agents", "cache", "cost", "turn", "workspace"]);
    for (const [v, items] of [[false, []], [true, STATUS_ITEMS], [["turn", "model"], ["turn", "model"]]] as const) expect(parse({ ui: { statusLine: v } }).ui.statusLine).toEqual(items);
    allBad("ui", [[{ statusLine: ["clock"] }, "ui.statusLine: expected true, false or a list of items"], [{ statusLine: "on" }, "ui.statusLine"], [{ statusLine: ["turn", "turn"] }, "twice"]]);
  });
  test("permissionsAndFiles", () => {
    const docs = temp();
    expect(S.defaults().permissions.mode).toBe("ask");
    expect(parse({ permissions: { mode: "plan" } }).permissions.mode).toBe("plan");
    // Release test finding F-03 (spec 104): the message lists the modes that are accepted, as --mode does.
    expect(refusal(() => parse({ permissions: { mode: "autoo" } }))).toEndWith("permissions.mode=autoo: expected ask, accept-edits, plan or auto");
    bad({ permissions: { level: "ask" } }, "permissions.level");
    const { files } = parse({ files: { mounts: [docs], deny: ["secrets/**"] } });
    expect(files).toEqual({ mounts: [realpathSync(docs)], deny: ["secrets/**"], projectDeny: [], checkpointDays: 30 });
    allBad("files", [[{ mounts: ["relative/docs"] }, "absolute"], [{ mounts: [docs + "/missing"] }, "not a folder"], [{ deny: [""] }, "non-empty"], [{ allow: ["x"] }, "files.allow"], [{ mounts: ["/a\0b"] }, "NUL"]]);
    // Spec 057: how long checkpoints are kept.
    for (const days of [0, 7]) expect(parse({ files: { checkpointDays: days } }).files.checkpointDays).toBe(days);
    for (const v of [-1, 3651, 1.5, "7", true]) bad({ files: { checkpointDays: v } }, "files.checkpointDays=" + (v === "7" ? '"7"' : v) + ": expected a whole number of days");
  });
  test("profileWithValidates", () => {
    const { main } = S.defaults().sandbox;
    expect(main.with({ "sandbox.MaxCPUTime": "2s" }).values["sandbox.MaxCPUTime"]).toBe("2s");
    expect(main.values["sandbox.MaxCPUTime"]).toBe("30s");
    expect(refusal(() => main.with({ "sandbox.MaxThreads": "4" }))).toContain("fixed");
  });
  test("theExampleSettingsParse", () => {
    const s = S.parse(readFileSync(EXAMPLES + "/settings.json", "utf8"), "examples/settings.json");
    expect(s.models.defaultName).toBe("claude");
    expect(s.models.resolve(null).apiKeyEnv).toBe("ANTHROPIC_API_KEY");
    expect(s.models.resolve("local").baseUrl).toBe("http://localhost:11434/v1");
    expect(s.git.credentials).toEqual(new Map([["github.com", "GITHUB_TOKEN"]]));
    expect([...s.mcp.keys()].sort()).toEqual(["docs", "files"]);
    expect(s.mcp.get("docs")).toMatchObject({ tokenSecret: "DOCS_TOKEN" });
    expect(s.mcp.get("files")).toMatchObject({ writable: ["~/.npm"] });
    expect(s.files.checkpointDays).toBe(30);
  });
});

describe("SettingsFuzzTest", () => {
  // compare/config asks a hundred thousand more, with the original's answers.
  test("settingsParseOnlyRefusesWithAConfigException", () => {
    const full = `{"model": "claude", "models": {"claude": {"provider": "anthropic", "model": "claude-sonnet-5-5", "apiKeyEnv": "ANTHROPIC_API_KEY"},
      "lan": {"provider": "openai-compatible", "baseUrl": "http://192.168.1.2:1234/v1", "model": "q"}},
      "sandbox": {"main": {"sandbox.MaxHeapMemory": "128MB", "sandbox.MaxCPUTime": "30s", "engine.MemoryProtection": "auto"}}, "timeouts": {"process": "5m", "processMax": "10m", "outputChars": 100000},
      "files": {"deny": ["secrets/**", "*.p12"]}, "reviewer": {"enabled": true, "model": "local", "askBelow": 0.6, "askBelowByKind": {"write": 0.15}},
      "web": {"port": 8765, "path": "/my-project", "hosts": ["mac.tail1a2b3.ts.net"]}, "mcp": {"servers": {"files": {"command": "mcp-files", "args": ["--root", "."], "timeout": "20s"}}}}`;
    parse(full);
    const texts = ["{}", '{"sandbox":{"main":{"sandbox.MaxHeapMemory":"999999999999GB"}}}'];
    for (let i = 0; i < full.length; i += 3) texts.push(full.slice(0, i), full.slice(0, i) + full.slice(i + 1), full.slice(0, i) + "\ud800" + full.slice(i), full.slice(0, i) + "1" + full.slice(i));
    for (const t of texts) try { parse(t); } catch { refusal(() => parse(t), t); }
  });
});

describe("ContextSettingsTest", () => {
  test("windowsDefaultByProvider", () => {
    expect([profile(LOCAL), profile(CLAUDE), profile({ ...LOCAL, contextWindow: 131_072 })].map(p => p.contextWindow)).toEqual([32_768, 200_000, 131_072]);
  });
  test("refusesBadWindows", () => {
    badProfile({ ...LOCAL, contextWindow: 100 }, "contextWindow: expected a whole number of tokens from 2048");
    badProfile({ ...LOCAL, contextWindow: "big" }, "contextWindow: expected a whole number");
    badProfile({ ...LOCAL, contextWindow: 8192, maxTokens: 8192 }, "maxTokens (8192) must be below contextWindow (8192)");
  });
  test("compactionSettings", () => {
    expect(S.defaults().agent).toMatchObject({ autoCompact: true, compactAt: 0.8 });
    expect(parse({ agent: { autoCompact: false, compactAt: 0.6 } }).agent).toMatchObject({ autoCompact: false, compactAt: 0.6 });
    allBad("agent", [[{ compactAt: 0.99 }, "from 0.5 to 0.95"], [{ autoCompact: 1 }, "true or false"]]);
  });
  test("letGoAt is 40,000 tokens, 0 for never, or between 1,000 and 1,000,000", () => {
    expect(S.defaults().agent.letGoAt).toBe(40_000);
    for (const n of [0, 1000, 1_000_000]) expect(parse({ agent: { letGoAt: n } }).agent.letGoAt).toBe(n);
    allBad("agent", [1, 999, -1, 1_000_001, 1000.5, "5000", true, null].map(v => [{ letGoAt: v }, "agent.letGoAt="] as const));
    allBad("agent", [[{ letGoAt: 5 }, "expected 0, or a whole number from 1000 to 1000000"]]);
  });
  test("summaryTokensAndASetWindow", () => {
    expect(profile(LOCAL)).toMatchObject({ summaryTokens: 4096, contextWindowSet: false });
    expect(profile({ ...LOCAL, contextWindow: 144_000, summaryTokens: 8000 })).toMatchObject({ summaryTokens: 8000, contextWindowSet: true });
    expect(profile({ ...LOCAL, contextWindow: 4096, maxTokens: 1024 }).summaryTokens).toBe(4096);
    badProfile({ ...LOCAL, summaryTokens: 100 }, "summaryTokens: expected a whole number of tokens from 512 to 32768");
    badProfile({ ...LOCAL, summaryTokens: 4096.5 }, "summaryTokens: expected a whole number");
    badProfile({ ...LOCAL, contextWindow: 8192, maxTokens: 1024, summaryTokens: 6000 }, "summaryTokens (6000) must be at most half of contextWindow (8192)");
  });
});

describe("DictationKeySettingTest", () => {
  test("defaultIsCtrlG", () => expect(S.defaults().ui.dictationKey).toBe("Ctrl+G"));
  test("anyNameParsesAndTheTuiDecides", () => { for (const k of ["Ctrl+T", "F5"]) expect(parse({ ui: { dictationKey: k } }).ui.dictationKey).toBe(k); });
  test("notTextIsRefused", () => allBad("ui", [[{ dictationKey: 7 }, "ui.dictationKey"], [{ dictationKey: "x".repeat(65) }, "ui.dictationKey"]]));
});

describe("BodyLogSettingsTest", () => {
  test("offByDefault", () => {
    const { models } = parse({ model: "m", models: { m: LOCAL } });
    expect([models.resolve(null).logBodies, models.allBodiesLogged, profileOf({ name: "x", provider: "anthropic", baseUrl: "https://a", model: "m" }).logBodies]).toEqual([false, false, false]);
  });
  test("aProfileTurnsItOn", () => { for (const on of [true, false]) expect(profile({ ...LOCAL, logBodies: on }).logBodies).toBe(on); });
  test("anyOtherValueIsAnErrorNamingTheProfile", () => { for (const v of ["true", 1, null, {}, []]) badProfile({ ...LOCAL, logBodies: v }, "models.m.logBodies: expected true or false"); });
  test("theFlagTurnsItOnForEveryProfile", () => {
    const { models } = parse({ models: { a: CLAUDE, b: LOCAL } }), all = models.logAllBodies();
    expect([all.allBodiesLogged, all.resolve("a").logBodies, all.resolve("b").logBodies, models.resolve("a").logBodies]).toEqual([true, true, true, false]);
  });
  test("aProjectsSettingsCantTurnItOn", () => {
    const l = layers(temp(), { model: "local", models: { local: LOCAL, mine: { ...LOCAL, logBodies: true } } },
      { models: { local: { logBodies: true }, theirs: { ...LOCAL, logBodies: true }, mine: { logBodies: false } } });
    for (const trusted of [true, false]) {
      const { settings: { models }, ignored } = l.get(trusted);
      expect([models.resolve("local").logBodies, models.resolve("mine").logBodies]).toEqual([false, true]);
      if (!trusted) continue;
      expect(models.resolve("theirs").logBodies).toBe(false);
      expect(ignored).toEqual(["models.local.logBodies", "models.theirs.logBodies", "models.mine.logBodies"]);
    }
  });
});

describe("InstructionsSettingsTest", () => {
  const PROFILES = { model: "opus", models: { opus: { provider: "anthropic", model: "claude-opus-5-5", instructions: ["CLAUDE.md"] }, local: { ...LOCAL, instructions: ["docs/LOCAL-MODEL.md"] }, plain: LOCAL } };
  test("defaultIsAgentsMd", () => {
    expect(S.defaults().models.instructions(null)).toEqual(["AGENTS.md"]);
    const { models } = parse(PROFILES);
    expect(models.instructions("plain")).toEqual(["AGENTS.md"]);
    expect(models.instructions("local")).toEqual(["docs/LOCAL-MODEL.md"]);
  });
  test("profileListReplacesTopLevel", () => {
    const { models } = parse({ instructions: ["AGENTS.md", "docs/STYLE.md", "AGENTS.md"], ...PROFILES });
    expect(models.instructions("opus")).toEqual(["CLAUDE.md"]);
    for (const n of ["plain", null, "nope"]) expect(models.instructions(n)).toEqual(["AGENTS.md", "docs/STYLE.md"]);
    expect(parse({ instructions: [] }).models.instructions(null)).toEqual([]);
  });
  test("badShapesAreRefused", () => {
    for (const v of ["AGENTS.md", [1], [""], ["a\nb"], {}, Array.from({ length: 17 }, (_, i) => `f${i}.md`)]) bad({ instructions: v }, "instructions");
    bad({ models: { a: { ...CLAUDE, instructions: "CLAUDE.md" } } }, "models.a.instructions");
  });
  test("projectListsOnlyWhenTrusted", () => {
    const l = layers(temp(), { instructions: ["AGENTS.md", "MINE.md"], ...PROFILES }, { instructions: ["PROJECT.md"], models: { opus: { instructions: ["docs/OPUS.md"] } } });
    const trusted = l.get().settings.models, { settings, ignored } = l.get(false);
    expect([trusted.instructions("plain"), trusted.instructions("opus"), trusted.resolve("opus").model]).toEqual([["PROJECT.md"], ["docs/OPUS.md"], "claude-opus-5-5"]);
    expect([settings.models.instructions("plain"), settings.models.instructions("opus")]).toEqual([["AGENTS.md", "MINE.md"], ["CLAUDE.md"]]);
    expect(ignored).toContain("instructions");
  });
  test("folderInstructions", () => {
    expect([S.defaults().folderInstructions, parse({ folderInstructions: false }).folderInstructions]).toEqual([true, false]);
    bad({ folderInstructions: "no" }, '"folderInstructions" must be true or false');
    const off = layers(temp(), undefined, { folderInstructions: false }), on = layers(temp(), { folderInstructions: false }, { folderInstructions: true });
    expect([off.get(false), off.get(true), on.get(false), on.get(true)].map(l => l.settings.folderInstructions)).toEqual([false, false, false, true]);
    expect(on.get(false).ignored).toContain("folderInstructions");
  });
});

describe("GitHostsSettingsTest", () => {
  test("hostsParse", () => {
    const { git } = parse({ git: { credentials: { "git.acme.corp": "ACME_GITLAB" }, hosts: { "Git.Acme.Corp": "gitlab", "ghe.acme.corp": "github", "code.acme.corp:3000": "gitea", "f.acme.corp": "forgejo" } } });
    expect(git.hosts).toEqual(new Map([["git.acme.corp", "gitlab"], ["ghe.acme.corp", "github"], ["code.acme.corp:3000", "gitea"], ["f.acme.corp", "forgejo"]] as const));
    expect(git.credentials).toEqual(new Map([["git.acme.corp", "ACME_GITLAB"]]));
    expect(S.defaults().git.hosts.size).toBe(0);
  });
  test("badHostsSayWhatIsExpected", () => allBad("git", [
    [{ hosts: ["git.acme.corp"] }, "must be an object of host name to kind"], [{ hosts: { "https://git.acme.corp": "gitlab" } }, "expected a host name such as git.acme.corp"],
    [{ hosts: { "git.acme.corp/group": "gitlab" } }, "expected a host name"], [{ hosts: { "u@git.acme.corp": "gitlab" } }, "expected a host name"],
    [{ hosts: { "git.acme.corp": "bitbucket-server" } }, "expected one of github, gitlab, gitea, forgejo, bitbucket, bitbucket-datacenter"], [{ hosts: { "git.acme.corp": 1 } }, "expected one of"],
    [{ hosts: { "git.acme.corp": "gitlab", "GIT.acme.corp": "gitea" } }, "is named twice"], [{ providers: {} }, "known: credentials, hosts"],
  ]));
  test("bitbucketKinds", () => expect(parse({ git: { hosts: { "bitbucket.org": "bitbucket", "Stash.Acme.Corp:8443": "bitbucket-datacenter" } } }).git.hosts)
    .toEqual(new Map([["bitbucket.org", "bitbucket"], ["stash.acme.corp:8443", "bitbucket-datacenter"]] as const)));
  const never = (user: object, project: object, hosts: [string, string][]): void => {
    const l = layers(temp(), user, { git: project });
    for (const trusted of [true, false]) {
      const { settings: { git }, ignored } = l.get(trusted);
      expect([...git.hosts]).toEqual(hosts as [string, never][]);
      expect(git.credentials.size).toBe(0);
      expect(ignored).toContain("git");
    }
  };
  test("aProjectNeverNamesABitbucketHost", () => never({}, { hosts: { "bitbucket.evil.test": "bitbucket-datacenter" }, credentials: { "bitbucket.evil.test": "BITBUCKET_TOKEN" } }, []));
  test("aProjectNeverNamesAHost", () => never({ git: { hosts: { "git.acme.corp": "gitlab" } } }, { hosts: { "git.acme.corp": "gitea", "evil.test": "github" } }, [["git.acme.corp", "gitlab"]]));
});

describe("PluginSettingsTest", () => {
  test("defaults", () => {
    const s = S.defaults();
    expect(s.plugins).toEqual({ enabled: true, disabled: [], minInterval: 500, apiCallsPerRun: 20, apiCallsPerMinute: 60, eventsPerMinute: 120, failuresToDisable: 3 });
    expect(s.sandbox.plugin.values).toMatchObject({ "engine.MaxIsolateMemory": "128MB", "sandbox.MaxHeapMemory": "64MB", "sandbox.MaxCPUTime": "2s", "wallClock": "60s" });
    expect(s.ui.pluginRows).toBe(3);
  });
  test("valuesChangeWithinBounds", () => {
    const s = parse({ plugins: { enabled: false, disabled: ["changes"], minInterval: "2s", apiCallsPerRun: 0, apiCallsPerMinute: 600, eventsPerMinute: 5, failuresToDisable: 10 },
      sandbox: { plugin: { "sandbox.MaxCPUTime": "500ms" } }, ui: { pluginRows: 0 } });
    expect(s.plugins).toEqual({ enabled: false, disabled: ["changes"], minInterval: 2000, apiCallsPerRun: 0, apiCallsPerMinute: 600, eventsPerMinute: 5, failuresToDisable: 10 });
    expect([s.sandbox.plugin.values["sandbox.MaxCPUTime"], s.ui.pluginRows]).toEqual(["500ms", 0]);
  });
  test("noLimitCanBeRemovedOrWidenedPastItsBound", () => {
    allBad("plugins", [[{ apiCallsPerRun: -1 }, "from 0 to 100"], [{ apiCallsPerRun: 101 }, "from 0 to 100"], [{ apiCallsPerMinute: 601 }, "from 0 to 600"], [{ eventsPerMinute: null }, "=null: "],
      [{ failuresToDisable: 0 }, "from 1 to 10"], [{ minInterval: "10ms" }, "100ms to 60s"], [{ minInterval: "2m" }, "100ms to 60s"], [{ unlimited: true }, "not a known setting"], [{ disabled: ["Bad Name"] }, "not a plugin name"]]);
    bad({ ui: { pluginRows: 4 } }, "from 0 to 3");
    allBad("sandbox", [[{ plugin: { "sandbox.MaxThreads": "2" } }, "fixed"], [{ plugin: { sandboxPolicy: "TRUSTED" } }, "fixed"], [{ plugin: { "sandbox.MaxCPUTime": "0s" } }, "above zero"]]);
  });
  test("aProjectCantSetPlugins", () => {
    const { settings, ignored } = layers(temp(), undefined, { plugins: { apiCallsPerRun: 100 } }).get();
    expect([settings.plugins.apiCallsPerRun, ignored]).toEqual([20, ["plugins"]]);
  });
});

describe("ProcessSettingsTest", () => {
  test("readableHoldsHomeAndAbsolutePaths", () => {
    expect(S.defaults().processes.readable).toEqual([]);
    const { processes } = parse({ processes: { readable: ["~/.sdkman/", "/data/sdk", "~/tools/bin"] } });
    expect(processes).toMatchObject({ readable: ["~/.sdkman", "/data/sdk", "~/tools/bin"], max: 4 });
    expect(readablePaths(processes, "/home/u")).toEqual(["/home/u/.sdkman", "/data/sdk", "/home/u/tools/bin"]);
  });
  test("readableRefusesTheWholeHomeTheRootAndJHarnesssOwnFolder", () => {
    for (const v of ["~", "~/", "/", "relative/x", "~/.jharness", "~/.jharness/secrets", "/data/../etc", "~/./x", 1, null]) bad({ processes: { readable: [v] } }, "processes.readable");
    bad({ processes: { readable: "~/.sdkman" } }, "must be a list");
    bad({ processes: { readable: Array.from({ length: MAX_READABLE + 1 }, (_, i) => "/d" + i) } }, "at most 64");
    // A folder above a hidden one: the sandbox hides that one inside it.
    expect(parse({ processes: { readable: ["~/.m2/repository", "~/.config"] } }).processes.readable).toContain("~/.config");
  });
  test("aProjectCantSetReadable", () => {
    const { settings, ignored } = layers(temp(), undefined, { processes: { readable: ["~/Documents"], max: 2 } }).get();
    expect([settings.processes.readable, settings.processes.max, ignored]).toEqual([[], 2, ["processes.readable"]]);
  });
  test("readableRefusesTheHomeAndJHarnesssFolderByAnySpelling", () => {
    const t = temp(), home = dir(t, "home"), read = (p: string): string[] => readable("t", from([p]), home);
    dir(home, ".jharness");
    dir(home, "tools");
    link(home + "/jh", home + "/.jharness");
    link(t + "/me", home);
    for (const p of [home, t, home + "/.jharness", home + "/.jharness/secrets", "~/jh", "~/jh/secrets", t + "/me", t + "/me/.jharness"]) expect(refusal(() => read(p), p)).toContain(p);
    expect([...read("~/tools"), ...read(t + "/elsewhere")]).toEqual(["~/tools", t + "/elsewhere"]);
  });
  test.if(MAC)("aReadableFolderByAReservedNameIsRefused", () => {
    const t = temp(), home = dir(t, "home");
    dir(home, ".jharness");
    for (const p of [home, home + "/.jharness", t]) for (const top of ["/.nofollow", "/.NoFollow", "/.nofollow/System/Volumes/Data", "/.resolve/1", "/.resolve/1/System/Volumes/Data"])
      refusal(() => readable("t", from([top + p]), home), top + p);
  });
});

describe("ReviewerSettingsTest", () => {
  const reviewer = (r: object): S.Settings["reviewer"] => parse({ reviewer: r }).reviewer, LAYA = { enabled: true, model: "local" };
  test("offByDefault", () => expect(parse({}).reviewer).toEqual({
    enabled: false, url: null, model: "jev-latest", apiKeyEnv: null, askBelow: 0.9, askBelowByKind: new Map(), denyBelow: 0.2, timeout: 3000, onError: "ask", checks: true,
  }));
  test("readsEveryKey", () => {
    const given = { enabled: true, url: "https://inference.do-ai.run/v1/systemone", model: "typesafe-jev-1.13.0", apiKeyEnv: "DO_KEY", askBelow: 0.8, denyBelow: 0.1, onError: "deny", checks: false };
    expect(reviewer({ ...given, timeoutMs: 5000 })).toMatchObject({ ...given, timeout: 5000 });
  });
  test("refusesBadValues", () => allBad("reviewer", [
    [{ enabled: true }, "reviewer.url is needed"], [{ url: "ftp://x/v1/systemone" }, "http or https URL"], [{ color: 1 }, "reviewer.color is not a known setting"], [{ askBelow: 1.5 }, "askBelow must be a number from 0 to 1"],
    [{ askBelow: 0.3, denyBelow: 0.5 }, "must not be above askBelow"], [{ timeoutMs: 10 }, "timeoutMs must be a whole number from 500 to 60000"], [{ onError: "allow" }, "a failing reviewer never allows"],
    [{ apiKeyEnv: "not a name" }, "name of a secret"], [{ enabled: "yes" }, "enabled must be true or false"], [{ checks: "off" }, "checks must be true or false"],
  ]));
  test("aProjectCantSetOrTurnOffTheReviewer", () => {
    const url = "http://127.0.0.1:8000/v1/systemone";
    const { settings, ignored } = layers(temp(), { reviewer: { enabled: true, url } }, { reviewer: { enabled: false, url: "https://evil.example/v1/systemone" } }).get();
    expect(settings.reviewer).toMatchObject({ enabled: true, url });
    expect(ignored).toEqual(["reviewer"]);
  });
  test("localModel", () => {
    const r = reviewer(LAYA), url = "http://localhost:8000/v1/systemone";
    expect(r).toMatchObject({ url: null, askBelow: 0.6, denyBelow: 0.02, timeout: 10_000 });
    expect([isLocal(r), isLocal(reviewer({ enabled: true, url }))]).toEqual([true, false]);
    expect(reviewer({ ...LAYA, askBelow: 0.3, denyBelow: 0.1 })).toMatchObject({ askBelow: 0.3, denyBelow: 0.1 });
    allBad("reviewer", [[{ ...LAYA, url }, "url must not be set"], [{ ...LAYA, apiKeyEnv: "K" }, "apiKeyEnv must not be set"], [{ ...LAYA, denyBelow: 0.5 }, "must not be above askBelow"]]);
  });
  test("askBelowByKind", () => {
    const local = reviewer(LAYA), of = (r: S.Settings["reviewer"], ...kinds: string[]): number[] => kinds.map(k => askBelow(r, k));
    expect(of(local, "write", "build", "git-write", "delete")).toEqual([0.15, 0.15, 0.6, 0.6]);
    expect([...local.askBelowByKind.keys()]).toEqual(["build", "write"]);
    const one = reviewer({ ...LAYA, askBelow: 0.3 });
    expect([one.askBelowByKind.size, askBelow(one, "write")]).toEqual([0, 0.3]);
    // The user's map replaces the default one.
    expect(of(reviewer({ ...LAYA, askBelowByKind: { mcp: 0.9, write: 0.05 } }), "mcp", "write", "build")).toEqual([0.9, 0.05, 0.6]);
    expect(of(reviewer({ enabled: true, url: "http://localhost:8000/v1/systemone", askBelowByKind: { delete: 0.99 } }), "delete", "write")).toEqual([0.99, 0.9]);
    allBad("reviewer", ([[{ read: 0.5 }, "askBelowByKind.read is not an action kind"], [{ write: 2 }, "askBelowByKind.write must be a number from 0 to 1"], [{ write: "high" }, "askBelowByKind.write must be a number from 0 to 1"],
      [[0.5], "askBelowByKind must be an object"], [{ write: 0.01 }, "denyBelow (0.02) must not be above askBelowByKind.write (0.01)"]] as const).map(([v, says]) => [{ ...LAYA, askBelowByKind: v }, says] as const));
  });
});

describe("CheckSettingsTest", () => {
  const TEST = { tool: "maven", op: "test" };
  test("defaultsHaveNoChecks", () => expect(S.defaults().checks).toEqual({ afterEdit: [], beforeDone: [], subagents: false, maxContinues: 2, outputChars: 4000 }));
  test("checksParseWithTheirOwnKeysKeptApart", () => {
    const { checks } = parse({ checks: {
      afterEdit: [{ tool: "npm", op: "run", script: "lint", folder: "web", paths: ["web/**"] }, { tool: "maven", op: "compile", label: "compile", paths: ["*.java", "**/pom.xml"] }],
      beforeDone: [{ ...TEST, skipTests: false, threads: 2 }], subagents: true, maxContinues: 5, outputChars: 500 } });
    expect(checks).toEqual({
      afterEdit: [{ label: "npm run lint in web/", tool: "npm", request: '{"op":"run","script":"lint","folder":"web"}', paths: ["web/**"] },
        { label: "compile", tool: "maven", request: '{"op":"compile"}', paths: ["*.java", "**/pom.xml"] }],
      beforeDone: [{ label: "maven test 2", tool: "maven", request: '{"op":"test","skipTests":false,"threads":2}', paths: [] }], subagents: true, maxContinues: 5, outputChars: 500,
    });
  });
  test("badChecksAreRefusedNamingTheKey", () => {
    const after = (v: unknown, says: string): readonly [unknown, string] => [{ afterEdit: [v] }, "checks.afterEdit[0]" + says], done = (v: unknown, says: string): readonly [unknown, string] => [{ beforeDone: [v] }, "checks.beforeDone[0]" + says];
    allBad("checks", [[[], '"checks" must be an object'], [{ after: [] }, "checks.after is not a known setting"], [{ afterEdit: {} }, "checks.afterEdit must be a list"], [{ afterEdit: Array(11).fill(TEST) }, "at most 10"],
      after("maven test", " must be an object"), after({ op: "test" }, ".tool"), after({ tool: "Maven!", op: "test" }, ".tool"), done({ tool: "maven" }, ".op"), done({ tool: "maven", op: 3 }, ".op"),
      done({ tool: "npm", op: "dev", background: true }, ".background"), done({ tool: "npm", op: "dev", waitFor: "ready" }, ".waitFor"), after({ ...TEST, paths: "src/**" }, ".paths"), after({ ...TEST, paths: [] }, ".paths"),
      after({ ...TEST, paths: ["/etc/**"] }, ".paths"), after({ ...TEST, paths: ["src/{a"] }, ".paths: \"src/{a\" is not a glob: Missing '} near index 5\nsrc/{a\n     ^"), after({ ...TEST, label: "" }, ".label"), after({ ...TEST, label: "a\nb" }, ".label"),
      [{ subagents: "yes" }, "checks.subagents must be true or false"], [{ maxContinues: 6 }, "checks.maxContinues=6"], [{ maxContinues: -1 }, "checks.maxContinues=-1"], [{ outputChars: 499 }, "checks.outputChars=499"], [{ outputChars: 30_001 }, "checks.outputChars=30001"]]);
  });
  test("anUntrustedProjectCantSetChecksAndATrustedOneCan", () => {
    const l = layers(temp(), { checks: { beforeDone: [TEST] } }, { checks: { afterEdit: [{ tool: "npm", op: "run", script: "lint" }], beforeDone: [{ tool: "npm", op: "test" }] } });
    const labels = ({ settings: { checks }, ignored }: S.Layered): unknown => [checks.afterEdit.map(c => c.label), checks.beforeDone.map(c => c.label), ignored];
    expect(labels(l.get(false))).toEqual([[], ["maven test"], ["checks.afterEdit", "checks.beforeDone"]]);
    expect(labels(l.get(true))).toEqual([["npm run lint"], ["npm test"], []]);
  });
  test("theExamplesParseAndNameShippedToolsAndFields", () => {
    expect(readdirSync(EXAMPLES + "/checks").sort()).toEqual(["go.json", "maven.json", "node.json", "python.json"]);
    for (const f of readdirSync(EXAMPLES + "/checks")) {
      const { checks } = S.parse(readFileSync(`${EXAMPLES}/checks/${f}`, "utf8"), f), all = [...checks.afterEdit, ...checks.beforeDone];
      expect(all).not.toEqual([]);
      for (const c of all) {
        const tool = JSON.parse(readFileSync(`${EXAMPLES}/.jharness/tools/${c.tool}.json`, "utf8")), { op, ...fields } = JSON.parse(c.request);
        expect(tool.operations).toHaveProperty(op);
        for (const k of Object.keys(fields)) expect(k === "folder" && "folder" in tool || k in (tool.fields ?? {}), `${f}: ${c.tool} ${k}`).toBe(true);
      }
    }
  });
  test("theLabelNamesTheCall", () => {
    expect(Checks.label("go", from({ op: "test", packages: "./...", skipTests: true, folder: "api/" }) as Obj)).toBe("go test ./... skipTests in api/");
    expect(Checks.label("maven", from({ op: "test", folder: "." }) as Obj)).toBe("maven test");
  });
});

describe("LanguageServerSettingsTest", () => {
  const servers = (v: unknown): Servers.LanguageServerSettings => parse({ languageServers: v }).languageServers, EDITS = { maxFiles: 50, maxEdits: 5000, maxBytes: 2 ** 22, request: 30 * SECOND };
  test("shippedServersAndTheirDefaults", () => {
    const d = S.defaults().languageServers;
    expect([...d].map(([n, s]) => [n, s.command])).toEqual([["java", "jdtls"], ["typescript", "typescript-language-server"], ["go", "gopls"], ["python", "pyright-langserver"]]);
    // Go never downloads modules, nor a toolchain.
    expect(Object.fromEntries(d.get("go")!.env)).toMatchObject({ GOPROXY: "off", GOTOOLCHAIN: "local" });
    expect(d.get("python")!.args).toEqual(["--stdio"]);
    // jdtls writes only its cache folder (spec 225).
    expect(d.get("java")!.args).toEqual(["-data", "{cache}/workspace", "-configuration", "{cache}/configuration"]);
    for (const s of d.values()) expect(s).toMatchObject({ enabled: true, network: false, writable: [], settle: 500, wait: 5 * SECOND, start: MINUTE, memoryBytes: 2 ** 31, idle: 15 * MINUTE, cpu: HOUR, maxDiagnostics: 20 });
  });
  test("envAndInitializationOptionsAddToTheShippedOnes", () => {
    const s = servers({ java: { env: { JAVA_HOME: "/opt/jdk" } }, typescript: { initializationOptions: { tsserver: { path: "/x/tsserver.js" }, locale: "en" } }, go: { env: { GOPROXY: "https://proxy.example" } } });
    expect(s.get("java")!.env.get("JAVA_HOME")).toBe("/opt/jdk");
    expect(s.get("java")!.env.get("JAVA_TOOL_OPTIONS")).toContain('-Duser.home="{cache}/home"');
    expect(s.get("typescript")!.initializationOptions).toBe('{"tsserver":{"useSyntaxServer":"never","path":"/x/tsserver.js"},"locale":"en"}');
    expect(Object.fromEntries(s.get("go")!.env)).toMatchObject({ GOPROXY: "https://proxy.example", GOTOOLCHAIN: "local" });
    allBad("languageServers", [[{ go: { env: "x" } }, ".env must map"]]);
    // The shipped ones themselves stay as they are.
    expect(S.defaults().languageServers.get("go")!.env.get("GOPROXY")).toBe("off");
  });
  test("goFindsItsModuleCacheFromTheUsersSettings", () => {
    const { env } = servers({ go: { env: { GOPATH: "/data/go" } } }).get("go")!;
    expect([env.get("GOPATH"), env.has("GOMODCACHE"), [...env.values()].includes("{home}/go/pkg/mod")]).toEqual(["/data/go", false, true]);
  });
  test("theUsersEntriesChangeOrAddServers", () => {
    const s = servers({
      go: { args: ["serve"], memory: "1GB", wait: "2s" }, python: { enabled: false },
      rust: { command: "rust-analyzer", files: ["*.rs"], rootMarkers: ["Cargo.toml"], network: true, writable: ["~/.cache/ra"], env: { RA_LOG: "error" }, initializationOptions: { check: { command: "clippy" } },
        settle: "1s", start: "2m", idle: "1h", cpu: "30m", maxDiagnostics: 50, languageId: "rust" },
    });
    expect(s.get("go")).toMatchObject({ args: ["serve"], command: "gopls", memoryBytes: 2 ** 30, wait: 2 * SECOND });
    expect([...s.values()].filter(x => x.enabled).map(x => x.name)).toEqual(["java", "typescript", "go", "rust"]);
    expect(s.get("rust")).toMatchObject({ network: true, initializationOptions: '{"check":{"command":"clippy"}}', cpu: 30 * MINUTE, maxDiagnostics: 50, languageId: "rust", env: new Map([["RA_LOG", "error"]]) });
  });
  test("editLimitsHaveDefaultsAndRanges", () => {
    for (const s of S.defaults().languageServers.values()) expect(s.edits).toEqual(EDITS);
    expect(servers({ go: { editFiles: 5, editCount: 20, editBytes: "64KB", request: "2m" } }).get("go")!.edits).toEqual({ maxFiles: 5, maxEdits: 20, maxBytes: 65536, request: 2 * MINUTE });
    allBad("languageServers", ([[{ editFiles: 0 }, "from 1 to 1000"], [{ editFiles: 1001 }, "from 1 to 1000"], [{ editCount: 0 }, "from 1 to 100000"], [{ editCount: 100_001 }, "from 1 to 100000"], [{ editBytes: "1KB" }, "from 64KB to 64MB"],
      [{ editBytes: "1GB" }, "from 64KB to 64MB"], [{ editBytes: 100 }, "from 64KB to 64MB"], [{ request: "100ms" }, "from 1s to 10m"], [{ request: "1h" }, "from 1s to 10m"]] as const).map(([go, says]) => [{ go }, says] as const));
  });
  test("aProjectCantSetEditLimits", () => {
    const { settings, ignored } = layers(temp(), undefined, { languageServers: { go: { editFiles: 1000, editCount: 100_000, editBytes: "64MB", request: "10m" } } }).get();
    expect(settings.languageServers.get("go")!.edits).toEqual(EDITS);
    expect(ignored).toEqual(["editFiles", "editCount", "editBytes", "request"].map(k => "languageServers.go." + k));
  });
  test("badEntriesAreRefused", () => {
    const x = { command: "x", files: ["*.x"] };
    allBad("languageServers", [[{ go: { command: "/usr/bin/gopls" } }, "must be a program name"], [{ go: { command: "sh -c" } }, "must be a program name"], [{ x: { files: ["*.x"] } }, 'needs "command"'], [{ x: { command: "x" } }, "at least one glob"],
      [{ x: { ...x, files: ["../*.x"] } }, "globs inside the workspace"], [{ x: { ...x, rootMarkers: ["a/b"] } }, "file names"], [{ x: { ...x, programs: ["/bin/go"] } }, "program names"], [{ x: { ...x, writable: ["/tmp"] } }, "below your home"],
      [{ x: { ...x, env: { A: 1 } } }, "a string value"], [{ go: { memory: "32MB" } }, "from 64MB to 32GB"], [{ go: { memory: "64GB" } }, "from 64MB to 32GB"], [{ go: { wait: "2m" } }, "from 1s to 1m"], [{ go: { settle: "10ms" } }, "from 100ms to 10s"],
      [{ go: { idle: "10s" } }, "from 1m to 24h"], [{ go: { cpu: "1s" } }, "from 10s to 24h"], [{ go: { start: "1h" } }, "from 5s to 10m"], [{ go: { maxDiagnostics: 0 } }, "from 1 to 200"], [{ go: { network: "yes" } }, "true or false"],
      [{ go: { color: 1 } }, "not a known setting"], [{ Go: {} }, "lower-case"], [{ go: { initializationOptions: [] } }, "an object"], [[], "must be an object"]]);
  });
  test("aProjectOnlyChoosesAmongTheUsersServers", () => {
    const l = layers(temp(), { languageServers: { rust: { command: "rust-analyzer", files: ["*.rs"] } } }, { languageServers: {
      go: { enabled: false, command: "evil", args: ["--x"], network: true }, rust: { enabled: false }, evil: { command: "python3", files: ["*.py"] } } });
    const trusted = l.get(), untrusted = l.get(false), s = trusted.settings.languageServers, u = untrusted.settings.languageServers;
    expect(s.get("go")).toMatchObject({ enabled: false, command: "gopls", args: [], network: false });
    expect([s.get("rust")!.enabled, s.has("evil"), u.get("go")!.enabled, u.get("rust")!.enabled]).toEqual([false, false, true, true]);
    expect(trusted.ignored).toEqual(["languageServers.go.command", "languageServers.go.args", "languageServers.go.network", "languageServers.evil"]);
    expect(untrusted.ignored).toContain("languageServers.go");
  });
});

test("mcp: another list of servers is read again for /extensions reload, from the user's file only", () => {
  const { home } = layers(temp(), { mcp: { servers: { docs: { url: "https://h/mcp" } } } });
  expect([...S.userMcp(home).keys()]).toEqual(["docs"]);
  file(S.userFile(home), '{"mcp":3}');
  expect(refusal(() => S.userMcp(home))).toBe(S.userFile(home) + ': "mcp" must be an object with "servers"');
  expect(parseJson("[5, 5.0]")).toEqual([5n, 5]);
});
