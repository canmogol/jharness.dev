import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { EventBus, type Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { javaToolOptions, type BuildOperations } from "../../src/process/buildoperations.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants } from "../../src/process/policy.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import * as T from "../../src/process/tooldefinitions.ts";
import { TICKER } from "../support/buildfixtures.ts";
import { boxOf } from "../support/git.ts";
import { chmod, cleanUp, dir, file, link, temp } from "../support/help.ts";
import { failure, main, outsideTmp, PYTHON, until } from "../support/sandbox.ts";
import { BODY, TestProxy } from "../support/testproxy.ts";
import { defined, definitions, found, tools, type ToolSetup } from "../support/tools.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

let ws: string, home: string, net: TestProxy, events: Event[], open: BuildOperations[];
beforeEach(async () => {
  ws = dir(temp(), "ws");
  home = dir(outsideTmp(), "home");
  events = [];
  open = [];
  const bus = new EventBus("s-bg");
  bus.subscribe(e => { events.push(e); });
  net = await TestProxy.open(await boxOf(ws, home), temp(), bus);
});
afterEach(async () => {
  for (const o of open) await o.close();
  net.close();
});
async function make(o: ToolSetup): Promise<BuildOperations> {
  const { ops } = await tools({ ws, home, sandbox: net.sandbox, events, ...o });
  open.push(ops);
  return ops;
}
const bodies = (type: string): Fields[] => events.filter(e => e.type === type).map(e => e.body as Fields);

describe("BackgroundProcessesTest", () => {
  let ops: BuildOperations, port: number, exited: string[];
  beforeEach(async () => {
    const s = createServer();
    await new Promise<void>(done => { s.listen({ host: "127.0.0.1", port: 0 }, done); });
    ({ port } = s.address() as AddressInfo);
    await new Promise(done => { s.close(done); });
    const run = (...a: string[]): object => ({ args: ["-I", "-c", TICKER, ...a] });
    ops = await make({
      tools: definitions(defined({ description: "A ticker for tests", executable: "python3", proxy: "env", folder: {}, fields: {},
        operations: { serve: run("serve"), fail: run("fail"), chatty: run("chatty"), pwd: run("pwd"),
          listen: { ...run("listen", String(port)), serves: port } } }, "ticker")),
      onPath: found({ ticker: PYTHON }),
    });
    ops.useProcessLimits(2, 10_000);
    exited = [];
    ops.onProcessExit = p => { exited.push(`${p.id} ${p.process.exitCode}`); };
  });
  const start = async (op: string, waitFor: string | null = null, more: Fields = {}): Promise<Record<string,
    any>> => JSON.parse(await ops.startBackground("ticker", { op, ...more }, "main", waitFor)) as Record<string, any>;
  const list = (): Record<string, unknown>[] => JSON.parse(ops.processesJson()) as Record<string, unknown>[];
  const read = (from?: number): Record<string, any> => JSON.parse(ops.processOutput("p1", from)) as Record<string, any>;
  const refusal = async (call: () => unknown): Promise<string> => { const e = await failure(call); expect(e).toBeInstanceOf(OperationException);
    return e.message; };

  const SLEEP = resolve("sleep", null)!;
  const holder = (seconds: number, more: object = {}, name = "holder", hash = "h") =>
    defined({ executable: "sleep", proxy: "none", writable: ["~/.cache/held"], operations: { run: { args: [String(seconds)] } }, ...more }, name, "user", hash);
  const holding = (...ds: ReturnType<typeof holder>[]): Promise<BuildOperations> =>
    make({ tools: definitions(...ds), onPath: new Map(ds.map(d => [d.name, SLEEP])) });
  const held = (o: BuildOperations): Promise<void> => until("the run's folder to be held", () => o.runningWrites().length > 0);

  // A foreground run counts its writable folder from before it starts until it ends, so a reload meanwhile refuses a new reads entry there.
  test("aForegroundRunHoldsItsWritableFolderUntilItEnds", async () => {
    const o = await holding(holder(1)), run = o.run("holder", { op: "run" });
    await held(o);
    expect(o.runningWrites()).toContainEqual({ who: "a running holder child", folder: home + "/.cache/held" });
    expect((await run).exitCode).toBe(0);
    expect(o.runningWrites()).toEqual([]);
  });

  // A run prepared from a tool file that a reload replaces before the run holds its folders is refused, so the reload's check counts every run that goes ahead.
  test("aRunPreparedFromReplacedDefinitionsIsRefused", async () => {
    const o = await holding(holder(0));
    let n = 1;
    o.afterPrepare = () => { o.useTools(definitions(holder(0, {}, "holder", "h" + ++n))); };
    const says = "tool holder changed while this run was being set up (its file was reloaded); run it again";
    expect(await refusal(() => o.run("holder", { op: "run" }))).toBe(says);
    expect(await refusal(() => o.startBackground("holder", { op: "run" }, "main"))).toBe(says);
    o.afterPrepare = () => {};
    expect((await o.run("holder", { op: "run" })).exitCode).toBe(0);
    expect(o.runningWrites()).toEqual([]);
  });

  // A reload's check against the running children and its swap are one step: a tool the check drops is never in use, not even while the check runs.
  test("aToolTheReloadDropsIsNeverInUse", async () => {
    const h = holder(1), reader = defined({ executable: "sleep", proxy: "none", reads: ["~/.cache/held/token"], operations: { x: { args: ["0"] } } }, "reader");
    const o = await holding(h), run = o.run("holder", { op: "run" });
    await held(o);
    const next = definitions(h, reader);
    let during: unknown;
    const used = o.useTools(next, w => { during = o.runningWrites().length === w.length && failure(() => o.definition("reader"));
      return T.recheck(next, home, ws, w); });
    expect(await during).toBeInstanceOf(OperationException);
    expect(used.tools.has("reader")).toBeFalse();
    expect(used.errors.get("reader")).toContain("which a running holder child may write");
    expect(() => o.definition("reader")).toThrow(OperationException);
    expect((await run).exitCode).toBe(0);
  });

  // A running child's writable folder is placed when it starts; a link on its path changed later doesn't move what a reload compares against.
  test("aHeldFolderStaysWhereItWasWhenTheChildStarted", async () => {
    const a = dir(home, "a"), b = dir(home, "b"), wl = link(home + "/wl", a), o = await holding(holder(1, { writable: ["~/wl"] })),
      run = o.run("holder", { op: "run" });
    await held(o);
    rmSync(wl);
    link(wl, b);
    expect(o.runningWrites().map(w => w.folder)).toEqual([wl, a]);
    expect((await run).exitCode).toBe(0);
  });

  // Spec 150 AC-07.
  test("bothRunsStartInTheFolder", async () => {
    const app = dir(ws, "apps/web"), fg = await ops.run("ticker", { op: "pwd", folder: "apps/web" });
    expect(fg).toMatchObject({ exitCode: 0, output: `cwd ${app}\n` });
    const bg = await start("pwd", "cwd", { folder: "apps/web" });
    await until("the background run's end", () => !ops.started()[0]!.process.alive);
    expect(JSON.parse(ops.processOutput(bg["id"], 0)).output).toContain("cwd " + app);
    expect((await ops.run("ticker", { op: "pwd" })).output).toContain(`cwd ${ws}\n`);
    expect(bodies("process.started").map(x => x["cwd"])).toEqual(["apps/web", "apps/web", "."]);
  });

  test("itRunsOnWaitsForItsTextAndStops", async () => {
    const p = await start("serve", "ready");
    expect(p).toMatchObject({ id: "p1", status: "running", matched: true, exitCode: null });
    expect(p["output"]).toContain("starting\nready on");
    expect(p["output"]).not.toContain(net.password);
    expect(p["output"]).toContain("***");
    expect(list()).toEqual([expect.objectContaining({ tool: "ticker", op: "serve", agent: "main" })]);
    const out = read(9);
    expect(out["from"]).toBe(9);
    expect(out["output"]).toStartWith("ready");
    expect(out["next"]).toBe(out["outputChars"]);
    expect(JSON.parse(await ops.stopProcess(" p1 "))).toMatchObject({ status: "stopped", exitCode: -1 });
    expect(exited).toEqual([]); // a stopped process isn't reported as ended by itself
    expect(bodies("process.started")).toEqual([expect.objectContaining({ background: true, process: "p1" })]);
    expect(bodies("process.completed")).toEqual([expect.objectContaining({ process: "p1", stopped: true })]);
  });

  const fetched = (): Promise<string> => new Promise(done => {
    let got = "";
    const c = connect({ host: "127.0.0.1", port }).on("data", d => { got += d; }).on("end", () => { done(got); }).on("error",
      e => { done("failed: " + e.message); });
    c.setTimeout(5000, () => { c.destroy(); done("failed: timeout"); });
  });
  // Spec 093 AC-02, AC-03.
  test("aServedPortReachesTheServer", async () => {
    expect(await start("listen", "listening")).toMatchObject({ matched: true, serves: port, url: "http://localhost:" + port });
    for (let i = 0; i < 2; i++) expect(await fetched()).toBe("hello from the sandbox\n"); // every connection
    expect(await ops.serving("ticker", { op: "listen" })).toStartWith("serving http://localhost:" + port);
    expect(await ops.serving("ticker", { op: "serve" })).toBeNull();
    expect(bodies("process.started").map(x => x["serves"])).toEqual([port]);
    // As the original writes them: who reads a log finds the arguments, which may be long, at the end.
    expect(Object.keys(bodies("process.started")[0]!)).toEqual(["executable", "path", "cwd", "sandbox", "network", "loopback", "process", "background", "serves", "args"]);
    expect(await refusal(() => start("listen"))).toStartWith(`port ${port} on this computer is in use`);
    expect(ops.started().length).toBe(1);
    await ops.stopProcess("p1");
    expect(await fetched()).toStartWith("failed"); // the port closes with the process
    await start("listen", "listening");
    expect(await fetched()).toBe("hello from the sandbox\n");
  });

  test("anEndIsReportedAndWaitingStopsThere", async () => {
    expect((await start("fail", "never printed"))["matched"]).toBeFalse();
    await until("the exit to be seen", () => exited.length > 0);
    expect(exited).toEqual(["p1 3"]);
    expect(list()).toEqual([expect.objectContaining({ status: "exited", exitCode: 3 })]);
    expect(read()["output"]).toContain("broken");
  });

  test("outputKeepsTheLatestAndSaysWhatWasSkipped", async () => {
    await start("chatty", "line 2999");
    const all = read(0), last = read();
    expect(all["skipped"]).toBeGreaterThan(0); // only the last 10,000 characters are kept
    expect(all["output"].length).toBeLessThanOrEqual(15_000);
    expect(last["output"]).toEndWith("line 2999\n");
    for (const from of [1_000_000, -1]) expect(await refusal(() =>
      read(from))).toBe(`"from" must be from 0 to ${last["outputChars"]}, the characters printed so far`);
  });

  test("theLimitAndTheSessionsEnd", async () => {
    await Promise.all([start("serve"), start("serve")]);
    expect(await refusal(() => start("serve"))).toBe("2 background processes are running, the most allowed (processes.max); stop one with api.stopProcess(id) first");
    expect(await refusal(() => ops.stopProcess("p9"))).toBe("no background process p9 (known: p1, p2)");
    await ops.close();
    expect(ops.started().some(x => x.process.alive)).toBeFalse();
    expect(await refusal(() => start("serve"))).toBe("the session is ending");
    ops.useProcessLimits(0, 10_000);
    expect(() => ops.checkRoom()).toThrow("background processes are off");
  });
  // What a run holds is refused to a tool's reads for as long as it lasts, and one that never started holds nothing.
  test("a process that couldn't start holds nothing", async () => {
    const busy = createServer();
    await new Promise<void>(done => { busy.listen({ host: "127.0.0.1", port }, done); });
    try {
      const o = await holding(holder(30, { proxy: "env", operations: { run: { args: ["30"], serves: port } } }));
      expect(await refusal(() => o.startBackground("holder", { op: "run" }, "main"))).toContain("in use");
      expect(o.runningWrites()).toEqual([]);
    } finally { busy.close(); }
  });
  test("two that start at once are listed by their numbers, whichever is there first", async () => {
    const { ops: o, runner } = await tools({ ws, home, sandbox: net.sandbox, events, tools: definitions(holder(30)), onPath: new Map([["holder", SLEEP]]) }),
      real = runner.startBackground.bind(runner);
    open.push(o);
    runner.startBackground = async (id, ...rest) => { const b = await real(id, ...rest); if (id === "p1") await Bun.sleep(300); return b; };
    await Promise.all([1, 2].map(() => o.startBackground("holder", { op: "run" }, "main")));
    expect(o.started().map(x => x.id)).toEqual(["p1", "p2"]);
    expect(await refusal(() => o.stopProcess("p9"))).toEndWith("(known: p1, p2)");
  });
  test("one that starts while the session ends is stopped", async () => {
    const { ops: o, runner } = await tools({ ws, home, sandbox: net.sandbox, events, tools: definitions(holder(30)), onPath: new Map([["holder", SLEEP]]) });
    open.push(o);
    runner.beforeStart = () => { void o.close(); };
    await o.startBackground("holder", { op: "run" }, "main");
    expect(o.started().map(x => [x.process.alive, x.process.stopped])).toEqual([[false, true]]);
  });
  test("a text that comes in two pieces is found", async () => {
    const o = await make({ tools: definitions(defined({ executable: "python3", proxy: "env",
      operations: { run: { args: ["-I", "-c", "import time\nprint('rea', end='', flush=True); time.sleep(0.5); print('dy', flush=True); time.sleep(30)"] } } },
      "slow")), onPath: found({ slow: PYTHON }) });
    expect(JSON.parse(await o.startBackground("slow", { op: "run" }, "main", "ready"))).toMatchObject({ matched: true, status: "running" });
  });
  test("starting ones count towards the limit, and none outlives the session", async () => {
    const all = await Promise.allSettled([1, 2, 3, 4].map(() => start("serve")));
    expect(all.filter(x => x.status === "fulfilled").length).toBe(2);
    await ops.stopAll();
    const late = Promise.allSettled([start("serve")]);
    await ops.close();
    await late;
    expect(ops.started().some(x => x.process.alive)).toBeFalse();
  });
});

describe("ToolFolderTest", () => {
  test("cwdIsShownRelativeToTheWorkspace", async () => {
    const at = temp(), script = file(at + "/pwd.sh", "#!/bin/sh\npwd\n");
    chmod(script, 0o700);
    dir(ws, "api/v2");
    const r = new ProcessRunner(new EventBus("s"), () => main, 30_000, net.sandbox);
    expect([ws, ws + "/api/v2", at].map(x => r.cwdShown(x))).toEqual([".", "api/v2", at]);
  });
});

describe("ProxyRetryTest", () => {
  /** A stand-in npm that counts its runs and then goes on with `body`. */
  async function npm(body: string): Promise<number> {
    const bin = dir(outsideTmp(), "bin"), exe = file(bin + "/npm", `#!/bin/sh\nn=$(cat runs 2>/dev/null || echo 0); n=$((n+1)); echo $n > runs\n${body}\n`);
    chmod(exe, 0o700);
    file(ws + "/package.json", "{}");
    return (await (await make({ onPath: new Map([["npm", new Executable("npm", exe)]]) })).run("npm", { op: "install" })).exitCode;
  }
  const count = (type: string): number => bodies(type).length, runs = (): string => readFileSync(ws + "/runs", "utf8").trim();

  test("aBuildRefusedAtTheProxyRunsAgain", async () => {
    expect(await npm(`if [ $n -lt 3 ]; then echo "npm error request to https://registry.npmjs.org/x failed, reason: connect EPERM 127.0.0.1:${net.port}"; exit 1; fi; echo installed`)).toBe(0);
    expect([runs(), count("process.retried"), count("process.started")]).toEqual(["3", 2, 3]);
  });
  test("aFailingBuildRunsOnce", async () => {
    expect(await npm("echo \"EPERM: operation not permitted, open '/etc/x'\"; exit 1")).toBe(1);
    expect([runs(), count("process.retried")]).toEqual(["1", 0]);
  });
});

describe("ProxyNetworkTest", () => {
  // Not macOS's own, which only says where to get Java or looks for one that may lie in a home folder, out of the sandbox's sight.
  const found = resolve("java", null), java = found?.path === "/usr/bin/java" && process.platform === "darwin" ? null : found;
  // Maven and Gradle are JVMs: with the build tools' JAVA_TOOL_OPTIONS, a JVM reaches the proxy too.
  test.if(java !== null)("aJvmReachesTheProxyWithTheBuildToolOptions", async () => {
    file(ws + "/Get.java", `import java.net.*;
public class Get {
  public static void main(String[] a) throws Exception {
    Authenticator.setDefault(new Authenticator() {
      protected PasswordAuthentication getPasswordAuthentication() { return new PasswordAuthentication(System.getProperty("http.proxyUser"), System.getProperty("http.proxyPassword").toCharArray()); }
    });
    System.out.print(new String(((HttpURLConnection) URI.create(a[0]).toURL().openConnection()).getInputStream().readAllBytes()));
  }
}
`);
    // The stub is on 127.0.0.1, which the JDK skips the proxy for by default; real hosts aren't.
    const r = await new ProcessRunner(new EventBus("s"), () => main, 30_000, net.sandbox).run(java!,
      ["-XX:-UsePerfData", "-Dhttp.nonProxyHosts=", "Get.java", net.target], ws, 60_000,
      { env: { JAVA_TOOL_OPTIONS: javaToolOptions(net.sandbox.route()!, net.sandbox.policy.tmp) }, grants: grants({ network: true }) });
    expect(r.exitCode, r.full).toBe(0);
    expect(r.output).toEndWith(BODY);
  });
});
