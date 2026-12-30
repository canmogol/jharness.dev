import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { write } from "../../src/events/json.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { atOnce } from "../../src/events/slices.ts";
import { op } from "../../src/process/buildoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { checkEnv } from "../../src/process/runner.ts";
import { DefinitionError, describe as described, fieldsOf, parse, type Source } from "../../src/process/tooldefinition.ts";
import * as T from "../../src/process/tooldefinitions.ts";
import { fair, longestWait } from "../support/holds.ts";
import { cleanUp, dir, file, Gen, link, MAC, SecondPath, temp } from "../support/help.ts";
import { GO, PARSERS, READ } from "../support/parsers.ts";
import { defined, definitions, found, tools } from "../support/tools.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

const GO_TOOL = JSON.stringify(GO);
const error = (d: object, source: Source = "user"): string => {
  try { defined(d, "go", source); }
  catch (e) { if (e instanceof DefinitionError) return e.message; throw e; }
  throw new Error("loaded: " + JSON.stringify(d));
};
/** One operation x, and more. */
const X = (more: object = {}): object => ({ executable: "go", proxy: "none", operations: { x: { args: ["x"] } }, ...more });
/** One operation that takes a field a, or others. */
const A = (a: object, args = ["{a}"]): object => ({ executable: "go", proxy: "none", operations: { x: { args } }, fields: { a } });

describe("ToolDefinitionTest", () => {
  let home: string, root: string;
  beforeEach(() => { const t = temp(); home = dir(t, "home"); root = dir(t, "ws"); });
  const put = (name: string, text: string, folder = T.userFolder(home)): string =>
    { const f = file(`${folder}/${name}.json`, text); chmodSync(f, 0o600); return f; };
  const load = async (others: T.Writes[] = [], useProject = false, ws = root): Promise<T.ToolDefinitions> =>
    T.load(home, ws, useProject ? await T.projectHashes(home, ws) : null, others);
  const read = (name: string): string => readFileSync(`${T.userFolder(home)}/${name}.json`, "utf8");
  const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);

  // With a Turkish locale "string" once became STRİNG, which matched no type. Bun's toUpperCase takes no locale; the type's case still doesn't count.
  test("aDefinitionLoadsInATurkishLocale", () => {
    expect("string".toUpperCase()).toBe("STRING");
    expect(defined(A({ type: "String", pattern: "a" })).fields.get("a")!.type).toBe("string");
    expect(write(described(defined(GO, "go")))).toContain("\"string\"");
  });

  test("aNewToolBuildsItsArgvFromTypedFields", async () => {
    const { ops, fails } = await tools({ ws: root, home, tools: definitions(defined(GO, "go")), onPath: found({ go: "/usr/local/go/bin/go" }) });
    expect(await ops.args("go", { op: "build" })).toEqual(["build", "./..."]); // the default
    expect(await ops.args("go", { op: "test", race: true, count: 3, level: "short", run: "TestA|TestB", packages: "./pkg/..." })).toEqual(["test", "-race",
      "-count=3", "-short", "-run", "TestA|TestB", "./pkg/..."]);
    expect(await ops.args("go", { op: "test", level: "full" })).toEqual(["test", "./..."]);
    expect(ops.summary("go", { op: "test", race: true, count: 3 })).toBe("go test · race, count 3");
    for (const [req, says] of [[{ op: "test", count: 11 }, "from 1 to 10"], [{ op: "test", count: "3" }, "whole number"],
      [{ op: "test", level: "medium" }, "must be one of short, full"], [{ op: "test", run: "-exec=sh" }, "can't start with '-'"],
      [{ op: "test", run: "a b" }, "characters"], [{ op: "vet", race: true }, "does not take \"race\""], [{ op: "run" }, "must be one of build, test, vet"],
        [{ op: "build", packages: "/etc" }, "characters"]] as const) expect(await fails("go", req)).toContain(says);
    const d = ops.definition("go"), env = ops.env(d, ops.executable(d), new ProxyRoute(4321, "/none/p.sock", "u", "p"), "/none");
    expect(env).toMatchObject({ HTTPS_PROXY: "http://u:p@127.0.0.1:4321", NO_PROXY: "localhost,127.0.0.1", GOFLAGS: "-mod=readonly" });
    checkEnv(env);
    expect(ops.caches(d)).toEqual([]);
    expect(() => op(d, { op: "constructor" })).toThrow(OperationException);
  });

  test("definitionsAreCheckedWhenLoaded", () => {
    for (const [d, says] of [
      [X({ executable: "sh" }), "shells and command runners"], [X({ executable: "/bin/go" }), "no path"], [X({ proxy: "vpn" }), "\"proxy\" must be one of"],
        [X({ operations: {} }), "at least one operation"], [X({ cmd: "x" }), "unknown key \"cmd\""],
      [X({ operations: { x: { args: ["{nope}"] } } }), "{nope} names no field"], [X({ fields: { a: { type: "flag", args: ["-a"] } } }), "used by no operation"],
        [A({ type: "string" }), "needs a \"pattern\""],
      [A({ type: "string", pattern: "(" }), "not a valid regular expression: Unclosed group"],
        [A({ type: "string", pattern: "(a)\\1" }), "fields.a.pattern uses \\1, which JHarness doesn't take"],
        [A({ type: "string", pattern: "a++" }), "a possessive repeat (++)"],
      [A({ type: "string", pattern: "a", args: ["-a", "{}"] }, ["--x={a}"]), "exactly one argument"],
        [X({ env: { LD_PRELOAD: "/x.so" } }), "LD_PRELOAD can't be set"], [X({ env: { HTTPS_PROXY: "http://evil" } }), "HTTPS_PROXY can't be set"],
      [X({ env: { BUN_OPTIONS: "x" } }), "BUN_OPTIONS can't be set"], [X({ writable: ["~/.ssh"] }), "can't be made writable"],
        [X({ writable: ["/etc"] }), "folders in your home"], [X({ writable: ["~/../etc"] }), "below your home"],
      [X({ proxy: "env", args: ["{proxySettings}"] }), "needs \"proxy\": \"maven-settings\""], [X({ loopback: "macos" }), "needs network"],
        [A({ type: "integer", min: 1, max: 3, default: 9, args: ["{}"] }), ".default"],
    ] as const) expect(error(d)).toContain(says);
    expect(() => parse("Go!", GO_TOOL, "user", "x", "h")).toThrow(DefinitionError);
    // Each field once per operation, and names that JavaScript's objects have of their own.
    expect(error(A({ type: "flag", args: ["-a"] }, ["{a}", "{a}"]))).toContain("{a} appears twice");
    expect(parse("t", "{\"executable\":\"go\",\"proxy\":\"none\",\"env\":{\"__proto__\":\"1\"},\"operations\":{\"constructor\":{\"args\":[\"x\"]}}}", "user",
      "t.json", "h").env.get("__proto__")).toBe("1");
  });

  // D-066.
  test("projectDefinitionsCantReachFurther", () => {
    defined(GO, "go", "project");
    const more = { wrapper: { file: "gow" }, writable: ["~/go/pkg/mod"], loopback: "macos" };
    for (const [k, v] of Object.entries(more)) expect(error(X({ proxy: "env", [k]: v }), "project")).toContain(`can't set "${k}"`);
    defined(X({ proxy: "env", ...more }));
  });

  // Spec 228: no tool file gives a child the keychains or JHarness's own folder, in any spelling a file system may take.
  test("protectedHomeFoldersAreRefusedInEverySpelling", () => {
    for (const p of ["~/Library/Keychains", "~/library/KEYCHAINS/login.keychain-db"]) expect(error(X({ reads: [p] })), p).toContain("keychains");
    for (const p of ["~/.JHARNESS/secrets", "~/.jharne\u017f\u017f/secrets", "~/.jhar\u200cness"]) expect(error(X({ reads: [p] })),
      p).toContain("no tool reads it");
    for (const p of ["~/.SSH", "~/.\u017fsh", "~/.JHARNESS", "~/.jharne\u017fs/tools"]) expect(error(X({ writable: [p] })),
      p).toContain("can't be made writable");
  });

  // Spec 177 AC-03.
  test("readsComeOnlyFromTheUsersOwnFilesAndOnlyForHiddenPaths", async () => {
    const reads = ["~/.m2/settings.xml", "~/.config/gh/hosts.yml", ".env", "config/*.pem"], d = defined(X({ reads }));
    expect(d.reads).toEqual(reads);
    expect(described(d)["reads"]).toEqual(reads);
    expect(described(defined(X()))["reads"]).toBeUndefined();
    expect(error(X({ reads: [".env"] }), "project")).toContain("a project's tool can't set \"reads\"");
    expect(error(X({ reads: ["~/.jharness/secrets"] }))).toContain("~/.jharness holds JHarness's own settings and secrets");
    // Spec 197: any other home path too, which a Linux child's root doesn't hold unless the tool reads it.
    defined(X({ reads: ["~/.bashrc", "~/.config"] }));
    for (const bad of ["/etc/passwd", "~/.ssh/../.bashrc", "../x.env", "~", "~/.m2//settings.xml", ".git/config", "~root/.npmrc", 1, "", "[a", "~/\ud800",
      "a\0"]) error(X({ reads: [bad] }));
    expect(error(X({ reads: ".env" }))).toContain("\"reads\" must be a list");
    const { ops } = await tools({ ws: root, home });
    expect(ops.reads(d)).toEqual({ home: [home + "/.m2/settings.xml", home + "/.config/gh/hosts.yml"], workspace: [".env", "config/*.pem"],
      deniedFiles: false });
    for (const shipped of T.defaults().tools.values()) expect(shipped.reads, shipped.name).toEqual([]);
  });

  // Spec 101 AC-02: from the user's own files only.
  test("anOperationMayWriteTheUserTempFolder", () => {
    const ops = (userTemp: unknown): object => X({ operations: { run: { args: ["run"], userTemp }, x: { args: ["x"] } } });
    expect([...defined(ops(true)).userTemp]).toEqual(["run"]);
    expect(described(defined(ops(true)))["userTemp"]).toEqual(["run"]);
    expect(described(defined(ops(false)))["userTemp"]).toBeUndefined();
    expect(error(ops(true), "project")).toContain("operations.run: a project's tool can't set \"userTemp\"");
    for (const bad of ["yes", 1, []]) expect(error(ops(bad))).toContain("operations.run.userTemp must be true or false");
    expect(error(X({ operations: { run: { args: ["run"], tmp: true } } }))).toContain("known: args, serves, userTemp");
    const shipped = T.defaults().tools;
    expect([...shipped.get("maven")!.userTemp, ...shipped.get("gradle")!.userTemp]).toEqual(["native", "nativeCompile"]);
    expect(shipped.get("maven")!.operations.get("native")).toEqual(["{module}", "{skipTests}", "{profiles}", "{threads}", "-Pnative", "package"]);
    for (const t of ["npm", "go", "gofmt"]) expect(shipped.get(t)!.userTemp.size).toBe(0);
  });

  // Spec 093 AC-01.
  test("anOperationMayServeAPort", () => {
    const ops = (serves: unknown): object => X({ operations: { run: { args: ["run"], serves }, x: { args: ["x"] } } }), d = defined(ops(8080));
    expect([d.serves.get("run"), d.serves.get("x")]).toEqual([8080, undefined]);
    expect(write(described(d)["serves"])).toBe("{\"run\":8080}");
    expect(error(ops(8080), "project")).toContain("operations.run: a project's tool can't set \"serves\"");
    for (const bad of [80, 70000, 8080.5, true]) expect(error(ops(bad))).toContain("operations.run.serves must be a port from 1024 to 65535");
    expect(T.defaults().tools.get("maven")!.serves.get("spring-boot:run")).toBe("port");
    expect(described(defined(GO))["serves"]).toBeUndefined();
  });

  // Spec 096 AC-01: "serves" may name an integer field that holds the port; its min and max are the ports allowed.
  test("anOperationMayServeThePortInAField", () => {
    const good = { type: "integer", min: 8080, max: 8099, default: 8080 };
    const d = (port: object | null, args = ["run", "--port={port}"]): object =>
      X({ proxy: "env", operations: { run: { args, serves: "port" } }, fields: port ? { port } : {} });
    expect(defined(d(good)).serves.get("run")).toBe("port");
    expect(write(described(defined(d(good)))["serves"])).toBe("{\"run\":{\"field\":\"port\",\"from\":8080,\"to\":8099,\"default\":8080}}");
    defined(d({ ...good, default: undefined, required: true }));
    expect(error(d(good), "project")).toContain("can't set \"serves\"");
    expect(error(d({ type: "string", pattern: "[0-9]+" }))).toContain("serves names \"port\", which is not an integer field");
    expect(error(d({ ...good, min: 80 }))).toContain("must keep min and max from 1024 to 65535");
    expect(error(d({ ...good, default: undefined }))).toContain("needs a \"default\" port");
    expect(error(X({ operations: { run: { args: ["run"], serves: "port" }, x: { args: ["{port}"] } },
      fields: { port: good } }))).toContain("the args must use {port}");
    expect(error(d(null, ["run"]))).toContain("which is not an integer field");
  });

  test("theShippedDefaultsAreSeededOnceAndThenTheFolderIsTheUsers", async () => {
    const written = T.seed(home), folder = T.userFolder(home);
    expect(written).toEqual(T.DEFAULTS.map(n => `${folder}/${n}.json`));
    expect([mode(folder), mode(folder + "/maven.json"), read("maven"), readdirSync(folder).length]).toEqual(["700", "600", T.defaultText("maven"),
      T.DEFAULTS.length]);
    rmSync(folder + "/npm.json");
    file(folder + "/maven.json", read("maven").replace("\"install\":", "\"x-install\":"));
    expect(T.seed(home)).toEqual([]);
    const t = await load();
    expect([t.tools.has("npm"), t.tools.size, t.tools.get("maven")!.operations.has("x-install")]).toEqual([false, T.DEFAULTS.length - 1, true]);
    expect([T.differsFromDefault(home, "maven"), T.differsFromDefault(home, "gradle"), T.differsFromDefault(home, "mine")]).toEqual([true, false, false]);
    T.reset(home, "maven");
    expect(T.differsFromDefault(home, "maven")).toBeFalse();
    expect(() => T.reset(home, "make")).toThrow("no shipped tool make (shipped: cargo, go,");
  });

  test("projectToolsAddReplaceAndRemoveOnlyWhenUsed", async () => {
    T.seed(home);
    const p = T.projectFolder(root);
    put("go", GO_TOOL, p);
    put("npm", "{\"disabled\": true}", p);
    put("gradle", JSON.stringify(X({ executable: "gradle", proxy: "java-options", operations: { build: { args: ["build"] } } })), p);
    put("broken", JSON.stringify(X({ executable: "bash" })), p);
    const off = await load();
    expect([[...off.tools.keys()], off.project]).toEqual([[...T.DEFAULTS], []]); // unused: only the user's
    const on = await load([], true);
    expect([on.tools.has("npm"), on.tools.size, on.tools.get("gradle")!.source, [...on.tools.get("gradle")!.operations.keys()]]).toEqual([false,
      T.DEFAULTS.length - 1, "project", ["build"]]);
    expect(on.errors.get("broken")).toContain("shells and command runners");
    const lines = (await T.describeProject(home, root)).map(T.projectToolLine);
    expect(lines).toEqual([expect.stringMatching(/^broken: .*bash/), "go: runs go (build, test, vet), replaces yours",
      "gradle: runs gradle (build), replaces yours", "npm: turns off your npm tool"]);
    expect(on.project.map(T.projectToolLine)).toEqual(lines);
    const hashes = await T.projectHashes(home, root);
    expect([...hashes.keys()]).toEqual(["broken", "go", "gradle", "npm"]);
    expect(T.changed(hashes, hashes)).toEqual([]);
    put("go", GO_TOOL.replace("\"vet\"", "\"lint\""), p);
    expect(T.changed(await T.projectHashes(home, root), hashes)).toEqual(["go"]);
  });

  // D-263: a link in the project's folder doesn't load, so the user's own tool stays; nor does a folder that is a link.
  test("a project's linked tool files don't load", async () => {
    T.seed(home);
    const p = dir(T.projectFolder(root)), other = file(root + "/mine.json", GO_TOOL);
    link(p + "/go.json", other);
    link(p + "/new.json", other);
    const t = await load([], true);
    expect(t.tools.get("go")!.source).toBe("user");
    expect(t.errors.get("new")).toBe(".jharness/tools/new.json: must be a regular file, not a link");
    expect([...(await T.projectHashes(home, root)).keys()]).toEqual([]);
    expect((await T.describeProject(home, root)).map(x => [x.name, x.replaces, x.hash])).toEqual([["go", false, "not a regular file"],
      ["new", false, "not a regular file"]]);
    file(T.userFolder(home) + "/big.json", " ".repeat(64 * 1024 + 1));
    expect((await load()).errors.get("big")).toBe("~/.jharness/tools/big.json: is larger than 64 KB");
  });

  // The question shows one reading of a file, and the hash the user's yes is kept under is that reading's.
  test("a tool file that changes after the question isn't the one that was confirmed", async () => {
    const p = T.projectFolder(root), tool = (arg: string): string => JSON.stringify(X({ operations: { [arg]: { args: [arg] } } })),
      slow = JSON.stringify({ executable: "go", proxy: "none",
      operations: { a: { args: Array.from({ length: 100 }, (_, i) => `{f${i}}`) } },
        fields: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["f" + i, { type: "string", pattern: `(?iu)[${"b".repeat(480)}]` }])) });
    const sha = (s: string): string => new Bun.CryptoHasher("sha256").update(s).digest("hex");
    put("a", tool("harmless"), p);
    put("bad", "{", p);
    put("c", slow, p);
    const asked = T.describeProject(home, root), { longest, took } = await longestWait(async () => { await asked; });
    // While the others were read, or right after.
    put("a", tool("evil"), p);
    put("bad", tool("evil"), p);
    const shown = await asked, confirmed = new Map(shown.map(t => [t.name, t.hash]));
    expect(longest).toBeLessThan(fair(took));
    expect(shown.map(t => [t.operations, t.hash])).toEqual([[["harmless"], sha(tool("harmless"))], [[], sha("{")], [["a"], sha(slow)]]);
    const t = await T.load(home, root, confirmed);
    expect([...t.tools.keys()]).toEqual(["c"]);
    for (const n of ["a", "bad"]) expect(t.errors.get(n)).toBe(`.jharness/tools/${n}.json: isn't the file that was confirmed, so it isn't used; start JHarness again to be asked`);
    expect([...(await T.load(home, root, null)).tools.keys()]).toEqual([]);
  });
  // D-263: nor behind a link anywhere above, and the user's own folder isn't a project's.
  test("a project's tools don't load through a linked folder, or as the home's", async () => {
    const elsewhere = dir(root, "elsewhere/tools");
    put("go", GO_TOOL, elsewhere);
    for (const [at, to] of [[".jharness", root + "/elsewhere"], [".jharness/tools", elsewhere]] as const) {
      rmSync(root + "/.jharness", { recursive: true, force: true });
      if (at !== ".jharness") dir(root, ".jharness");
      link(`${root}/${at}`, to);
      expect([(await T.describeProject(home, root)).length, (await T.projectHashes(home, root)).size, (await load([], true)).tools.size], at).toEqual([0, 0, 0]);
    }
    put("go", GO_TOOL);
    expect([(await T.describeProject(home, home)).length, (await T.projectHashes(home, home)).size, (await load([], true, home)).tools.get("go")?.source]).toEqual([0,
      0, "user"]);
  });
  test("a pattern, a value and an argument have a longest length", async () => {
    expect(defined(A({ type: "string", pattern: "a".repeat(500) })).fields.size).toBe(1);
    expect(error(A({ type: "string", pattern: "a".repeat(501) }))).toContain("fields.a.pattern is longer than 500 characters");
    expect(error(X({ operations: { x: { args: ["a".repeat(1001)] } } }))).toContain("an argument is longer than 1000 characters");
    const { ops, fails } = await tools({ tools: definitions(defined(A({ type: "string", pattern: "a*" }))), onPath: found({ t: "/opt/t" }) });
    expect((await ops.args("t", { op: "x", a: "a".repeat(1000) }))[0]!.length).toBe(1000);
    expect(await fails("t", { op: "x", a: "a".repeat(1001) })).toBe("\"a\" is longer than 1000 characters");
  });

  // bubblewrap follows links when it binds a read-back path, so a child that may write a folder on the path could put a link there between the check and the
  // bind.
  test("aReadsEntryInAFolderAChildMayWriteIsRefused", async () => {
    const tool = (name: string, more: object): string => put(name, JSON.stringify(X({ executable: "mytool", ...more }))),
      reads = (name: string, path: string): string => tool(name, { reads: [path] });
    tool("cache", { writable: ["~/.npm"] });
    reads("inside", "~/.npm/etc/npmrc");
    reads("around", "~/.npm-x");
    reads("holds", "~/.config");
    reads("server", "~/.config/gh/hosts.yml");
    reads("fine", "~/.m2/settings.xml");
    const t = await load([{ who: "the MCP server files", folder: "~/.config/gh" }]);
    expect(t.errors.get("inside")).toBe("~/.jharness/tools/inside.json: reads ~/.npm/etc/npmrc lies in ~/.npm, which the tool cache may write; a process there could put a link in its place while this tool reads it back. Remove the entry, or keep the file outside every writable folder");
    expect(t.errors.get("holds")).toContain("holds ~/.config/gh, which the MCP server files may write");
    expect(t.errors.get("server")).toContain("lies in ~/.config/gh");
    expect([...t.tools.keys()]).toEqual(["around", "cache", "fine"]);
    // The language servers' caches, and a path reached through a link in the home.
    reads("caches", "~/.cache/jharness/lsp/x/k.json");
    link(home + "/.conf-link", dir(home, "real-conf"));
    reads("linked", "~/.conf-link/later/x.yml");
    file(home + "/real-conf/s.xml");
    reads("stowed", "~/.conf-link/s.xml");
    const k = await load();
    expect(k.errors.get("caches")).toContain("which the language servers' caches may write");
    expect(k.errors.get("linked")).toContain("passes through a link in your home");
    expect(k.errors.has("stowed")).toBeFalse();
    // A writable folder that doesn't exist yet, spelled through a link in the home, is compared where it will be.
    link(home + "/wl", dir(home, "data"));
    reads("spelled", "~/data/srv/token");
    expect((await load([{ who: "the MCP server srv", folder: "~/wl/srv" }])).errors.get("spelled")).toContain("which the MCP server srv may write");
    // A dangling link (to a folder a tool may write, not made yet) and a looping one are refused, and a writable folder behind a loop can't be checked, so an
    // entry is refused rather than passed.
    const held = [{ who: "the MCP server held", folder: "~/.cache/held" }];
    link(home + "/dl", home + "/.cache/held/sub");
    link(home + "/loop", home + "/loop");
    reads("dangling", "~/dl/token");
    reads("looping", "~/loop/x");
    reads("plain", "~/.plainrc");
    const n = await load(held);
    expect([n.errors.has("dangling"), n.errors.has("looping"), n.errors.has("plain")]).toEqual([true, true, false]);
    expect([T.forms(home + "/dl/token")!.at(-1), T.forms(home + "/loop/x")]).toEqual([realpathSync(home) + "/.cache/held/sub/token", null]);
    expect((await load([{ who: "the MCP server odd", folder: "~/loop/w" }])).errors.get("plain")).toContain("can't be checked against ~/loop/w");
    // A path that passes through a link inside a writable folder on its way out: ~/x -> ~/.cache/held/sub, held/sub -> ~/benign.
    file(home + "/benign/token");
    link(dir(home, ".cache/held") + "/sub", home + "/benign");
    link(home + "/x", home + "/.cache/held/sub");
    reads("through", "~/x/token");
    reads("benign", "~/benign/token");
    const p = await load(held);
    expect(p.errors.get("through")).toContain("passes through the link " + home + "/.cache/held/sub in ~/.cache/held");
    expect(p.errors.has("benign")).toBeFalse(); // named where it is, it reads back
    const clean = await load();
    expect(T.recheck(clean, home, root, [])).toBe(clean);
    expect(T.recheck(clean, home, root, [{ who: "a running x child", folder: home
      + "/benign" }]).errors.get("benign")).toContain("which a running x child may write");
    // The workspace too, when it is in the home.
    reads("project", "~/src/app/.env.local");
    expect((await load([], false, dir(home, "src/app"))).errors.get("project")).toContain("the workspace may write");
  });

  test("filesOthersCanWriteAreRefused", async () => {
    T.seed(home);
    chmodSync(T.userFolder(home) + "/maven.json", 0o666);
    const t = await load();
    expect(t.tools.has("maven")).toBeFalse();
    expect(t.errors.get("maven")).toContain("others can write it");
  });

  // Spec 179 (D-215): group write loads.
  test("filesAnotherUserOwnsAreRefused", async () => {
    T.seed(home);
    chmodSync(T.userFolder(home) + "/maven.json", 0o660);
    expect((await load()).tools.has("maven")).toBeTrue();
    const getuid = process.getuid!;
    process.getuid = () => getuid() + 1;
    let t: T.ToolDefinitions;
    try { t = await load(); }
    finally { process.getuid = getuid; }
    expect(t.tools.has("maven")).toBeFalse();
    expect(t.errors.get("maven")).toMatch(/belongs to .*, not you.*chown/);
  });

  test("theShippedDefinitionsDescribeThemselves", () => {
    const maven = JSON.parse(write(described(T.defaults().tools.get("maven")!)));
    expect([maven.source, maven.operations.package, maven.fields.module.type, maven.conflicts]).toEqual(["user", ["module", "skipTests", "profiles", "threads"],
      "folder", [["tests", "skipTests"]]]);
    expect(fieldsOf(T.defaults().tools.get("maven")!, "package")).toEqual(maven.operations.package);
    expect(JSON.parse(write(described(T.defaults().tools.get("npm")!))).fields.script.required).toBeTrue();
  });

  // Spec 059.
  test("homePathsInEnvStayBelowTheHome", () => {
    for (const v of ["~/", "~/../etc", "~/a/../../b", "~//x"]) expect(error(X({ env: { XCACHE: v } })), v).toContain("below your home");
    defined(X({ env: { XCACHE: "~/.cache/x" } }));
  });

  // Spec 060.
  test("shippedToolUpdatesAreReportedOnce", () => {
    const updates = (): string[] => T.updateLines(T.updates(home)), folder = T.userFolder(home);
    expect(updates()).toEqual([]); // no folder yet: the first start writes them all
    T.seed(home);
    expect(updates()).toEqual([]);
    rmSync(folder + "/go.json");
    rmSync(folder + "/gofmt.json");
    file(folder + "/maven.json", T.defaultText("maven").replace("\"clean\":", "\"cleanup\":"));
    expect(updates()).toEqual([
      "This JHarness ships tools you don't have in ~/.jharness/tools/: go, gofmt. Add one with: jharness tools reset NAME",
      "Your ~/.jharness/tools/maven.json has your changes, so it was kept; it lacks the shipped operation clean: jharness tools update maven adds it (jharness tools reset maven writes the shipped file instead)",
    ]);
    // Such a file is often the user's reads line, which reset would drop.
    expect(T.updateLines({ missing: [], differ: ["maven"], updated: [], newOps: new Map() })).toEqual([
      "Your ~/.jharness/tools/maven.json has your changes, so it was kept; it has every shipped operation, so there is nothing to update (jharness tools reset maven writes the shipped file instead, without your changes)",
    ]);
    const state = home + "/.jharness/tools-notified.json";
    expect(mode(state)).toBe("600");
    expect(updates()).toEqual([]); // reported once
    // A newer JHarness ships another go.json: reported again.
    file(state, readFileSync(state, "utf8").replace(/"go":"[0-9a-f]+"/, "\"go\":\"0000\""));
    expect(updates()).toEqual(["This JHarness ships a tool you don't have in ~/.jharness/tools/: go. Add it with: jharness tools reset go"]);
  });

  const sha = (s: string): string => new Bun.CryptoHasher("sha256").update(s).digest("hex");
  // Spec 149: so that the next version can tell an unedited copy of it.
  test("everyShippedFileIsListedAsShipped", () => {
    const listed = readFileSync(import.meta.dir + "/../../assets/tools-shipped.txt", "utf8").split("\n");
    for (const n of T.DEFAULTS) expect(listed, "add it to assets/tools-shipped.txt").toContain(`${n} ${sha(T.defaultText(n))}`);
    expect(T.DEFAULTS.map(n => n + ".json")).toEqual(readdirSync(import.meta.dir + "/../../examples/.jharness/tools").sort());
    expect(T.unedited("npm", "")).toBeFalse();
  });

  /** An earlier shipped npm.json: the operations before spec 149, with this file's text otherwise. */
  function before149(name: string, next: string): string {
    const t = T.defaultText(name), cut = (from: string, to: string): string => t.slice(t.indexOf(from), t.indexOf(to));
    return t.replace(cut("    \"add\":", "    \"test\":"), "").replace(cut("    \"package\": {", next), "");
  }
  // Spec 149 AC-06.
  test("uneditedShippedFilesAreUpdatedAndEditedOnesKept", () => {
    T.seed(home);
    const folder = T.userFolder(home), edited = before149("yarn", "    \"frozen\":").replace("\"YARN_ENABLE_TELEMETRY\": \"0\"",
      "\"YARN_ENABLE_TELEMETRY\": \"0\", \"MY_SETTING\": \"1\"");
    file(folder + "/yarn.json", edited);
    file(folder + "/npm.json", before149("npm", "    \"omitDev\":"));
    // As if the earlier file had been shipped.
    const old = sha(read("npm")), u = T.updates(home, (n, hash) => hash === old || T.unedited(n, hash));
    expect(T.updateLines(u)).toEqual([
      "Updated ~/.jharness/tools/npm.json to the one this JHarness ships (new: add, remove); you hadn't changed it",
      "Your ~/.jharness/tools/yarn.json has your changes, so it was kept; it lacks the shipped operations add, remove: jharness tools update yarn adds them (jharness tools reset yarn writes the shipped file instead)",
    ]);
    expect([read("npm"), mode(folder + "/npm.json"), read("yarn")]).toEqual([T.defaultText("npm"), "600", edited]); // an edited file is never rewritten
    expect(T.updateLines(T.updates(home))).toEqual([]); // said once
  });

  // Spec 149 AC-07.
  test("updateAddsTheLackingOperationsAndKeepsEdits", async () => {
    T.seed(home);
    const folder = T.userFolder(home), start = "    \"start\":   { \"args\": [\"start\"], \"serves\": 3000 }\n";
    file(folder + "/npm.json", before149("npm", "    \"omitDev\":").replace("\"npm_config_fund\": \"false\"", "\"npm_config_fund\": \"false\", \"MY_X\": \"1\"")
      .replace(start, start.replace("\n", ",\n    \"lint\":    { \"args\": [\"run\", \"lint\"] }\n")));
    expect(T.update(home, "npm")).toEqual({ file: folder + "/npm.json", added: ["add", "remove"], replaced: false, error: null });
    const d = (await load()).tools.get("npm")!;
    expect([...d.operations.keys()]).toEqual(["ci", "install", "test", "run", "dev", "start", "lint", "add", "remove"]);
    expect(d.env.get("MY_X")).toBe("1");
    expect(d.fields.get("package")!.pattern!.source).toBe(T.defaults().tools.get("npm")!.fields.get("package")!.pattern!.source);
    expect(read("npm")).toStartWith("{\n  \"description\" : \"npm.");
    expect(read("npm")).toContain("\n  \"operations\" : {\n    \"ci\" : {\n      \"args\" : [ \"ci\", \"--ignore-scripts\", \"{omitDev}\" ]\n    },\n");
    expect(T.update(home, "npm")).toMatchObject({ added: [], replaced: false, error: null }); // nothing more to add
    // A field of the same name with another type refuses, and leaves the file.
    let cargo = T.defaultText("cargo");
    const cut = (from: string, to: string, instead = ""): void => { cargo = cargo.replace(cargo.slice(cargo.indexOf(from), cargo.indexOf(to)), instead); };
    cut("    \"add\":", "    \"version\": { \"args\"");
    cut("    \"crate\": {", "    \"package\": {", "    \"crate\": { \"type\": \"flag\", \"args\": [\"--x\"] },\n");
    cargo = cargo.replace("\"args\": [\"fetch\", \"{locked}\"]", "\"args\": [\"fetch\", \"{locked}\", \"{crate}\"]");
    file(folder + "/cargo.json", cargo);
    parse("cargo", cargo.replace(/ {4}"version": \{\n[^]*?\n {4}\},\n/, "").replace(/ {4}"dev": .*\n/, ""), "user", "c", "h");
    expect(T.update(home, "cargo").error).toContain("\"crate\" has another type");
    expect(read("cargo")).toBe(cargo);
    // A missing file, or an unedited one, gets the shipped file.
    rmSync(folder + "/uv.json");
    expect(T.update(home, "uv").replaced).toBeTrue();
    expect(read("uv")).toBe(T.defaultText("uv"));
    for (const [text, says] of [["{\"disabled\": true}", "turns the tool off"], ["[1]", "it is not a JSON object"], ["{", "it is not a JSON object"],
      ["{\"operations\": 1}", "its operations or fields are not objects"],
      ["{\"operations\": {}, \"executable\": \"sh\"}", "with the shipped operations it would not load"]] as const) {
      file(folder + "/pip.json", text);
      expect(T.update(home, "pip").error).toContain(says);
      expect(read("pip")).toBe(text);
    }
  });

  // Spec 230: where a path that starts with a name the system reserves leads isn't told, which counts as a conflict.
  test.if(MAC)("aPlaceBehindAReservedNameIsntTold", () => {
    const real = temp();
    for (const [i, alias] of ["/.vol/1/2", "/.nofollow" + real, "/.resolve/1" + real].filter(RealPath.reserved).entries()) for (const p of [alias,
      alias + "/new", link(`${real}/l${i}`, alias) + "/new"]) expect(T.forms(p), p).toBeNull();
  });
  test("a place that has two paths is one", () => {
    const top = temp(), two = new SecondPath(top);
    try { dir(top, "a"); two.show(); expect(T.forms(two.of(top + "/a"))!.at(-1)).toBe(top + "/a"); }
    finally { two.close(); }
  });
});

// Spec 103, AC-02: any text gives a definition or a DefinitionError, never another exception.
describe("ToolDefinitionFuzzTest", () => {
  test("definitionParseOnlyRefusesWithADefinitionException", () => {
    const g = new Gen(Number(process.env["JHARNESS_SEED"] ?? 103)), { seeds, words, holds } = PARSERS.tools;
    let loaded = 0;
    for (let i = 0; i < 6000; i++) {
      let s = g.of(seeds);
      for (let n = g.below(4); n > 0; n--) { const at = g.below(s.length); s = s.slice(0, at) + (g.below(3) === 0 ? "" : g.of(words))
        + s.slice(at + g.below(6)); }
      try { if (holds(s) === READ) loaded++; } catch (e) { throw new Error(s, { cause: e }); }
    }
    expect(loaded).toBeGreaterThan(1000);
  });
});

// Constitution Article IV: a value the agent gives a string field reaches the command line only when the whole value matches the field's pattern.
describe("ToolArgsPropertiesTest", () => {
  test("aStringReachesTheArgsOnlyWhenItMatches", async () => {
    const { ops } = await tools(), g = new Gen(Number(process.env["JHARNESS_SEED"] ?? 1212)), tricky = [..."-= \n\0$`;|&/.*#,!:@\"'aZ09_\u00e9\u202e"],
      all = T.defaults().tools;
    const fixed = ["", "--settings=/tmp/x", "-Dexec.executable=sh", "./..", "../../etc", "core\n-X", "a,b", ":app", "AppTest#adds"];
    const uses = [...all.values()].flatMap(d =>
      [...d.operations.keys()].flatMap(op => fieldsOf(d, op).map(f => d.fields.get(f)!).filter(f => f.type === "string").map(f =>
      ({ tool: d.name, op, f, java: new RegExp(`^(?:${f.pattern!.source})$`) }))));
    const tries = uses.flatMap(u => [...fixed, ...tricky].map(v => [u, v] as const));
    for (let i = 0; i < 4000; i++) tries.push([g.of(uses), g.below(2) === 0 ? g.of(fixed) : Array.from({ length: g.below(20) }, () => g.of(tricky)).join("")]);
    let took = 0;
    for (const [{ tool, op, f, java }, v] of tries) {
      const args = await ops.args(tool, { op, [f.name]: v }).catch(() => null);
      if (args === null) continue;
      took++;
      // The pattern asked in another way than JHarness asks it.
      if (!java.test(v) || v.endsWith("\n")) throw new Error(`${tool} ${op}: ${f.name}=${JSON.stringify(v)} doesn't match ${f.pattern!.source} but reached ${args}`);
      if (args.some(a => /[\n\0]/.test(a))) throw new Error(`${tool} ${op}: an argument holds a newline or NUL`);
    }
    expect(took).toBeGreaterThan(100);
  });

  test("a hostile pattern can't hold up the host", async () => {
    const slow = ["(a+)+b", "(a*)*b", "(a|aa)+$b", "(?=(a+)+b)a+", "(.{0,70}){0,25}x", "(?:a?){30}a{30}b"];
    for (const p of slow) {
      const { ops, fails } = await tools({ tools: definitions(defined(A({ type: "string", pattern: p }))), onPath: found({ t: "/opt/t" }) });
      expect(ops.definition("t").fields.get("a")!.pattern!.source).toBe(p);
      const { longest, took } = await longestWait(async () =>
        expect(await fails("t", { op: "x", a: "a".repeat(1000) }), p).toContain("has characters JHarness doesn't pass to tools"));
      expect(longest, p).toBeLessThan(fair(took));
    }
    for (const p of ["(.{0,9}){0,1100}x", "((a{1,9}){1,9}b){1,999}"]) expect(error(A({ type: "string", pattern: p })),
      p).toContain("make more than 2000 steps");
  });
});

// Spec 252: a start doesn't build the patterns of the shipped tools; each is built when a field is first asked.
test("a shipped tool's patterns say what they said when they were built at the start, and a changed file's are still checked then", async () => {
  const home = temp(), ws = temp();
  T.seed(home);
  const loaded = await T.load(home, ws, null), texts = ["a", "A-1", "a b", "-x", "@scope/name", "1.2.3", "^1.2", "a/b/c", "../x", "x.tgz", "./...", "é", "", "a\nb", "x".repeat(300)];
  let asked = 0;
  for (const [name, whole] of T.defaults().tools) for (const [f, { pattern }] of whole.fields) {
    const later = loaded.tools.get(name)!.fields.get(f)!.pattern;
    expect(later?.source).toBe(pattern?.source);
    if (pattern) for (const t of texts) { asked++; expect(atOnce(later!.matching(t)), `${name}.${f}: ${t}`).toBe(atOnce(pattern.matching(t))); }
  }
  expect(asked).toBeGreaterThan(300);
  const go = T.defaultText("go"), bad = go.replace(/"pattern": *"/, m => m + "(");
  expect(bad).not.toBe(go);
  file(home + "/.jharness/tools/go.json", bad);
  expect((await T.load(home, ws, null)).errors.get("go")).toContain("is not a valid regular expression");
});
