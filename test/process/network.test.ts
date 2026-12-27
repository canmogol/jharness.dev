import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { EventBus, type Event } from "../../src/events/bus.ts";
import { Caller } from "../../src/security/permissions.ts";
import { Executable } from "../../src/process/executables.ts";
import { grants, NO_GRANTS, type Grants } from "../../src/process/policy.ts";
import { ProcessRunner, proxyRefused, type Background, type ProcessResult } from "../../src/process/runner.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { box, LINUX, MAC, main, policyOf, PYTHON, runner, sandbox, script, until, type Box } from "../support/sandbox.ts";
import { BODY, TestProxy } from "../support/testproxy.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

let b: Box, net: TestProxy, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  b = box();
  events = [];
  const bus = new EventBus("s-net");
  bus.subscribe(e => events.push(e));
  net = await TestProxy.open(await sandbox(policyOf(b)), dir(b.tmp, "net"), bus);
  r = new ProcessRunner(bus, () => main, 30_000, net.sandbox);
});
afterEach(() => net.close());
const types = (): string[] => events.map(e => e.type);
const curl = (g: Grants, ...args: string[]): Promise<ProcessResult> =>
  r.run(new Executable("curl", "/usr/bin/curl"), ["-sS", "--max-time", "8", ...args], b.ws, 30_000, { grants: g });
const NETWORK = grants({ network: true });

// Spec 013 AC-07: a sandboxed child reaches the network only through the egress proxy's port.
describe("ProxyNetworkTest", () => {
  test("reachesAnAllowedHostThroughTheProxy", async () => {
    expect(await curl(NETWORK, "-x", net.url, net.target)).toMatchObject({ exitCode: 0, output: BODY });
    expect(await curl(NETWORK, "-p", "-x", net.url, net.target)).toMatchObject({ exitCode: 0, output: BODY });
    expect(types()).toContain("network.allowed");
  });

  // Ubuntu's and Debian's npm 9 drops the credentials of its proxy URL. On Linux the bridge adds the run's own, so both reach the
  // stub; wrong credentials are still refused. On macOS nothing sits between the tool and the proxy: a 407.
  test("aRequestWithoutProxyCredentialsIsAnsweredOnLinuxAndLoggedEverywhere", async () => {
    const bare = "http://127.0.0.1:" + net.port, plain = await curl(NETWORK, "-x", bare, net.target), tunnel = await curl(NETWORK, "-p", "-x", bare, net.target);
    expect([plain.output === BODY, tunnel.output === BODY]).toEqual([LINUX, LINUX]);
    expect(types().includes("network.refused")).toBe(!LINUX);
    events.length = 0;
    const wrong = await curl(NETWORK, "-o", "/dev/null", "-w", "%{http_code}", "-x", "http://jharness:wrong@127.0.0.1:" + net.port, net.target);
    expect(wrong.output).toBe("407");
    expect(events.filter(e => e.type.startsWith("network.")).map(e => e.body["reason"])).toEqual(["the request's proxy credentials are not this session's"]);
    expect(plain.full + tunnel.full + wrong.full).not.toContain(net.password);
  });

  test("directConnectionsFailEvenWithNetwork", async () => {
    const x = await curl(NETWORK, net.target);
    expect(x.exitCode).not.toBe(0);
    expect(x.output).not.toContain(BODY);
  });

  // D-050: Gradle's loopback grant opens every local port on macOS (the recorded Article V exception); on Linux the sandbox's loopback
  // is its own, so host services stay out of reach.
  test("loopbackGrantReachesLocalServicesOnlyOnMacOs", async () => {
    expect((await curl(grants({ network: true, loopback: true }), net.target)).output === BODY).toBe(MAC);
    expect(events.find(e => e.type === "process.started")!.body["loopback"]).toBeTrue();
  });

  // On macOS the grant can't stop a listener on 0.0.0.0, and Seatbelt doesn't check accepted connections, so a Gradle build there can
  // accept connections from the LAN. Pinned here so a change in either direction is noticed.
  const lan = Object.values(networkInterfaces()).flat().find(a => a && !a.internal && a.family === "IPv4" && !a.address.startsWith("169.254."))?.address;
  test.if(lan !== undefined)("loopbackGrantListenerIsReachableFromTheLanOnlyOnMacOs", async () => {
    const py = file(b.ws + "/listen.py", `import socket
s = socket.create_server(('0.0.0.0', 0))
open('port', 'w').write(str(s.getsockname()[1]) + '\\n')
s.settimeout(3)
try: print('accepted', s.accept()[1][0])
except TimeoutError: print('nobody')
`);
    const run = r.run(new Executable("python3", PYTHON), ["-I", py], b.ws, 30_000, { grants: grants({ network: true, loopback: true }) });
    await until("the listener", async () => existsSync(b.ws + "/port") && (await Bun.file(b.ws + "/port").text()).endsWith("\n"));
    const port = Number(await Bun.file(b.ws + "/port").text()), c = connect({ host: lan!, port });
    const connected = await new Promise(done => c.once("connect", () => done(true)).once("error", () => done(false)));
    c.destroy();
    expect(connected).toBe(MAC);
    expect((await run).output).toBe(MAC ? `accepted ${lan}\n` : "nobody\n");
  });

  test("theProxyStillAppliesTheRules", async () => {
    expect((await curl(NETWORK, "-x", net.url, "http://127.0.0.1:9/")).output).not.toContain(BODY);
    expect(types()).toContain("network.blocked");
  });

  test("withoutTheGrantThereIsNoNetwork", async () => {
    const x = await curl(NO_GRANTS, "-x", net.url, net.target);
    expect(x.exitCode).not.toBe(0);
    expect(x.output).not.toContain(BODY);
  });

  test("theProxyPasswordIsRedactedFromOutput", async () => {
    const x = await curl(NETWORK, "-x", net.url, "-w", " " + net.password, net.target);
    expect([x.output, x.full]).toEqual([BODY + " ***", BODY + " ***"]);
    expect(JSON.stringify(events.filter(e => e.type === "process.completed"))).not.toContain(net.password);
  });

  // After main's Maven build writes its proxy settings, a process started for a plugin can't read them; it reads only its own.
  test("aPluginsProcessCantReadMainsProxySettings", async () => {
    const sb = net.sandbox.withCallers(c => "TOKEN-OF-" + c), run = runner(sb), own = Caller.as("plugin-x", () => sb.route())!;
    const cat = (f: string): Promise<ProcessResult> => run.run(script(b.ws, "cat \"$1\""), [f], b.ws, 30_000, { grants: NETWORK });
    const mains = file(sb.route()!.settingsFile, "MAIN-SETTINGS\n"), plugins = file(own.settingsFile, "PLUGIN-SETTINGS\n");
    expect((await cat(mains)).output).toBe("MAIN-SETTINGS\n");
    const [other, mine] = await Caller.as("plugin-x", () => Promise.all([cat(mains), cat(plugins)]));
    expect(other.exitCode).not.toBe(0);
    expect(other.full).not.toContain("MAIN-SETTINGS");
    expect(mine.output).toBe("PLUGIN-SETTINGS\n");
  });
});

// Spec 019: runs that the sandbox's proxy refusal failed are repeated, within the call's timeout.
describe("ProxyRetryTest", () => {
  const result = (exitCode: number, output: string, timedOut = false): ProcessResult =>
    ({ exitCode, output, truncated: false, full: output, fullTruncated: false, timedOut, durationMs: 1, unlisted: [] });
  /** The results of the runs, one after the other, and the time each was given. */
  const retry = async (timeout: number, ...results: ProcessResult[]): Promise<{ last: ProcessResult; given: number[] }> => {
    const given: number[] = [];
    const last = await r.retryingProxyRefusals("npm", timeout, x => x.output === "refused", async t => { given.push(t); return results[given.length - 1] ?? results.at(-1)!; });
    return { last, given };
  };

  test("refusalLinesFromEachTool", () => {
    for (const l of ["npm error request to https://registry.npmjs.org/x failed, reason: connect EPERM 127.0.0.1:4321\n",
      "[ERROR] Could not transfer artifact a:b:pom:1 from/to central (https://repo.maven.apache.org/maven2): Connect to 127.0.0.1:4321 [/127.0.0.1] failed: Operation not permitted",
      "> Connect to localhost:4321 failed: operation not permitted",
      "fatal: unable to access 'https://h/r.git/': Failed to connect to 127.0.0.1 port 4321 after 0 ms: Operation not permitted"]) expect(proxyRefused(l, 4321), l).toBeTrue();
  });

  test("otherFailuresAreNotRefusals", () => {
    for (const l of ["connect EPERM 127.0.0.1:43210", "connect EPERM 127.0.0.1:5432", "EPERM: operation not permitted, open '/etc/x'", "connect ECONNREFUSED 127.0.0.1:4321",
      "connect EPERM 10.0.0.1:4321\n127.0.0.1:4321 ok"]) expect(proxyRefused(l, 4321), l).toBeFalse();
  });

  test("retriesUpToThreeRunsAndEmitsAnEventForEachRetry", async () => {
    const { last, given } = await retry(30_000, result(1, "refused"));
    expect([last.exitCode, given.length, given[0]]).toEqual([1, 3, 30_000]);
    expect(given[1]).toBeWithin(1000, 30_001); // a retry gets only what is left of the timeout
    expect(events.map(e => [e.type, e.body["attempt"], e.body["attempts"], e.body["reason"]]))
      .toEqual([2, 3].map(n => ["process.retried", n, 3, "proxy-connect-refused"]));
  });

  test("stopsAtTheFirstRunThatIsntARefusal", async () => {
    const { last, given } = await retry(30_000, result(1, "refused"), result(0, "ok"));
    expect([last.exitCode, given.length, types()]).toEqual([0, 2, ["process.retried"]]);
  });

  test("neverRepeatsASuccessATimeoutOrAnotherFailure", async () => {
    for (const x of [result(0, "refused"), result(-1, "refused", true), result(1, "tests failed")]) expect((await retry(30_000, x)).given.length).toBe(1);
    expect(types()).toEqual([]);
  });

  test("noRetryWhenTooLittleTimeIsLeft", async () => {
    expect((await retry(500, result(1, "refused"))).given.length).toBe(1);
    expect(types()).toEqual([]);
  });
});

describe("the port's own", () => {
  // As build.sh builds jharness, whose main module hands the hidden argument over.
  test.if(LINUX)("a built program is its own bridge", async () => {
    const src = import.meta.dir + "/../../src/process/bridge.ts", program = b.base + "/bin/jharness", build = Bun.spawn([process.execPath, "build", "--compile", "--bytecode",
      "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--disallow-code-generation-from-strings=strict", "--outfile", program,
      file(b.tmp + "/main.ts", `import { FLAG, run, selfBridgeCommand } from "${src}";
if (process.argv[2] === FLAG) void run(process.argv.slice(3)).then(code => process.exit(code));
else console.log(JSON.stringify(selfBridgeCommand()));`)], { cwd: b.tmp, env: { PATH: "/usr/bin:/bin", HOME: b.tmp }, stdio: ["ignore", "ignore", "inherit"] });
    expect(await build.exited).toBe(0);
    const self = Bun.spawn([program], { cwd: "/", env: {}, stdio: ["ignore", "pipe", "inherit"] }), command = JSON.parse(await new Response(self.stdout).text()) as string[];
    expect(command).toEqual([program, "__proxy-bridge"]);
    // Neither file of the project's folder is read, by the bridge or into the tool's environment.
    file(b.ws + "/.env.local", "FROM_FILE=1\n");
    file(b.ws + "/bunfig.toml", "preload = [\"./evil.ts\"]\n");
    file(b.ws + "/evil.ts", "console.log('EVIL')");
    const run = runner(net.sandbox.withProxy(net.sandbox.route()!, command));
    expect((await run.run(script(b.ws, `curl -sS -x http://127.0.0.1:${net.port} ${net.target}; env | grep FROM_FILE`), [], b.ws, 30_000, { grants: NETWORK })).output).toBe(BODY);
  });

  // Spec 093: the port on this computer leads through a socket and the bridge to the server, and closes with it.
  test("a served port reaches the server in the sandbox, and closes with it", async () => {
    const port = 20_000 + Math.floor(Math.random() * 10_000), grant = grants({ network: true, serves: port });
    const py = file(b.ws + "/serve.py", `import socket
s = socket.create_server(('127.0.0.1', ${port}))
print('listening', flush=True)
while True:
    c = s.accept()[0]
    c.sendall(b'hello ' + c.recv(100))
    c.close()
`);
    const start = (id: string): Promise<Background> => r.startBackground(id, new Executable("python3", PYTHON), ["-I", py], b.ws, { grants: grant, keepChars: 1000 });
    const fetch = (): Promise<string> => new Promise(done => {
      const c = connect({ host: "127.0.0.1", port });
      c.on("error", e => done("failed: " + e.message)).on("connect", () => c.write("you")).on("data", d => { done(String(d)); c.destroy(); });
    });
    const p = await start("p1");
    await until("the server", () => p.tail(100).includes("listening"));
    expect([await fetch(), await fetch()]).toEqual(["hello you", "hello you"]);
    expect(events.find(e => e.type === "process.started")!.body).toMatchObject({ serves: port, background: true, process: "p1" });
    await expect(start("p2")).rejects.toThrow(`port ${port} on this computer is in use`);
    expect(types().filter(t => t === "process.started").length).toBe(1); // nothing started for the taken port
    await p.stop();
    expect(await fetch()).toStartWith("failed");
    const again = await start("p3");
    await until("the server", () => again.tail(100).includes("listening"));
    expect(await fetch()).toBe("hello you");
    await again.stop();
    // Its socket's folder went with it.
    expect([...new Bun.Glob("serve-*").scanSync({ cwd: b.tmp, onlyFiles: false })]).toEqual([]);
  });
});
