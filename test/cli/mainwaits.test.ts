// What the main agent waits for (spec 263): the row in each state and width, then on the screen of a session whose subagents a test lets go.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MainWaits, waitsRow, type MainNow, type RowOptions } from "../../src/cli/mainwaits.ts";
import { StatusState } from "../../src/cli/statusstate.ts";
import { GROUPED, width } from "../../src/cli/width.ts";
import type { Fields } from "../../src/events/json.ts";
import { js, logged } from "../agent/opened.ts";
import { cleanUp, file } from "../support/help.ts";
import { until } from "../support/until.ts";
import { GatedModel } from "./gated.ts";
import { event, times, Ui, type UiOptions } from "./ui.ts";

afterEach(cleanUp);

/** Subagents by events, at a clock of the test's. */
class Some {
  now = 1_000_000;
  readonly waits = new MainWaits();
  constructor() { this.waits.clock = () => this.now; }
  on(n: number, type: string, b: Fields = {}): boolean { return this.waits.onEvent(event(`sub-${n}`, type, b)); }
  start(n: number, b: Fields = {}): boolean { return this.on(n, "subagent.started", { task: `task ${n}`, customAgent: "default", background: true, ...b }); }
  row(main: MainNow, columns = 120, o: Partial<RowOptions> = {}, talking?: string): string | null {
    const w = this.waits.waits(main, talking);
    return w && waitsRow(w, { now: this.now, columns, unicode: true, grouping: GROUPED, ...o });
  }
}
const TASK = "Look for places where a file's name is joined into a command";

describe("what main waits for", () => {
  test("one of its own, with time, step and task", () => {
    const s = new Some();
    expect(s.row("itself"), "nobody works").toBeNull();
    expect(s.start(5, { task: TASK })).toBe(true);
    expect(s.row("itself"), "no step yet").toBe(`⧗ main waits for sub-5 · 0s · ${TASK}   /follow sub-5`);
    s.on(5, "loop.code", { step: 9, lines: 3 });
    s.now += 96_400;
    expect(s.row("itself")).toBe(`⧗ main waits for sub-5 · 1m 36s · step 9 · ${TASK}   /follow sub-5`);
    expect(s.row("itself", 120, { following: "sub-5" })).toBe(`⧗ main waits for sub-5 · 1m 36s · step 9 · ${TASK}`);
    expect(s.row("itself", 120, { printed: true })).toBe(`⧗ main waits for sub-5 · ${TASK}   /follow sub-5`);
    expect(s.row("itself", 80, { unicode: false })).toBe("* main waits for sub-5 - 1m 36s - step 9 - Look for places whe.   /follow sub-5");
    expect(s.on(5, "subagent.completed", { stopReason: "done", steps: 9 })).toBe(true);
    expect(s.row("itself")).toBeNull();
  });
  test("several, by their names", () => {
    const s = new Some();
    s.start(5);
    s.now += 84_000;
    s.start(6);
    s.now += 12_000;
    s.start(7, { customAgent: "jack" });
    expect(s.row("itself")).toBe("⧗ main waits for 3 subagents: sub-5 (1m 36s) · sub-6 (12s) · jack (0s)   /agents");
    s.start(8, { customAgent: "jack" });
    expect(s.row("itself"), "two of a name go by sub-N").toBe("⧗ main waits for 4 subagents: sub-5 (1m 36s) · sub-6 (12s) · sub-7 (0s) · sub-8 (0s)   /agents");
    for (const n of [5, 6, 8]) s.on(n, "subagent.completed");
    expect(s.row("itself"), "the command names sub-N").toBe("⧗ main waits for jack · 0s · task 7   /follow sub-7");
  });
  test("a follow-up starts anew, by the same name", () => {
    const s = new Some();
    s.start(1, { customAgent: "jack" });
    s.on(1, "loop.code", { step: 4 });
    s.on(1, "subagent.completed");
    s.now += 60_000;
    s.on(1, "subagent.continued", { message: "and the tests", background: true });
    s.now += 3000;
    expect(s.row("itself")).toBe("⧗ main waits for jack · 3s · and the tests   /follow sub-1");
  });
  test("one that waits for the user says so, before the others", () => {
    const s = new Some();
    s.start(1);
    s.start(2);
    s.now += 12_000;
    expect(s.on(2, "subagent.waiting", { summary: "write a.txt" })).toBe(true);
    expect(s.row("itself")).toBe("⧗ main waits for 2 subagents: sub-2 (12s, waits for you) · sub-1 (12s)   /agents");
    expect(s.row("itself", 50), "also where no name has room").toBe("⧗ main waits for 2 subagents, 1 waits for you");
    expect(s.row("written")).toBe("⧗ 2 subagents are still working: sub-2 (12s, waits for you) · sub-1 (12s) · write to main to go on");
    s.start(3);
    s.on(3, "subagent.waiting", { summary: "write b.txt" });
    expect(s.row("itself", 100)).toBe("⧗ main waits for 3 subagents, 2 wait for you   /agents");
    expect(s.row("itself", 105), "a list is never cut before one that waits for the user").toBe("⧗ main waits for 3 subagents: sub-2 (12s, waits for you) · sub-3 (0s, waits for you) · +1 more   /agents");
    s.on(3, "subagent.completed");
    s.on(1, "subagent.completed");
    expect(s.row("itself")).toBe("⧗ main waits for sub-2 · 12s · it waits for you   /answer sub-2");
    expect(s.row("written")).toBe("⧗ sub-2 waits for you · 12s · write to main to go on");
    expect(s.on(2, "subagent.wait_ended", { outcome: "asked" })).toBe(true);
    expect(s.row("itself")).toBe("⧗ main waits for sub-2 · 12s · task 2   /follow sub-2");
  });
  test("while main's turn runs, only the one inside it", () => {
    const s = new Some();
    s.start(1);
    expect(s.row("works"), "main doesn't wait for one in the background").toBeNull();
    s.start(2, { background: false });
    expect(s.row("works")).toBe("⧗ main waits for sub-2 · 0s · task 2   /follow sub-2");
  });
  test("when main doesn't go on by itself", () => {
    const s = new Some();
    s.start(5);
    s.now += 96_000;
    expect(s.row("written")).toBe("⧗ sub-5 is still working · 1m 36s · write to main to go on");
    expect(s.row("switch", 120, {}, "sub-2")).toBe("⧗ sub-5 is still working · 1m 36s · /switch main to go on");
    expect(s.row("switch", 120, {}, "sub-5"), "the prompt is at it").toBeNull();
    s.start(6);
    expect(s.row("written")).toBe("⧗ 2 subagents are still working: sub-5 (1m 36s) · sub-6 (0s) · write to main to go on");
  });
  test("the user's own are never waited for by main", () => {
    const s = new Some();
    s.start(1, { customAgent: "jack", by: "user" });
    s.now += 40_000;
    for (const main of ["itself", "written"] as const) expect(s.row(main)).toBe("⧗ jack is still working · 40s · its reply shows here");
    expect(s.row("works")).toBeNull();
    s.start(2, { by: "user" });
    expect(s.row("itself")).toBe("⧗ 2 subagents are still working: jack (40s) · sub-2 (0s) · their replies show here");
    s.start(3);
    expect(s.row("itself"), "main's go before them").toBe("⧗ main waits for sub-3 · 0s · task 3   /follow sub-3");
  });
});

describe("the row in a window", () => {
  test("shortens in order: task, step, command", () => {
    const s = new Some();
    s.start(5, { task: TASK });
    s.on(5, "loop.code", { step: 9 });
    s.now += 96_000;
    expect([80, 57, 49, 40, 30, 12].map(c => s.row("itself", c))).toEqual(["⧗ main waits for sub-5 · 1m 36s · step 9 · Look for places whe…   /follow sub-5",
      "⧗ main waits for sub-5 · 1m 36s · step 9   /follow sub-5", "⧗ main waits for sub-5 · 1m 36s   /follow sub-5", "⧗ main waits for sub-5 · 1m 36s",
      "⧗ main waits for sub-5", "⧗ main wai…"]);
    expect([59, 58, 48, 39, 38].map(c => s.row("written", c)), "what to do stays longest").toEqual(["⧗ sub-5 is still working · 1m 36s · write to main to go on",
      "⧗ sub-5 is still working · write to main to go on", "⧗ sub-5 works · 1m 36s · write to main to go on",
      "⧗ sub-5 works · write to main to go on", "⧗ write to main to go on"]);
    s.start(6);
    s.start(7);
    expect([70, 60, 45].map(c => s.row("itself", c))).toEqual(["⧗ main waits for 3 subagents: sub-5 (1m 36s) · +2 more   /agents",
      "⧗ main waits for 3 subagents   /agents", "⧗ main waits for 3 subagents   /agents"]);
  });
});
describe("MainWaitsTest", () => {
  test("aHostileTaskOrNameStaysOneEscapedLineInTheWindow", () => {
    const s = new Some(), tasks = ["日本語".repeat(40), "👩‍👩‍👧‍👦 family ".repeat(20), "a\x1b[31m\r\nb\u202ec ".repeat(20), ""], hows = ["itself", "written", "switch"] as const;
    for (const [i, task] of tasks.entries()) {
      for (const more of [false, true]) {
        const t = new Some();
        for (const n of more ? [1, 2, 3] : [1]) t.start(n, { task, customAgent: i === 2 ? "\x1b[2Jevil\nname" : "default" });
        for (let columns = 2; columns < 160; columns++) for (const how of hows) for (const grouping of [GROUPED, null]) {
          const row = t.row(how, columns, { grouping })!;
          expect(width(row, grouping), `${columns} columns: ${row}`).toBeLessThan(columns);
          expect(row).not.toMatch(/[\0-\x1f\x7f\u202e]/);
        }
      }
    }
    expect(s.row("itself")).toBeNull();
  });
});

describe("the status line's words", () => {
  test("say what the idle main agent waits for", () => {
    const s = new StatusState(), started = { task: "t", customAgent: "default", background: true };
    for (const n of [1, 2, 3]) s.apply(event(`sub-${n}`, "subagent.started", started));
    s.apply(event("sub-3", "subagent.waiting", { summary: "q" }));
    expect(s.line(["agents"])).toBe("2 running, 1 held");
    s.waitedFor = () => ({ all: 2, held: 1 });
    expect(s.line(["agents"]), "one is the user's").toBe("waiting for 2 subagents, 1 running, 1 held");
    expect(s.line(["otherAgents"]), "for the browser's header").toBe("1 running, 1 held");
    expect(s.snapshot([]), "the script's fields are what they were").toMatchObject({ agents: { running: 2, held: 1, names: ["sub-1", "sub-2", "sub-3"], waitedFor: 2 } });
    s.waitedFor = () => ({ all: 3, held: 1 });
    expect(s.line(["agents"])).toBe("waiting for 3 subagents, 1 held");
    s.waitedFor = () => ({ all: 1, held: 0 });
    s.apply(event("sub-3", "subagent.completed"));
    s.apply(event("sub-2", "subagent.completed"));
    expect(s.line(["agents"])).toBe("waiting for 1 subagent");
  });
});

/** A live session of a model that answers when the test says so. */
class Waiting {
  readonly u: Ui;
  model!: GatedModel;
  constructor(o: UiOptions = {}) { this.u = new Ui({ columns: 100, rows: 30, keys: [() => this.#over], ...o }); }
  #over = false;
  /** The rows under the input. */
  get rows(): string[] { return this.u.vt.lines.filter(l => /^[⧗?] /.test(l)); }
  get status(): string { return this.u.vt.lines.at(-1)!; }
  async run(body: () => Promise<void>, settings = "{}", before: Parameters<Ui["run"]>[1] = {}): Promise<void> {
    await this.u.run({ settings, interactive: true, provider: (bus, origin) => this.model ??= new GatedModel(bus, origin) }, { ...before, also: async () => {
      try { await until("the prompt", () => this.u.tui.reader.reading); await body(); }
      finally { this.#over = true; this.u.term.input.type("\x15/exit\r"); }
    } });
    expect(this.model.faults).toEqual([]);
  }
  /** The rows under the input at the moment that this text is written. */
  rowsAt(text: string): () => readonly string[] | null {
    let then: readonly string[] | null = null;
    this.u.term.onWrite = s => { if (then === null && s.includes(text)) then = this.rows; };
    return () => then;
  }
  type(text: string): void { this.u.term.input.type(text); }
  async asks(...agents: string[]): Promise<void> { await until(() => `calls of ${agents.join(", ")}; now ${this.model.waiting.join(", ")}`,
    () => agents.every(a => this.model.waiting.includes(a))); }
  async shows(row: string): Promise<void> { await until(() => `${row}, not ${JSON.stringify(this.u.vt.lines.slice(-6))}`, () => this.rows.some(r => r.includes(row))); }
  async gone(): Promise<void> { await until(() => `no row: ${this.rows.join("\n")}`, () => !this.rows.some(r => r.startsWith("⧗"))); }
  async idle(): Promise<void> { const settled = this.u.settled(20); await until("main is idle", settled); }
  /** Main starts these in the background and ends its turn. */
  async spawns(...tasks: string[]): Promise<void> {
    this.type("go\r");
    await this.asks("main");
    this.model.reply("main", js(tasks.map(t => `api.spawnAgent({task: ${JSON.stringify(t)}, background: true});`).join("\n") + "\n'started'"));
    await this.asks("main", "sub-1");
    this.model.reply("main", "Started.");
    await this.idle();
  }
}

describe("the row on the screen", () => {
  test("comes when main is idle, counts, and is gone before what follows prints", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("count TODOs", "count tests");
      await w.shows("⧗ main waits for 2 subagents: sub-1 (");
      await until("the status line", () => w.status.includes("waiting for 2 subagents"));
      w.type("a draft");
      const seconds = (): number => Number(/sub-1 \((\d+)s\)/.exec(w.rows.join())?.[1]), first = seconds();
      await until("the seconds go on", () => seconds() > first);
      expect(w.u.vt.lines.findLast(l => l.startsWith("> ")), "what is typed stays").toBe("> a draft");
      expect(w.u.vt.cursor[1]).toBe("> a draft".length);
      await w.asks("sub-2");
      w.model.reply("sub-1", "Three.");
      await w.asks("main");
      expect(w.rows, "main works, and waits for nobody").toEqual([]);
      w.model.reply("main", "sub-1 says three.");
      await w.shows("⧗ main waits for sub-2 · ");
      expect(w.rows[0]).toContain("count tests   /follow sub-2");
      w.model.reply("sub-2", "Four.");
      await w.asks("main");
      w.model.reply("main", "Three and four.");
      await until("the reply", w.u.shows("Three and four."));
      await w.gone();
      expect(w.status).not.toContain("subagent");
      expect(w.u.vt.text, "no row is left above").not.toContain("⧗");
    });
  }, 30_000);
  test("while main's own turn waits for one", async () => {
    const w = new Waiting();
    await w.run(async () => {
      w.type("go\r");
      await w.asks("main");
      expect(w.rows).toEqual([]);
      w.model.reply("main", js("api.spawnAgent({task: 'read it all'})"));
      await w.asks("sub-1");
      await w.shows("⧗ main waits for sub-1 · ");
      // Drawn anew since the subagent began.
      await until("the status line", () => /working [1-9]\d*s/.test(w.status));
      expect(w.status).not.toContain("subagent");
      w.model.reply("sub-1", "Read.");
      await w.asks("main");
      await w.gone();
      w.model.reply("main", "Done.");
      await until("the reply", w.u.shows("Done."));
    });
  }, 30_000);
  test("Esc, a message, /switch and back change it", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one", "two");
      await w.asks("sub-2");
      w.model.reply("sub-1", "One.");
      await w.asks("main");
      w.type("\x1b");
      await w.shows("⧗ sub-2 is still working · ");
      expect(w.rows[0]).toEndWith(" · write to main to go on");
      await until("the status line", () => w.status.includes("1 running"));
      expect(w.status).not.toContain("waiting for");
      await w.idle();
      w.type("/switch sub-1\r");
      await w.shows("/switch main to go on");
      w.type("/switch main\r");
      await w.shows("write to main to go on");
      await w.idle();
      w.u.tui.sendBeside(w.u.session, "well?", () => {});
      expect(w.rows, "gone as soon as main works").toEqual([]);
      await w.asks("main");
      w.model.reply("main", "Not yet.");
      await w.shows("⧗ main waits for sub-2 · ");
      w.model.reply("sub-2", "Two.");
      await w.asks("main");
      w.model.reply("main", "Now both.");
      await until("the reply", w.u.shows("Now both."));
    });
  });
  test("the words change at once, not with the next second", async () => {
    const w = new Waiting();
    await w.run(async () => {
      // No second ever ends here: only the change itself can draw the row anew.
      w.u.tui.screen.subagents.clock = () => 1_000_000;
      await w.spawns("one", "two");
      await w.asks("sub-2");
      w.model.reply("sub-1", "One.");
      await w.asks("main");
      w.model.reply("main", "One is done.");
      await w.idle();
      expect(w.rows).toEqual(["⧗ main waits for sub-2 · 0s · two   /follow sub-2"]);
      w.type("/follow sub-2\r");
      await until("the watch", () => w.u.tui.following === "sub-2");
      expect(w.rows, "it needn't say how to follow").toEqual(["⧗ main waits for sub-2 · 0s · two"]);
      w.type("\x1b");
      await until("its end", () => w.u.tui.following === null);
      expect(w.rows).toEqual(["⧗ main waits for sub-2 · 0s · two   /follow sub-2"]);
      await w.idle();
      w.type("/switch sub-1\r");
      await until("the switch", () => w.u.tui.talking === "sub-1" && w.u.tui.reader.reading);
      expect(w.rows, "main goes on after /switch main").toEqual(["⧗ sub-2 is still working · 0s · /switch main to go on"]);
      w.type("/switch main\r");
      await until("the way back", () => w.u.tui.talking === null && w.u.tui.reader.reading);
      expect(w.rows).toEqual(["⧗ main waits for sub-2 · 0s · two   /follow sub-2"]);
      const asks = Promise.withResolvers<readonly string[]>();
      w.u.session.bus.subscribe(e => { if (e.type === "subagent.waiting") queueMicrotask(() => asks.resolve(w.rows)); });
      w.model.reply("sub-2", js("api.writeFile('a.txt', 'one')"));
      expect((await asks.promise).at(-1), "one that asks").toBe("⧗ main waits for sub-2 · 0s · it waits for you   /answer sub-2");
    });
  }, 30_000);
  test("with autoTurns 0 main never goes on by itself", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one");
      await w.shows("write to main to go on");
      w.model.reply("sub-1", "One.");
      await w.gone();
    }, '{"agent": {"autoTurns": 0}}');
  });
  test("one that the user started", async () => {
    const w = new Waiting();
    await w.run(async () => {
      w.type("/a-jack look around\r");
      await w.asks("sub-1");
      await w.shows("⧗ jack is still working · ");
      expect(w.rows[0]).toEndWith(" · its reply shows here");
      expect(w.status).toContain("1 running");
      const then = w.rowsAt("done after 0 steps");
      w.model.reply("sub-1", "Nothing there.");
      await until("its end", () => then() !== null);
      expect(then(), "the row is gone before its end prints").toEqual([]);
      await w.gone();
      await until("its reply", w.u.shows("Nothing there."));
    }, "{}", { before: ({ home }) => { file(join(home, ".jharness/agents/jack/agent.json"), '{"description": "looks"}'); } });
  });
  test("the row of questions goes above it, and both give way", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("write it");
      w.model.reply("sub-1", js("api.writeFile('a.txt', 'one')"));
      await w.shows("? 1 waiting: sub-1");
      await w.shows("it waits for you   /answer sub-1");
      expect(w.rows.map(r => r[0])).toEqual(["?", "⧗"]);
      w.u.term.resize(100, 9);
      await w.gone();
      expect(w.rows.map(r => r[0]), "a small window keeps the question").toEqual(["?"]);
      w.u.term.resize(100, 10);
      await w.shows("⧗");
      await w.idle();
      w.type("/answer sub-1\r");
      await until("the question", () => w.u.shows("[n] no: ")() && w.u.tui.reader.reading);
      expect(w.rows, "both give way").toEqual([]);
      w.type("y\r");
      await w.asks("sub-1");
      await w.shows("⧗ main waits for sub-1 · ");
      w.model.reply("sub-1", "Written.");
      await w.asks("main");
      w.model.reply("main", "It is written.");
      await until("the reply", w.u.shows("It is written."));
    });
  });
  test("a dumb terminal gets one line for each wait", async () => {
    const u = new Ui({ input: "", open: true });
    let model: GatedModel | undefined;
    const asks = (...a: string[]): Promise<void> => until(`calls of ${a}`, () => a.every(x => model?.waiting.includes(x))), LINE = "main waits for ";
    await u.run({ interactive: true, provider: (bus, origin) => model ??= new GatedModel(bus, origin) }, { also: async () => {
      u.term.input.type("go\n");
      await asks("main");
      model!.reply("main", js("api.spawnAgent({task: 'one', background: true});\napi.spawnAgent({task: 'two', background: true});\n'started'"));
      await asks("main", "sub-1", "sub-2");
      model!.reply("main", "Started.");
      await until("the line", () => u.screen.includes("⧗ main waits for 2 subagents: sub-1 · sub-2   /agents\n> "));
      u.term.input.type("/mode\n");
      await until("the command", () => u.screen.includes("Mode:"));
      await until("the prompt", () => u.tui.reader.reading);
      expect(times(u.screen, LINE), "a command brings no second one").toBe(1);
      model!.reply("sub-1", "One.");
      await asks("main");
      model!.reply("main", "One is done.");
      await until("the next line", () => u.screen.includes("⧗ main waits for sub-2 · two   /follow sub-2\n> "));
      model!.reply("sub-2", "Two.");
      await asks("main");
      model!.reply("main", "Both are done.");
      await until("the end", () => u.screen.includes("Both are done.") && u.tui.reader.reading);
      expect(times(u.screen, LINE)).toBe(2);
      u.term.input.end();
    } });
    expect(logged(u.opened, "subagent.completed").length).toBe(2);
  });
});

/** Spec 269: whose replies main got, beside what its request holds. */
describe("the line that names the finished", () => {
  const LINE = /▸ (.+?) finished; the main agent (goes on|reads)/g;
  const named = (w: Waiting): string[] => [...w.u.plain.matchAll(LINE)].map(m => `${m[2]}: ${m[1]}`);
  /** The subagents whose replies are in main's request. */
  const handed = (w: Waiting): string[] => [...w.model.request("main")!.messages.at(-1)!.content.matchAll(/^(sub-\d+) \((\w+) after/gm)].map(m => `${m[1]} (${m[2]})`);
  test("two that end at once are each named once, with the turn that has their reply", async () => {
    const w = new Waiting(), got: string[][] = [];
    await w.run(async () => {
      await w.spawns("one", "two");
      await w.asks("sub-2");
      w.model.reply("sub-1", "One.");
      w.model.reply("sub-2", "Two.");
      for (let n = 0; n < 2; n++) {
        await w.asks("main");
        got.push(handed(w));
        w.model.reply("main", `Read ${n}.`);
        await w.idle();
        if (got.flat().length === 2) break;
      }
      expect(got.flat()).toEqual(["sub-1 (done)", "sub-2 (done)"]);
      expect(named(w)).toEqual(got.map(g => "goes on: " + g.join(" and ")));
    });
  }, 30_000);
  test("one that ends after the turn was decided on is named too", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one", "two");
      await w.asks("sub-2");
      // Main's turn waits for the loop, as behind a /compact, until the second one has ended.
      const free = Promise.withResolvers<void>(), { session } = w.u, turn = session.deliveryTurn.bind(session);
      session.deliveryTurn = async d => { await free.promise; return turn(d); };
      w.model.reply("sub-1", "One.");
      await until("main's turn", () => w.u.tui.busy);
      expect(named(w), "nothing is said before").toEqual([]);
      w.model.reply("sub-2", "Two.");
      await until("its end", () => session.subagents!.running().length === 0);
      free.resolve();
      await w.asks("main");
      expect(handed(w)).toEqual(["sub-1 (done)", "sub-2 (done)"]);
      expect(named(w)).toEqual(["goes on: sub-1 (done) and sub-2 (done)"]);
      w.model.reply("main", "Both.");
      await w.idle();
    });
  }, 30_000);
  test("after Esc, a stopped one and a failed one come with the message", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one", "two", "three");
      await w.asks("sub-2", "sub-3");
      w.model.reply("sub-1", "One.");
      await w.asks("main");
      w.type("\x1b");
      await w.idle();
      w.type("/stop sub-2\r");
      await until("its stop", w.u.shows("Stopped sub-2."));
      w.model.fail("sub-3", "no luck");
      await until("its end", () => w.u.session.subagents!.running().length === 0);
      await w.idle();
      expect(named(w), "no turn starts, so nothing says that main goes on").toEqual(["goes on: sub-1 (done)"]);
      w.type("well?\r");
      await w.asks("main");
      expect(handed(w)).toEqual(["sub-2 (stopped)", "sub-3 (error)"]);
      expect(named(w)).toEqual(["goes on: sub-1 (done)", "reads: sub-2 (stopped) and sub-3 (failed)"]);
      expect(w.u.term.text, "the failed one alone is red").toContain("\x1b[31msub-3 (failed)\x1b[0m");
      w.model.reply("main", "I see.");
      await w.idle();
      w.type("and?\r");
      await w.asks("main");
      w.model.reply("main", "Nothing.");
      await w.idle();
      expect(named(w).length, "a message with no reply beside it").toBe(2);
    });
  }, 30_000);
  test("a follow-up tells its own steps, and is named again", async () => {
    const w = new Waiting();
    /** Answers this agent's n-th call. */
    const nth = async (agent: string, n: number, text: string): Promise<void> => {
      await until(() => `call ${n} of ${agent}; now ${w.model.calls(agent)}`, () => w.model.calls(agent) === n && w.model.waiting.includes(agent));
      w.model.reply(agent, text);
    };
    await w.run(async () => {
      await w.spawns("one");
      for (const [i, text] of [js("1"), js("2"), "One."].entries()) await nth("sub-1", i + 1, text);
      for (const [i, text] of [js("api.messageAgent({agent: 'sub-1', message: 'more'})"), "Asked."].entries()) await nth("main", i + 3, text);
      for (const [i, text] of [js("3"), "More."].entries()) await nth("sub-1", i + 4, text);
      await nth("main", 5, "Thanks.");
      await w.idle();
      expect(named(w)).toEqual(["goes on: sub-1 (done, 2 steps)", "goes on: sub-1 (done, 1 step)"]);
    });
  }, 30_000);
  test("/follow all: the end line first, then the name alone", async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one");
      w.type("/follow all\r");
      await until("the watch", () => w.u.tui.following === "all");
      w.model.reply("sub-1", "One.");
      await w.asks("main");
      expect(named(w)).toEqual(["goes on: sub-1"]);
      expect(w.u.plain.indexOf("▸ sub-1 finished;")).toBeGreaterThan(w.u.plain.indexOf("▸ [sub-1] done after 0 steps"));
      w.model.reply("main", "Fine.");
      await w.idle();
    });
  }, 30_000);
  for (const events of ["none", "steps"]) test(`/follow sub-1 at /events ${events}: it starts on a line of its own, right under the reply`, async () => {
    const w = new Waiting();
    await w.run(async () => {
      await w.spawns("one");
      w.type(`/events ${events}\r`);
      await until("the choice", () => w.u.tui.events === events);
      await w.idle();
      w.type("/follow sub-1\r");
      await until("the watch", () => w.u.tui.following === "sub-1");
      w.model.reply("sub-1", "Report of a");
      await w.asks("main");
      const { lines } = w.u.vt, at = lines.findIndex(l => l.startsWith("Report of a"));
      expect(lines.slice(at, at + 3).filter(l => !l.startsWith("▸ [sub-1] done")).slice(0, 2)).toEqual(["Report of a", expect.stringMatching(/^▸ sub-1( \(done\))? finished; /)]);
      w.model.reply("main", "Fine.");
      await w.idle();
    });
  }, 30_000);
});
