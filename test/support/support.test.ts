// Tests of the tests' own tools.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shortWaits } from "./agentwaits.ts";
import { ChaosServer, json, REFUSED_FROM, REFUSED_TO, refusedUrl, sse as stream } from "./chaosserver.ts";
import { mcp, sse } from "./contracts.ts";
import * as Golden from "./golden.ts";
import { dir, file, link, temp } from "./help.ts";
import { longestWait } from "./holds.ts";
import { until } from "./until.ts";

describe("GoldenTest", () => {
  test("theHostsStampsTheRunsFoldersAndVolatileNumbersArePlaceholders", () => {
    const t = temp(), ws = dir(t, "ws"), seen = link(join(t, "seen"), ws);
    const line = `{"id":"019a2b3c4d5e000112abcd","ts":"2026-12-20T10:11:12.345Z","session":"s-2026-12-20T101112Z-abc1","agent":"main","turn":1,"source":"host","type":"process.completed","level":"steps",`
      + `"durationMs":12,"pid":4242,"port":51234,"timeoutMs":30000,"maxBytes":100,"exitCode":0,"path":"${seen}/a.txt","real":"${ws}/b.txt",`
      + `"log":"sessions/s-2026-12-20T101112Z-abc1.jsonl at 2026-12-20T10:11:12Z","nested":[{"elapsedMs":3,"n":7}]}`;
    expect(Golden.events([line, ""], [[seen, "<ws>"]])).toBe('{"id":"<id>","ts":"<ts>","session":"<session>","agent":"main","turn":1,"source":"host","type":"process.completed","level":"steps",'
      + '"durationMs":"<durationMs>","pid":"<pid>","port":"<port>","timeoutMs":30000,"maxBytes":100,"exitCode":0,"path":"<ws>/a.txt","real":"<ws>/b.txt",'
      + '"log":"sessions/<session>.jsonl at <time>","nested":[{"elapsedMs":"<elapsedMs>","n":7}]}\n');
  });
  test("theSessionsTemporaryFolderIsAPlaceholder", () =>
    expect(Golden.events([`{"tmp":"${tmpdir()}/jharness-9589566907970013298/tmp"}`], [])).toBe('{"tmp":"<session-tmp>/tmp"}\n'));
  test("maskedFieldsArePlaceholdersButNotTheEnvelope", () =>
    expect(Golden.events(['{"type":"turn.completed","contextTokens":9888,"steps":1}'], [], ["contextTokens", "type"])).toBe('{"type":"turn.completed","contextTokens":"<contextTokens>","steps":1}\n'));
  test("aLongerFolderIsReplacedBeforeTheFolderHoldingIt", () => {
    const t = temp(), home = dir(t, "home");
    expect(Golden.events([`{"a":"${home}/.jharness in ${t}"}`], [[t, "<tmp>"], [home, "<home>"]])).toBe('{"a":"<home>/.jharness in <tmp>"}\n');
  });
  test.skipIf(Golden.UPDATE)("checkComparesAndAMissingFileNamesTheUpdateFlag", () => {
    const t = temp();
    file(join(t, "x.txt"), "same\n");
    Golden.check(t, "x.txt", "same\n");
    expect(() => Golden.check(t, "x.txt", "other\n")).toThrow("JHARNESS_GOLDEN_UPDATE=1");
    expect(() => Golden.check(t, "y.txt", "new\n")).toThrow(/y\.txt is missing.*JHARNESS_GOLDEN_UPDATE=1/);
  });
});

describe("ChaosServerTest", () => {
  const port = async (): Promise<number> => Number(new URL(await refusedUrl()).port);
  test("theRefusedPortIsOutsideTheRangeOtherServersAreGiven", async () => {
    for (let i = 0; i < 50; i++) {
      const p = await port();
      expect(p >= REFUSED_FROM && p < REFUSED_TO, "port " + p).toBe(true);
    }
  });
  test("aConnectionToTheRefusedUrlIsRefused", async () => {
    const p = await port(), c = connect(p, "127.0.0.1");
    expect(await new Promise(r => { c.on("connect", () => r("connected")); c.on("error", e => r((e as NodeJS.ErrnoException).code)); })).toBe("ECONNREFUSED");
  });
  test("each fault does what it says", async () => {
    const s = await ChaosServer.start();
    /** What a client gets, and how the connection ends. */
    const ask = (path = "/v1/x", body = ""): Promise<string> => new Promise(done => {
      let got = "";
      const c = connect(s.port, "127.0.0.1", () => c.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length}\r\n\r\n${body}`));
      c.on("data", d => { got += d; });
      c.on("error", e => { got += (e as NodeJS.ErrnoException).code; });
      c.on("close", () => done(got));
    });
    try {
      s.enqueue(json(429, "{}", "Retry-After: 1"), stream("data: 1\n\n"), { kind: "drop", type: "text/event-stream", prefix: "data: 2\n\n" }, { kind: "stall", type: "text/plain", prefix: "a", ms: 50 },
        { kind: "silent", ms: 20 }, { kind: "garbage", bytes: "\xff\x00nope" }, { kind: "flood", type: "text/plain", bytes: 300_000, fill: "z" }, { kind: "reset" });
      expect(await ask("/v1/models?x=1"), "a probe takes no fault").toStartWith("HTTP/1.1 404 ");
      expect(await ask("/v1/x", "b".repeat(200_000))).toBe("HTTP/1.1 429 Chaos\r\nContent-Type: application/json\r\nRetry-After: 1\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
      expect(await ask()).toEndWith("\r\n\r\ndata: 1\n\n");
      expect(await ask()).toEndWith("\r\n\r\ndata: 2\n\nECONNRESET");
      expect(await ask()).toEndWith("\r\n\r\na");
      expect(await ask()).toBe("");
      expect(await ask()).toEndWith("nope");
      expect((await ask()).split("\r\n\r\n")[1]).toBe("z".repeat(300_000));
      expect(await ask()).toBe("ECONNRESET");
      expect(await ask(), "with nothing queued").toBe("ECONNRESET");
      expect(s.requests.length).toBe(9);
      await until("every connection to end", () => s.open === 0);
    } finally { await s.close(); }
  });
});

test("server-sent events are read as the fixtures have them", () =>
  expect(sse("event: a\r\ndata: 1\r\ndata:2\r\n\r\n: ping\n\ndata: 3")).toEqual([{ event: "a", data: "1\n2" }, { event: null, data: "3" }]));
test("the MCP contract knows its messages", () => {
  const result = { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "t", inputSchema: { type: "object" } }] } };
  expect(mcp.requireFromServer(result, "tools/list")).toBe(result);
  expect(() => mcp.requireFromServer({ jsonrpc: "2.0", id: 1, result: { tools: 1 } }, "tools/list")).toThrow("breaks contracts/mcp: result ");
  expect(mcp.errors({ jsonrpc: "1.0", id: 1, error: {} }, null)).not.toEqual([]);
});

describe("longestWait", () => {
  const spin = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };
  test("names what holds the thread, by computing or by a call that blocks", async () => {
    expect((await longestWait(async () => { await Bun.sleep(20); spin(300); await Bun.sleep(20); })).longest).toBeGreaterThan(150);
    expect((await longestWait(async () => { await Bun.sleep(20); Bun.sleepSync(1200); await Bun.sleep(20); })).longest).toBeGreaterThan(1000);
  });
  test("doesn't count a wait for a processor", async () => {
    // A blocking sleep looks the same from here: time goes by, and the program uses none of it.
    expect((await longestWait(async () => { await Bun.sleep(20); Bun.sleepSync(400); await Bun.sleep(20); })).longest).toBeLessThan(100);
  });
});

/** Agent code sees whole seconds only, so a wait by `Date` ends up to a second early; many tests once waited so for something that takes a moment. */
describe("waits in agent code", () => {
  // Put together here, as the check below reads this file too.
  const NOW = "Date" + ".now()", MADE = "new " + "Date()", since = (ms: string): string => `const t = ${NOW}; while (${NOW} - t < ${ms}) {}`;
  test("one by a clock that is short, or whose time isn't written there, is found", () => {
    for (const code of [since("700"), since("2_999"), since("${ms}"), since("ms"), since("3 * 1000"), since('" + ms + "'), `while (${NOW} - s.t <= 50);`,
      `for (const end = ${NOW} + ms; ${NOW} < end;) {}`, `while (${NOW} < end) { api.mode(); }`, `while (+${MADE} < end);`,
      `const t = ${MADE}; while (${MADE} - t < 400) n++;`, `"while (${NOW} " +\n  "< end) {}"`, `if (${NOW} - t > 500) break;`])
      expect(shortWaits("a\n" + code), code).toHaveLength(1);
    expect(shortWaits(`a\nb; ${since("50")}`)).toEqual([`2: ${NOW} - t < 50`]);
  });
  test("one that is there to be stopped isn't, nor what the tests' own code does", () => {
    for (const code of [since("20000"), since("60_000"), "while (true) {}", `while (${NOW} < end) { await step(); }`, `while (${NOW} < end) await step();`,
      `for (const p of all) touch(p, ${NOW});`, `const id = ${NOW} - 1000;`, "while (performance.now() - t < 50) {}"])
      expect(shortWaits(code), code).toEqual([]);
  });
  test("no test, check script or eval has a short one: the test ends the wait, with runsUntilLetGo or runsUntil of test/support/agentwaits.ts", () => {
    const root = join(import.meta.dir, "../..");
    const files = [...new Bun.Glob("{test,scripts,evals,compare,examples}/**/*.{ts,js,mjs,py,sh,json,jsonl}").scanSync(root)];
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap(f => shortWaits(readFileSync(join(root, f), "utf8")).map(w => `${f}:${w}`))).toEqual([]);
  });
});
