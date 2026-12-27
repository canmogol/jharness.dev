import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parse, parseExact, plain, write, type Fields } from "../../src/events/json.ts";
import { atOnce } from "../../src/events/slices.ts";
import { LspConnection, LspException, MAX_HEADER, MAX_MESSAGE, readMessage } from "../../src/lsp/lspconnection.ts";
import * as Usage from "../../src/lsp/processusage.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { reading } from "../../src/process/serverjson.ts";
import { Input, type Sink } from "../../src/process/serverpipe.ts";
import { fair, longestWait } from "../support/holds.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

const frame = (json: string): Buffer => Buffer.from(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
/** A pipe in this process. */
function pipe(): { from: ReadableStream<Uint8Array>; to: Sink } {
  let c!: ReadableStreamDefaultController<Uint8Array>, open = true;
  const from = new ReadableStream<Uint8Array>({ start(x) { c = x; } });
  return { from, to: { async write(b) { c.enqueue(b); }, async end() { if (open) c.close(); open = false; } } };
}

// Content-Length framing, requests and their answers, the server's requests, timeouts and the end.
describe("LspConnectionTest", () => {
  let c: LspConnection, server: Sink, sent: Input;
  const notes: string[] = [], closed: string[] = [];
  beforeEach(() => {
    const up = pipe(), down = pipe();
    [server, sent] = [up.to, Input.of(down.from)];
    notes.length = closed.length = 0;
    c = new LspConnection(up.from, down.to, { notification: (m, p) => { notes.push(`${m} ${write(p)}`); }, closed: why => { closed.push(why); } },
      [{ uri: "file:///w", name: "w" }]);
  });
  afterEach(async () => { c.close(); await server.end(); });
  const says = (json: string): Promise<void> => server.write(frame(json));
  const reads = async (): Promise<Fields> => parse((await readMessage(sent))!.toString()) as Fields;
  const of = (s: string, piece = 1): Input => {
    const b = Buffer.from(s);
    let at = 0;
    return new Input(async () => at >= b.length ? null : b.subarray(at, at += piece));
  };

  test("framesReadAsTheSpecificationWritesThem", async () => {
    const read = async (s: string): Promise<string | undefined> => (await readMessage(of(s)))?.toString();
    expect(await read("Content-Length: 2\r\n\r\n{}")).toBe("{}");
    expect(await read("content-length:2\r\nContent-Type: application/vscode-jsonrpc\r\n\r\n{}"), "any case, other headers").toBe("{}");
    expect(await read("Content-Length: 2\n\n{}"), "a bare LF").toBe("{}");
    expect(await read('Content-Length: 10\r\n\r\n{"a":"é"}'), "the length counts bytes, not characters").toBe('{"a":"é"}');
    expect(await read(""), "the end before a message").toBeUndefined();
    for (const [s, why] of [["Content-Type: x\r\n\r\n{}", "the server sent a message without Content-Length"],
      ["Content-Length: x\r\n\r\n{}", "the server sent a bad Content-Length: Content-Length: x"],
      ["Content-Length: 10\r\n\r\n{}", "the server's output ended inside a message"], ["Content-Length: 2\r\n", "the server's output ended inside a header"],
      [`Content-Length: ${MAX_MESSAGE + 1}\r\n\r\n`, `the server sent a message of ${MAX_MESSAGE + 1} bytes (at most ${MAX_MESSAGE})`],
      ["X".repeat(MAX_HEADER + 1) + "\r\n", "the server sent a header line over 1024 bytes"]]) expect((await failure(() => read(s!))).message).toBe(why!);
    await c.notify("k", "é");
    const m = await sent.line(MAX_HEADER);
    expect(m!.bytes.toString()).toBe("Content-Length: 44\r");
    await sent.line(MAX_HEADER);
    expect((await sent.take(44)).toString()).toBe('{"jsonrpc":"2.0","method":"k","params":"é"}');
  });

  test("aRequestGetsItsAnswerById", async () => {
    const answer = c.request("initialize", {}, 10_000), req = await reads();
    expect(req).toEqual({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await says('{"jsonrpc":"2.0","method":"window/logMessage","params":{"message":"hi"}}');
    await says('{"jsonrpc":"2.0","id":999,"result":{}}');
    await says(`{"jsonrpc":"2.0","id":${req["id"]},"result":{"capabilities":{}}}`);
    expect(plain((await answer)!)).toEqual({ capabilities: {} });
    expect(notes).toEqual(['window/logMessage {"message":"hi"}']);
  });

  test("theServersRequestsAreAnswered", async () => {
    await says('{"jsonrpc":"2.0","id":1,"method":"workspace/configuration","params":{"items":[{},{}]}}');
    expect((await reads())["result"]).toEqual([null, null]);
    await says('{"jsonrpc":"2.0","id":"s2","method":"workspace/workspaceFolders"}');
    expect(await reads()).toMatchObject({ id: "s2", result: [{ name: "w" }] });
    await says('{"jsonrpc":"2.0","id":3,"method":"client/registerCapability","params":{}}');
    expect((await reads())["result"]).toBeNull();
    await says('{"jsonrpc":"2.0","id":4,"method":"workspace/applyEdit","params":{}}');
    // A listener that doesn't take edits says no; nothing is applied.
    expect(await reads()).toMatchObject({ id: 4, result: { applied: false, failureReason: expect.stringContaining("api.code") } });
    await says('{"jsonrpc":"2.0","id":5,"method":"workspace/executeCommand","params":{}}');
    expect(await reads(), "other requests are refused").toMatchObject({ error: { code: -32601 } });
  });

  test("errorsTimeoutsAndTheEnd", async () => {
    const a = failure(() => c.request("a", {}, 10_000));
    await says(`{"jsonrpc":"2.0","id":${(await reads())["id"]},"error":{"code":-32600,"message":"no"}}`);
    expect((await a).message).toBe("the server answered -32600: no");
    expect((await failure(() => c.request("slow", {}, 100))).message).toBe("slow took longer than 1 s");
    await server.write(Buffer.from("garbage\r\n\r\n"));
    await until("the connection to end", () => closed.length > 0);
    expect(closed).toEqual(["the server sent a message without Content-Length"]);
    expect(c.open).toBeFalse();
    expect(await failure(() => c.notify("x"))).toBeInstanceOf(LspException);
    expect((await failure(() => c.request("x", {}, 1000))).message).toBe("the server closed the connection: the server sent a message without Content-Length");
  });

  test("Esc ends a request, and a server's password isn't in what it sends", async () => {
    const esc = new AbortController(), ends = Cancel.by(esc.signal, () => failure(() => c.request("a", {}, 60_000)));
    esc.abort();
    expect((await ends).message).toBe("interrupted");
    const up = pipe(), seen: string[] = [];
    const hiding = new LspConnection(up.from, pipe().to, { notification: (_, p) => { seen.push(write(p)); }, closed: () => { seen.push("closed"); } }, [],
      ["pass-1234"]);
    await up.to.write(frame('{"method":"x","params":{"pass-1234":["http://u:pass-1234@h"]}}'));
    await up.to.end();
    await until("the end", () => seen.length === 2);
    expect(seen).toEqual(['{"***":["http://u:***@h"]}', "closed"]);
    hiding.close();
  });

  test("a large message doesn't hold the thread, nor do its answers to a server that doesn't read them", async () => {
    const big = frame(`{"method":"x","params":[${Array.from({ length: 100_000 }, (_, i) => `{"line":${i},"message":"some text here"}`).join()}]}`);
    const large = pipe();
    let heard = 0, written = 0;
    const reads = new LspConnection(large.from, pipe().to, { notification: () => { heard++; }, closed: () => {} }, []);
    const { longest, took } = await longestWait(async () => { await large.to.write(big); await until("it", () => heard > 0); });
    expect(longest).toBeLessThan(fair(took));
    reads.close();
    await large.to.end();
    const up = pipe(), stuck = new LspConnection(up.from, { write: () => { written++; return new Promise(() => {}); }, end: async () => {} },
      { notification: () => { notes.push("late"); }, closed: () => {} }, []);
    for (let i = 0; i < 40; i++) await up.to.write(frame(`{"id":${i},"method":"workspace/configuration","params":{"items":[{}]}}`));
    await up.to.write(frame('{"method":"after"}'));
    await Bun.sleep(100);
    expect([written, notes.includes("late")], "nothing more is read once 16 answers wait").toEqual([1, false]);
    stuck.close();
  });
  test("what is read keeps its numbers", () => {
    const text = '{"id":12345678901234567890,"1":1.0}';
    expect(write(atOnce(reading(Buffer.from(text))))).toBe(text);
    expect(parseExact(text)).toEqual(atOnce(reading(Buffer.from(text))));
  });
});

describe("ProcessUsageTest", () => {
  test("readsLinuxStatus", () => {
    expect(Usage.linuxResident("Name:\tjava\nVmPeak:\t 99 kB\nVmRSS:\t   12345 kB")).toBe(12345 * 1024);
    expect(Usage.linuxResident("Name:\tzombie")).toBe(-1);
    expect(Usage.linuxResident("VmRSS:\t kB")).toBe(-1);
  });
  test("thisProcessUsesMemoryAndTime", async () => {
    const child = Bun.spawn(["/bin/sleep", "20"], { env: {}, stdio: ["ignore", "ignore", "ignore"] });
    try {
      // As ps says it: on macOS Bun's own number is another one.
      const own = Number(Bun.spawnSync(["/bin/ps", "-o", "rss=", "-p", String(process.pid)]).stdout.toString()) * 1024;
      const spent = process.cpuUsage(), r = await Usage.of(process.pid);
      expect(r.residentBytes / own).toBeWithin(0.7, 1.5);
      expect(r.cpu / ((spent.user + spent.system) / 1000)).toBeWithin(0.8, 1.3);
      expect(Usage.resident(child.pid)).toBeGreaterThan(0);
      expect(r.residentBytes, "its children count").toBeGreaterThanOrEqual(Usage.resident(process.pid) * 0.9 + Usage.resident(child.pid));
      expect(Usage.resident(2 ** 31 - 1), "no such process").toBe(-1);
      expect(await Usage.of(2 ** 31 - 1)).toEqual({ residentBytes: -1, cpu: 0 });
    } finally { child.kill("SIGKILL"); await child.exited; }
  });
});
