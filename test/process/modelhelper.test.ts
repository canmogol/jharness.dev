import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus, type Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { Executable } from "../../src/process/executables.ts";
import { lastLines, ModelHelper, modelHelperOf, signalName, STDERR_CHARS, type HelperProcess } from "../../src/process/modelhelper.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { CEILING, expectedMs, FLOOR, LONG_CHARS, reviewBudget, SHORT_CHARS, TARGET_MS, UNCALIBRATED } from "../../src/process/reviewbudget.ts";
import { KNOWN, SMALL } from "../reviewer/small.ts";
import { cleanUp, dir } from "../support/help.ts";
import { box, failure, main, policyOf, PYTHON, sandbox, until } from "../support/sandbox.ts";

setDefaultTimeout(30_000);
const BUILT = join(import.meta.dir, "../../bin/here/jharness");

describe("ReviewBudgetTest", () => {
  // The macOS arm64 reference machine's times: about 1.2 s short, 2.4 s with 400 characters.
  test("anArm64MachineGetsAbout500", () => {
    const b = reviewBudget(1200, 2400);
    expect(b.reached).toBeTrue();
    expect(b.chars).toBeWithin(450, 601);
    expect(Math.abs(expectedMs(1200, 2400, b.chars) - TARGET_MS)).toBeLessThan(10);
  });
  test("aSlowMachineGetsTheFloorAndIsToldItIsNotReached", () => {
    expect(reviewBudget(2600, 6400)).toMatchObject({ chars: FLOOR, reached: false });
    expect(reviewBudget(3400, null)).toEqual({ chars: FLOOR, reached: false, fixedMs: 3400 });
  });
  test("aFastMachineStopsAtTheCeiling", () => {
    expect(reviewBudget(300, 500)).toMatchObject({ chars: CEILING, reached: true });
    expect(reviewBudget(400, 300).chars).toBe(CEILING); // noise (longer faster) gives the ceiling, not a crash
  });
  test("moreTimeMeansLessText", () => {
    const all = Array.from({ length: 10 }, (_, i) => reviewBudget(1000, 1500 + i * 500).chars);
    expect(all).toEqual(all.toSorted((a, b) => b - a));
    expect([all[0]! <= CEILING, all.at(-1)! >= FLOOR]).toEqual([true, true]);
  });
});

/** What a fake helper does. A request whose state has `delayMs` takes that long instead of `answerMs`. */
interface Script { readonly load?: string | null; readonly loadMs?: number; readonly answerMs?: number; readonly dieAfter?: number }
const LOAD = "{\"event\":\"load\",\"status\":\"ok\",\"model\":\"laya-q8_0\",\"kernel\":\"test\",\"loadMs\":5}";
/** Answers each request line with a noul of 0.7, echoing its id. */
class Fake implements HelperProcess {
  readonly stderr = "";
  readonly #out = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  readonly stdout = new ReadableStream<Uint8Array>({ start: c => { this.#out.resolve(c); } });
  readonly #lines: string[] = [];
  #wake = (): void => {};
  readonly #killed = Promise.withResolvers<void>();
  alive = true;
  killed = false;
  loadSentAt = 0;
  /** When each request came and each answer went, and the requests answered: checks use these, not the sleeps. */
  readonly receivedAt: number[] = [];
  readonly answeredAt: number[] = [];
  readonly answered: any[] = [];
  readonly #ended: Promise<void>;
  constructor(s: Script) { this.#ended = this.#live(s); }
  readonly stdin = {
    write: (d: string | Uint8Array): Promise<void> => {
      if (!this.alive) return Promise.reject(new Error("Broken pipe"));
      this.#lines.push(String(d));
      this.#wake();
      return Promise.resolve();
    },
  };
  async #live({ load = LOAD, loadMs = 0, answerMs = 0, dieAfter = Infinity }: Script): Promise<void> {
    const out = await this.#out.promise, sleep = (ms: number): Promise<unknown> => Promise.race([Bun.sleep(ms), this.#killed.promise]),
      say = (s: string): void => { if (!this.killed) out.enqueue(Buffer.from(s + "\n")); };
    await sleep(loadMs);
    if (load !== null) {
      this.loadSentAt = performance.now();
      say(load);
      while (!this.killed) {
        const line = this.#lines.shift();
        if (line === undefined) { await Promise.race([new Promise<void>(r => { this.#wake = r; }), this.#killed.promise]); continue; }
        this.receivedAt.push(performance.now());
        if (this.receivedAt.length > dieAfter) break;
        const req = JSON.parse(line), ms = req.state.delayMs ?? answerMs;
        await sleep(ms);
        if (this.killed) break;
        this.answered.push(req);
        this.answeredAt.push(performance.now());
        say(JSON.stringify({ id: req.id, answers: { fits: { noul: 0.7 } }, ms }));
      }
    }
    this.alive = false;
    out.close();
  }
  async awaitExit(): Promise<number> { await this.#ended; return this.killed ? 137 : 0; }
  async close(): Promise<void> {
    if (this.alive) this.killed = true;
    this.#killed.resolve();
    await this.#ended;
  }
}

describe("ModelHelperTest", () => {
  let events: Event[], bus: EventBus, fakes: Fake[], open: ModelHelper[];
  beforeEach(() => {
    [events, fakes, open] = [[], [], []];
    bus = new EventBus("s-helper");
    bus.subscribe(e => { events.push(e); });
  });
  afterEach(async () => { for (const h of open) await h.close(); cleanUp(); });
  const made = (h: ModelHelper): ModelHelper => { open.push(h); return h; };
  /** @param scripts for each start in turn, the last one for all after it */
  const helper = (scripts: Script[] = [{}], calibrates = false): ModelHelper => made(new ModelHelper({
    launch: () => { const f = new Fake(scripts[Math.min(fakes.length, scripts.length - 1)]!); fakes.push(f); return Promise.resolve(f); }, args: ["serve"], bus,
      origin: () => main, calibrates,
  }));
  const started = (...a: Parameters<typeof helper>): ModelHelper => { const h = helper(...a); h.start(); return h; };
  const bodies = (type: string): Fields[] => events.filter(e => e.type === "reviewer.helper." + type).map(e => e.body), types = (): string[] =>
    events.map(e => e.type.replace("reviewer.helper.", ""));
  const request = (state: object = {}): string => JSON.stringify({ model: "local", state, questions: { fits: { type: "noul", instructions: "x" } } }),
    REQUEST = request();
  const ask = async (h: ModelHelper, line = REQUEST, ms = 5000, waited?: (ms: number) => void): Promise<any> => JSON.parse(await h.ask(line, ms, waited));
  const fails = async (h: ModelHelper, line = REQUEST, ms = 5000): Promise<string> => (await failure(() => h.ask(line, ms))).message;

  test("startsInTheBackgroundAndAnswers", async () => {
    const h = started();
    expect(await ask(h)).toMatchObject({ id: 1, answers: { fits: { noul: 0.7 } } });
    expect((await ask(h)).id).toBe(2);
    expect(h.ready).toBeTrue();
    expect(bodies("started")).toEqual([{ model: "laya-q8_0", kernel: "test", loadMs: 5, rssMb: -1 }]);
    await h.close();
    expect([types(), fakes.length]).toEqual([["started", "stopped"], 1]);
  });
  // The load doesn't count against a review's timeout: the first review waits for it, then gets its own time.
  test("aReviewWhileLoadingWaitsForTheLoad", async () => {
    const h = started([{ loadMs: 800, answerMs: 300 }]), t0 = performance.now();
    await ask(h, REQUEST, 500);
    expect(fakes[0]!.receivedAt[0]!).toBeGreaterThanOrEqual(fakes[0]!.loadSentAt);
    expect(fakes[0]!.answeredAt[0]! - t0).toBeGreaterThan(500);
  });
  // Spec 143, AC-02: the load's wait is told apart from the model's time.
  test("tellsHowLongAReviewWaitedForTheLoad", async () => {
    const h = started([{ loadMs: 800, answerMs: 300 }]), t0 = performance.now();
    let waited = -1;
    const asked = ask(h, REQUEST, 10_000, ms => { waited = ms; });
    expect(h.pendingRequests).toBe(1);
    await asked;
    const [f] = fakes, total = performance.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(Math.floor(f!.loadSentAt - t0) - 1);
    expect(total - waited).toBeGreaterThanOrEqual(f!.answeredAt[0]! - f!.receivedAt[0]!);
  });
  test("tellsHowLongAReviewWaitedForTheOneBefore", async () => {
    const h = started([{ answerMs: 400 }]), waits: number[] = [];
    await ask(h);
    const both = [0, 1].map(i => ask(h, REQUEST, 10_000, ms => { waits[i] = ms; })), t0 = performance.now();
    expect(h.pendingRequests).toBe(2);
    await Promise.all(both);
    const { receivedAt, answeredAt } = fakes[0]!;
    expect(waits[1]!).toBeGreaterThanOrEqual(Math.floor(answeredAt[1]! - t0));
    expect(receivedAt[2]!).toBeGreaterThanOrEqual(answeredAt[1]!); // one at a time
    expect(waits[0]!).toBeWithin(0, 300);
  });
  test("aFailureStillTellsTheWait", async () => {
    const h = started(), waits: number[] = [];
    await ask(h);
    await h.close();
    await failure(() => h.ask(REQUEST, 1000, ms => waits.push(ms)));
    expect(waits).toEqual([expect.any(Number)]);
    expect(waits[0]!).toBeWithin(0, 1000);
  });
  test("aLateAnswerIsNotTakenForTheNextOne", async () => {
    const h = started([{ answerMs: 400 }]);
    expect(await fails(h, REQUEST, 100)).toBe("no answer within 100 ms");
    expect((await ask(h)).id).toBe(2);
  });
  // Spec 153, AC-03: the helper would go on with the abandoned request for seconds; it is restarted instead.
  test("aTimeoutDoesNotDelayTheNextReview", async () => {
    const h = started();
    expect(await fails(h, request({ delayMs: 5000 }), 300)).toBe("no answer within 300 ms");
    let waited = -1;
    const t0 = performance.now();
    await ask(h, request({ delayMs: 50 }), 2000, ms => { waited = ms; });
    expect(waited).toBeWithin(0, performance.now() - t0 + 1);
    expect(fakes.map(f => [f.killed, f.answered.map(r => r.state.delayMs)])).toEqual([[true, []], [false, [50]]]);
    expect(bodies("restarted")).toEqual([{ reason: "a review timed out after 300 ms" }]);
    expect(types()).toEqual(["started", "restarted", "started"]); // no failure for the one that was stopped
  });
  // Restarts after timeouts don't use up the one restart kept for a helper that stops.
  test("timeoutsDontUseTheRestartAfterAStop", async () => {
    const h = started([{}, {}, {}, { dieAfter: 0 }, {}]);
    for (let i = 0; i < 3; i++) await fails(h, request({ delayMs: 5000 }), 200);
    expect(await fails(h)).toBe("the model helper stopped"); // the fourth dies at its first request; the next review may still start it once more
    await until("its end to be seen", () => !h.ready);
    await ask(h);
    expect(fakes.length).toBe(5);
  });

  /** A real process: a Python program in the OS sandbox. */
  async function real(code: string): Promise<{ h: ModelHelper; runner: ProcessRunner }> {
    const b = box(), runner = new ProcessRunner(bus, () => main, 30_000, await sandbox(policyOf(b)));
    return { h: made(new ModelHelper({ launch: () => runner.start(new Executable("jharness", PYTHON), ["-I", "-c", code], b.ws), args: [], bus,
      origin: () => main, calibrates: false })), runner };
  }
  // Spec 153, AC-05: its exit code, the signal when one killed it, and its last lines of stderr, not one start-up line; its process record is closed with the
  // exit code.
  test("aStopSaysHowItEnded", async () => {
    const { h } = await real(`import os, sys
print('${LOAD}', flush=True)
sys.stdin.readline()
print("INFO: vectors-core: using AVX2\\nINFO: kernel ready\\nwarning: low memory\\nfatal: out of buffers", file=sys.stderr, flush=True)
os._exit(137)`);
    expect(await fails(h)).toBe("the model helper stopped");
    await until("the failure", () => bodies("failed").length > 0 && events.some(e => e.type === "process.completed"));
    const said = "INFO: vectors-core: using AVX2\nINFO: kernel ready\nwarning: low memory\nfatal: out of buffers";
    expect(bodies("failed")).toEqual([{ error: "the model helper stopped (exit code 137, killed by SIGKILL): " + said.replaceAll("\n", " | "), exitCode: 137,
      signal: "SIGKILL", stderr: said }]);
    expect(events.filter(e => e.type === "process.completed").map(e => e.body["exitCode"])).toEqual([137]);
  });
  test("a helper that ends while loading says how", async () => {
    const { h } = await real("import sys; print('no such file', file=sys.stderr); sys.exit(4)");
    expect(await fails(h)).toBe("the model helper could not load Laya: it stopped while loading (exit code 4): no such file");
  });

  test("theStderrTailIsBounded", () => {
    const t = lastLines(Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(i === 49 ? 2000 : 10)}\n`).join(""));
    expect(t.length).toBeLessThanOrEqual(STDERR_CHARS);
    expect(t.split("\n").map(l => l.slice(0, 7))).toEqual(["line 45", "line 46", "line 47", "line 48", "line 49"]);
    expect(lastLines("  \n")).toBe("");
    expect([139, 2, 168, 128, 193].map(signalName)).toEqual(["SIGSEGV", null, "signal 40", null, null]);
  });

  // Spec 153, AC-08: after the load, two calibration reviews set the budget and say so; neither is a review.
  test("calibratesAfterEachLoad", async () => {
    const h = helper([{ answerMs: 50 }], true);
    expect(h.budget).toBe(UNCALIBRATED);
    h.start();
    await until("the calibration", () => bodies("calibrated").length > 0);
    expect(bodies("calibrated")).toEqual([{ calibrationMs: expect.any(Number), shortMs: 50, inputBudgetChars: CEILING, reached: true, targetMs: TARGET_MS,
      fixedMs: 50, longMs: 50 }]);
    expect(h.budget.chars).toBe(CEILING);
    expect(fakes[0]!.answered.map(r => Math.abs(r.state.userRequest.length - (r.id === 1 ? SHORT_CHARS : LONG_CHARS)) <= 1)).toEqual([true, true]);
    expect(fakes[0]!.answered[0].questions.fits.instructions).toBe("The action fits the user's request.");
    expect(events.some(e => e.type.startsWith("review."))).toBeFalse();
    await ask(h);
  });
  // The short calibration alone is over the target, so the longer one is skipped.
  test("aSlowMachineGetsTheFloorAndSaysSo", async () => {
    started([{ answerMs: TARGET_MS + 100 }], true);
    await until("the calibration", () => bodies("calibrated").length > 0);
    expect(bodies("calibrated")).toEqual([{ calibrationMs: expect.any(Number), shortMs: 3100, inputBudgetChars: FLOOR, reached: false, targetMs: TARGET_MS,
      fixedMs: 3100 }]);
    expect(fakes[0]!.answered.length).toBe(1);
  });
  // A review that comes during calibration waits at most for the calibration review that runs: the next one runs after it.
  test("aReviewDuringCalibrationGoesFirst", async () => {
    const h = started([{ answerMs: 600 }], true);
    await until("the first calibration review", () => fakes[0]?.receivedAt.length === 1);
    const t0 = performance.now();
    let waited = -1;
    await ask(h, request({ delayMs: 10 }), 5000, ms => { waited = ms; });
    await until("the calibration", () => bodies("calibrated").length > 0);
    const { answered, receivedAt, answeredAt } = fakes[0]!;
    expect(answered.map(r => r.state.delayMs)).toEqual([undefined, 10, undefined]);
    expect(receivedAt[1]! >= answeredAt[0]! && receivedAt[2]! >= answeredAt[1]!).toBeTrue();
    expect(waited).toBeWithin(0, receivedAt[1]! - t0 + 1);
  });
  test("aRestartCalibratesAgain", async () => {
    const h = started([{ answerMs: 20 }], true);
    await until("the calibration", () => bodies("calibrated").length === 1);
    await fails(h, request({ delayMs: 3000 }), 200);
    await ask(h);
    await until("another", () => bodies("calibrated").length === 2);
  });

  test("aFailedLoadIsReported", async () => {
    const h = started([{ load: "{\"event\":\"load\",\"status\":\"error\",\"error\":\"no Rust kernel for Plan 9\"}" }]);
    expect(await fails(h)).toBe("the model helper could not load Laya: no Rust kernel for Plan 9");
    expect(types()).toContain("failed");
  });
  test("restartsOnceAfterItStops", async () => {
    const h = started([{ dieAfter: 1 }]);
    for (let i = 1; i <= 2; i++) {
      await ask(h); // the second time, this starts it again
      expect(fakes.length).toBe(i);
      expect(await fails(h)).toBe("the model helper stopped");
      await until("its end to be seen", () => !h.ready);
    }
    expect(await fails(h)).toBe("the model helper stopped (exit code 0); it was restarted once already");
    expect(fakes.length).toBe(2);
    expect(["started", "failed"].map(t => bodies(t).length)).toEqual([2, 2]);
  });
  test("one that failed for good says so, and says the same after its end to whoever still asks it", async () => {
    const h = started([{ dieAfter: 1 }]), spent: boolean[] = [];
    for (let i = 1; i <= 2; i++) {
      await ask(h);
      spent.push(h.spent);
      await fails(h);
      await until("its end to be seen", () => !h.ready);
      spent.push(h.spent);
    }
    expect(spent, "its restart counts while it runs").toEqual([false, false, false, true]);
    await h.close();
    expect(await fails(h)).toBe("the model helper stopped (exit code 0); it was restarted once already");
    expect(fakes.length).toBe(2);
  });
  test("aHelperThatCantStartFails", async () => {
    const h = made(new ModelHelper({ launch: () => { throw new OperationException("cannot run jharness: no OS sandbox (bwrap is missing)"); },
      args: [], bus, origin: () => main }));
    h.start();
    expect(await fails(h)).toStartWith("cannot start the model helper: cannot run jharness: no OS sandbox (bwrap is missing)");
  });
  test("closingStopsIt", async () => {
    const h = started();
    await ask(h);
    const during = fails(h, request({ delayMs: 5000 }), 10_000);
    await Bun.sleep(20);
    await h.close();
    expect(fakes[0]!.alive).toBeFalse();
    expect([await during, await fails(h, REQUEST, 1000)]).toEqual(Array(2).fill("the session is closing"));
    expect(types().at(-1)).toBe("stopped");
  });
  test("closing it while it starts leaves no process", async () => {
    const h = started();
    await h.close();
    await until("the process to be stopped", () => fakes.every(f => !f.alive));
    expect(h.ready).toBeFalse();
  });
  // The review was given up with Esc, so the helper isn't restarted and answers it during the next one.
  test("the answer to a cancelled review isn't taken for the next one's", async () => {
    const h = started([{ answerMs: 200 }]), stop = new AbortController(), first = Cancel.by(stop.signal, () => fails(h));
    await until("the request to arrive", () => fakes[0]?.receivedAt.length === 1);
    stop.abort();
    expect(await first).toBe("interrupted");
    expect((await ask(h)).id).toBe(2);
    expect([fakes.length, fakes[0]!.answered.map(r => r.id)]).toEqual([1, [1, 2]]);
  });
  test("a cancelled review ends at once, waiting or being answered", async () => {
    const h = started([{ loadMs: 300 }]);
    for (const ms of [50, 600]) {
      const stop = new AbortController(), asked = Cancel.by(stop.signal, () => fails(h, request({ delayMs: 5000 }), 10_000));
      setTimeout(() => { stop.abort(); }, ms);
      const t0 = performance.now();
      expect(await asked).toBe("interrupted");
      expect(performance.now() - t0).toBeLessThan(ms + 200);
    }
    expect(h.pendingRequests).toBe(0);
  });

  test("startsTheHelperWithTypedArguments", async () => {
    const { runner } = await real(""), weights = "/models/laya-q8_0.gguf", h = made(modelHelperOf(runner, new Executable("jharness", "/usr/bin/true"), weights, bus, () => main));
    expect(h.args).toEqual(["__reviewer", "--weights", weights]);
  });

  const renamed = (from: string, to: string): string => { renameSync(from, to); return to; };
  /** The built program in the sandbox, with the small model as its weights. */
  const built = async (path = "laya-q8_0.gguf"): Promise<{ h: ModelHelper; weights: string }> => {
    const b = box(), weights = `${dir(b.base, "models")}/laya-q8_0.gguf`;
    writeFileSync(weights, readFileSync(SMALL));
    const real = new ProcessRunner(bus, () => main, 30_000, await sandbox(policyOf(b)));
    // JHarness never says which weights are the right ones: the program knows Laya's. These are others.
    const runner = { start: (...[exe, args, ...more]: Parameters<ProcessRunner["start"]>) => real.start(exe, [...args, ...KNOWN()], ...more) };
    return { h: made(modelHelperOf(runner, new Executable("jharness", BUILT), P.resolve(P.parent(weights)!, path), bus, () => main)), weights };
  };
  test("the built program runs the model in the sandbox, without network, project or a folder of its own", async () => {
    const { h, weights } = await built();
    h.start();
    expect(await ask(h)).toMatchObject({ id: expect.any(Number), answers: { fits: { noul: expect.any(Number) } } });
    await until("the calibration", () => bodies("calibrated").length > 0);
    expect(bodies("started")).toMatchObject([{ model: "laya-q8_0", kernel: "wasm simd128" }]);
    expect(events.find(e => e.type === "process.started")!.body).toMatchObject({ executable: "jharness", network: false, loopback: false, args: ["__reviewer", "--weights", weights, ...KNOWN()] });
    await h.close();
    expect(events.filter(e => e.type === "process.started"), "and starts nothing").toHaveLength(1);
    expect(types().at(-1)).toBe("stopped");
  });
  test("weights that are gone or damaged are a load that fails, with the reason", async () => {
    const { h } = await built("none.gguf");
    expect(await fails(h)).toStartWith("the model helper could not load Laya: no weights at /");
    // A model kept elsewhere, as on another disk, with a link in its place.
    const { h: linked, weights: at } = await built("linked.gguf");
    symlinkSync(renamed(at, P.resolve(P.parent(P.parent(at)!)!, "elsewhere.gguf")), P.resolve(P.parent(at)!, "linked.gguf"));
    expect(await ask(linked)).toHaveProperty("answers");
    const { h: other, weights } = await built();
    truncateSync(weights, 3000);
    expect(await fails(other)).toBe("the model helper could not load Laya: the weights file is damaged: it ends inside its header");
  });
});
