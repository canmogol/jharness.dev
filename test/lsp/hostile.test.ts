// What a hostile language server may do to the one thread and the memory: a server in this process, whose process is made up.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { diagnostic } from "../../src/lsp/diagnostics.ts";
import { uri } from "../../src/lsp/documents.ts";
import { readMessage } from "../../src/lsp/lspconnection.ts";
import { LspServer } from "../../src/lsp/lspserver.ts";
import { Cancel } from "../../src/process/cancel.ts";
import type { Live } from "../../src/process/runner.ts";
import { Input } from "../../src/process/serverpipe.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { fair, longestWait, spent } from "../support/holds.ts";
import { failure } from "../support/sandbox.ts";
import { until } from "../support/until.ts";
import { settings } from "./help.ts";

afterEach(cleanUp);
type Say = (m: Fields) => void;
const framed = (m: Fields): Buffer => { const b = Buffer.from(write({ jsonrpc: "2.0", ...m })); return Buffer.concat([Buffer.from(`Content-Length: ${b.length}\r\n\r\n`), b]); };
interface Making { reads?: () => boolean; more?: Fields; reader?: (f: string) => Promise<string | null> }
/** A server that answers initialize, and gives every other message to `on`; `reads` false stops it from reading after the handshake. */
async function started(on: (m: Fields, say: Say) => void, { reads = () => true, more = {}, reader = async () => "text\n" }: Making = {}) {
  let out!: ReadableStreamDefaultController<Uint8Array>, into!: ReadableStreamDefaultController<Uint8Array>, alive = true;
  const stdout = new ReadableStream<Uint8Array>({ start(c) { out = c; } }), got = Input.of(new ReadableStream<Uint8Array>({ start(c) { into = c; } }));
  const send = (framed: Buffer): void => { if (alive) out.enqueue(framed); }, say: Say = m => send(framed(m));
  const stop = async (): Promise<void> => { if (alive) out.close(); alive = false; };
  const live = {
    stdout, stdin: { write: async (b: Uint8Array) => reads() ? into.enqueue(b) : new Promise(() => {}), end: async () => {} }, stderr: "",
      get alive() { return alive; }, pid: 0,
    hides: () => false, awaitExit: async () => 0, close: stop,
  } as unknown as Live;
  void (async () => {
    for (let b = await readMessage(got); b !== null; b = await readMessage(got)) {
      const m = parse(b.toString()) as Fields;
      if (m["method"] === "initialize") say({ id: m["id"], result: { capabilities: {} } }); else on(m, say);
    }
  })();
  const refused: string[] = [], ended: string[] = [], ws = temp();
  const s = new LspServer(settings({ fake: { command: "python3", files: ["*.fake"], settle: "100ms", request: "1s", ...more } }).get("fake")!, ws,
    reader, {
    ready() {}, ended(_, why) { ended.push(why); }, applyEditRefused(_, why) { refused.push(why); },
  });
  await s.attach(live);
  expect(await s.awaitReady(performance.now() + 5000)).toBe("ready");
  return { s, say, send, refused, ended, ws };
}
const published = (f: string, n: number, message = "m", severity = 1): Fields =>
  ({ method: "textDocument/publishDiagnostics", params: { uri: uri(f),
    diagnostics: Array.from({ length: n }, (_, line) => ({ range: { start: { line, character: 0 } }, severity, message })) } });

describe("a hostile language server", () => {
  test("a command may send ten edits, however many it asks for, and later ones are refused", async () => {
    const answers = new Map<unknown, Fields>();
    const { s } = await started((m, say) => {
      if (m["method"] === "workspace/executeCommand") {
        for (let i = 0; i < 500; i++) say({ id: "e" + i, method: "workspace/applyEdit", params: { edit: { changes: {} } } });
        say({ id: m["id"], result: "done" });
      } else if (!("method" in m)) answers.set(m["id"], m["result"] as Fields);
    });
    let asked = 0;
    const r = await s.runCommand(new Map([["command", "x"]]), 5000, async () => { asked++; await Bun.sleep(1); return { applied: true }; });
    expect([r.applyEdits, asked]).toEqual([10, 10]);
    await until("every answer", () => answers.size === 500);
    expect([...answers.values()].filter(a => a["applied"])).toHaveLength(10);
    expect(answers.get("e10")).toEqual({ applied: false, failureReason: "a command may send at most 10 edits" });
    await s.stop();
  });
  test("a command that never ends ends in time, and the user's time on a question isn't the server's", async () => {
    const { s } = await started((m, say) => { if (m["method"] === "workspace/executeCommand") say({ id: "e", method: "workspace/applyEdit", params: {} }); });
    const t0 = performance.now(), e = await failure(() => s.runCommand(new Map([["command", "x"]]), 300, async () => { await Bun.sleep(600); return null; }));
    expect(e.message).toBe("workspace/executeCommand took longer than 1 s");
    expect(performance.now() - t0).toBeWithin(850, 3000);
    await s.stop();
  });
  test("edits it asks for by itself are all refused, and only the first hundred are events", async () => {
    let answers = 0;
    const { s, say, refused } = await started(m => { if ((m["result"] as Fields | undefined)?.["applied"] === false) answers++; });
    for (let i = 0; i < 300; i++) say({ id: i, method: "workspace/applyEdit", params: {} });
    await until("the answers", () => answers === 300);
    expect(refused).toHaveLength(100);
    await s.stop();
  });

  // Its answers would otherwise wait in memory, each with an id of up to 16 MB.
  test.each(["by itself", "during a command"])("a flood of requests to edit, %s, from one that never reads isn't read on", async when => {
    let sent = 0, writes = 0;
    const flood = framed({ id: "i".repeat(1000), method: "workspace/applyEdit", params: {} });
    const stdout = new ReadableStream<Uint8Array>({ async pull(c) {
      if (sent++ === 0) return c.enqueue(framed({ id: 1, result: { capabilities: {} } }));
      while (writes < 2) await Bun.sleep(1);
      c.enqueue(flood.slice());
    } }, { highWaterMark: 0 });
    const live = { stdout, stdin: { write: async () => { if (++writes > 2) await new Promise(() => {}); }, end: async () => {} }, stderr: "", alive: true, pid: 0, hides: () => false,
      awaitExit: async () => 0, close: async () => {} } as unknown as Live;
    const s = new LspServer(settings({ fake: { command: "python3", files: ["*.fake"] } }).get("fake")!, "/w", async () => null, { ready() {}, ended() {} });
    await s.attach(live);
    await s.awaitReady(performance.now() + 5000);
    const command = when === "by itself" ? null : failure(() => s.runCommand(new Map([["command", "x"]]), 500, async () => ({ applied: true })));
    await Bun.sleep(300);
    expect(sent).toBeLessThan(40);
    await command;
  });

  test("Esc leaves none of a command's edits without an answer, and another command waits its turn", async () => {
    const answers = new Map<unknown, Fields>(), esc = new AbortController(), command = new Map([["command", "x"]]);
    const { s } = await started((m, say) => {
      if (m["method"] === "workspace/executeCommand") for (const id of ["e1", "e2", "e3"]) say({ id, method: "workspace/applyEdit", params: {} });
      else if (!("method" in m)) answers.set(m["id"], m["result"] as Fields);
    });
    const no = { applied: false, failureReason: "the user said no" }, late = { applied: false, failureReason: "the command it came with had ended" };
    const e = await Cancel.by(esc.signal, () => failure(() => s.runCommand(command, 5000, async () => {
      expect((await failure(() => s.runCommand(command, 100, async () => null))).message).toBe("another command of this server is running");
      await Bun.sleep(100); // the others are there too
      esc.abort();
      return no;
    })));
    expect(e.message).toBe("interrupted");
    await until("the answers", () => answers.size === 3);
    expect(Object.fromEntries(answers)).toEqual({ e1: no, e2: late, e3: late });
    await s.stop();
  });

  // Its next edits are made for the text before: applied, they would garble the file.
  test("when the text after an edit doesn't reach it in time, the command's later edits are refused", async () => {
    const answers = new Map<unknown, Fields>(), { s, ws } = await started((m, say) => {
      if (m["method"] === "workspace/executeCommand") for (const id of ["e1", "e2"]) say({ id, method: "workspace/applyEdit", params: {} });
      else if (!("method" in m)) { answers.set(m["id"], m["result"] as Fields); if (m["id"] === "e2") say({ id: 2, result: null }); }
    }), a = file(join(ws, "a.fake"), "text\n"), free = Promise.withResolvers<void>(), { stdin } = s.live!, take = stdin.write.bind(stdin);
    let asked = 0;
    const r = await s.runCommand(new Map([["command", "x"]]), 5000, async () => {
      asked++;
      stdin.write = async b => { await free.promise; return take(b); };
      await s.handOver([a], [a]);
      setTimeout(free.resolve, 200);
      return { applied: true };
    });
    expect([r.applyEdits, asked]).toEqual([2, 1]);
    expect(answers.get("e1")).toEqual({ applied: true });
    expect(answers.get("e2")).toEqual({ applied: false, failureReason: "the server hadn't taken the text after the edit before in time" });
    // It has it by now, so the next command may edit.
    expect((await s.runCommand(new Map([["command", "x"]]), 300, async () => { asked++; return null; }).catch((e: Error) => e.message))).toContain("took longer");
    expect(asked).toBe(3);
    await s.stop();
  }, 20_000);

  test("an edit that began to come before the text after another was there is made for the text before", async () => {
    const answers = new Map<unknown, Fields>(), { s, ws, send, refused } = await started((m, say) => {
      if (m["method"] === "workspace/executeCommand") say({ id: "e1", method: "workspace/applyEdit", params: {} });
      else if (!("method" in m)) answers.set(m["id"], m["result"] as Fields);
      if (m["id"] === "e3") say({ id: 2, result: null });
    }), a = file(join(ws, "a.fake"), "text\n"), b = join(ws, "b.fake");
    const asks = (id: string, edit: Fields): Buffer => framed({ id, method: "workspace/applyEdit", params: { edit } });
    // For each way to touch the file: by its text, or by its name.
    const early = [asks("e2", { changes: { [uri(b)]: [], [uri(a)]: [] } }), asks("r2", { documentChanges: [{ kind: "rename", oldUri: uri(a), newUri: uri(b) }] })];
    let asked = 0;
    await s.runCommand(new Map([["command", "x"]]), 5000, async () => {
      if (++asked > 1) return { applied: true };
      send(early[0]!);
      send(early[1]!.subarray(0, 40));
      await Bun.sleep(50);
      await s.handOver([a], [a]);
      setTimeout(() => {
        send(early[1]!.subarray(40));
        send(asks("e3", { changes: { [uri(a)]: [] } })); // made for the text that it has by now, as far as anyone can tell
      }, 50);
      return { applied: true };
    });
    await until("the answers", () => answers.size === 4);
    expect(["e1", "e2", "r2", "e3"].map(id => answers.get(id)!["applied"])).toEqual([true, false, false, true]);
    expect([asked, refused.length]).toEqual([2, 2]);
    await s.stop();
  });

  test("so are those of a command that starts before the text after an edit is there", async () => {
    const answers: Fields[] = [], { s, ws } = await started((m, say) => {
      if (m["method"] === "workspace/executeCommand") say({ id: "e1", method: "workspace/applyEdit", params: {} });
      else if (!("method" in m)) { answers.push(m["result"] as Fields); say({ id: 2, result: null }); }
    }), a = file(join(ws, "a.fake"), "text\n"), free = Promise.withResolvers<void>(), { stdin } = s.live!, take = stdin.write.bind(stdin);
    stdin.write = async b => { await free.promise; return take(b); };
    await s.handOver([a], [a]);
    setTimeout(free.resolve, 100);
    let asked = 0;
    await s.runCommand(new Map([["command", "x"]]), 5000, async () => { asked++; return { applied: true }; });
    expect([asked, answers.map(r => r["applied"])]).toEqual([0, [false]]);
    await s.stop();
  });

  test("diagnostics that come late for a file closed since aren't anyone's", async () => {
    let text: string | null = "text\n";
    const { s, say, ws } = await started(() => {}, { reader: async () => text }), a = join(ws, "a.fake"), b = join(ws, "b.fake");
    await s.ensureSynced(a);
    text = null;
    await s.sync([a]);
    const late = published(a, 1);
    say({ ...late, params: { ...late["params"] as Fields, version: 1 } });
    say(published(b, 1));
    await until("the other's", () => s.freshFor([b]).size === 1);
    expect([...s.othersSince(0, new Set()).keys()]).toEqual([b]);
    await s.stop();
  });

  test("diagnostics without end are cut, and those of too many files are forgotten, but not an open file's", async () => {
    const { s, say, ws } = await started(() => {}), a = file(join(ws, "a.fake"), "text\n");
    await s.ensureSynced(a);
    say(published(a, 20_000, "long ".repeat(20) + "\nmore"));
    await until("it", () => s.freshFor([a]).size === 1);
    expect(s.freshFor([a]).get(a)).toHaveLength(10_000);
    expect(s.freshFor([a]).get(a)![0]!.message).toBe("long ".repeat(20).trim() + " …");
    for (let i = 0; i < 12_000; i++) say(published(join(ws, `f${i}.fake`), 1));
    const last = new Set([join(ws, "f11999.fake")]), { longest, took } = await longestWait(() => until("the last", () => s.freshFor(last).size === 1));
    expect(longest).toBeLessThan(fair(took));
    const kept = s.othersSince(0, new Set());
    expect(kept.size).toBeWithin(5000, 10_001);
    expect([kept.has(a), kept.has(join(ws, "f0.fake"))]).toEqual([true, false]);
    await s.stop();
  }, 30_000);
  test("5 MB of diagnostics don't hold the thread", async () => {
    // Made before the time is taken: writing it is the test's own work.
    const { s, send, ws } = await started(() => {}), f = join(ws, "a.fake"), m = framed(published(f, 9000, "é".repeat(500)));
    const { longest, took } = await longestWait(async () => { send(m); await until("it", () => s.freshFor([f]).size === 1); });
    expect(longest).toBeLessThan(fair(took));
    await s.stop();
  });

  test("one that stops reading holds up nobody for longer than a request may take, and stops", async () => {
    let reading = true;
    const { s, ws } = await started(() => {}, { reads: () => reading }), a = file(join(ws, "a.fake"), "text\n"), t0 = performance.now();
    reading = false;
    const sent = s.sync([a]);
    expect(await s.settled(new Set([a]), performance.now() + 200)).toBe("partial");
    expect((await failure(() => s.ensureSynced(a))).message).toBe("sending a file took longer than 1 s");
    await s.giveBack(new Set([a]));
    expect((await failure(() => s.request("x", {}, 200))).message).toBe("x took longer than 1 s");
    await s.stop();
    expect(performance.now() - t0).toBeLessThan(6000);
    void sent; // it goes with the process, which this one doesn't have
  }, 20_000);

  test("a file that reaches it only after the request gave up is closed again", async () => {
    let reading = true;
    const { s, ws } = await started(() => {}, { reads: () => reading }), a = file(join(ws, "a.fake"), "text\n"), borrowed = new Set<string>(), esc = new AbortController();
    let go = (): void => {};
    const held = new Promise<void>(r => { go = r; });
    s.live!.stdin.write = async () => { if (!reading) await held; };
    reading = false;
    const borrow = Cancel.by(esc.signal, () => failure(() => s.borrow(a, borrowed)));
    await Bun.sleep(50);
    esc.abort();
    expect((await borrow).message).toBe("interrupted");
    const back = s.giveBack(borrowed);
    go();
    await back;
    expect(s.sent(a)).toBeNull();
    expect((await Cancel.by(esc.signal, () => failure(() => s.ensureSynced(a)))).message, "nor is a call that was cancelled before").toBe("interrupted");
    await s.stop();
  });

  test("one that is killed over a limit says so once", async () => {
    const { s, ended, say } = await started(() => {});
    say({ method: "x" });
    await s.kill("it used too much");
    await until("the end", () => ended.length > 0);
    expect(ended).toEqual(["it used too much"]);
    expect([s.state, s.endedFor]).toEqual(["stopped", "it used too much"]);
  });
});

test("only the start of a message of megabytes is looked at", () => {
  const long = 15 << 20, messages = [" ", "\u2003", "\n"].flatMap(blank => [[blank.repeat(long) + "x", ""], ["said" + blank.repeat(long), "said"]] as const);
  // One piece, as a message that was read is.
  for (const [m] of messages) m.charCodeAt(0);
  for (const [m, first] of messages) expect(diagnostic(new Map([["message", m]])).message).toBe(first);
  // Processor time: 5 here, and 150 when all of each is looked at.
  expect(spent(() => { for (const [m] of messages) diagnostic(new Map([["message", m]])); })).toBeLessThan(60);
  expect(diagnostic(new Map([["message", "y".repeat(400) + "\nz"]])).message).toBe("y".repeat(300) + "…");
});
