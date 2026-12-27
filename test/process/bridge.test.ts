import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { statSync } from "node:fs";
import { connect, createServer, type AddressInfo, type NetConnectOpts, type Server, type Socket } from "node:net";
import { authHeader, forward, MAX_HEAD, run, selfBridgeCommand, withAuth } from "../../src/process/bridge.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { checkFree, PortForward } from "../../src/process/portforward.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { host, LINUX } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(30_000);
let tmp: string;
beforeEach(() => { tmp = temp(); });

const listen = (at: object, each: (c: Socket) => void): Promise<Server> =>
  new Promise((done, fail) => { const s = createServer({ allowHalfOpen: true }, each); s.once("error", fail).listen(at, () => done(s)); });
/** Everything that comes back for what is sent, whose end is the client's. */
const ask = (at: NetConnectOpts, ...sent: (string | Buffer)[]): Promise<Buffer> => new Promise((done, fail) => {
  const got: Buffer[] = [], c = connect({ ...at, allowHalfOpen: true } as NetConnectOpts);
  c.on("data", b => got.push(b as Buffer)).on("end", () => done(Buffer.concat(got))).on("error", fail);
  void (async () => {
    for (const s of sent) {
      c.write(s);
      await Bun.sleep(20);
    }
    c.end();
  })();
});

const AUTH = authHeader("jharness:tok"), LINE = `Proxy-Authorization: Basic ${btoa("jharness:tok")}\r\n`;
const first = (head: string): string => withAuth(Buffer.from(head, "latin1"), AUTH).toString("latin1");
const CONNECT = "CONNECT h.test:443 HTTP/1.1\r\n";

// Spec 185 (D-221): the Linux bridge adds the run's proxy credentials to a request head that has none.
describe("ProxyBridgeTest", () => {
  // What Ubuntu 24.04's npm 9.2.0 sent the proxy, byte for byte.
  test("addsCredentialsToNpm9sConnect", () => {
    const start = "CONNECT registry.npmjs.org:443 HTTP/1.1\r\n", rest = "Host: registry.npmjs.org:443\r\nProxy-Connection: close\r\n\r\n";
    expect(first(start + rest)).toBe(start + LINE + rest);
    const get = "GET http://127.0.0.1:4873/left-pad HTTP/1.1\r\n", more = "accept: application/json\r\nconnection: keep-alive\r\nHost: 127.0.0.1:4873\r\n\r\n";
    expect(first(get + more)).toBe(get + LINE + more);
  });

  // Wrong credentials stay wrong, so the proxy refuses them.
  test("leavesCredentialsOfTheRequestsOwn", () => {
    for (const h of ["Proxy-Authorization: Basic d3Jvbmc=", "proxy-authorization: Basic d3Jvbmc=", "PROXY-AUTHORIZATION:x"]) {
      const req = `${CONNECT}Host: h.test:443\r\n${h}\r\n\r\n`;
      expect(first(req), h).toBe(req);
    }
  });

  // So the proxy, which refuses such heads, never sees the run's credentials next to them.
  test("credentialsWrittenOddlyOrLinesTheProxyRefusesLeaveTheHeadAlone", () => {
    for (const h of ["Proxy-Authorization : Basic d3Jvbmc=", "Proxy-Authorization\t: Basic d3Jvbmc=", " Proxy-Authorization: x", "X-Note: a\r\n\tProxy-Authorization: x",
      "X-Note: a\r\n folded", "no colon here", " proxy-authorization :x"]) {
      const req = `${CONNECT}Host: h.test:443\r\n${h}\r\n\r\n`;
      expect(first(req), h).toBe(req);
    }
    expect(first(CONNECT + "Proxy-Authorization-Note: x\r\n\r\n")).toBe(CONNECT + LINE + "Proxy-Authorization-Note: x\r\n\r\n");
  });

  // With the header added it would pass the proxy's 16 KiB limit: unchanged it gets a 407, not a 431.
  test("aHeadNearTheLimitPassesUnchanged", () => {
    const start = "GET http://h.test/ HTTP/1.1\r\nX: ", room = MAX_HEAD - start.length - 4 - AUTH.length, near = start + "a".repeat(room + 1) + "\r\n\r\n";
    expect(first(near)).toBe(near);
    expect(first(start + "a".repeat(room) + "\r\n\r\n").length).toBe(MAX_HEAD); // one byte less and the header fits exactly
  });

  /** What the proxy gets of what a client sends through the bridge; it answers with a thank-you after the client's end. */
  async function forwarded(auth: Buffer | null, ...sent: (string | Buffer)[]): Promise<Buffer> {
    const got: Buffer[] = [], socket = `${tmp}/${crypto.randomUUID().slice(0, 8)}`;
    const proxy = await listen({ path: socket }, c => c.on("data", b => got.push(b as Buffer)).on("end", () => c.end("thanks")));
    const bridge = await listen({ host: "127.0.0.1", port: 0 }, c => forward(c, socket, auth));
    try { expect((await ask({ host: "127.0.0.1", port: (bridge.address() as AddressInfo).port }, ...sent)).toString()).toBe("thanks"); }
    finally {
      proxy.close();
      bridge.close();
    }
    return Buffer.concat(got);
  }

  test("readsOnlyTheHeadAndPassesTheRestAsItIs", async () => {
    // The tunnel's bytes are the client's, never read as a head.
    const tunnel = Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 0xff, 13, 10, 13, 10]), head = CONNECT + "\r\n", want = Buffer.concat([Buffer.from(CONNECT + LINE + "\r\n"), tunnel, tunnel]);
    expect(await forwarded(AUTH, Buffer.concat([Buffer.from(head), tunnel]), tunnel)).toEqual(want);
    // However the head is split.
    for (const at of [1, CONNECT.length - 1, CONNECT.length, head.length - 1]) expect(await forwarded(AUTH, head.slice(0, at), head.slice(at), tunnel, tunnel), String(at)).toEqual(want);
  });

  test("anUnfinishedOrLongHeadOrNoCredentialsPassesUnchanged", async () => {
    const big = `GET http://h.test/ HTTP/1.1\r\nX: ${"a".repeat(3 * MAX_HEAD)}\r\n\r\nbody`;
    for (const [auth, sent] of [[AUTH, CONNECT + "Host: h"], [AUTH, ""], [null, CONNECT + "\r\n"], [AUTH, big]] as [Buffer | null, string][]) expect((await forwarded(auth, sent)).toString()).toBe(sent);
  });

  test("refusesBadArguments", async () => {
    for (const a of [[], ["s"], ["s", "1"], ["s", "1", "--"], ["s", "1", "--auth"], ["s", "1", "--auth", "f"], ["s", "1", "--serve", "x", "--", "true"],
      ["s", "1", "--auth", "a", "--auth", "b", "--", "true"], ["s", "1", "--what", "--", "true"], ["s", "x", "--", "true"], ["s", "1", "--auth", "/nonexistent/proxy-auth", "--", "true"]])
      expect(await run(a), a.join(" ")).toBe(125);
  });

  // Run from its source, as tests do, it takes nothing from the project's folder either.
  test.if(LINUX)("from its source it reads no bunfig.toml of the folder it runs in", async () => {
    file(tmp + "/bunfig.toml", "preload = [\"./evil.ts\"]\n");
    file(tmp + "/evil.ts", "console.log('EVIL')");
    expect(await host(tmp, ...selfBridgeCommand(), "-", "0", "--", "/bin/echo", "tool")).toBe("tool\n");
  });

  // The environment it hands on is this process's own.
  test.if(LINUX)("the tool's exit code is the bridge's", async () => {
    const tool = (body: string): Promise<number> => run(["-", "0", "--", "/bin/bash", "-c", body]);
    expect([await tool("exit 7"), await tool("kill -9 $$"), await run(["-", "0", "--", "/nonexistent/tool"])]).toEqual([7, 137, 127]);
    await tool(`tr '\\0' '\\n' < /proc/$$/environ | grep -v '^\\(_\\|SHLVL\\|PWD\\|OLDPWD\\)=' | sort > ${tmp}/env`);
    const own = (await Bun.file("/proc/self/environ").text()).split("\0").filter(v => v && !/^(_|SHLVL|PWD|OLDPWD)=/.test(v));
    expect((await Bun.file(tmp + "/env").text()).trim().split("\n").toSorted()).toEqual(own.join("\n").split("\n").toSorted());
  });
});

const freePort = async (): Promise<number> => {
  const s = await listen({ host: "127.0.0.1", port: 0 }, () => {}), { port } = s.address() as AddressInfo;
  await new Promise(done => s.close(done));
  return port;
};
/** A bridge stand-in: answers each connection's first line with "echo: " and the line. */
const echo = (socket: string): Promise<Server> => listen({ path: socket }, c => c.once("data", b => c.end("echo: " + b)).on("error", () => {}));
const says = async (port: number, line: string): Promise<string> => (await ask({ host: "127.0.0.1", port }, line + "\n")).toString();

describe("PortForwardTest", () => {
  test("connectionsReachTheSocketBothWays", async () => {
    const socket = tmp + "/serve.sock", l = await echo(socket), port = await freePort(), f = await PortForward.open(port, socket);
    expect(f.port).toBe(port);
    expect(await Promise.all([says(port, "hello"), says(port, "again")])).toEqual(["echo: hello\n", "echo: again\n"]); // each is piped on its own
    f.close();
    l.close();
  });

  test("itListensOnLoopbackOnly", async () => {
    const port = await freePort(), f = await PortForward.open(port, tmp + "/none.sock");
    try {
      if (!LINUX) return;
      const hex = port.toString(16).toUpperCase().padStart(4, "0"), tables = await Promise.all(["tcp", "tcp6"].map(t => Bun.file("/proc/net/" + t).text()));
      expect(tables.join("").split("\n").filter(l => l.includes(`:${hex} `) && l.trim().split(/\s+/)[3] === "0A").map(l => l.trim().split(/\s+/)[1])).toEqual(["0100007F:" + hex]);
    } finally { f.close(); }
  });

  test("aBridgeThatListensLateIsStillReached", async () => {
    const socket = tmp + "/late.sock", port = await freePort(), f = await PortForward.open(port, socket), answer = says(port, "soon");
    await Bun.sleep(300);
    const l = await echo(socket);
    expect(await answer).toBe("echo: soon\n");
    f.close();
    l.close();
  });

  test("withNoBridgeTheConnectionCloses", async () => {
    const port = await freePort(), f = await PortForward.open(port, tmp + "/never.sock"), t0 = performance.now();
    expect(await says(port, "anyone?")).toBe("");
    expect(performance.now() - t0).toBeWithin(1500, 10_000);
    f.close();
  });

  test("aTakenPortIsSaidPlainly", async () => {
    const taken = await listen({ host: "127.0.0.1", port: 0 }, () => {}), { port } = taken.address() as AddressInfo;
    const why = `port ${port} on this computer is in use, so the server can't be reached there (Address already in use); stop what uses it, or stop the background process that serves it`;
    await expect(PortForward.open(port, tmp + "/x.sock")).rejects.toThrow(new OperationException(why));
    await expect(checkFree(port)).rejects.toThrow(new OperationException(why));
    taken.close();
    await checkFree(await freePort());
  });

  // macOS lets a wildcard bind sit next to a program on one local address.
  test("aPortTakenOnAnyLocalAddressIsSaidPlainly", async () => {
    for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) {
      let taken: Server;
      try { taken = await listen({ host, port: 0 }, () => {}); }
      catch { continue; } // this computer can't listen there
      await expect(checkFree((taken.address() as AddressInfo).port), host).rejects.toThrow(/^port \d+ on this computer is in use/);
      taken.close();
    }
  });

  test("closeReturnsOnlyOnceThePortIsFree", async () => {
    const socket = tmp + "/busy.sock", l = await echo(socket), port = await freePort(), f = await PortForward.open(port, socket);
    expect(await says(port, "ready")).toBe("echo: ready\n");
    // One still open doesn't hold the port either.
    const idle = connect({ host: "127.0.0.1", port });
    await new Promise(done => idle.once("connect", done));
    f.close();
    const again = await PortForward.open(port, socket);
    expect(await says(port, "again")).toBe("echo: again\n");
    again.close();
    idle.destroy();
    l.close();
  });

  test("closeStopsListening", async () => {
    const port = await freePort(), f = await PortForward.open(port, tmp + "/c.sock");
    f.close();
    f.close();
    await checkFree(port);
  });
});

// Device and number of the folder and the program that JHarness checked.
test.skipIf(!LINUX)("the bridge starts nothing in another folder, nor another program", async () => {
  const key = (p: string): string => { const s = statSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; };
  const ran = (folder: string, program: string): { code: number | null; out: string } => {
    const p = Bun.spawnSync([...selfBridgeCommand(), "-", "0", "--checked", folder, program, "--", "/bin/pwd"], { cwd: tmp, env: { PATH: "/usr/bin:/bin" } });
    return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
  };
  for (const program of [key("/bin/pwd"), "-"]) expect(ran(key(tmp), program)).toEqual({ code: 0, out: tmp + "\n" });
  expect(ran(key("/"), "-")).toEqual({ code: 127, out: "jharness: the folder of this run changed after it was checked; nothing was run\n" });
  expect(ran(key(tmp), key("/bin/sh"))).toEqual({ code: 127, out: "jharness: the program of this run changed after it was checked; nothing was run\n" });
});
