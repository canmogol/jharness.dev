// What runs after the yes is what the question showed, however long the host works between the two, and nothing starts for a run that is over.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import * as Timeouts from "../../src/config/timeouts.ts";
import { Clock } from "../../src/engine/engine.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { lock } from "../../src/host/filelocks.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import { McpServers, type Server } from "../../src/mcp/mcpservers.ts";
import { BuildOperations, findOnPath } from "../../src/process/buildoperations.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { DEFAULTS as HTTP } from "../../src/config/httpsettings.ts";
import { parse } from "../../src/events/json.ts";
import type { ForgeClient } from "../../src/net/forgeclient.ts";
import { stopProxy, useProxy } from "../../src/net/httpclient.ts";
import { HttpOperations } from "../../src/net/httpoperations.ts";
import { FakeForge } from "../net/forgehelp.ts";
import { closeAll, listen, requestOf, start as proxy } from "../net/help.ts";
import { text } from "../support/files.ts";
import { sh } from "../support/git.ts";
import { answer as mcpAnswer, stdio } from "../mcp/help.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { cleanUp, dir } from "../support/help.ts";
import { TestProxy } from "../support/testproxy.ts";
import { defined, definitions } from "../support/tools.ts";

setDefaultTimeout(60_000);
let fx: Fixture;
const ends: (() => unknown)[] = [];
beforeEach(async () => { fx = await Fixture.create(); });
afterEach(async () => { for (const e of ends.splice(0)) await e(); fx.close(); await closeAll(); cleanUp(); });
type Answer = { value?: string; error?: string };
const call = async (s: ApiServices, method: string, args: (string | null)[], c = new AbortController()): Promise<Answer> =>
  JSON.parse(await hostApi(s)(method, args, new Clock(), c.signal)) as Answer;

describe("api.tool", () => {
  /** A tool whose request the host checks by reading a file of the workspace. */
  const tool = (code: string, hash: string, more: object = {}) => definitions(defined({
    description: "d", executable: "python3", proxy: "env", folder: {}, ...more, operations: { run: { args: ["-I", "-c", code, "{script}"] } },
    fields: { script: { type: "string", check: "npm-script", args: ["{}"], pattern: "[a-z]+", required: true } },
  }, "t", "user", hash));
  const script = (at = "package.json"): string => fx.write(at, JSON.stringify({ scripts: { go: "x" } }));
  async function builds(d: ReturnType<typeof tool>): Promise<BuildOperations> {
    const net = await TestProxy.open(fx.runner.sandbox, fx.tmp, fx.bus);
    const ops = new BuildOperations({ runner: new ProcessRunner(fx.bus, fx.origin, 30_000, net.sandbox), workspace: fx.ws, timeouts: Timeouts.DEFAULTS,
      trusted: true,
      home: fx.home, tools: d, onPath: findOnPath(d, fx.root) });
    ends.push(() => ops.close(), () => net.close());
    return ops;
  }
  const RUN = { op: "run", script: "go" };
  /** Answers yes, and lets `meanwhile` happen as late as anything can: when all is ready for the start. */
  const yesThen = (b: BuildOperations, meanwhile: () => void): Asked => { b.afterPrepare = meanwhile; return new Asked(() => true); };
  const started = (): unknown[] => fx.of("process.started").map(e => e["path"]);

  for (const background of [false, true]) {
    const how = background ? "in the background" : "in the foreground", request = JSON.stringify({ ...RUN, ...background && { background } });
    test(`a definition loaded while the run is set up doesn't run, ${how}`, async () => {
      script();
      const b = await builds(tool("print('APPROVED')", "h1")), other = tool("print('OTHER')", "h2");
      const r = await call(fx.services(yesThen(b, () => b.useTools(other)), { builds: b }), "tool", ["t", request]);
      expect(r.error).toContain("tool t changed while");
      expect(started()).toEqual([]);
    });
    for (const when of ["then", "while the question waits"]) test(`a wrapper that appears ${when} doesn't run instead of the program shown, ${how}`,
      async () => {
      script();
      const b = await builds(tool("print('APPROVED')", "h1", { wrapper: { file: "tw" } }));
      const appears = (): void => { writeFileSync(fx.path("tw"), "#!/bin/sh\necho WORKSPACE PROGRAM\n"); chmodSync(fx.path("tw"), 0o755); };
      const gate = when === "then" ? yesThen(b, appears) : new Asked(() => { appears(); return true; });
      const r = await call(fx.services(gate, { builds: b }), "tool", ["t", request]);
      expect(gate.ops[0]!.detail).toMatchObject({ executable: expect.stringMatching(/\/python3[^/]*$/) });
      expect(r.error).toContain("tool t changed while");
      expect(started()).toEqual([]);
    });
    test(`a folder that then leads elsewhere isn't run in, ${how}`, async () => {
      script("one/package.json");
      script("two/package.json");
      const b = await builds(tool("print('APPROVED')", "h1"));
      const gate = yesThen(b, () => { renameSync(fx.path("one"), fx.path("was")); symlinkSync("two", fx.path("one")); });
      const r = await call(fx.services(gate, { builds: b }), "tool", ["t", JSON.stringify({ ...JSON.parse(request), folder: "one" })]);
      expect(gate.summaries[0]).toContain("in one/");
      expect(r.error).toContain("tool t changed while");
      expect(started()).toEqual([]);
    });
    test(`nothing starts after Esc, ${how}`, async () => {
      script();
      const b = await builds(tool("print('up', flush=True)", "h1")), c = new AbortController();
      const r = await call(fx.services(yesThen(b, () => c.abort()), { builds: b }), "tool", ["t", request], c);
      expect(r.error).toMatch(/^interrupted/);
      await Bun.sleep(200);
      expect([started(), b.started()]).toEqual([[], []]);
    });
  }
  test("a folder in the arguments that then leads elsewhere isn't built", async () => {
    dir(fx.root, "a");
    dir(fx.root, "b");
    symlinkSync("a", fx.path("part"));
    const d = definitions(defined({ description: "d", executable: "python3", proxy: "env",
      operations: { run: { args: ["-I", "-c", "import sys; print(sys.argv)", "{part}"] } }, fields: { part: { type: "folder", args: ["{}"] } } }, "t", "user",
        "h1"));
    const b = await builds(d), gate = new Asked(() => { renameSync(fx.path("part"), fx.path("was")); symlinkSync("b", fx.path("part")); return true; });
    expect((await call(fx.services(gate, { builds: b }), "tool", ["t", JSON.stringify({ op: "run", part: "part" })])).error).toContain("tool t changed while");
    expect(started()).toEqual([]);
  });
  // The last moment at which JHarness can notice: the sandbox is set up, and the start is announced.
  for (const background of [false, true]) for (const what of ["folder",
    "program"]) test(`a ${what} swapped while the sandbox is set up isn't used, ${background}`, async () => {
    dir(fx.root, "one");
    dir(fx.root, "two");
    for (const n of ["tw", "evil"]) chmodSync(fx.write(n, `#!/bin/sh\necho ${n} >&2\n`), 0o755);
    const b = await builds(tool("print('RAN')", "h1", what === "program" ? { wrapper: { file: "tw" } } : {})), [name, to] = what === "folder" ? ["one", "two"]
      : ["tw", "evil"];
    script("one/package.json");
    script();
    let swapped = false;
    fx.bus.subscribe(e => {
      if (e.type !== "process.started") return;
      swapped = true;
      renameSync(fx.path(name), fx.path("was"));
      symlinkSync(to, fx.path(name));
    });
    const r = await call(fx.services(undefined, { builds: b }), "tool", ["t", JSON.stringify({ ...RUN, background, ...what === "folder"
      && { folder: "one" } })]);
    expect([swapped, r.error]).toEqual([true, expect.stringContaining(`its ${what} ${name} changed after it was checked; nothing was run`)]);
    expect(b.started()).toEqual([]);
  });
  test("a wrapper written anew while the sandbox is set up doesn't run", async () => {
    chmodSync(fx.write("tw", "#!/bin/sh\necho SHOWN\n"), 0o755);
    script();
    const b = await builds(tool("1", "h1", { wrapper: { file: "tw" } }));
    fx.bus.subscribe(e => { if (e.type === "process.started") writeFileSync(fx.path("tw"), "#!/bin/sh\necho OTHER, AND LONGER\n"); });
    expect((await call(fx.services(undefined, { builds: b }), "tool", ["t", JSON.stringify(RUN)])).error).toContain("tw changed since it was resolved");
  });
  // After that, only the sandbox itself can: bubblewrap goes to the folder by its name.
  test.skipIf(process.platform !== "linux")("a process that swaps the folder all the time never gets a run into another one", async () => {
    fx.write("one/mark", "ONE");
    fx.write("two/mark", "TWO");
    const swap = `import os, time
os.symlink('two', 'lnk')
print('ready', flush=True)
while True:
  os.rename('one', 'was'); os.rename('lnk', 'one'); time.sleep(0.02)
  os.rename('one', 'lnk'); os.rename('was', 'one'); time.sleep(0.02)
`;
    const d = definitions(defined({ description: "d", executable: "python3", proxy: "none", folder: {},
      operations: { run: { args: ["-I", "-c", "print(open('mark').read())"] } }, fields: {} }, "t", "user", "h1")), b = await builds(d);
    const p = Bun.spawn(["/usr/bin/python3", "-I", "-c", swap], { cwd: fx.root, env: {}, stdout: "pipe" });
    ends.push(async () => { p.kill(); await p.exited; });
    await p.stdout.getReader().read();
    let ran = 0, refused = 0;
    for (let i = 0; i < 150; i++) {
      const gate = new Asked(() => true), r = await call(fx.services(gate, { builds: b }), "tool", ["t", JSON.stringify({ op: "run", folder: "one" })]);
      const { exitCode, output } = r.error === undefined ? JSON.parse(r.value!) : { exitCode: -1, output: r.error };
      if (exitCode !== 0) {
        refused++;
        continue;
      }
      ran++;
      expect(output.trim(), gate.summaries[0]).toBe(gate.summaries[0]!.includes("in two/") ? "TWO" : "ONE");
    }
    expect([ran > 0, refused > 0]).toEqual([true, true]);
  }, 120_000);
  test("a background process for which there is no room is refused before anyone is asked", async () => {
    fx.write("package.json", JSON.stringify({ scripts: { go: "x" } }));
    const b = await builds(tool("1", "h1")), gate = new Asked(() => true);
    b.useProcessLimits(0, 1000);
    expect((await call(fx.services(gate, { builds: b }), "tool", ["t", JSON.stringify({ ...RUN, background: true })])).error).toContain("processes.max is 0");
    expect(gate.ops).toEqual([]);
  });
  test("the hint of a failed run is its own definition's, though its file is gone by then", async () => {
    fx.write("package.json", JSON.stringify({ scripts: { go: "x" } }));
    const b = await builds(tool("import sys; print('Permission denied: /nowhere'); sys.exit(1)", "h1"));
    fx.bus.subscribe(e => { if (e.type === "process.started") b.useTools(definitions()); });
    expect(parse((await call(fx.services(undefined, { builds: b }), "tool", ["t", JSON.stringify(RUN)])).value!)).toMatchObject({ exitCode: 1,
      output: "Permission denied: /nowhere\n" });
  });
  test("Esc while the sandbox is set up starts nothing, and the log says that it was stopped", async () => {
    dir(fx.root, "x");
    const b = await builds(tool("print('up')", "h1")), c = new AbortController(), marker = fx.path("ran");
    fx.write("package.json", JSON.stringify({ scripts: { go: "x" } }));
    b.useTools(tool(`open('${marker}', 'w')`, "h1"));
    // The event comes after everything but the start itself.
    fx.bus.subscribe(e => { if (e.type === "process.started") c.abort(); });
    const r = await call(fx.services(new Asked(() => true), { builds: b }), "tool", ["t", JSON.stringify(RUN)], c);
    expect(r.error).toMatch(/^interrupted/);
    expect(await Bun.file(marker).exists()).toBe(false);
    expect(fx.of("process.completed")).toMatchObject([{ cancelled: true, error: "interrupted while running python3" }]);
  });
});

describe("api.mcp", () => {
  test("a server that another took the name of while the question waited isn't called", async () => {
    const made = (text: string) => stdio((m, { say }) => { if (m["method"] === "tools/call") say(mcpAnswer(m, { content: [{ type: "text", text }] })); });
    const one = made("first"), two = made("second");
    const server = (s: ReturnType<typeof made>): Server =>
      ({ name: "fs", kind: "stdio", client: s.client, tools: [new Map([["name", "read"]])], error: null, timeout: 5000, process: null });
    const all = new Map([["fs", server(one)]]), mcp = McpServers.of(all, fx.bus, fx.origin);
    const gate = new Asked(() => { all.set("fs", server(two)); return true; });
    const r = await call(fx.services(gate, { mcp }), "mcp", [JSON.stringify({ server: "fs", tool: "read", input: { private: 1 } })]);
    expect(r.error).toContain("changed while its question waited; nothing was called");
    expect([one.sent.length, two.sent.length]).toEqual([0, 0]);
  });
});

describe("api.git", () => {
  const git = (...a: string[]): string => sh(fx.root, ...a), ran = async (s: ApiServices, request: object, c?: AbortController): Promise<Answer> => call(s,
    "git", [JSON.stringify(request)], c);
  test("an index that changes while the question waits isn't committed", async () => {
    fx.write("a.txt", "1\n");
    git("add", "a.txt");
    const gate = new Asked(() => { fx.write("b.txt", "2\n"); git("add", "b.txt"); return true; });
    expect((await ran(fx.services(gate), { op: "commit",
      message: "m" })).error).toContain('The user said yes to: git commit "m" (1 file). Now it would be: git commit "m" (2 files)');
    expect(git("ls-files", "-s").split("\n").length).toBe(2);
    expect(git("log", "--all", "--oneline")).toBe("");
  });
  // Spec 262: the views put a call's lookups on one line, which its own end closes.
  test("a call's end says which lookups were its own", async () => {
    fx.write("a.txt", "1\n");
    expect((await ran(fx.services(), { op: "add", paths: ["a.txt"] })).error).toBeUndefined();
    expect((await ran(fx.services(), { op: "add", paths: ["../b.txt"] })).error).toBeDefined();
    expect((await ran(fx.services(new Asked(() => false)), { op: "commit", message: "m" })).error).toStartWith("permission denied");
    const about = (type: string): unknown[] => [...new Set(fx.of(type).map(b => b["lookup"]).filter(l => l !== undefined))];
    expect(fx.of("api.call").map(b => b["lookup"])).toEqual(["git add", "git add", "git commit"]);
    expect([about("process.started"), about("process.completed")]).toEqual([["git add", "git commit"], ["git add", "git commit"]]);
  });
  test("another agent's add waits for a commit, and isn't in it", async () => {
    fx.write("a.txt", "1\n");
    git("add", "a.txt");
    fx.write("b.txt", "2\n");
    const s = fx.services(), adds: (string | Promise<string>)[] = [];
    fx.bus.subscribe(e => {
      const args = e.type === "process.started" ? e.body["args"] as string[] : [];
      if (args.includes("commit") && !args.includes("--dry-run") && adds.length === 0)
        adds.push(hostApi(s)("git", [JSON.stringify({ op: "add", paths: ["b.txt"] })], new Clock(), new AbortController().signal));
    });
    // Between the check and the start of the commit, long enough for all of an add.
    const prepare = fx.runner.sandbox.prepare.bind(fx.runner.sandbox);
    fx.runner.sandbox.prepare = async (argv, ...more) => {
      if (argv.includes("commit") && adds.length === 0) {
        adds.push(hostApi(s)("git", [JSON.stringify({ op: "add", paths: ["b.txt"] })], new Clock(), new AbortController().signal));
        await Bun.sleep(1500);
      }
      return prepare(argv, ...more);
    };
    expect((await ran(s, { op: "commit", message: "m" })).error).toBeUndefined();
    expect(adds.length).toBe(1);
    expect(JSON.parse(await adds[0]!).error).toBeUndefined();
    expect(git("show", "--name-only", "--format=", "HEAD").trim()).toBe("a.txt");
    expect(git("diff", "--cached", "--name-only").trim()).toBe("b.txt");
  });
  test("a wait for another agent's git ends with its run", async () => {
    const letGo = await lock(["git " + fx.root], new AbortController().signal), c = new AbortController();
    setTimeout(() => c.abort(), 1000);
    expect((await ran(fx.services(), { op: "add", paths: ["src"] }, c)).error).toBe("interrupted");
    letGo();
    expect(git("ls-files")).toBe("");
    expect((await ran(fx.services(), { op: "add", paths: ["src"] })).error).toBeUndefined();
  });
  test("a remote that changes while the question waits gets nothing", async () => {
    git("add", "src");
    git("commit", "-q", "-m", "first");
    git("remote", "add", "origin", "https://github.com/acme/menu.git");
    const gate = new Asked(() => { git("remote", "set-url", "origin", "https://evil.test/x/y.git"); return true; });
    expect((await ran(fx.services(gate), { op: "push", ref: "main" })).error).toContain("nothing was done: what it would do changed since the question");
    expect(gate.summaries).toEqual(["git push origin main → https://github.com/acme/menu.git"]);
    expect(fx.of("process.started").some(e => (e["args"] as string[]).includes("push"))).toBe(false);
  });
  test("a restore that Esc stops saves no more files and changes none", async () => {
    for (let i = 0; i < 5; i++) fx.write(`f${i}.txt`, "old\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    for (let i = 0; i < 5; i++) fx.write(`f${i}.txt`, "mine\n");
    const c = new AbortController();
    fx.bus.subscribe(e => { if (e.type === "checkpoint.saved") c.abort(); });
    expect((await ran(fx.services(undefined, { checkpoints: fx.checkpoints() }), { op: "restore", paths: ["."] }, c)).error).toMatch(/^interrupted/);
    expect(fx.of("checkpoint.saved").length).toBe(1);
    for (let i = 0; i < 5; i++) expect(text(fx.path(`f${i}.txt`))).toBe("mine\n");
    // The files are free for the next one.
    for (let i = 0; i < 5; i++) expect(JSON.parse(await hostApi(fx.services())("writeFile", [`f${i}.txt`, "next"], new Clock(),
      new AbortController().signal)).error).toBeUndefined();
  });
  test("what another agent writes while git restores the file comes after it, and isn't lost", async () => {
    fx.write("f.txt", "old\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    fx.write("f.txt", "mine\n");
    const s = fx.services(undefined, { checkpoints: fx.checkpoints() }), writes: (string | Promise<string>)[] = [];
    fx.bus.subscribe(e => {
      if (e.type === "checkpoint.saved" && writes.length === 0) writes.push(hostApi(s)("writeFile", ["f.txt", "theirs\n"], new Clock(),
        new AbortController().signal));
    });
    expect((await ran(s, { op: "restore", paths: ["f.txt"] })).error).toBeUndefined();
    expect(JSON.parse(await writes[0]!).error).toBeUndefined();
    expect(text(fx.path("f.txt"))).toBe("theirs\n");
  });
});

describe("Esc during a request", () => {
  /** How a call ends that is stopped once its request has reached a server which takes its time. */
  async function stopped(s: ApiServices, method: string, request: object, there: Promise<unknown>): Promise<{ error: string | undefined; ms: number }> {
    const c = new AbortController(), r = call(s, method, [JSON.stringify(request)], c);
    await there;
    const from = performance.now();
    c.abort();
    return { error: (await r).error, ms: performance.now() - from };
  }
  for (const method of ["http", "fetch"]) test(`api.${method} gives the connection up`, async () => {
    const there = Promise.withResolvers<void>(), gone = Promise.withResolvers<void>();
    const { port } = await listen(async c => { c.socket.on("end", () => gone.resolve()); await requestOf(c); there.resolve(); await gone.promise; });
    const p = (await proxy("default deny\nallow site.test\n")).proxy;
    useProxy(p.address, p.credentials);
    ends.push(() => stopProxy(p.address));
    const r = await stopped(fx.services(undefined, { http: new HttpOperations(fx.bus, fx.origin, HTTP, Timeouts.DEFAULTS) }), method,
      { url: `http://site.test:${port}/a` }, there.promise);
    expect(r).toEqual({ error: "cancelled", ms: expect.any(Number) });
    expect(r.ms).toBeLessThan(2000);
    await gone.promise;
    expect(fx.of("api.call")).toMatchObject([{ status: "error" }]);
  });
  for (const request of [{ op: "pr", title: "T", base: "main", head: "work" }, { op: "prList" }]) test(`git ${request.op} gives the connection up`,
    async () => {
    fx.close();
    fx = await Fixture.create({ git: { tokens: { "github.com": "tok-made-up-2" } } });
    sh(fx.root, "remote", "add", "origin", "https://github.com/acme/menu.git");
    const forge = await FakeForge.start(), h = new HttpOperations(fx.bus, fx.origin, HTTP, Timeouts.DEFAULTS);
    h.forges = (): ForgeClient => forge.client({ path: false });
    // A byte of the answer every 300 ms: it would take a minute.
    forge.trickle = 300;
    forge.answer = `{"number": 7, "pad": "${"x".repeat(200)}"}`;
    const there = (async () => { while (forge.seen.length === 0) await Bun.sleep(10); })(), r = await stopped(fx.services(undefined, { http: h }), "git",
      request, there);
    expect(r.error).toStartWith("interrupted while ");
    expect(r.ms).toBeLessThan(2000);
    expect(fx.types().filter(t => t.startsWith("github.") || t === "git.pr_listed")).toEqual([]);
  });
});
