// The interactive program: what it asks before a session, and the built one on a terminal of its own: signals, Ctrl-Z, a closed window, input that is no
// terminal.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventLine } from "../../src/cli/eventprinter.ts";
import { follow } from "../../src/cli/livefeed.ts";
import { textTable } from "../../src/cli/table.ts";
import { help } from "../../src/cli/options.ts";
import { cost, Usage, usageNotes, usageTable } from "../../src/cli/usage.ts";
import type { Event } from "../../src/events/bus.ts";
import { ENVELOPE } from "../../src/events/bus.ts";
import { LEVELS, levelOf, shows } from "../../src/events/eventlevel.ts";
import type { Fields } from "../../src/events/json.ts";
import { DEFAULTS, projectHashes, seed } from "../../src/process/tooldefinitions.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { EventFeed } from "../../src/web/eventfeed.ts";
import { js, open } from "../agent/opened.ts";
import { cleanUp, dir, file, MAC } from "../support/help.ts";
import { letGo, looks, runsUntilLetGo } from "../support/agentwaits.ts";
import { until } from "../support/until.ts";
import { Vt } from "../support/vt.ts";
import { Cli } from "./help.ts";
import { Fake, plain } from "./ui.ts";
import type { Program } from "../../src/cli/program.ts";

afterEach(cleanUp);
/** Runs the UI on a dumb terminal that is given these lines; gives what it showed. */
async function lines(c: Cli, input: string, { cwd = c.ws, code = 0, ...p }: { cwd?: string; code?: number } & Partial<Program> = {}): Promise<string> {
  const terminal = new Fake(true);
  terminal.input.type(input);
  terminal.input.end();
  expect(await c.bare(["--home", c.home, "--cwd", cwd, "--replay", c.replay("Hi.", "Hi.")], { terminal, ...p }), c.err).toBe(code);
  return terminal.text;
}

describe("ToolsFlowTest", () => {
  const GO = '{"executable":"go","proxy":"env","operations":{"build":{"args":["build","./..."]},"vet":{"args":["vet"]}}}';
  const project = (): Cli => { const c = new Cli(); file(join(c.ws, ".jharness/tools/go.json"), GO); return c; };
  /** The tools of the last session, with whose they are. */
  const tools = (c: Cli): string[] => (c.logged("tools.loaded").sort((a, b) => String(a["ts"]) < String(b["ts"]) ? -1 : 1).at(-1)!["tools"] as Fields[]).map(
    t => `${t["name"]}:${t["source"]}`);
  test("inTheHomeFolderTheUsersToolsStayTheirs", async () => {
    const c = new Cli(), other = join(c.tmp, "link");
    seed(c.home);
    symlinkSync(c.home, other);
    for (const cwd of [c.home, other, c.home + "/../home"]) {
      // Trusted before, with a yes to "the project's tools" that an earlier version remembered.
      await TrustStore.load(c.home).record(c.home, true, new Map([["npm", "0"]]));
      const sc = await lines(c, "/exit\n", { cwd });
      for (const s of ["This project's tools", "is unavailable"]) expect(sc).not.toContain(s);
      expect(tools(c)).toEqual([...DEFAULTS].sort().map(t => t + ":user"));
    }
  });
  test("theHomeFoldersTrustQuestionListsNothingOfTheUsers", async () => {
    const c = new Cli();
    seed(c.home);
    file(join(c.home, ".jharness/hooks/guard.js"), "function preTool(call) { return null; }");
    file(join(c.home, ".jharness/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: d\n---\nBody.\n");
    const sc = await lines(c, "y\n/exit\n", { cwd: c.home });
    expect(sc).toContain("Do you trust ");
    expect(sc).not.toContain("It also");
  });
  test("theTrustQuestionListsTheProjectsToolsAndRecordsThem", async () => {
    const c = project(), sc = await lines(c, "y\n/exit\n");
    for (const s of ["It also lets JHarness run the tools the project defines in .jharness/tools/:", "  go: runs go (build, vet)",
      "Project tools: go: runs go (build, vet)"]) expect(sc).toContain(s);
    expect(TrustStore.load(c.home).confirmedTools(c.ws)).toEqual(await projectHashes(c.home, c.ws));
    expect(tools(c)).toContain("go:project");
    expect(existsSync(join(c.home, ".jharness/tools/maven.json")), "the shipped tools were seeded").toBe(true);
    expect(c.logged("project.trusted")).toMatchObject([{ trusted: true }]);
  });
  test("changedProjectToolsAskAgain", async () => {
    const c = project(), confirmed = (): unknown => TrustStore.load(c.home).confirmedTools(c.ws);
    await TrustStore.load(c.home).record(c.ws, true, await projectHashes(c.home, c.ws));
    file(join(c.ws, ".jharness/tools/go.json"), GO.replace('"vet"', '"lint"'));
    file(join(c.ws, ".jharness/tools/rg2.json"), GO.replace('"go"', '"rg"'));
    const sc = await lines(c, "n\n/exit\n");
    for (const s of ["This project's tools are new or changed since you last confirmed them", "  go: runs go (build, lint)",
      "  rg2: runs rg (build, vet)"]) expect(sc).toContain(s);
    expect(tools(c).filter(t => t.endsWith(":project")), "only the user's tools").toEqual([]);
    expect(confirmed()).not.toEqual(await projectHashes(c.home, c.ws));
    expect(c.logged("tools.project_ignored")).toMatchObject([{ reason: "the user didn't confirm the changed project tools", tools: ["go", "rg2"] }]);
    await lines(c, "y\n/exit\n");
    expect(tools(c)).toContain("go:project");
    expect(confirmed()).toEqual(await projectHashes(c.home, c.ws));
    expect(await lines(c, "/exit\n"), "unchanged: no question").not.toContain("new or changed");
  });
  test("headlessRunsLeaveOutUnconfirmedProjectTools", async () => {
    const c = project(), run = (): Promise<number> => c.run("--replay", c.replay("done"), "-p", "tools");
    await TrustStore.load(c.home).record(c.ws, true);
    expect(await run()).toBe(0);
    expect(c.err).toContain("the project's tools go are new or changed since you confirmed them; they are left out");
    expect(tools(c)).toEqual([...DEFAULTS].sort().map(t => t + ":user"));
    await TrustStore.load(c.home).confirmTools(c.ws, await projectHashes(c.home, c.ws));
    expect(await run()).toBe(0);
    expect(c.err).toBe("");
    expect(tools(c)).toContain("go:project");
  });
  test("textTableColumnsAreAsWideAsTheirLongestValue", () => {
    expect(textTable(["NAME", "STATUS", "OPERATIONS"], ["go", "not found on PATH", "build, test"], ["maven", "ok", "compile"], ["e\x1bvil", "ok", "x"]))
      .toEqual(["NAME    STATUS             OPERATIONS", "go      not found on PATH  build, test", "maven   ok                 compile",
        "e\\evil  ok                 x"]);
  });
});

describe("the questions before a session", () => {
  test("a folder that can't be listed is named, and the yes isn't kept", async () => {
    // Whoever may read everything can list it.
    if (process.getuid!() === 0) return;
    const c = new Cli(), hooks = dir(c.ws, ".jharness/hooks");
    chmodSync(hooks, 0);
    try {
      expect(await lines(c, "y\n/exit\n")).toContain(
        "Its .jharness/hooks/ can't be listed, so nothing in there loads now, and JHarness asks again at the next start.");
      expect(TrustStore.load(c.home).trusted(c.ws)).toBeNull();
      await lines(c, "n\n/exit\n");
      expect(TrustStore.load(c.home).trusted(c.ws), "a no is").toBe(false);
    } finally { chmodSync(hooks, 0o755); }
  });
  test("names that would steer the terminal or look like a line of their own are made plain", async () => {
    const c = new Cli(), evil = dir(c.tmp, "x\n[y] trust\x1b[2J"), sc = await lines(c, "n\n/exit\n", { cwd: evil });
    expect(sc).toContain("Do you trust " + c.tmp + "/x\\n[y] trust\\e[2J?");
    expect(sc).not.toContain("\x1b[2J");
  });
  test("a mistake of ours gives the terminal back and says where the report is", async () => {
    const c = new Cli();
    await lines(c, "n\n", { code: 3, afterOpen: () => { throw new TypeError("no such thing"); } });
    expect(c.err).toMatch(/internal error \(TypeError: no such thing\); crash report: .*crash/);
  });
});

/** The original's --help; the subcommands' own come with them. */
describe("HelpLayoutTest", () => {
  const all = help(false).trimEnd().split("\n");
  test("everySectionHasAHeading", () => {
    for (const h of ["Options:", "Commands:"]) expect(all[all.indexOf(h) - 1]).toBe("");
    expect(all[all.indexOf("") + 1]).toMatch(/^[^ ].*[^:]$/);
  });
  test("nothingIsCutOrSplit", () => {
    for (const l of all) expect(l.length).toBeLessThanOrEqual(80);
    for (const w of ["accept-edits", "--output", "stream-json", "--max-cost"]) expect(all.some(l => l.includes(w)), w).toBe(true);
  });
});

/** One stream, a log from before there were levels, shows the same events in the terminal and on the page (spec 176, D-212). */
describe("EventLevelParityTest", () => {
  const fixture = readFileSync(join(import.meta.dir, "golden/event-levels.jsonl"), "utf8").split("\n").filter(l => l.trim() !== "").map(l =>
    JSON.parse(l) as Fields);
  const terminal = fixture.map((e): Event => {
    const body = Object.fromEntries(Object.entries(e).filter(([k]) => !(ENVELOPE as readonly string[]).includes(k)));
    return { ...e, level: levelOf(String(e["agent"]), e["type"] as Event["type"], body), body } as unknown as Event;
  });
  const browser = ((): Fields[] => {
    const feed = new EventFeed(), out: Fields[] = [];
    for (const e of fixture) feed.add(JSON.stringify(e));
    feed.attach(l => { out.push(JSON.parse(l) as Fields); });
    return out;
  })();
  const page = new Function(/\nfunction jharnessShows\([^]*?\n}\n/.exec(readFileSync(join(import.meta.dir, "../../assets/web/app.js"), "utf8"))![0] +
    "return jharnessShows;")() as (choice: string, level: unknown) => boolean;
  test("theTerminalAndTheBrowserShowTheSameEventsAtEachLevel", () => {
    const sizes = LEVELS.map(choice => {
      const here = terminal.filter(e => shows(choice, e.level)).map(e => e.id);
      expect(browser.filter(e => page(choice, e["level"])).map(e => e["id"]), "at " + choice).toEqual(here);
      return here.length;
    });
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThan(sizes[i - 1]!);
    expect(sizes.at(-1), "all shows every event").toBe(fixture.length);
    for (const e of terminal) expect(eventLine(e)).toStartWith(`· [${e.agent}] ${e.type}`);
  });
  test("bothSidesReadTheHostsLevel", () => {
    expect(browser.map(e => e["level"])).toEqual(terminal.map(e => e.level));
    expect([...new Set(terminal.map(e => e.level))].sort()).toEqual([...LEVELS].sort());
    for (const e of fixture) expect(e, "the fixture is an old log").not.toHaveProperty("level");
  });
});

describe("ViewTest", () => {
  const ids = (lines: readonly string[]): unknown[] => lines.map(l => (JSON.parse(l) as Fields)["id"]);
  test("theLiveFeedIsThisRunsEventsInOrder", async () => {
    const lines: string[] = [], o = await open({ replies: ["Before.", "Streamed."] });
    await o.turn("already over");
    // Events that come while the log is read are neither lost nor told twice.
    const following = follow(o.session, l => { lines.push(l); });
    o.session.publish("session.log_notice", { notice: "meanwhile" });
    await following;
    await o.turn("go");
    await o.close();
    const types = lines.map(l => (JSON.parse(l) as Fields)["type"]);
    expect(types[0]).toBe("session.started");
    expect(types.filter(t => t === "session.log_notice").length).toBe(1);
    expect(types, "a stream's pieces too").toContain("model.delta");
    expect(new Set(ids(lines)).size, "each event once").toBe(lines.length);
    expect(types.filter(t => t === "turn.completed").length).toBe(2);
    expect(types.indexOf("turn.started")).toBeLessThan(types.indexOf("model.completed"));
  });
  /** Checks what is handed over, and gives how long the thread was held at most. */
  const handedOver = async (): Promise<number> => {
    const o = await open({ replies: ["One."] }), n = 100_000, own = readFileSync(o.session.logPath, "utf8"),
      line = (i: number): string => JSON.stringify({ id: "x" + i, type: "api.call", agent: "main", summary: "x".repeat(200) }) + "\n";
    let more = "";
    for (let i = 0; i < n; i++) more += line(i);
    appendFileSync(o.session.logPath, more);
    let longest = 0, last = performance.now(), told = 0;
    const lines: string[] = [], tick = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 1);
    last = performance.now();
    await follow(o.session, l => {
      lines.push(l);
      // As costly as what the viewer does with a line.
      for (let i = 0; i < 2; i++) JSON.parse(l);
      // Some come while the log is handed over, and some while those that waited are handed over.
      if (lines.length === 1000 || told < 20 && l.includes("session.log_notice")) o.session.publish("session.log_notice", { notice: String(told++) });
    });
    clearInterval(tick);
    // The last gap too, which no tick saw.
    longest = Math.max(longest, performance.now() - last);
    o.session.publish("session.log_notice", { notice: "after" });
    const all = lines.map(l => JSON.parse(l) as Fields), notices = all.filter(e => e["type"] === "session.log_notice").map(e => e["notice"]);
    expect(notices, "in order, each once, the last one too").toEqual([...Array.from({ length: told }, (_, i) => String(i)), "after"]);
    expect(all.findIndex(e => e["notice"] === "0"), "behind the log").toBeGreaterThan(all.findIndex(e => e["id"] === "x" + (n - 1)));
    expect(new Set(all.map(e => e["id"])).size).toBe(lines.length);
    expect(lines.length).toBe(n + own.trim().split("\n").length + told + 1);
    await o.close();
    return longest;
  };
  test("a hundred thousand events are handed over in turns, those that come meanwhile behind them", async () => {
    // A hold of ours is there every time; one of the machine's isn't.
    let least = Infinity;
    for (let i = 0; i < 3 && least >= 60; i++) least = Math.min(least, await handedOver());
    expect(least).toBeLessThan(60);
  }, 60_000);
  test("theLiveFeedKeepsNothingPerEvent", async () => {
    const lines: string[] = [], o = await open({ replies: ["One.", "Two."] }), f = await follow(o.session, l => { lines.push(l); });
    expect(f.remembered).toBe(0);
    for (const p of ["one", "two"]) await o.turn(p);
    await o.close();
    expect(f.remembered).toBe(0);
    expect(new Set(ids(lines)).size).toBe(lines.length);
  });
});

describe("UsageTest", () => {
  test("aLogAddsUpByAgent", async () => {
    const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6, tiers: [] },
      reply = (text: string): Fields => ({ reply: text, inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 400_000 });
    const o = await open({ replies: [reply("One."), reply("Two.")], claims: { price, contextWindow: 10_000_000 } });
    for (const p of ["go 0", "go 1"]) expect((await o.turn(p)).stopReason).toBe("done");
    await o.close();
    // A subagent's request from a profile with no price.
    writeFileSync(o.session.logPath, '{"type":"model.completed","agent":"sub-1","inputTokens":10,"outputTokens":5}\n', { flag: "a" });
    const u = await Usage.ofLog(o.session.logPath), t = usageTable("AGENT", u.agents, u.total);
    expect(u.total).toMatchObject({ requests: 3, input: 2_000_010, cacheRead: 800_000, unpriced: 1 });
    // Each priced request: 600,000 fresh at $3, 400,000 cached at $0.30, 100,000 out at $15.
    expect(u.total.cost).toBeCloseTo(6.84, 9);
    expect([...u.agents.keys()]).toEqual(["main", "sub-1"]);
    expect(t[0]).toBe("AGENT  REQUESTS  INPUT      OUTPUT   CACHE-READ  CACHE-WRITE  COST");
    expect(t[1]).toStartWith("main   2         2,000,000  200,000  800,000     0            $6.84");
    expect(t[2]).toEndWith("  -");
    expect(t[3], "some requests had no price").toMatch(/^total {2}3.*\$6\.84\+$/);
    expect(usageNotes(u.total).join("\n")).toContain('1 request has no price: set "price"');
    expect([0.00123, 1234.5, 1.005, 0.145, 1234567.891].map(cost)).toEqual(["$0.0012", "$1,234.50", "$1.01", "$0.1450", "$1,234,567.89"]);
  });
});

const PROGRAM = join(import.meta.dir, "../../bin/here/jharness");
/** Local modes of a terminal that the UI turns off while it reads. */
const ICANON = MAC ? 0x100 : 0x2, ECHO = 0x8;
/** Starts a program as a terminal does: in a session of its own, which the terminal controls. */
const OWN = ["python3", "-I", "-c", "import fcntl, os, sys, termios\nos.setsid()\nfcntl.ioctl(0, termios.TIOCSCTTY, 0)\nos.execvp(sys.argv[1], sys.argv[1:])"];
/** A program on a terminal of its own. */
class Pty implements AsyncDisposable {
  text = "";
  readonly #decoder = new TextDecoder();
  readonly terminal: Bun.Terminal;
  readonly process: Bun.Subprocess;
  readonly modes: readonly number[];
  constructor(argv: readonly string[], env: Record<string, string> = {}, readonly cols = 100, readonly rows = 30) {
    this.terminal = new Bun.Terminal({ cols, rows, data: (_, b) => { this.text += this.#decoder.decode(b, { stream: true }); } });
    this.modes = this.#now;
    this.process = Bun.spawn([...OWN, ...argv], { terminal: this.terminal, env: { PATH: process.env["PATH"]!, TERM: "xterm-256color", LANG: "C.UTF-8",
      ...process.env["TMPDIR"] && { TMPDIR: process.env["TMPDIR"] }, ...env } });
  }
  get #now(): number[] { const { inputFlags, outputFlags, localFlags } = this.terminal; return [inputFlags, outputFlags, localFlags]; }
  get raw(): boolean { return (this.terminal.localFlags & (ICANON | ECHO)) === 0; }
  /** Whether it has the settings that it had before. */
  get restored(): boolean { return this.#now.join() === this.modes.join(); }
  type(s: string): void { this.terminal.write(s); }
  get vt(): Vt { return Vt.play(this.cols, this.rows, this.text); }
  shows(s: string, ms = 15_000): Promise<void> { return until(`${JSON.stringify(s)} on the screen; it wrote: ${plain(this.text).slice(-800)}`,
    () => plain(this.text).includes(s), ms); }
  async code(ms = 15_000): Promise<number> { await until("the end: " + plain(this.text).slice(-800),
    () => this.process.exitCode !== null || this.process.signalCode !== null, ms); return this.process.exitCode ?? -1; }
  async [Symbol.asyncDispose](): Promise<void> { this.process.kill("SIGKILL"); await this.process.exited; this.terminal.close(); }
}
describe("the built program on a terminal", () => {
  const SPIN = js("while (true) {}");
  const made = (...replies: string[]): { c: Cli; argv: string[] } => {
    const c = new Cli();
    void TrustStore.load(c.home).record(c.ws, true);
    return { c, argv: [PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay(...replies)] };
  };
  const temp = (c: Cli): string => /^(.*)\/tmp$/.exec(String(c.logged("sandbox.os").at(-1)?.["tmp"]))?.[1] ?? "";
  test("every ending gives the terminal back, ends what ran, and says how it ended", async () => {
    const endings: Record<string, [(p: Pty) => void, number]> = { "Ctrl-D": [p => p.type("\x04"), 0], SIGTERM: [p => p.process.kill("SIGTERM"), 143],
      SIGHUP: [p => p.process.kill("SIGHUP"), 129] };
    for (const [how, [end, code]] of Object.entries(endings)) {
      const { c, argv } = made(SPIN);
      await using p = new Pty(argv);
      await p.shows("/help for commands");
      await until("the prompt", () => p.raw);
      p.type("spin\r");
      await p.shows("running 1 line");
      const ran = descendants(p.process.pid), folder = temp(c);
      expect(ran.length).toBeGreaterThan(0);
      end(p);
      expect(await p.code(), how).toBe(code);
      await until("the terminal's settings", () => p.restored, 2000);
      // Paste and application keys off, the scroll region the whole screen, and the cursor under what was written.
      for (const s of ["\x1b[?2004l", "\x1b[>4m", "\x1b[?1l", "\x1b[1;30r"]) expect(p.text.slice(-400), how).toContain(s);
      await until("the engine's end", () => !ran.some(stillRuns));
      if (folder !== "") expect(existsSync(folder), "its temp folder is gone").toBe(false);
    }
  }, 60_000);
  // The system has no character for it then: it is the end of a line that has none, and arrives as a NUL.
  test("Ctrl-D pressed before the program reads keys ends it at its prompt, and after a text it does nothing", async () => {
    for (const [typed, ends] of [["\x04", true], ["hel\x04", false]] as const) {
      const { argv } = made("Hello.");
      await using p = new Pty(argv);
      await until("its first question", () => p.text.includes("\x1b[c"));
      await until("the terminal as the shell had it", () => p.restored);
      p.type(typed);
      if (!ends) {
        await p.shows("/help for commands");
        p.type("lo\r");
        await p.shows("Hello.");
        p.type("\x04");
      }
      expect(await p.code()).toBe(0);
      if (!ends) expect(plain(p.text)).toContain("hello");
    }
  }, 30_000);
  test("Enter pressed at the last moment before the program takes the terminal is Enter", async () => {
    const said = join(new Cli().tmp, "result.txt");
    await using p = new Pty([process.execPath, join(import.meta.dir, "terminal-child.ts"), said, "entering"]);
    await until("the moment", () => p.text.includes("<now>"));
    p.type("hello\r");
    expect(await p.code()).toBe(0);
    expect(readFileSync(said, "utf8")).toContain('keys: "hello\\r"');
  }, 30_000);
  test("a key pressed before the program reads keys does what it says: Enter sends, and answers nothing", async () => {
    const { argv } = made("Hello.");
    await using p = new Pty(argv);
    // Between its first question to the terminal and the prompt the terminal is as the shell had it, and makes a line end of Enter.
    await until("its first question", () => p.text.includes("\x1b[c"));
    await until("the terminal as the shell had it", () => p.restored);
    p.type("say hello\r");
    await p.shows("Hello.");
    p.type("\x04");
    expect(await p.code()).toBe(0);
    const c = new Cli();
    await using q = new Pty([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi.")]);
    await until("its first question", () => q.text.includes("\x1b[c"));
    q.type("y\r");
    await q.shows("don't trust: ");
    await Bun.sleep(300);
    expect(TrustStore.load(c.home).trusted(c.ws)).toBeNull();
    // A signal ends the question at once, and is no answer.
    const start = performance.now();
    q.process.kill("SIGTERM");
    expect(await q.code()).toBe(143);
    expect(performance.now() - start).toBeLessThan(3000);
    expect(TrustStore.load(c.home).trusted(c.ws)).toBeNull();
    expect(existsSync(join(c.home, ".jharness/sessions")), "and no session opens").toBe(false);
  }, 40_000);
  test("a signal ends every question at once, and a closed window at the trust question answers nothing", async () => {
    const hooks = (c: Cli): void => { file(join(c.ws, ".jharness/tools/go.json"), '{"executable":"go","proxy":"env","operations":{"vet":{"args":["vet"]}}}'); };
    const at: Record<string, (p: Pty) => Promise<void>> = { "Use the project's tools": async () => {},
      "Turn on auto mode?": async p => { p.type("n\r"); await p.shows("/help for commands"); await until("the prompt", () => p.raw); p.type("/mode auto\r"); },
      "[y] once": async p => { p.type("n\r"); await p.shows("/help for commands"); await until("the prompt", () => p.raw); p.type("write\r"); } };
    for (const [question, go] of Object.entries(at)) for (const [signal, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) {
      const { c, argv } = made(js("api.writeFile('n.txt', 'x')"));
      hooks(c);
      await using p = new Pty(argv);
      await p.shows("Use the project's tools");
      await go(p);
      await p.shows(question);
      await Bun.sleep(200);
      const start = performance.now();
      p.process.kill(signal);
      expect(await p.code(), question).toBe(code);
      expect(performance.now() - start, `${signal} at ${question}`).toBeLessThan(3000);
      expect(existsSync(join(c.ws, "n.txt"))).toBe(false);
    }
    const c = new Cli();
    await using p = new Pty([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi.")]);
    await p.shows("don't trust: ");
    p.terminal.close();
    await p.code();
    expect(TrustStore.load(c.home).trusted(c.ws)).toBeNull();
  }, 90_000);
  test("a closed window ends it", async () => {
    const { argv } = made(SPIN);
    await using p = new Pty(argv);
    await p.shows("/help for commands");
    p.type("spin\r");
    await p.shows("running 1 line");
    const ran = descendants(p.process.pid);
    p.terminal.close();
    // The end of the input may win over the signal.
    expect([0, 129]).toContain(await p.code());
    await until("the engine's end", () => !ran.some(stillRuns));
  }, 30_000);
  test("Ctrl-C breaks off a session that opens slowly", async () => {
    const { c, argv } = made();
    c.settings({ mcp: { servers: { slow: { command: "sleep", args: ["600"] } } } });
    await using p = new Pty(argv);
    await until("the server's start", () => descendants(p.process.pid).length >= (MAC ? 1 : 2));
    const children = descendants(p.process.pid);
    p.type("\x03");
    expect(await p.code()).toBe(130);
    expect(p.restored).toBe(true);
    await until("the server's end", () => !children.some(stillRuns));
  }, 30_000);
  const SHELL = { PS1: "shell$ ", BASH_SILENCE_DEPRECATION_WARNING: "1" };
  // The shell takes its terminal back as soon as the program it started stands still, so one that stays above JHarness must not stop before JHarness is ready.
  for (const [name, above] of [["", ""], [", also below a script", `/bin/sh -c '"$@"; exit $?' sh `]] as const) {
    test(`Ctrl-Z gives the shell its terminal, and one fg brings the prompt back with what was typed${name}`, async () => {
      const { argv } = made("Hello again.");
      await using p = new Pty(["/bin/bash", "--norc", "--noprofile", "-i"], SHELL);
      await p.shows("shell$ ");
      p.type(above + argv.join(" ") + "\r");
      await p.shows("/help for commands");
      await until("the prompt", () => p.raw && p.vt.text.includes("\n>"));
      p.type("hal");
      await p.shows("> hal");
      const from = p.text.length;
      p.type("\x1a");
      await until("the shell's prompt", () => plain(p.text.slice(from)).includes("shell$ "));
      expect(p.text.slice(from), "the keys mean again what a shell expects").toContain("\x1b[?2004l");
      p.type("echo $((40+2))\r");
      await until("42 and the shell's next prompt", () => /42\s+shell\$ $/.test(plain(p.text)));
      const back = p.text.length;
      p.type("fg\r");
      await until("the prompt again", () => plain(p.text.slice(back)).includes("> hal"));
      await until("raw mode", () => p.raw);
      p.type("lo\r");
      await p.shows("Hello again.");
      await until("the status line", () => p.vt.lines.at(-1)!.includes("turn 1"));
      const end = p.text.length;
      p.type("\x04");
      // Its next prompt: the one from before fg may have come after `back`.
      await until("the shell again", () => plain(p.text.slice(end)).includes("shell$ "));
      p.type("exit\r");
      expect(await p.code()).toBe(0);
    }, 40_000);
  }
  test("a question that opens just as Ctrl-Z stops the program can be answered after fg", async () => {
    const { c, argv } = made(js(runsUntilLetGo() + "\napi.writeFile('n.txt', 'x');"), "Done.");
    await using p = new Pty(["/bin/bash", "--norc", "--noprofile", "-i"], SHELL);
    await p.shows("shell$ ");
    p.type(argv.join(" ") + "\r");
    await p.shows("/help for commands");
    await until("the prompt", () => p.raw && p.vt.text.includes("\n>"));
    p.type("write\r");
    await until("agent code", () => looks(c.logged().map(e => ({ type: e["type"], body: e }) as never)) > 0);
    const from = p.text.length;
    p.type("\x1a");
    await Bun.sleep(5);
    letGo(c.ws);
    await until("the shell's prompt", () => plain(p.text.slice(from)).includes("shell$ "));
    p.type("fg\r");
    await p.shows("[y] once");
    await until("raw mode", () => p.raw);
    // Keys typed as it opens don't answer it.
    await Bun.sleep(200);
    p.type("y\r");
    await p.shows("Done.");
    expect(existsSync(join(c.ws, "n.txt"))).toBe(true);
  }, 40_000);
  test("keys typed before a question that opened during a stop was shown don't answer it", async () => {
    const said = join(new Cli().tmp, "result.txt");
    await using p = new Pty([process.execPath, join(import.meta.dir, "terminal-child.ts"), said, "asking"]);
    await until("the stop", () => p.text.includes("<stopped>"));
    expect(p.text).not.toContain("Sure?");
    p.type("y\r");
    writeFileSync(said + ".go", "");
    await p.shows("Sure? ");
    // Keys typed as it opens don't answer it.
    await Bun.sleep(300);
    p.type("n\r");
    expect(await p.code()).toBe(0);
    expect(readFileSync(said, "utf8")).toEndWith("answer: n\n");
  }, 30_000);
  test("a stop from outside takes one fg too, below a script", async () => {
    const { argv } = made("Hello again.");
    await using p = new Pty(["/bin/bash", "--norc", "--noprofile", "-i"], SHELL);
    await p.shows("shell$ ");
    // The script says its number, which is its group's.
    p.type(`/bin/sh -c 'echo "group $$."; "$@"; exit $?' sh ${argv.join(" ")}\r`);
    await p.shows("/help for commands");
    await until("the prompt", () => p.raw && p.vt.text.includes("\n>"));
    p.type("hal");
    await p.shows("> hal");
    const from = p.text.length;
    process.kill(-Number(/group (\d+)\./.exec(plain(p.text))![1]), "SIGTSTP");
    await until("the shell's prompt", () => plain(p.text.slice(from)).includes("shell$ "));
    // Long enough for JHarness to come to its own stop.
    await Bun.sleep(700);
    const back = p.text.length;
    p.type("fg\r");
    await until("the prompt again", () => plain(p.text.slice(back)).includes("> hal"));
    await until("raw mode", () => p.raw);
    p.type("lo\r");
    await p.shows("Hello again.");
    await until("the status line", () => p.vt.lines.at(-1)!.includes("turn 1"));
    const end = p.text.length;
    p.type("\x04");
    await until("the shell again", () => plain(p.text.slice(end)).includes("shell$ "));
    p.type("exit\r");
    expect(await p.code()).toBe(0);
  }, 40_000);
  // As tini does in a container: a process group of its own in the same session, given the terminal, and nobody who would continue a stopped one.
  const INIT = `import os, signal, sys
signal.signal(signal.SIGTTOU, signal.SIG_IGN); signal.signal(signal.SIGTTIN, signal.SIG_IGN)
pid = os.fork()
if pid == 0:
  os.setpgid(0, 0); os.tcsetpgrp(0, os.getpgrp())
  signal.signal(signal.SIGTTOU, signal.SIG_DFL); signal.signal(signal.SIGTTIN, signal.SIG_DFL)
  os.execv(sys.argv[1], sys.argv[1:])
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))`;
  const stopped = (p: Pty): number[] => descendants(p.process.pid).filter(d => d.state === "T").map(d => d.pid);
  /** JHarness's own number, below what started it. */
  const itself = (p: Pty): number => descendants(p.process.pid).find(d => readFileSync(`/proc/${d.pid}/comm`, "utf8") === "jharness\n")!.pid;
  test.if(!MAC)("Ctrl-Z stops nothing under an init, where nobody could go on with it", async () => {
    for (const wrap of [[], ["/bin/sh", "-c", '"$@"; exit $?', "sh"]]) {
      const { argv } = made("Hello again.");
      await using p = new Pty(["/usr/bin/python3", "-I", "-c", INIT, ...wrap, ...argv]);
      await p.shows("/help for commands");
      await until("the prompt", () => p.raw && p.vt.text.includes("\n>"));
      p.type("hal");
      await p.shows("> hal");
      p.type("\x1a");
      // Also from outside, as kill sends it.
      process.kill(itself(p), "SIGTSTP");
      await Bun.sleep(300);
      expect(stopped(p)).toEqual([]);
      p.type("lo\r");
      await p.shows("Hello again.");
      await until("the status line", () => p.vt.lines.at(-1)!.includes("turn 1"));
      p.type("\x04");
      expect(await p.code()).toBe(0);
    }
  }, 40_000);
  test.if(!MAC)("nor in a run with -p", async () => {
    const { c, argv } = made(js(runsUntilLetGo()), "Went on.");
    await using p = new Pty(["/usr/bin/python3", "-I", "-c", INIT, "/bin/sh", "-c", '"$@"; exit $?', "sh", ...argv, "-p", "go"]);
    await until("agent code", () => existsSync(join(c.home, ".jharness/sessions")) && looks(c.logged().map(e => ({ type: e["type"], body: e }) as never)) > 0);
    p.type("\x1a");
    await Bun.sleep(300);
    expect(stopped(p), "bubblewrap and the script neither").toEqual([]);
    letGo(c.ws);
    await p.shows("Went on.");
    expect(await p.code()).toBe(0);
  }, 40_000);
  test("another size of the window moves the status line, and the prompt keeps its text", async () => {
    const { argv } = made();
    await using p = new Pty(argv, {}, 60, 20);
    await p.shows("/help for commands");
    await until("the prompt", () => p.raw && p.vt.lines.at(-1)!.includes("replay"));
    p.type("some text");
    await p.shows("some text");
    const from = p.text.length;
    p.terminal.resize(90, 28);
    await until("the status line on the new last row", () => p.text.slice(from).includes("\x1b[28;1H"));
    p.type("\x15/exit\r");
    expect(await p.code()).toBe(0);
  }, 30_000);
  test("a size that is the old one again brings the prompt and the status line back in a terminal that dropped them", async () => {
    const { argv } = made("Line.\n".repeat(30) + "End.", "Second.");
    await using p = new Pty(argv, {}, 60, 20);
    await p.shows("/help for commands");
    await until("the prompt", () => p.raw && p.vt.lines.at(-1)!.includes("replay"));
    p.type("one\r");
    await until("the reply", () => p.vt.lines.at(-1)!.includes("turn 1") && !p.vt.lines.at(-1)!.includes("working"));
    // As xterm.js does it: rows go at the bottom and come back at the top, and the whole screen scrolls again.
    const vt = Vt.play(60, 20, p.text), from = p.text.length;
    p.terminal.resize(60, 12);
    p.terminal.resize(60, 20);
    vt.resize(60, 12, { bottom: true, back: true });
    vt.resize(60, 20, { bottom: true, back: true });
    expect(vt.lines.at(-1), "the status line is gone").toBe(">");
    await until("the region again", () => p.text.slice(from).includes("\x1b[1;19r"));
    p.type("two\r");
    await until("the second reply", () => plain(p.text.slice(from)).includes("turn 2 ") && !Vt.play(60, 20, p.text).lines.at(-1)!.includes("working"));
    vt.write(p.text.slice(from));
    expect(vt.lines.slice(-4), vt.text).toEqual(["Second.", "─".repeat(59), ">", expect.stringContaining("turn 2")]);
    expect(vt.cursor).toEqual([18, 2]);
    p.type("\x04");
    expect(await p.code()).toBe(0);
  }, 30_000);
  test("an answer to the trust question that can't be saved ends the start, and says what to do", async () => {
    const c = new Cli(), f = TrustStore.fileFor(c.home);
    await using p = new Pty([PROGRAM, "--home", c.home, "--cwd", c.ws, "--replay", c.replay("Hi.")]);
    await p.shows("don't trust: ");
    await until("the question", () => p.raw);
    file(f, "{oops");
    await Bun.sleep(100);
    p.type("y\r");
    expect(await p.code()).toBe(2);
    const said = plain(p.text).replace(/\s+/g, " ");
    expect(said).toContain(`your answer about ${c.ws} couldn't be saved: ${f}: `);
    expect(said).toContain("Put that right, then start jharness again; it asks again");
    expect(readFileSync(f, "utf8")).toBe("{oops");
    expect(p.restored, "the shell has its terminal").toBe(true);
  }, 30_000);
  /** Presses Ctrl-D once, at the prompt: the terminal reads keys for others too, such as for an Esc right after a question, and they don't keep it. */
  async function quits(p: Pty): Promise<number> {
    await until("the prompt", () => p.raw && p.text.lastIndexOf("\x1b[?2004h") > p.text.lastIndexOf("\x1b[?2004l"));
    p.type("\x04");
    return p.code();
  }
  test("sessions open at once keep each other's answers", async () => {
    const c = new Cli(), all = ["a", "b", "c"].map(n => dir(c.home, "projects", n));
    const open = all.map(ws => new Pty([PROGRAM, "--home", c.home, "--cwd", ws, "--replay", c.replay("Hi.")]));
    try {
      for (const p of open) { await p.shows("don't trust: "); await until("the question", () => p.raw); }
      await Bun.sleep(100);
      for (const p of open) p.type("y\r");
      for (const p of open) await p.shows("/help for commands");
      expect(all.map(ws => TrustStore.load(c.home).trusted(ws))).toEqual([true, true, true]);
      for (const p of open) expect(await quits(p)).toBe(0);
    } finally { for (const p of open) await p[Symbol.asyncDispose](); }
    const ws = all[0]!, two = ["one.txt", "two.txt"].map(f => new Pty([PROGRAM, "--home", c.home, "--cwd", ws, "--replay", c.replay(js(`api.writeFile('${f}', 'x')`), "Written.")]));
    try {
      for (const p of two) { await p.shows("/help for commands"); await until("the prompt", () => p.raw); p.type("write\r"); await p.shows("[n] no:"); }
      await Bun.sleep(200);
      for (const p of two) p.type("a\r");
      for (const p of two) await p.shows("Written.");
      for (const p of two) expect(await quits(p)).toBe(0);
    } finally { for (const p of two) await p[Symbol.asyncDispose](); }
    const saved = JSON.parse(readFileSync(ProjectRules.fileFor(c.home, ws), "utf8")) as { allow: { path: string }[] };
    expect(saved.allow.map(r => r.path).sort()).toEqual(["one.txt", "two.txt"]);
  }, 60_000);
  test("without a terminal it reads lines and writes text", async () => {
    const { argv } = made("Hello."), p = Bun.spawn(argv, { stdin: new Blob(["say hello\n/usage\n"]), stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env["PATH"]!, TERM: "xterm-256color" } });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    expect(await p.exited).toBe(0);
    expect(err).toBe("");
    for (const s of ["Hello.\n", "Usage this session:"]) expect(out).toContain(s);
    expect(out).not.toMatch(/[\x1b\r]/);
  }, 30_000);
});

describe("BadGlobTest", () => {
  // The project's list is read only once the trust question is answered, either way.
  test("inTheTerminalAfterTheTrustQuestion", async () => {
    for (const [answer, where] of [["n\n", "ws"], ["y\n", "ws"], ["y\n", "home"]] as const) {
      const c = new Cli(), at = file(join(c[where], ".jharness/settings.json"), '{"files":{"deny":["*.{key,{pem,crt}}"]}}');
      await lines(c, answer, { code: 2 });
      expect(c.err).toContain(`${at}: files.deny: "*.{key,{pem,crt}}" is not a valid glob: Cannot nest groups`);
      expect(existsSync(join(c.home, ".jharness/crash"))).toBe(false);
    }
  });
});
