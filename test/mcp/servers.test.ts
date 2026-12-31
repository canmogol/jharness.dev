// The session's servers in the real sandbox, and what a hostile one may do: things the original leaves to its agent tests, or that only
// one thread makes a question.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parse as settings } from "../../src/config/mcpsettings.ts";
import { from } from "../../src/config/jsonread.ts";
import { EventBus, toLine, type Event } from "../../src/events/bus.ts";
import { plain, write, type Exact, type Fields } from "../../src/events/json.ts";
import { memoryLimitForTests } from "../../src/events/memorylimit.ts";
import { McpClient, McpException, texts } from "../../src/mcp/mcpclient.ts";
import { McpServers, type Session } from "../../src/mcp/mcpservers.ts";
import { client as http } from "../../src/net/httpclient.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { resolve } from "../../src/process/executables.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import * as Chaos from "../support/chaosserver.ts";
import { cleanUp, dir, exists, file, link } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";
import { proxied } from "../support/proxied.ts";
import { box, failure, LINUX, main, policyOf, processesWith, sandbox } from "../support/sandbox.ts";
import { REASON, shortMemory } from "../support/shortmemory.ts";
import { TestProxy } from "../support/testproxy.ts";
import { fails, INFO, stdio } from "./help.ts";

let unproxied: () => Promise<void>;
beforeAll(async () => { unproxied = await proxied(); });
afterAll(() => unproxied());
afterEach(cleanUp);
const MB = 1 << 20;

describe("servers in the sandbox", () => {
  const SECRET = "tok-90ab12cd34";
  async function session(use: (s: Session, start: (servers: Fields) => Promise<McpServers>, events: Event[], proxy: TestProxy) =>
    Promise<void>): Promise<void> {
    const b = box(), events: Event[] = [], bus = new EventBus("s-mcp"), all: McpServers[] = [];
    bus.subscribe(e => events.push(e));
    copyFileSync(join(import.meta.dir, "fake_mcp_server.py"), join(b.ws, "server.py"));
    const proxy = await TestProxy.open(await sandbox(policyOf(b)), dir(b.tmp, "net"), bus);
    try {
      const s: Session = { runner: new ProcessRunner(bus, () => main, 4000, proxy.sandbox), workspace: b.ws, home: b.home, secrets: n => n === "FAKE"
        ? ` ${SECRET}\n` : null };
      await use(s, async servers => { const m = await McpServers.start(parse(servers), s, bus, () => main); all.push(m); return m; }, events, proxy);
      expect(await processesWith(b.ws + "/server.py"), "one runs").not.toEqual([]);
    } finally {
      await Promise.all(all.map(m => m.close()));
      await proxy.close();
    }
    expect(await processesWith(b.ws + "/server.py"), "no server is left").toEqual([]);
    expect(events.filter(e => e.type === "process.completed").length).toBe(events.filter(e => e.type === "process.started").length);
    for (const e of events) for (const secret of [SECRET, proxy.password]) expect(toLine(e)).not.toContain(secret);
  }
  const parse = (servers: Fields): ReturnType<typeof settings> => settings(from({ servers }), "test");
  const python = (ws: string, more: Fields = {}): Fields => ({ command: "python3", args: ["-I", ws + "/server.py"], ...more });
  const connected = (events: Event[]): Fields[] => events.filter(e => e.type === "mcp.connected").map(e => e.body);

  test("they start with their secrets and folders, are called, reloaded and stopped", () => session(async (s, start, events) => {
    const one = { a: python(s.workspace, { secretEnv: { FAKE_TOKEN: "FAKE" }, writable: ["~/state/a"] }), b: python(s.workspace),
      none: python(s.workspace, { secretEnv: { X: "MISSING" } }),
      gone: { command: "no-such-program" }, bad: { command: "python3", args: ["-c", "import sys; print('it broke', file=sys.stderr); sys.exit(3)"] } };
    const m = await start(one);
    expect(exists(s.home + "/state/a")).toBeTrue();
    expect(texts(await m.call("a", "env", {}))).toEqual(["token length " + SECRET.length]);
    expect(texts(await m.call("a", "add", { a: 2, b: 3 }))).toEqual(["5"]);
    expect(events.at(-1)!.body).toMatchObject({ server: "a", tool: "add", isError: false });
    expect(connected(events).map(b => [b["server"], b["tools"]])).toEqual([["a", 3], ["b", 3], ["none", 0], ["gone", 0], ["bad", 0]]);
    expect(m.servers.get("none")!.error).toBe("secret MISSING for X is not set (environment or ~/.jharness/secrets)");
    expect(m.servers.get("gone")!.error).toBe("no-such-program was not found on PATH outside the workspace");
    expect(m.servers.get("bad")!.error).toStartWith("the server closed the connection: ");
    expect(m.servers.get("bad")!.error).toContain(" (stderr: it broke)");
    expect(m.list("b")).toMatchObject([{ server: "b", transport: "stdio", available: true }]);
    expect((await failure(() => m.list("x"))).message).toBe('no MCP server "x" (servers: a, b, none, gone, bad)');
    expect((await failure(() => m.check("a", "x"))).message).toBe('a has no tool "x" (tools: echo, add, env)');
    expect((await failure(() => m.check("gone", "x"))).message).toStartWith("MCP server gone isn't available: no-such-program");

    const kept = m.servers.get("a")!.process, two = { a: one.a, b: python(s.workspace, { timeout: "5s" }), c: python(s.workspace) };
    expect(await m.reload(parse(one), parse(two))).toEqual(new Map([
      ["none", { change: "removed", error: null }], ["gone", { change: "removed", error: null }], ["bad", { change: "removed", error: null }],
      ["b", { change: "changed", error: null }], ["c", { change: "added", error: null }]]));
    expect([...m.servers.keys()]).toEqual(["a", "b", "c"]);
    expect(m.servers.get("a")!.process).toBe(kept);
    expect(kept!.alive).toBeTrue();
  }), 60_000);

  const SHORT = "/usr/bin:/bin:/usr/sbin:/sbin", RUNS = `exec ${resolve("python3", null)?.launchPath} -I "$@"`, WRONG = "echo the wrong one >&2; exit 3";
  const program = (at: string, first: string, body: string): void => chmodSync(file(at, `#!${first}\n${body}\n`), 0o755);
  interface Beside {
    readonly s: Session;
    /** A folder that isn't in the workspace or under /tmp. */
    readonly out: string;
    /** The folder with the link `fake-server` to the script. */
    readonly bin: string;
    /** Starts it as `a`, and what else is given, with `folder` first on JHarness's PATH. */
    start(folder: string, a?: Fields, more?: Fields): Promise<McpServers>;
    /** The PATH each start got, in turn. */
    readonly paths: string[];
  }
  /** A server as npx is one: a link to a script elsewhere, whose first line asks for a program that lies beside the link. */
  const beside = (use: (b: Beside) => Promise<void>, first = "/usr/bin/env fake-node"): Promise<void> => session(async (s, start) => {
    const out = dir(s.home, "../outside"), bin = dir(out, "tools/bin"), path = process.env["PATH"], paths: string[] = [];
    const { runner } = s, starts = runner.start.bind(runner);
    runner.start = (...a) => { paths.push(a[3]?.env?.["PATH"] ?? SHORT); return starts(...a); };
    program(out + "/tools/lib/fake/fake-server.py", first, readFileSync(s.workspace + "/server.py", "utf8"));
    link(bin + "/fake-server", "../lib/fake/fake-server.py");
    program(bin + "/fake-node", "/bin/sh", RUNS);
    try {
      await use({ s, out, bin, paths, start: (folder, a = {}, more = {}) => {
        process.env["PATH"] = `${folder}:${path}`;
        return start({ a: { command: "fake-server", args: [s.workspace + "/server.py"], ...a }, ...more });
      } });
    } finally { process.env["PATH"] = path; }
  });

  const FIRST = ["/usr/bin/env fake-node", "/usr/bin/env -S fake-node -B"];
  test.each(FIRST)("a server that is a script finds the program beside it: %s", first => beside(async ({ bin, start, paths }) => {
    const m = await start(bin);
    expect(m.servers.get("a")!.error).toBeNull();
    expect(texts(await m.call("a", "add", { a: 2, b: 3 }))).toEqual(["5"]);
    expect(paths).toEqual([`${bin}:${SHORT}`]);
  }, first), 60_000);

  test("a PATH in its env setting wins", () => beside(async ({ s, out, bin, start, paths }) => {
    const other = dir(out, "other/bin"), PATH = other + ":/usr/bin:/bin";
    program(bin + "/fake-node", "/bin/sh", WRONG);
    program(other + "/fake-node", "/bin/sh", RUNS);
    const m = await start(bin, { env: { PATH } }, { b: { command: "fake-server", args: [s.workspace + "/server.py"] } });
    expect(m.servers.get("a")!.error).toBeNull();
    expect(m.servers.get("b")!.error).toContain("(stderr: the wrong one)");
    expect(paths).toEqual([PATH, `${bin}:${SHORT}`]);
  }), 60_000);

  // fnm's folder on PATH is a link in a place that a Linux child has empty, as it has /tmp.
  test("a folder that is a link the sandbox doesn't have is given by its real path", () => beside(async ({ s, out, bin, start, paths }) => {
    const m = await start(link(join(s.workspace, "../fnm"), out + "/tools") + "/bin");
    expect(m.servers.get("a")!.error).toBeNull();
    expect(paths).toEqual([`${bin}:${SHORT}`]);
  }), 60_000);

  // A project could lead its link elsewhere while the server runs.
  test("a folder reached through the workspace isn't on its PATH, by another name of the workspace only its real path", () => beside(async o => {
    const { s, bin, start, paths } = o;
    link(s.workspace + "/bin", bin);
    const m = await start(s.workspace + "/bin", {}, { b: python(s.workspace) });
    expect(m.servers.get("a")!.error).toMatch(/env: .?fake-node.?: No such file or directory/);
    const alias = link(join(s.workspace, "../alias"), s.workspace), n = await start(alias + "/bin");
    expect(n.servers.get("a")!.error).toBeNull();
    expect(paths).toEqual([SHORT, SHORT, `${bin}:${SHORT}`]);
  }), 60_000);

  test("a script whose program isn't beside it, or is in a system folder too, keeps the short PATH", () => beside(async ({ s, out, bin, start, paths }) => {
    rmSync(bin + "/fake-node");
    program(out + "/tools/other/bin/fake-node", "/bin/sh", RUNS);
    program(bin + "/with-sh", "/usr/bin/env sh", "echo the system\\'s >&2; exit 3");
    program(bin + "/sh", "/bin/sh", WRONG);
    const m = await start(bin, {}, { b: python(s.workspace), c: { command: "with-sh" } });
    expect(m.servers.get("a")!.error).toMatch(/env: .?fake-node.?: No such file or directory/);
    expect(m.servers.get("c")!.error).toContain("(stderr: the system's)");
    expect(paths).toEqual([SHORT, SHORT, SHORT]);
  }), 60_000);

  // As pipx and uv lay it out: ~/.local/bin/srv is a link to a script that names its interpreter by an absolute path.
  test("a server with an absolute interpreter keeps the short PATH, and doesn't see what is beside its folder", () => beside(async o => {
    const { s, out, start, paths } = o;
    const local = out + "/local", venv = local + "/pipx/venvs/srv/bin", keys = file(local + "/share/keyrings/login"), bin = dir(local, "bin");
    link(dir(venv) + "/python", "/bin/sh");
    program(venv + "/srv", venv + "/python", `[ -e ${venv}/srv ] && echo itself >&2; [ -e ${keys} ] && echo the keys >&2; exit 3`);
    link(bin + "/srv", venv + "/srv");
    const m = await start(bin, { command: "srv" }, { b: python(s.workspace) });
    expect(m.servers.get("a")!.error).toContain(LINUX ? "(stderr: itself)" : "(stderr: itself");
    expect(paths).toEqual([SHORT, SHORT]);
  }), 60_000);

  test("the proxy password a server sends back isn't shown", () => session(async (s, start, _, proxy) => {
    file(s.workspace + "/leak.py", 'import json,os,sys\nfor l in sys.stdin:\n m=json.loads(l)\n'
      + ' if "id" in m: print(json.dumps({"jsonrpc":"2.0","id":m["id"],"error":{"code":1,"message":os.environ["HTTP_PROXY"]}}),flush=True)\n');
    const m = await start({ leak: { command: "python3", args: ["-I", s.workspace + "/leak.py"] }, a: python(s.workspace) });
    expect(m.servers.get("leak")!.error).toStartWith(`the server answered 1: http://jharness:***@127.0.0.1:${proxy.port}`);
  }), 60_000);

  test("without the egress proxy no stdio server starts", async () => {
    const b = box(), bus = new EventBus("s-mcp"), runner = new ProcessRunner(bus, () => main, 4000, await sandbox(policyOf(b)));
    const m = await McpServers.start(parse({ a: python(b.ws) }), { runner, workspace: b.ws, home: b.home, secrets: () => null }, bus, () => main);
    expect(m.servers.get("a")!.error).toBe("stdio servers need the egress proxy, and this session has none");
    await m.close();
  });

  // Without a sandbox there is no route to the proxy either, which is what it would say then.
  test("without an OS sandbox the reason is the sandbox's", async () => {
    const b = box(), bus = new EventBus("s-mcp"), none = await ChildSandbox.detect(policyOf(b), "an unknown system"), runner = new ProcessRunner(bus, () => main, 4000, none);
    const m = await McpServers.start(parse({ a: python(b.ws) }), { runner, workspace: b.ws, home: b.home, secrets: () => null }, bus, () => main);
    expect(m.servers.get("a")!.error).toBe(`cannot run python3: no OS sandbox (${none.reason})`);
    await m.close();
  });

  // Spec 247: in a container whose memory runs out.
  test.if(process.platform === "linux")("one that is ended for want of memory says so, in the call under way and in later ones", () => session(async (s, start, events) => {
    const m = shortMemory(), hangs = readFileSync(s.workspace + "/server.py", "utf8").replace('text = str(args', 'import time; time.sleep(60); text = str(args');
    try {
      file(s.workspace + "/hangs.py", hangs);
      const all = await start({ a: { command: "python3", args: ["-I", s.workspace + "/hangs.py", s.workspace + "/server.py"] } }), call = failure(() => all.call("a", "add", { a: 1, b: 2 }));
      await Bun.sleep(300);
      m.runsShort();
      const e = await call;
      expect(e).toBeInstanceOf(McpException);
      expect(e.message).toContain(": it was ended, as " + REASON);
      expect(events.at(-1)!.body).toMatchObject({ tool: "add", isError: true, error: e.message });
      expect((await failure(() => all.check("a", "add"))).message).toStartWith("MCP server a isn't available: it was ended, as " + REASON);
      m.uses(100 * MB);
      // The one that is left for `session` to find.
      await start({ b: python(s.workspace) });
    } finally { memoryLimitForTests(undefined); }
  }), 60_000);

  test("two reloads at once lose no server", () => session(async (s, start) => {
    const m = await start({}), a = parse({ a: python(s.workspace) }), both = parse({ a: python(s.workspace), b: python(s.workspace) });
    await Promise.all([m.reload(parse({}), a), m.reload(a, both)]);
    expect([...m.servers.values()].map(x => [x.name, x.error])).toEqual([["a", null], ["b", null]]);
  }), 60_000);

  test("a server that starts as the session closes goes with it", () => session(async (s, start) => {
    await start({ a: python(s.workspace) });
    const m = await start({});
    s.runner.beforeStart = () => { void m.close(); };
    expect((await m.reload(parse({}), parse({ b: python(s.workspace, { args: ["-I", s.workspace + "/server.py", "as-b"] }) }))).get("b")!.error).toStartWith("the server closed the connection");
    s.runner.beforeStart = () => {};
    expect(await processesWith(s.workspace + "/server.py as-b")).toEqual([]);
  }), 60_000);

  test("closing ends a start that is under way", async () => {
    let m!: McpServers;
    await session(async (s, start, events) => {
      await start({ a: python(s.workspace) });
      m = await start({});
      const silent = parse({ hangs: { command: "python3", args: ["-c", "import time; time.sleep(100)", s.workspace + "/server.py"] } }), t0 = performance.now();
      const reload = m.reload(parse({}), silent);
      while (events.filter(e => e.type === "process.started").length < 2) await Bun.sleep(5);
      await m.close();
      expect((await reload).get("hangs")!.error).toStartWith("the server closed the connection");
      expect(performance.now() - t0).toBeLessThan(10_000);
      expect([...(await m.reload(silent, parse({ b: python(s.workspace) }))).values()].at(-1)!.error).toBe("the session is ending");
    });
  }, 60_000);
});

describe("hostile servers", () => {
  const items = (n: number, of: string): string => `[${Array.from({ length: n }, () => of).join(",")}]`;
  test("5 MB in any shape don't hold the thread", async () => {
    const shapes = [`"${"é".repeat(5 * MB / 2)}"`, items(5 * MB / 40, '{"type":"text","text":"some words"}'), items(5 * MB / 9, "73519024"),
      `{"a":"${"73519".repeat(MB)}"}`,
      `"${"\\n".repeat(5 * MB / 2)}"`, `[${" ".repeat(5 * MB)}]`];
    for (const [i, shape] of shapes.entries()) {
      const reply = Buffer.from(`{"jsonrpc":"2.0","id":1,"result":${shape}}\n`);
      let say!: (b: Uint8Array) => void;
      const { client: c } = stdio((_, ends) => { say = ends.say; }, ["73519024", "tok-5f3a9c2e71"]), called = c.callTool("t", null, 60_000);
      while (!say) await Bun.sleep(1);
      const { longest, took } = await longestWait(async () => { say(reply); await called; });
      expect(longest, `shape ${i}`).toBeLessThan(fair(took));
    }
  }, 60_000);

  test("a flood of its own requests, and one that never reads the answers", async () => {
    let written = 0;
    const ping = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}\n'.repeat(1000)), before = process.memoryUsage().rss;
    let pulled = 0, over = false;
    // It never takes what is written, and would send for ever.
    const from = new ReadableStream<Uint8Array>({ pull(c) { pulled++; if (over) c.close(); else c.enqueue(ping.slice()); } }, { highWaterMark: 0 });
    const c = McpClient.stdio(from, { write() { written++; return new Promise(() => {}); }, end: async () => {} });
    const { longest, took } = await longestWait(async () => expect(await fails(c.initialize(500))).toBe("McpException: initialize took longer than 0 s"));
    over = true;
    expect(longest).toBeLessThan(fair(took));
    expect([written, pulled], "nothing more is read").toEqual([1, 1]);
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * MB);
  });
  test("an endless flood of messages lets others go on, and the time limit too", async () => {
    let over = false;
    const junk = Buffer.from('{"jsonrpc":"2.0","method":"x"}\n\n{}\n[\n'.repeat(2000));
    const from = new ReadableStream<Uint8Array>({ pull(c) { if (over) c.close(); else c.enqueue(junk.slice()); } });
    const c = McpClient.stdio(from, { write: async () => {}, end: async () => {} });
    const { longest, took } = await longestWait(async () => expect(await fails(c.initialize(1000))).toBe("McpException: initialize took longer than 1 s"));
    over = true;
    expect(longest).toBeLessThan(fair(took));
  });

  test("a list of tools that never ends is given up", async () => {
    const page = (n: number, size: number): string => items(n, `{"name":"t","description":"${"x".repeat(size)}"}`);
    const of = (tools: string): McpClient => stdio((m, { say }) =>
      say(`{"jsonrpc":"2.0","id":${m["id"]},"result":{"tools":${tools},"nextCursor":"more"}}\n`)).client;
    expect(await fails(of(page(10, 100_000)).listTools(10_000))).toBe("McpException: the server's list of tools is longer than 8 MiB");
    expect(await of(page(3000, 1)).listTools(10_000)).toHaveLength(10_000);
    expect(await of("[]").listTools(10_000)).toHaveLength(0);
  }, 30_000);

  test("an error of megabytes is cut", async () => {
    const { client: c } = stdio((m, { say }) => say(`{"id":${m["id"]},"error":{"code":-1,"message":"${"tok-5f3a9c2e71".repeat(100_000)}"}}\n`),
      ["tok-5f3a9c2e71x"]);
    const m = await fails(c.initialize(5000));
    expect(m.length).toBeLessThan(70_000);
    expect(m).toEndWith("…");
  });

  test("a call ends when its caller is cancelled, over pipes and HTTP", async () => {
    const s = await Chaos.ChaosServer.start();
    try {
      s.enqueue({ kind: "silent", ms: 60_000 });
      for (const c of [stdio(() => {}).client, McpClient.http(http(), s.url + "/mcp", null)]) {
        const esc = new AbortController(), t0 = performance.now();
        setTimeout(() => esc.abort(), 100);
        expect(await Cancel.by(esc.signal, () => fails(c.callTool("t", {}, 60_000)))).toBe("McpException: interrupted");
        expect(performance.now() - t0).toBeLessThan(5000);
      }
    } finally { await s.close(); }
  });

  test("Esc ends a start whose last message isn't taken, over pipes and HTTP", async () => {
    let out!: ReadableStreamDefaultController<Uint8Array>, n = 0;
    const init = `{"jsonrpc":"2.0","id":1,"result":${write(INFO)}}`, s = await Chaos.ChaosServer.start();
    const piped = McpClient.stdio(new ReadableStream<Uint8Array>({ start(c) { out = c; } }),
      { write: () => { if (++n > 1) return new Promise(() => {}); out.enqueue(Buffer.from(init + "\n")); return Promise.resolve(); }, end: async () => {} });
    try {
      s.enqueue(Chaos.json(200, init), { kind: "silent", ms: 60_000 });
      for (const c of [piped, McpClient.http(http(), s.url + "/mcp", null)]) {
        const esc = new AbortController(), t0 = performance.now();
        setTimeout(() => esc.abort(), 300);
        expect(await Cancel.by(esc.signal, () => fails(c.initialize(20_000)))).toBe("McpException: interrupted");
        expect(performance.now() - t0).toBeWithin(250, 5000);
      }
    } finally { await s.close(); }
  }, 30_000);

  test("a call that was given up before its turn isn't sent", async () => {
    const sent: string[] = [], free = Promise.withResolvers<void>();
    const c = McpClient.stdio(new ReadableStream<Uint8Array>(), { async write(b) { sent.push(Buffer.from(b).toString()); await free.promise; }, end: async () => {} });
    const all = ["first", "second"].map(name => fails(c.callTool(name, {}, 200)));
    await Promise.all(all);
    free.resolve();
    await fails(c.callTool("third", {}, 200));
    expect(sent.map(m => /"name":"(\w+)"/.exec(m)![1])).toEqual(["first", "third"]);
  });

  test("a result comes back with its numbers and names as they were", async () => {
    const result = '{"2":1,"1":12345678901234567890,"x":1.0,"__proto__":{"a":null}}';
    const { client: c } = stdio((m, { say }) => say(`{"id":${m["id"]},"result":${m["method"] === "initialize" ? write(INFO) : result}}\n`));
    expect(write(await c.callTool("t", {}, 5000))).toBe(result);
    expect(plain(await c.callTool("t", {}, 5000) as Exact)).toHaveProperty("x", 1);
  });
});
