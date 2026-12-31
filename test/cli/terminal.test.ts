// The terminal: its keys and the Esc watcher, its output, the rows at the bottom, lines above the prompt, and questions that are answered from elsewhere.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AboveWriter, Speaker } from "../../src/cli/abovewriter.ts";
import { Display } from "../../src/cli/display.ts";
import { DRAIN_MAX_MS, DRAIN_MS, EscWatcher, keep } from "../../src/cli/escwatcher.ts";
import { EOF, KeyInput } from "../../src/cli/keys.ts";
import { LIMIT, Outbox } from "../../src/cli/terminal.ts";
import type { Fields } from "../../src/events/json.ts";
import type { Operation } from "../../src/security/operation.ts";
import type { Reply } from "../../src/security/permissions.ts";
import { js } from "../agent/opened.ts";
import { cleanUp, Gen, temp } from "../support/help.ts";
import { SimClock, type Task } from "../support/simclock.ts";
import { until } from "../support/until.ts";
import { Vt } from "../support/vt.ts";
import { Fake, plain, times, Ui, wait } from "./ui.ts";

afterEach(cleanUp);
const SEED = Number(process.env["JHARNESS_SEED"] ?? 1212);

describe("the keys of a program that ends", () => {
  test("a key in the same moment is no key, and the read ends", async () => {
    for (const read of [(i: KeyInput) => i.read(), (i: KeyInput) => i.peek(), (i: KeyInput) => i.read(60_000)]) {
      const input = new KeyInput(), said = read(input);
      input.type("y");
      input.stop();
      expect(await said).toBe(EOF);
      expect(await input.read()).toBe(EOF);
    }
  });
});

describe("EscWatcherTest", () => {
  const watching = (whileStopping = false): { input: KeyInput; w: EscWatcher; escs: () => number; handed: string[] } => {
    const input = new KeyInput(), handed: string[] = [];
    let n = 0;
    return { input, w: new EscWatcher(input, () => { n++; }, k => { handed.push(k); }, { whileStopping }), escs: () => n, handed };
  };
  test("keepsTheKeysThatAreNotEsc", async () => {
    const { input, w, escs, handed } = watching();
    input.type("ab\x1b[Acd\x7f\x04e\r");
    await Bun.sleep(5);
    input.type("\x1b");
    await until("the Esc", () => escs() === 1);
    await w.close();
    expect(handed, "once; Ctrl-D and the arrow's [A are not kept").toEqual(["abcd\x7fe\r"]);
  });
  test("anArrowOrAltKeyIsNotAnEsc", async () => {
    const { input, w, escs, handed } = watching(true);
    input.type("\x1b[A\x1bOB\x1bbx");
    await Bun.sleep(30);
    expect(escs(), "an arrow or an Alt key").toBe(0);
    input.type("\x1b");
    await until("the lone Esc", () => escs() === 1);
    await w.close();
    expect(handed).toEqual(["x"]);
  });
  test("anArrowWhileStoppingIsNotAnEsc", async () => {
    const { input, w, escs, handed } = watching(true);
    input.type("\x1b[Ay");
    await w.close();
    expect(handed).toEqual(["y"]);
    expect(escs()).toBe(0);
  });
  test("aPauseTakesWhatWasTypedBefore", async () => {
    const { input, w, handed } = watching();
    input.type("draft");
    await w.pause();
    input.type("y\r");
    // The question reads its own keys; the watcher doesn't compete for them.
    expect([await input.read(1000), await input.read(1000)]).toEqual(["y".charCodeAt(0), 13]);
    w.resume();
    input.type(" two");
    await Bun.sleep(5);
    await w.close();
    expect(handed).toEqual(["draft two"]);
  });
  test("a paste that a pause comes into is taken whole, and none of it is left for the question", async () => {
    const { input, w, escs, handed } = watching();
    input.type("a\x1b[200~one\r");
    await Bun.sleep(5);
    const paused = w.pause();
    await Bun.sleep(300);
    input.type("y\r\x1b[Atwo\x1b[201~b");
    await paused;
    expect(input.takeAll()).toBe("");
    await w.close();
    expect(handed).toEqual(["aone\ry\r[Atwob"]);
    expect(escs()).toBe(0);
  });
  test("nothingTypedHandsNothing", async () => {
    const { w, handed } = watching();
    await w.close();
    expect(handed).toEqual([]);
  });
  test("keepsTextNotControlKeys", () => {
    for (const c of ["a", "\r", "\x7f", "é"]) expect(keep(c.codePointAt(0)!)).toBe(true);
    // Ctrl-D would end the prompt it is typed into.
    for (const k of [4, 3, 27]) expect(keep(k)).toBe(false);
  });
});

/** The Esc watcher on a simulated clock: whether a byte came soon enough after an Esc is decided by the script alone. */
describe("EscWatcherSimTest", () => {
  const D = DRAIN_MS;
  interface Arrival { readonly at: number; readonly keys: string }
  interface Outcome { escs: number[]; kept: string }
  /** The watcher as a model: after an Esc it waits D ms for the next byte, which makes it a sequence; with none, the Esc acts at that time. */
  function model(script: readonly Arrival[]): Outcome {
    const keys = script.flatMap(a => [...a.keys].map(c => ({ at: a.at, c }))), escs: number[] = [];
    let t = 0, kept = "", i = 0;
    /** The next byte when it comes within the window, else null after waiting for it. */
    const next = (): string | null => {
      const k = keys[i];
      if (!k || k.at >= t + D) { t += D; return null; }
      t = Math.max(t, k.at);
      i++;
      return k.c;
    };
    while (i < keys.length) {
      const { at, c } = keys[i++]!;
      t = Math.max(t, at);
      if (c !== "\x1b") { if (keep(c.charCodeAt(0))) kept += c; continue; }
      const n = next();
      if (n === null) escs.push(t);
      // At most 32 bytes: a longer run ends the sequence there, and its next bytes are keys.
      else if (n === "[") for (let k = 0; k < 32; k++) { const x = next(); if (x === null || x >= "@" && x <= "~") break; }
      else if (n === "O") next();
    }
    return { escs, kept };
  }
  class Sim {
    readonly clock = new SimClock();
    readonly input = new KeyInput(this.clock);
    readonly escs: number[] = [];
    readonly handed: string[] = [];
    w!: EscWatcher;
    readonly reading: Task;
    constructor(whileStopping = false) {
      this.reading = this.clock.task("esc-watcher", async () => {
        this.w = new EscWatcher(this.input, () => { this.escs.push(this.clock.elapsed); }, k => { this.handed.push(k); }, { whileStopping, clock: this.clock });
      });
    }
    async close(): Promise<void> {
      const closing = this.clock.task("close", () => this.w.close());
      await this.clock.runUntil("the watcher to stop", () => !closing.alive);
    }
    get kept(): string { expect(this.handed.length, "handed once").toBeLessThan(2); return this.handed[0] ?? ""; }
  }
  async function run(script: readonly Arrival[]): Promise<Outcome> {
    const s = new Sim();
    let last = 0;
    for (const { at, keys } of script) { await s.clock.stepTo(at); s.input.type(keys); last = at; }
    // Long enough for every wait after the last key to end.
    await s.clock.stepTo(last + 40 * D);
    await s.close();
    return { escs: s.escs, kept: s.kept };
  }
  function script(g: Gen): Arrival[] {
    const gaps = [0, 1, D / 2, D - 1, D, D + 1, 5 * D, 15 * D], out: Arrival[] = [];
    // The start of a paste isn't among them: it takes what follows. "[2@" ends on the lowest final byte; the last runs past the 32 bytes that a sequence may
    // take, so its tail is text.
    const rests = ["[A", "[1;5C", "OB", "b", "[201~", "[2@", "[1;".repeat(20) + "m"];
    let t = 0;
    const add = (keys: string): void => { out.push({ at: t, keys }); }, gap = (): void => { t += g.of(gaps); };
    for (let k = 1 + g.below(24); k > 0; k--) {
      gap();
      switch (g.below(6)) {
        case 0: case 1: add(String.fromCharCode(97 + g.below(26))); break;
        case 2: add(g.of(["\r", "\x04", "\x7f", "\t"])); break;
        case 3: add("\x1b"); break;
        default: {
          const rest = g.of(rests);
          switch (g.below(3)) {
            case 0: add("\x1b" + rest); break;
            case 1: add("\x1b"); gap(); add(rest); break;
            default: add("\x1b"); for (const c of rest) { gap(); add(c); }
          }
        }
      }
    }
    return out;
  }
  test("seededScriptsMatchTheModel", async () => {
    for (let k = 0; k < 120; k++) {
      const s = script(new Gen(SEED + 183 * k));
      expect(await run(s), `seed ${SEED}, script ${k}: ${JSON.stringify(s)}`).toEqual(model(s));
    }
  });
  test("theSameScriptRunsTheSameWayEveryTime", async () => {
    const s = script(new Gen(SEED)), first = await run(s);
    for (let k = 0; k < 10; k++) expect(await run(s)).toEqual(first);
  });
  test("aByteRightBehindAnEscIsASequenceUpToTheWindowExactly", async () => {
    expect(await run([{ at: 0, keys: "\x1b" }, { at: D - 1, keys: "[A" }]), "within the window").toEqual({ escs: [], kept: "" });
    expect(await run([{ at: 0, keys: "\x1b" }, { at: D, keys: "[A" }]), "a lone Esc, then text").toEqual({ escs: [D], kept: "[A" });
  });
  test("aPauseAgainstAKeyHeldDownEndsAtItsBound", async () => {
    const s = new Sim();
    let asking: Task | null = null, returned = -1, typed = 0;
    for (let t = 0; t <= 1000 && returned < 0; t += D / 2) {
      await s.clock.stepTo(t);
      if (t === 50) asking = s.clock.task("question", async () => { await s.w.pause(); returned = s.clock.elapsed; });
      if (asking) await s.clock.awaitQuiet();
      if (returned >= 0) break;
      s.input.type("x");
      typed++;
    }
    expect(returned).toBeGreaterThanOrEqual(50 + DRAIN_MAX_MS);
    expect(returned).toBeLessThanOrEqual(50 + DRAIN_MAX_MS + D);
    s.input.type("xx");
    const question = s.input.takeAll();
    expect(question, "the keys typed after the drain's bound are the question's").toEndWith("xx");
    s.w.resume();
    await s.close();
    expect(s.kept.length + question.length, "every key went to the drain or stayed for the question").toBe(typed + 2);
  });
  test("anEscTheDrainTakesDoesNotAct", async () => {
    const s = new Sim();
    await s.clock.awaitQuiet();
    s.input.type("a\x1b");
    const asking = s.clock.task("question", () => s.w.pause());
    await s.clock.runUntil("the pause to return", () => !asking.alive);
    s.input.type("b");
    expect(s.input.takeAll(), "a key typed after the pause is the question's").toBe("b");
    s.w.resume();
    await s.close();
    expect(s.escs, "the drained Esc acted").toEqual([]);
    expect(s.kept, "the text before the Esc is kept").toBe("a");
  });
  test("anEscWhileStoppingActsOnlyWhenAsked", async () => {
    for (const whileStopping of [false, true]) {
      const s = new Sim(whileStopping);
      s.input.type("ok");
      await s.clock.awaitQuiet();
      const closing = s.clock.task("close", () => s.w.close());
      s.input.type("\x1b");
      await s.clock.runUntil("the watcher to stop", () => !closing.alive);
      expect(s.escs).toEqual(whileStopping ? [D] : []);
      expect(s.kept).toBe("ok");
    }
  });
});

describe("AboveWriterTest", () => {
  const written = (): { w: AboveWriter; text: () => string } => { let t = ""; return { w: new AboveWriter(s => { t += s; }, null), text: () => t }; };
  const above = (): { w: AboveWriter; text: () => string; direct: () => string } => {
    let t = "", d = "";
    return { w: new AboveWriter(s => { d += s; }, { reading: false, printAbove: s => { t += s; } }), text: () => t, direct: () => d };
  };
  test("otherThreadsWaitWhileAQuestionIsShown", () => {
    const { w, text } = written(), question = "Allow writeFile: write a.txt?\n[y] once  [a] always  [n] no: ";
    w.hold();
    Speaker.as("main-turn", () => { w.write("main turn line\n"); w.write("partial"); });
    w.write(question);
    expect(text(), "nothing in between").toBe(question);
    w.write("y\n");
    w.release();
    expect(text()).toBe(question + "y\nmain turn line\npartial");
    w.write("after\n");
    expect(text(), "released").toEndWith("after\n");
  });
  test("aTurnsEndEndsEveryThreadsPartialLine", () => {
    const { w, text, direct } = above();
    w.above(true);
    Speaker.as("sub-4", () => w.write("Once sub-4 reports, I can"));
    w.write("main's own partial");
    w.endLines();
    expect(text()).toContain("Once sub-4 reports, I can\n");
    expect(text()).toContain("main's own partial\n");
    w.above(false);
    w.write("> ");
    expect(direct(), "nothing left behind lands on the input line").toBe("> ");
  });
  test("theRuleGoesBeforeTheFirstTextOnly", () => {
    const { w, text } = written();
    w.ruleBeforeNext("----");
    expect(text(), "nothing shows until text comes").toBe("");
    for (const s of ["The answer", " is here.\n", "More.\n"]) w.write(s);
    expect(text()).toBe("----\nThe answer is here.\nMore.\n");
    expect(w.ruleWaits).toBe(false);
  });
  test("aboveThePromptTheRuleIsTheFirstLine", () => {
    const { w, text } = above();
    w.above(true);
    w.ruleBeforeNext("----");
    w.write("partial");
    expect(w.ruleWaits, "a partial line doesn't take the rule yet").toBe(true);
    w.write(" reply\nsecond\n");
    expect(text()).toBe("----\npartial reply\nsecond\n");
    w.ruleBeforeNext("====");
    w.write("\n");
    expect(text(), "an empty line is one too").toEndWith("second\n====\n\n");
  });
  test("aDroppedRuleNeverShows", () => {
    const { w, text } = written();
    w.ruleBeforeNext("old");
    w.ruleBeforeNext("new");
    w.write("x\n");
    w.ruleBeforeNext("----");
    w.dropRule();
    w.write("y\n");
    expect(text()).toBe("new\nx\ny\n");
  });
});

/** A terminal that takes nothing until `open`, like a paused SSH session. */
class Stalled {
  open = false;
  got = "";
  readonly put = (b: Uint8Array): number => { if (!this.open) return 0; this.got += Buffer.from(b).toString(); return b.length; };
}
const PTY = "import fcntl, os, pty, struct, sys, termios\npid, fd = pty.fork()\nif pid == 0:\n    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', " +
  "24, 80, 0, 0))\n    os.execvp(sys.argv[1], sys.argv[1:])\n" +
  "while True:\n    try:\n        b = os.read(fd, 65536)\n    except OSError:\n        break\n    if not b:\n        break\n    os.write(1, " +
    "b)\nos.waitpid(pid, 0)";
/** Runs terminal-child.ts on a real terminal, whose output stays in a pipe until it is read. */
function child(how: string): { file: string; reader: (signal: "SIGSTOP" | "SIGCONT") => void; note: () => string; output: ReadableStream<Uint8Array>;
  [Symbol.asyncDispose](): Promise<void> } {
  const file = join(temp(), "result.txt"), p = Bun.spawn(["python3", "-I", "-c", PTY, process.execPath, join(import.meta.dir, "terminal-child.ts"), file, how],
    { env: { PATH: process.env["PATH"], TERM: "xterm-256color", LANG: "C.UTF-8" }, stdout: "pipe", stderr: "inherit" });
  return { file, reader: signal => { process.kill(p.pid, signal); }, note: () => existsSync(file) ? readFileSync(file, "utf8") : "", output: p.stdout,
    async [Symbol.asyncDispose]() { p.kill("SIGKILL"); await p.exited; } };
}

describe("BufferedTerminalTest", () => {
  test("theSystemTerminalOnAStalledPtyDoesNotStallTheAgent", async () => {
    // What reads the terminal is stopped, so once it is full, nothing takes more.
    await using c = child("stalled");
    await until("the program", () => c.note().includes("terminal live"), 30_000);
    c.reader("SIGSTOP");
    writeFileSync(c.file + ".go", "");
    await until("the agent's writes to return", () => c.note().includes("wrote "), 30_000);
    expect(c.note()).toContain("terminal live");
    expect(Number(/wrote (\d+)/.exec(c.note())![1])).toBeLessThan(5000);
    expect(c.note()).not.toContain("drained");
    c.reader("SIGCONT");
    const text = await new Response(c.output).text(), numbers = [...text.matchAll(/line (\d{4}) /g)].map(m => Number(m[1]));
    expect(numbers, "every line arrives, in order").toEqual([...Array(2048).keys()]);
    expect(c.note()).toContain("drained");
  }, 60_000);
  test("closingWithTheStatusOpenIsQuiet", async () => {
    await using c = child("closing");
    const text = await new Response(c.output).text();
    expect(c.note()).toBe("terminal live\nquiet\n");
    expect(text).toContain("a row");
    expect(text).not.toContain("after the end");
  }, 30_000);
  test("whileTheProgramStopsNothingReachesTheShellsTerminal", async () => {
    await using c = child("stopping");
    const text = await new Response(c.output).text(), before = text.slice(0, text.indexOf("<stopped>"));
    expect(before, "it stopped").not.toBe("");
    expect(before.slice(before.lastIndexOf("\x1b[>4m")), "nothing after the terminal was given back").toBe("\x1b[>4m");
    const { wrote, ...said } = Object.fromEntries(c.note().trim().split("\n").map(l => l.split(/: | (?=\d|live)/)));
    expect(said).toEqual({ terminal: "live", "raw while it stops": "false", "shown while it stops": "false", "raw afterwards": "true", "shown afterwards": "true" });
    expect([...text.matchAll(/tick (\d+);/g)].map(m => Number(m[1])), "all of it comes later, in order").toEqual([...Array(Number(wrote)).keys()]);
    expect(text, "also when the program ends while it stops").toContain("last words");
  }, 30_000);
  test("writesReturnWhileTheTerminalIsStalledAndArriveInOrderAfter", async () => {
    const s = new Stalled(), out = new Outbox(s.put, LIMIT), start = performance.now(), want = Array.from({ length: 1000 }, (_, i) => `line ${i}\n`);
    for (const l of want) out.write(l);
    await Bun.sleep(5);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(s.got).toBe("");
    s.open = true;
    expect(await out.flushed(5000)).toBe(true);
    expect(s.got).toBe(want.join(""));
  });
  test("aFullBufferDropsWholeWritesAndSaysSoOnce", async () => {
    const s = new Stalled(), out = new Outbox(s.put, 100);
    out.write("kept 1\n");
    await Bun.sleep(1);
    for (let i = 0; i < 50; i++) out.write(`filler ${i}\n`);
    expect(out.dropped).toBeGreaterThan(0);
    s.open = true;
    await until("the notice", () => s.got.includes("the terminal stopped reading"));
    out.write("after\n");
    await out.flushed(1000);
    expect(s.got).toStartWith("kept 1\n");
    expect(times(s.got, "the terminal stopped reading")).toBe(1);
    expect(s.got.indexOf("after\n")).toBeGreaterThan(s.got.indexOf("stopped reading"));
    expect(s.got).toContain("jharness log shows every event");
  });
  test("aTurnFinishesWhileTheTerminalIsStalled", async () => {
    const s = new Stalled(), out = new Outbox(s.put), u = new Ui({ input: "go\n/exit\n" });
    u.term.onWrite = text => out.write(text);
    await u.run({ settings: '{"permissions": {"mode": "auto"}}', replies: [js("api.writeFile('a.txt', 'x'.repeat(10))"), "Done."] });
    expect(existsSync(join(u.opened.root, "a.txt")), "the turn finished while the terminal read nothing").toBe(true);
    expect(s.got).toBe("");
    s.open = true;
    await out.flushed(5000);
    expect(s.got).toContain("a.txt");
  });
});

describe("StatusAreaTest", () => {
  const COLUMNS = 40, ROWS = 12;
  const area = (): { d: Display; clear: () => void; bottom: (n: number) => string[] } => {
    const t = new Fake(false, { columns: COLUMNS, rows: ROWS }), d = new Display(t);
    for (let i = 0; i < ROWS + 3; i++) t.write(`output ${i}\r\n`);
    return { d, clear: () => { t.write("\x1b[H\x1b[2J"); d.cleared(); }, bottom: n => Vt.play(COLUMNS, ROWS, t.text).lines.slice(ROWS - n) };
  };
  test("aRowComingUnderAnUnchangedOneLeavesNoBlankRow", () => {
    const { d, bottom } = area(), alpha = "alpha · alpha ready", bravo = "bravo · bravo ready";
    for (const rows of [["status"], [alpha, "status"], [alpha, bravo, "status"]]) d.status(rows);
    expect(bottom(3)).toEqual([alpha, bravo, "status"]);
    // The waiting line comes under both plugin rows as a turn starts, and goes again.
    d.status([alpha, bravo, "⠋ waiting", "status"]);
    expect(bottom(4)).toEqual([alpha, bravo, "⠋ waiting", "status"]);
    d.status(["alpha · runs 1", bravo, "status"]);
    expect(bottom(4), "shrinking clears the row given back").toEqual(["", "alpha · runs 1", bravo, "status"]);
  });
  test("rowsDrawnBeforeTheScreenIsClearedAreDrawnAgain", () => {
    const { d, clear, bottom } = area(), rows = ["alpha · alpha ready", "status"];
    d.status(rows);
    clear();
    d.status(rows);
    expect(bottom(2)).toEqual(rows);
  });
  test("anyMixOfUpdatesShowsTheLastRows", () => {
    const { d, clear, bottom } = area(), g = new Gen(SEED + 151);
    const pool = ["alpha · alpha ready", "alpha · runs 1", "bravo · bravo ready", "+2 more · /plugins", "⠋ waiting", "⠙ waiting", "1 question waiting"];
    for (let step = 0; step < 400; step++) {
      const want = [...Array.from({ length: g.below(5) }, () => g.of(pool)), "status " + g.below(3)];
      if (g.below(25) === 0) clear();
      d.status(want);
      expect(bottom(want.length), "step " + step).toEqual(want);
    }
  });
});

describe("TuiReaderTest", () => {
  test("rowsDrawnBetweenReadsAreThePromptsStartingPoint", async () => {
    const u = new Ui({ columns: 80, rows: 24 }), { reader } = u.tui;
    u.term.write("\r\n\r\n\r\n");
    u.term.input.type("a\rb\r");
    reader.display.status(["status"]);
    expect(await reader.readLine(() => "FIRST\n> ")).toMatchObject({ line: "a" });
    // Between two reads the rows grow by the waiting line, as when a turn starts.
    reader.display.status(["waiting", "status"]);
    expect(await reader.readLine(() => "SECOND\n> ")).toMatchObject({ line: "b" });
    const { lines } = u.vt;
    expect(lines.filter(l => l !== ""), "the prompt is drawn once, from where the cursor is").toEqual(["FIRST", "> a", "SECOND", "> b", "waiting", "status"]);
  });
});

/** Every answer claims its question once, from the terminal or the browser; the first wins, and a later one is told who answered and how. */
describe("AnswerOnceTest", () => {
  const write = (path: string): Operation => ({ api: "writeFile", kind: "write", summary: path, detail: {} });
  const asking = (path: string): { u: Ui; asked: Promise<Reply> } => { const u = new Ui({ input: "", open: true }); u.tui.prompter.enter();
    return { u, asked: u.tui.prompter.ask(write(path)) }; };
  const inTerminal = async (u: Ui): Promise<number> => { await until("a question asked in the terminal", () => u.tui.prompter.waiting().some(w => w.asking) &&
    u.tui.reader.reading); return u.tui.prompter.waiting()[0]!.id; };
  test("theTerminalsLineAfterTheBrowsersAnswerChangesNothing", async () => {
    const { u, asked } = asking("a.txt"), id = await inTerminal(u);
    // Enter was already on its way when the browser's answer came.
    u.tui.prompter.answer(id, "deny");
    u.term.input.type("y\n");
    expect(await asked).toEqual({ answer: "deny", by: "browser" });
    expect(u.screen).toContain("Answered in the browser: writeFile: no");
  });
  test("aBrowsersAnswerAfterTheTerminalsIsToldWhoAnswered", async () => {
    const { u, asked } = asking("b.txt"), id = await inTerminal(u);
    u.term.input.type("y\n");
    expect(await asked, "for permission.decided").toEqual({ answer: "once", by: "terminal" });
    expect(() => u.tui.prompter.answer(id, "deny")).toThrow("Already answered in the terminal: yes.");
  });
  test("twoBrowsersAnswerOnce", async () => {
    const u = new Ui({ input: "", open: true }), p = u.tui.prompter;
    p.enter();
    p.hold = true;
    const asked = p.ask(write("c.txt")), id = p.waiting()[0]!.id, said: string[] = [];
    let won = 0;
    for (const a of ["once", "deny", "once", "deny"] as const) try { p.answer(id, a); won++; } catch (e) { said.push((e as Error).message); }
    expect(await asked).toEqual({ answer: "once", by: "browser" });
    expect(won, "exactly one browser wins").toBe(1);
    expect(said).toEqual(Array(3).fill("Already answered in the browser: yes."));
    expect(p.waiting()).toEqual([]);
  });
  test("aClaimNeverWaitsForTheTerminal", async () => {
    const { u, asked } = asking("d.txt"), id = await inTerminal(u), p = u.tui.prompter;
    p.hold = true;
    const held = p.ask(write("e.txt")), heldId = p.waiting().find(w => !w.asking)!.id;
    p.answer(heldId, "once");
    // It had to wait for the one before it only to say that it was answered.
    p.answer(id, "once");
    expect((await held).answer).toBe("once");
    expect((await asked).answer).toBe("once");
  });
});

/** Text from the model, files, tools and servers never reaches the terminal as control sequences (spec 022). */
describe("TuiEscapeTest", () => {
  // A title change, a screen clear, a C1 CSI, a bidi override and a carriage return.
  const HOSTILE = "\x1b]0;pwned\x07\x1b[2J\x9b31m\u202eevil\rX", SHOWN = "\\e]0;pwned\\x07\\e[2J\\x9b31m\\u202eevilX";
  const JS = "\\u001b]0;pwned\\u0007\\u001b[2J\\u009b31m\\u202eevil\\rX";
  const noPayload = (raw: string): void => { const sc = raw.replace("\x1b[H\x1b[2J", ""); for (const s of ["\x1b]0;pwned", "\x1b[2J", "\x9b", "\u202e",
    "evil\rX"]) expect(sc).not.toContain(s); };
  test("aSessionsOutputIsEscaped", async () => {
    for (const color of [true, false]) {
      const root = join(temp(), `ws-${color}-\x1b[2J`);
      const u: Ui = new Ui(color ? { keys: ["go\r", () => u.screen.includes("Allow writeFile"), wait(100), "y\r", () => settled(), "/events all\r",
        "go again\r", () => settled(), "/exit\r"] }
        : { input: "go\ny\n/events all\ngo again\n/exit\n" }), settled = u.settled();
      const sc = await u.run({ root, settings: '{"ui":{"thinking":"show"}}',
        replies: [{ thinking: `idea ${HOSTILE}\n`, reply: `Reply ${HOSTILE}\n${js(`api.writeFile('a.txt', '${JS}')`)}` },
        { reply: "Done " + HOSTILE }, { reply: js(`throw new Error('${JS}')`) }, { reply: "After." }] });
      noPayload(u.term.text);
      for (const s of ["Reply " + SHOWN, "idea " + SHOWN, "Done " + SHOWN, "+" + SHOWN, `ws-${color}-\\e[2J`,
        "line 1: Error: " + SHOWN]) expect(sc).toContain(s);
      expect(plain(sc), "events shown inline").toContain("· [main] model.completed");
      if (color) expect(sc, "styling still works").toContain("\x1b[36m▸ step 1");
    }
  });
  test("eventsAndQuestionsAreEscaped", async () => {
    const u = new Ui();
    u.event("main", "file.changed", { path: "a.txt", diff: `+${HOSTILE}\n` });
    u.event("main", "loop.result", { step: 1, status: "error", error: HOSTILE });
    u.event("main", "model.retry", { provider: "p", model: "m", attempt: 2, attempts: 5, waitMs: 1000, reason: HOSTILE });
    u.tui.prompter.enter();
    const asked = u.tui.prompter.ask({ api: "http", kind: "write", summary: "POST " + HOSTILE, detail: { diff: "-" + HOSTILE } });
    await until("the question", () => u.tui.reader.reading);
    u.term.input.type("n\r");
    expect((await asked).answer).toBe("deny");
    noPayload(u.term.text);
    expect(u.plain).toContain("Allow http: POST " + SHOWN.replace("evil", "evil\\r") + "?");
    expect(u.screen, "the step line keeps its color").toContain("\x1b[31m▸ step 1: error");
  });
  test("aStoppedStepShowsNoEngineWords", () => {
    const u = new Ui();
    u.event("main", "loop.result", { step: 1, status: "cancelled", error: "Context execution was cancelled." });
    u.event("main", "loop.result", { step: 2, status: "cancelled", error: "stopped by the wall-clock watchdog after 60 s" });
    expect(u.screen).toContain("step 1: cancelled");
    expect(u.screen).not.toContain("Context execution was cancelled.");
    expect(u.screen, "a limit's words stay").toContain("stopped by the wall-clock watchdog after 60 s");
  });
  test("gitsConfigCheckReadsAsAnAnswerAtDetails", () => {
    const u = new Ui(), ran = (executable: string, args: string[] | null, exitCode: number, durationMs: number, output = ""): void => {
      if (args) u.event("main", "process.started", { executable, path: "/usr/bin/" + executable, args });
      u.event("main", "process.completed", { executable, exitCode, durationMs, timedOut: false, output });
    };
    u.tui.setEvents("details");
    ran("git", ["-c", "core.hooksPath=/dev/null", "config", "--show-scope", "--get-regexp", "^filter\\."], 1, 13);
    ran("git", ["-c", "core.fsmonitor=false", "status", "--porcelain"], 0, 14);
    ran("mvn", null, 1, 9, "BUILD FAILURE");
    for (const s of ["▸ git config: nothing found in 13 ms", "▸ git status exited 0 in 14 ms", "▸ mvn exited 1 in 9 ms"]) expect(u.plain).toContain(s);
    expect(u.plain).not.toContain("git exited 1");
  });

  // Spec 262, AC-02.
  type Ends = readonly (readonly [exitCode: number, ms: number, more?: Fields])[];
  const call = (u: Ui, agent: string, { lookup = "git add", status = "ok", ends = [[0, 20], [1, 5], [0, 30]], work = true }:
    { lookup?: string; status?: string; ends?: Ends; work?: boolean } = {}): void => {
    const ran = (args: string[], b: Fields): void => {
      const about = b["lookup"] === undefined ? {} : { lookup: b["lookup"] };
      u.event(agent, "process.started", { executable: "git", path: "/usr/bin/git", args: ["-c", "a=b", ...args], ...about });
      u.event(agent, "process.completed", { executable: "git", exitCode: 0, timedOut: false, output: "", ...b });
    };
    for (const [exitCode, durationMs, more] of ends) ran(["ls-files"], { exitCode, durationMs, lookup, ...more });
    if (work) ran(["update-index"], { durationMs: 7 });
    u.event(agent, "api.call", { api: "git", status, summary: "git add a.txt", lookup });
  };
  test("aCallsLookupsAreOneLine", () => {
    for (const events of ["details", "all"]) {
      const u = new Ui();
      u.tui.setEvents(events);
      call(u, "main");
      expect(times(u.plain, "ls-files"), events).toBe(0);
      expect(times(u.plain, "▸ git add: 3 checks, 55 ms\n"), events).toBe(1);
      expect(times(u.plain, "▸ git update-index exited 0 in 7 ms"), events).toBe(1);
      expect(u.plain.indexOf("3 checks"), events).toBeLessThan(u.plain.indexOf("▸ api git: git add a.txt"));
      // The next call starts at none; one that was refused before git ran has its line too.
      call(u, "main", { lookup: "git push", status: "denied", ends: [[128, 4, { output: "fatal: x" }]], work: false });
      expect(u.plain, events).toContain("▸ git push: 1 check, 4 ms, 1 failed\n");
      u.event("main", "api.call", { api: "git", status: "ok", summary: "git log", lookup: "git log" });
      expect(times(u.plain, " check"), events).toBe(2);
    }
  });
  test("lookupsShowNowhereAtFewerEvents", () => {
    for (const events of ["none", "steps"]) {
      const u = new Ui();
      u.tui.setEvents(events);
      call(u, "main");
      expect(u.plain, events).not.toMatch(/check|git/);
    }
  });
  test("eachAgentsLookupsAreItsOwn", () => {
    const u = new Ui();
    u.tui.setEvents("details");
    u.event("main", "process.completed", { executable: "git", exitCode: 0, durationMs: 1, timedOut: false, output: "", lookup: "git diff" });
    call(u, "sub-1");
    expect(u.plain, "a subagent that isn't followed").not.toContain("check");
    u.tui.setEvents("all");
    call(u, "sub-1");
    expect(u.plain).toContain("▸ [sub-1] git add: 3 checks, 55 ms");
    u.event("main", "api.call", { api: "git", status: "ok", summary: "git diff", lookup: "git diff" });
    expect(u.plain).toContain("▸ git diff: 1 check, 1 ms\n");
  });
  test("aCallThatGoesOnKeepsItsLookups", () => {
    const u = new Ui(), looked = (): void =>
      u.event("main", "process.completed", { executable: "git", exitCode: 0, durationMs: 5, timedOut: false, output: "", lookup: "git add" });
    u.tui.setEvents("details");
    looked();
    // Other calls end while its git goes on.
    u.event("main", "api.call", { api: "readFile", status: "ok", summary: "a.txt" });
    call(u, "main", { lookup: "git log" });
    expect(u.plain).not.toContain("git add: ");
    looked();
    u.event("main", "api.call", { api: "git", status: "ok", summary: "git add a.txt", lookup: "git add", late: true });
    expect(times(u.plain, "▸ git add: "), "one line").toBe(1);
    expect(u.plain).toContain("▸ git add: 2 checks, 10 ms\n");
  });
  test("aLookupThatWasStoppedDidNotFail", () => {
    const u = new Ui();
    u.tui.setEvents("details");
    call(u, "main", { ends: [[-1, 9, { cancelled: true }], [-1, 9, { timedOut: true }]], work: false });
    expect(u.plain).toContain("▸ git add: 2 checks, 18 ms, 1 failed\n");
  });
});
