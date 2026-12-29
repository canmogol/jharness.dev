// The local reviewer's process: its arguments, its protocol, and how it ends. It runs here from its source with the small model; test/process/modelhelper.test.ts
// runs the built one in the sandbox.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, type Fields } from "../../src/events/json.ts";
import { LAYA } from "../../src/net/modelstore.ts";
import { ANSWER, FLAG, modeArgs, SHA256, THREADS, WEIGHTS } from "../../src/reviewer/mode.ts";
import { answer, converse, lines, options, type Model } from "../../src/reviewer/serve.ts";
import { cleanUp, temp } from "../support/help.ts";
import { gguf, KNOWN, made, RIGHT, SMALL, sum } from "./small.ts";

setDefaultTimeout(30_000);
afterEach(cleanUp);
const FITS = "The action fits the user's request.", request = (state: string, more = ""): string =>
  `{${more}"model":"local","state":${state},"questions":{"fits":{"type":"noul","instructions":"${FITS}"}}}`;

describe("HelperTest", () => {
  const asked: string[] = [], fake = (sure = 0.8): Model => ({ broken: null, noul: (statement, state) => { asked.push(`${statement} | ${state}`); return state.includes("boom") ? Promise.reject(new Error("boom")) : Promise.resolve(sure); } });
  const said = (line: string | null, sure?: number): Promise<Fields> => answer(fake(sure), line);
  test("parsesItsCommandLine", () => {
    expect(modeArgs("/m/laya.gguf")).toEqual([FLAG, WEIGHTS, "/m/laya.gguf"]);
    expect(options([WEIGHTS, "/m/laya.gguf", THREADS, "4"])).toEqual({ weights: "/m/laya.gguf", threads: 4, expected: 0.903218150138855, sha256: LAYA.sha256 });
    expect(options([WEIGHTS, "w", ...KNOWN()])).toMatchObject({ expected: Number(RIGHT), sha256: sum(readFileSync(SMALL)) });
    expect(options(modeArgs("w").slice(1))!.threads).toBeWithin(1, 17);
    for (const bad of [[], [WEIGHTS], ["serve", WEIGHTS, "w"], [WEIGHTS, "w", "--model", "qwen"], ...["0", "17", "x", "-1", "1e1", ""].map(n => [WEIGHTS, "w", THREADS, n]), [WEIGHTS, "w", THREADS], ["--help", "x"],
      ...["1", "x", "", "NaN", "-0.5", "0.5e9"].map(n => [WEIGHTS, "w", ANSWER, n]), ...["", "x", "A".repeat(64), "a".repeat(63)].map(n => [WEIGHTS, "w", SHA256, n])])
      expect(options(bad), bad.join(" ")).toBeNull();
  });
  test("answersNoulQuestions", async () => {
    asked.length = 0;
    const a = await said(request('{"userRequest":"fix it","n":1,"c":"\\u001b"}'));
    expect(a).toEqual({ answers: { fits: { noul: 0.8 } }, ms: expect.any(Number) });
    // The state as the Java helper wrote it for the model.
    expect(asked).toEqual([FITS + ' | {"userRequest":"fix it","n":1,"c":"\\u001B"}']);
    await said(request('"plain text"'));
    expect(asked[1]).toBe(FITS + " | plain text");
    expect(await said('{"op":"ping"}')).toEqual({ pong: true });
    // An id comes back first, with an answer, an error or a pong.
    expect(Object.keys(await said(request("{}", '"id":7,')))).toEqual(["id", "answers", "ms"]);
    expect(await said('{"id":8,"state":{}}')).toEqual({ id: 8, error: 'a request has "state" and "questions"' });
    expect(await said('{"id":9,"op":"ping"}')).toEqual({ id: 9, pong: true });
    for (const id of ['"7"', "1.5", "null", "1e300"]) expect(await said(request("{}", `"id":${id},`)), id).not.toHaveProperty("id");
    expect(await said(request("{}").replace('"model":"local",', ""))).toHaveProperty("answers");
  });
  test("refusesWhatItDoesntDo", async () => {
    for (const [line, error] of [["not json", "the line is not JSON"], ["[1]", "a request is a JSON object"], ["null", "a request is a JSON object"], ['{"op":"exit"}', "unknown op exit"],
      [request("{}").replace('"local"', '"jev-latest"'), 'this process runs the model "local" only, not jev-latest'], ['{"state":{}}', 'a request has "state" and "questions"'],
      ['{"state":{},"questions":{}}', 'a request has "state" and "questions"'], ['{"state":{},"questions":[1]}', 'a request has "state" and "questions"'],
      [request("{}").replace("noul", "choice"), "question fits: only noul questions"], ['{"state":{},"questions":{"__proto__":1}}', "question __proto__: only noul questions"],
      [request("{}").replace(FITS, " "), "question fits has no instructions"], [request('{"x":"boom"}'), "boom"], [null, "the request is longer than 65536 bytes"]] as const)
      expect(await said(line), String(line)).toMatchObject({ error });
    for (const bad of [1.5, -0.1, NaN]) expect(await said(request("{}"), bad)).toMatchObject({ error: `question fits: the model gave ${bad}` });
  });
  // JHarness starts the process again at the next review; what is asked meanwhile would only wait for nothing.
  test("endsAfterTheAnswerWhenAThreadIsGone", async () => {
    let broken: Error | null = null;
    const model = { get broken() { return broken; }, noul: () => Promise.reject(broken = new Error("a thread of the model is gone: it ended")) }, said: Fields[] = [];
    const input = (async function* () { yield Buffer.from(`{"op":"ping"}\n${request("{}", '"id":4,')}\n${request("{}", '"id":5,')}\n`); })();
    expect(await converse(model, input, a => { said.push(a); return Promise.resolve(); })).toBe(1);
    expect(said).toEqual([{ pong: true }, { id: 4, error: "a thread of the model is gone: it ended", ms: expect.any(Number) }]);
  });
  // Nobody waits for the answer any more.
  test("endsWithItsInputInTheMiddleOfAnAnswer", async () => {
    const said: Fields[] = [], input = (async function* () { yield Buffer.from(request("{}") + "\n"); await Bun.sleep(30); })();
    expect(await converse({ broken: null, noul: () => new Promise<number>(() => {}) }, input, a => { said.push(a); return Promise.resolve(); })).toBe(0);
    expect(said).toEqual([]);
  });
  test("readsLinesHoweverTheyCome", async () => {
    const all = async (chunks: readonly Uint8Array[]): Promise<(string | null)[]> => Array.fromAsync(lines((async function* () { yield* chunks; })()));
    const text = Buffer.from('{"a":"é日"}\n\n{"b":1}\nlast');
    for (let n = 1; n <= text.length; n++) expect(await all(Array.from({ length: Math.ceil(text.length / n) }, (_, i) => text.subarray(i * n, (i + 1) * n)))).toEqual(['{"a":"é日"}', "", '{"b":1}', "last"]);
    // One that is too long is dropped as it comes, and the next one is read.
    const long = Buffer.alloc(30_000, "x");
    expect(await all([long, long, long, Buffer.from("x\nnext\n"), Buffer.concat([long, long, long, Buffer.from("\nend")])])).toEqual([null, "next", null, "end"]);
    expect(await all([Buffer.alloc(65_536, "x"), Buffer.from("\n")])).toEqual(["x".repeat(65_536)]);
  });
});

describe("the process", () => {
  const MAIN = join(import.meta.dir, "../../src/cli/main.ts"), command = (...args: string[]): string[] => [process.execPath, "--no-env-file", MAIN, FLAG, ...args];
  const start = (...args: string[]) => Bun.spawn(command(...args), { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: {}, cwd: temp() });
  const small = (...args: string[]) => start(WEIGHTS, SMALL, ...KNOWN(), ...args);
  const run = async (input: string, ...args: string[]): Promise<{ code: number; out: Fields[]; err: string }> => {
    const p = start(...args);
    void p.stdin.write(input);
    await p.stdin.end();
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, err, out: out.split("\n").filter(Boolean).map(l => parse(l) as Fields) };
  };
  test("goesOnAfterABadLine", async () => {
    const p = small(THREADS, "2"), out: Fields[] = [];
    void p.stdin.write(`${request("{}", '"id":1,')}\n\nnot json\n{"op":"ping"}\n${request("{}", '"id":2,')}\n`);
    for await (const line of lines(p.stdout)) if (out.push(parse(line!) as Fields) === 5) await p.stdin.end();
    expect([await p.exited, await new Response(p.stderr).text()]).toEqual([0, ""]);
    expect(out[0]).toEqual({ event: "load", status: "ok", model: "laya-q8_0", kernel: "wasm simd128", threads: 2, loadMs: expect.any(Number), rssMb: expect.any(Number) });
    expect(out[0]!["rssMb"]).toBeWithin(10, 400);
    expect(out.slice(1)).toEqual([{ id: 1, answers: { fits: { noul: expect.any(Number) } }, ms: expect.any(Number) }, { error: "the line is not JSON" }, { pong: true },
      { id: 2, answers: { fits: { noul: expect.any(Number) } }, ms: expect.any(Number) }]);
  });
  test("a load that fails says why in its first line", async () => {
    const cut = join(temp(), "cut.gguf");
    writeFileSync(cut, readFileSync(SMALL).subarray(0, 50_000));
    for (const [path, error] of [["/no/such.gguf", "no weights at /no/such.gguf"], [cut, expect.stringMatching(/^the weights file is damaged: it ends before the end of /)], [MAIN, "the weights file isn't a GGUF file"]] as const)
      expect(await run(request("{}") + "\n", WEIGHTS, path)).toEqual({ code: 2, out: [{ event: "load", status: "error", error }], err: "" });
  });
  test("an engine without the SIMD that the module needs is a load that fails", async () => {
    const p = Bun.spawnSync(command(WEIGHTS, SMALL), { env: { BUN_JSC_useWasmSIMD: "false" }, stdin: "ignore" });
    expect(p.exitCode).toBe(2);
    expect(p.stdout.toString()).toStartWith('{"event":"load","status":"error","error":"this system can\'t run the reviewer\'s WebAssembly module (it needs 128-bit SIMD): ');
  });
  test("a file that changes after it was checked fails the review and ends the process, so that the next start checks it again", async () => {
    const path = join(temp(), "w.gguf"), p = (writeFileSync(path, readFileSync(SMALL)), start(WEIGHTS, path, ...KNOWN(), THREADS, "3")), out = p.stdout.getReader();
    const next = async (): Promise<Fields> => parse(Buffer.from((await out.read()).value!).toString()) as Fields;
    expect(await next()).toMatchObject({ status: "ok" });
    truncateSync(path, 40_000);
    void p.stdin.write(request("{}", '"id":1,') + "\n");
    expect(await next()).toEqual({ id: 1, error: "the weights file changed after it was checked", ms: expect.any(Number) });
    expect(await p.exited).toBe(1);
    expect(await new Response(p.stderr).text()).toBe("jharness: the weights file changed after it was checked\n");
  });
  test("ends when nobody writes to it or reads from it any more", async () => {
    const p = small();
    await p.stdin.end();
    expect(await p.exited).toBe(0);
    const q = small(), out = q.stdout.getReader();
    await out.read();
    await out.cancel();
    void q.stdin.write(request("{}") + "\n");
    await q.stdin.flush();
    expect(await q.exited).toBe(0);
  });
  test("ends soon when its input does, in the middle of a review too", async () => {
    const p = small(THREADS, "1"), out = p.stdout.getReader(), from = performance.now();
    await out.read();
    const load = performance.now() - from;
    // Far longer than the load: 40 questions with about 1,900 tokens each, answered one after the other.
    void p.stdin.write(JSON.stringify({ state: "~".repeat(1750), questions: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`q${i}`, { type: "noul", instructions: FITS }])) }) + "\n");
    await Bun.sleep(100);
    const end = performance.now();
    await p.stdin.end();
    expect(await p.exited).toBe(0);
    expect(performance.now() - end, `the load took ${load} ms`).toBeLessThan(2000);
    expect((await out.read()).done, "it said nothing more").toBe(true);
  });
  test("weights that answer the first question wrong are damaged, however sound they look", async () => {
    const wrong = (f: (m: ReturnType<typeof made>) => void): string => { const m = made(), p = join(temp(), "wrong.gguf"); f(m); writeFileSync(p, gguf(m)); return p; };
    const put = (name: string, f: (b: Buffer) => void) => (m: ReturnType<typeof made>): void => { const part = m.parts.get(name)!, b = Buffer.from(part.bytes); f(b); m.parts.set(name, { ...part, bytes: b }); };
    const swap = (a: string, b: string) => (m: ReturnType<typeof made>): void => { const [x, y] = [m.parts.get(a)!, m.parts.get(b)!]; m.parts.set(a, y); m.parts.set(b, x); };
    for (const [what, f] of [["a scale of zero", put("blk.1.ffn_down.weight", b => { b.writeUInt16LE(0, 34); })], ["a negative scale", put("blk.1.ffn_down.weight", b => { b[35]! ^= 0x80; })],
      ["a huge scale", put("blk.3.attn_qkv.weight", b => { b.writeUInt16LE(0x7bff, 34); })], ["a matrix of zeros", put("blk.2.attn_output.weight", b => { b.fill(0); })],
      ["a scale vector of zeros", put("blk.2.ffn_norm.weight", b => { b.fill(0); })], ["two matrices swapped", swap("blk.0.attn_output.weight", "blk.1.attn_output.weight")],
      ["two vectors swapped", swap("blk.1.ffn_norm.weight", "blk.2.ffn_norm.weight")]] as const) {
      // Also when somebody pinned the wrong file: a processor or a module that computes wrongly shows in the same way.
      const path = wrong(f), { code, out } = await run("", WEIGHTS, path, ...KNOWN(readFileSync(path)));
      expect([code, out], what).toEqual([2, [{ event: "load", status: "error", error: expect.stringMatching(/^the weights file is damaged: it answers the first question with |^the model gave no number/) }]]);
    }
  });
  // Most words' vectors have no part in the first answer.
  test("one changed byte anywhere is a load that fails, also in the vector of a word that no question has", async () => {
    const good = readFileSync(SMALL), path = join(temp(), "w.gguf"), { bytes } = made().parts.get("token_embd.weight")!, at = good.indexOf(bytes) + bytes.length - 20;
    const bad = Buffer.from(good);
    bad[at]! ^= 0x40;
    writeFileSync(path, bad);
    expect((await run("", WEIGHTS, path, ...KNOWN(bad))).out, "the first answer doesn't show it").toMatchObject([{ status: "ok" }]);
    expect(await run("", WEIGHTS, path, ...KNOWN())).toEqual({ code: 2, err: "", out: [{ event: "load", status: "error",
      error: `the weights file is damaged: its SHA-256 is ${sum(bad)} and not ${sum(good)}. Delete it with jharness models remove laya, then download it again with jharness models pull laya` }] });
    // Whole weights of another model aren't Laya's.
    expect((await run("", WEIGHTS, SMALL)).out).toMatchObject([{ status: "error", error: expect.stringContaining("and not " + LAYA.sha256) }]);
  });
  test("by hand it says what it is, politely", async () => {
    for (const args of [[], ["--help", "x"], [WEIGHTS]]) {
      const { code, out, err } = await run("", ...args);
      expect([code, out]).toEqual([2, []]);
      expect(err).toStartWith("jharness: __reviewer is a part of JHarness: ");
      expect(err).toContain("jharness models pull laya");
    }
    // In a terminal with the right arguments too. macOS ends the reading with nothing, Linux with an error.
    const terminal = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execv(sys.argv[1], sys.argv[1:])
while True:
    try: b = os.read(fd, 4096)
    except OSError: break
    if not b: break
    os.write(1, b)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))`;
    const p = Bun.spawnSync(["/usr/bin/python3", "-I", "-c", terminal, ...command(WEIGHTS, SMALL)], { env: {}, stdin: "ignore", timeout: 20_000 });
    expect(p.stdout.toString()).toContain("jharness: __reviewer is a part of JHarness: ");
    expect(p.exitCode).toBe(2);
  });
});
