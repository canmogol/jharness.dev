// Terminals that forget the scroll region, which keeps the status rows at the bottom: xterm.js and tmux do at each resize, others when something else on the
// terminal resets it. The prompt has to stay above the status rows whatever happened, and on every other terminal nothing may look different.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { History } from "../../src/cli/history.ts";
import { LineReader } from "../../src/cli/linereader.ts";
import { Gen } from "../support/gen.ts";
import { until } from "../support/until.ts";
import { Vt } from "../support/vt.ts";
import { jh, js } from "../agent/opened.ts";
import { file, temp } from "../support/help.ts";
import { Fake, HOLD, Ui, wait, type Key } from "./ui.ts";

const SEED = 246, RULE = "─".repeat(20), PROMPT = `${RULE}\n> `;

/** A prompt under output that filled the screen, on a terminal that plays all it gets at once. */
class Prompt {
  readonly t: Fake;
  readonly vt: Vt;
  readonly reader: LineReader;
  status: string[];
  constructor(columns = 40, rows = 12, status = ["status"]) {
    this.t = new Fake(false, { columns, rows });
    this.vt = new Vt(columns, rows);
    this.t.onWrite = s => this.vt.write(s);
    this.reader = new LineReader(this.t, new History(null));
    this.t.onResize(() => this.reader.resized());
    this.reader.display.status(this.status = status);
    for (let i = 0; i < rows + 3; i++) this.reader.display.print(`output ${i}\r\n`);
  }
  show(rows: string[]): void { this.reader.display.status(this.status = rows); }
  /** Reads one line, with what `during` does while the prompt stands there. */
  async read(during: () => unknown, line = ""): Promise<void> {
    const said = this.reader.readLine(() => PROMPT);
    await until("the prompt", () => this.reader.reading);
    await Bun.sleep(0);
    await during();
    this.t.input.type(line + "\r");
    await said;
  }
  /** The window as the user sees it: the prompt with its thin line and the status rows under it, the cursor behind what is typed. */
  looksRight(typed = ""): void {
    const { vt, status } = this, { lines, rows } = vt, n = status.length;
    expect(lines.slice(rows - n - 2), vt.text).toEqual([RULE, `> ${typed}`.trimEnd(), ...status]);
    expect(vt.cursor).toEqual([rows - n - 1, 2 + typed.length]);
  }
  /** The window changes and is back before JHarness can look at its size; `heard`: a signal came. */
  thereAndBack(columns: number, rows: number, heard: boolean): void {
    const { t, vt } = this, was = [vt.cols, vt.rows] as const;
    vt.resize(columns, rows, { bottom: true, back: true });
    vt.resize(...was, { bottom: true, back: true });
    if (heard) t.resize(...was);
  }
}

describe("a terminal that forgets the scroll region", () => {
  for (const status of [["status"], ["plugin", "waiting", "status"]]) {
    const n = `${status.length} status rows`;
    test(`text above the prompt, ${n}`, async () => {
      const p = new Prompt(40, 12, status);
      await p.read(() => {
        p.looksRight();
        p.vt.forget();
        p.reader.printAbove("a reply");
        p.looksRight();
        expect(p.vt.lines.at(-status.length - 3)).toBe("a reply");
        p.vt.forget();
        p.reader.printAbove("two\nlines");
        p.looksRight();
      });
    });
    test(`the next prompt after a line that was sent, ${n}`, async () => {
      const p = new Prompt(40, 12, status);
      await p.read(() => p.vt.forget(), "hello");
      await p.read(() => {
        p.looksRight();
        expect(p.vt.lines).toContain("> hello");
      });
    });
    test(`a line that grows, ${n}`, async () => {
      const p = new Prompt(40, 12, status);
      await p.read(async () => {
        p.vt.forget();
        p.t.input.type("x".repeat(50));
        await until("the line", () => p.vt.text.includes("x".repeat(12) + "\n"));
        expect(p.vt.lines.slice(-status.length)).toEqual(status);
        expect(p.vt.lines.at(-status.length - 1)).toBe("x".repeat(12));
      });
    });
    test(`status rows that change, ${n}`, async () => {
      const p = new Prompt(40, 12, status);
      await p.read(() => {
        p.vt.forget();
        p.show(["new", ...status]);
        p.looksRight();
        p.vt.forget();
        p.show(["other"]);
        // The rows given back stay empty above the one that is left until something is printed.
        expect(p.vt.lines.at(-1)).toBe("other");
        p.reader.printAbove("text\n".repeat(12) + "text");
        p.looksRight();
      });
    });
    test(`Ctrl-L, ${n}`, async () => {
      const p = new Prompt(40, 12, status);
      await p.read(() => {
        p.vt.forget();
        p.reader.clearScreen();
        p.reader.redisplay();
        p.reader.printAbove("text\n".repeat(12) + "text");
        p.looksRight();
      });
    });
    for (const [columns, rows] of [[40, 8], [40, 5], [30, 12], [25, 7]] as const) {
      test(`${columns}x${rows} and back with one signal, ${n}`, async () => {
        const p = new Prompt(40, 12, status);
        await p.read(async () => {
          p.thereAndBack(columns, rows, true);
          p.looksRight();
          p.reader.printAbove("a reply");
          p.looksRight();
        });
      });
      test(`${columns}x${rows} and back without a word, ${n}`, async () => {
        const p = new Prompt(40, 12, status);
        await p.read(() => {
          p.thereAndBack(columns, rows, false);
          p.reader.printAbove("a reply");
          expect(p.vt.cursor[0], p.vt.text).toBeLessThanOrEqual(11 - status.length);
          expect(p.vt.lines[p.vt.cursor[0]]).toBe(">");
        }, "hi");
        await p.read(() => p.looksRight());
      });
    }
  }
  test("text that comes in pieces keeps the character at the window's edge", () => {
    const p = new Prompt(40, 12), { display } = p.reader;
    for (const s of ["x".repeat(39) + "y", "z", "\r\n", "x".repeat(40), "\r\nend\r\n"]) display.print(s);
    expect(p.vt.lines.slice(-6)).toEqual(["x".repeat(39) + "y", "z", "x".repeat(40), "end", "", "status"]);
  });
  test("a window without rows, or with a single one, is no error", () => {
    const p = new Prompt(40, 12);
    for (const rows of [0, 1, 2, 12, 0, 12]) { p.t.resize(40, rows); p.reader.display.print("text\r\n"); }
    p.t.resize(0, 0);
    p.t.resize(0, 0);
  });
  test("a window that got lower in a terminal that takes the bottom rows away", async () => {
    const p = new Prompt(40, 12, ["plugin", "waiting", "status"]);
    await p.read(() => {
      p.vt.resize(40, 9, { bottom: true });
      p.t.resize(40, 9);
      p.looksRight();
    });
  });
  test("whatever comes, the cursor is on the input row and the status rows are under it", async () => {
    for (let round = 0; round < 40; round++) {
      const g = new Gen(SEED + round), p = new Prompt(30 + g.below(20), 9 + g.below(8), ["status"]), said: string[] = [];
      const size = [p.vt.cols, p.vt.rows] as const, pool = ["plugin · on", "waiting", "1 question waiting"];
      for (let line = 0; line < 4; line++) await p.read(async () => {
        for (let i = 0; i < 12; i++) {
          const what = g.below(6);
          said.push(["forget", "there and back", "print", "wide", "status", "type"][what]!);
          if (what === 0) p.vt.forget();
          else if (what === 1) p.thereAndBack(size[0], 4 + g.below(size[1] - 4), true);
          else if (what === 2) p.reader.printAbove("line\n".repeat(g.below(4)) + "line " + i);
          else if (what === 3) p.reader.printAbove("w".repeat(g.below(3 * size[0])));
          else if (what === 4) p.show([...Array.from({ length: g.below(3) }, () => g.of(pool)), "status " + i]);
          else { p.t.input.type("a"); await Bun.sleep(0); await until("the key", () => !p.t.input.ready); await Bun.sleep(0); }
          const { vt, reader: { buffer: { text } } } = p, at = vt.cursor[0], where = `round ${round}: ${said.join(", ")}\n${vt.text}`;
          expect(vt.lines.slice(vt.rows - p.status.length), where).toEqual(p.status);
          expect(at, where).toBeLessThan(vt.rows - p.status.length);
          expect(vt.lines[at], where).toBe(`> ${text}`.trimEnd());
        }
      });
    }
  }, 30_000);
});

describe("the whole UI", () => {
  const AGENT = '{"description":"Reviews code"}';
  /** The screen as the terminal plays it while it runs, with what `at` does to it once. */
  const played = async (keys: (u: Ui, vt: () => Vt, settled: () => boolean) => Key[], replies: readonly string[]): Promise<Vt> => {
    // eslint-disable-next-line prefer-const -- the keys ask for it before it is there
    let vt!: Vt;
    const u: Ui = new Ui({ columns: 80, rows: 20, keys: keys(new Proxy({} as Ui, { get: (_, k) => Reflect.get(u, k, u) as unknown }), () => vt,
      () => settled()) }), settled = u.settled();
    vt = new Vt(80, 20);
    u.term.onWrite = s => vt.write(s);
    const home = join(temp(), "home");
    file(jh(home, "agents/code-reviewer/agent.json"), AGENT);
    await u.run({ home, replies: [...replies] });
    return vt;
  };
  const right = (vt: Vt): (() => boolean) => () => {
    expect(vt.lines.at(-3), vt.text).toMatch(/^─+$/);
    expect(vt.lines.at(-2), vt.text).toBe(">");
    expect(vt.lines.at(-1), vt.text).toMatch(/turn|replay/);
    expect(vt.cursor).toEqual([18, 2]);
    return true;
  };
  for (const [how, spoil] of Object.entries({
    "forgotten": (vt: Vt): void => vt.forget(),
    "forgotten with the bottom rows": (vt: Vt): void => { vt.resize(80, 12, { bottom: true, back: true }); vt.resize(80, 20, { bottom: true, back: true }); },
  })) test(`${how}: a message, an agent's reply in the background, /clear`, async () => {
    await played((u, vt, settled) => {
      const bad = (): boolean => { spoil(vt()); return true; }, good = (): boolean => right(vt())();
      return ["one\r", settled, good, bad, "two\r", settled, good, bad, "/a-code-reviewer Hi\r", () => u.screen.includes("I review code."), settled, good, bad,
        "/clear\r", settled, bad, "/help\r", settled, good, "/exit\r"];
    }, ["Line.\n".repeat(30) + "End.", "Second.", "Hi! I review code."]);
  }, 30_000);
  test("in a window of few rows each line of a reply stands by itself", async () => {
    for (const rows of [2, 3, 4]) {
      const u: Ui = new Ui({ columns: 80, rows, keys: ["one\r", () => settled(), "two\r", () => settled(), "/exit\r"] }), settled = u.settled();
      await u.run({ replies: ["First.\nSecond.\nThird.", "Fourth.\nFifth."] });
      const { vt } = u, all = [...vt.scrolledOff, ...vt.lines];
      expect(["First.", "Second.", "Third.", "Fourth.", "Fifth."].filter(l => !all.includes(l)), `${rows} rows: none is written over another\n${all.join("\n")}`).toEqual([]);
    }
  }, 30_000);
  test("a terminal that keeps the region shows what it showed before", async () => {
    const u: Ui = new Ui({ columns: 60, rows: 18, keys: ["one\r", "write\r", "/follow all\r", "x".repeat(200) + "\r", "/agents\r", "/help\r", "/mo\t", "\t\t",
      "\x03", "\x12on\x07", "long\r"].flatMap<Key>(k => [k, k.endsWith("\r") ? () => settled() : wait(60)]).concat("/exit\r") }), settled = u.settled();
    await u.run({ settings: '{"permissions": {"mode": "auto"}}', replies: ["Line.\n".repeat(30) + "End.", js("api.writeFile('a.txt', 'x\\n'.repeat(30))"),
      "Written.", "w".repeat(500), "wide ".repeat(100)] });
    const { text } = u.term, vt = Vt.play(60, 18, text), before = Vt.play(60, 18, text.replace(HOLD, ""));
    expect(text.match(HOLD)?.length, "the region was set again").toBeGreaterThan(20);
    expect(vt.lines).toEqual(before.lines);
    expect(vt.scrolledOff).toEqual(before.scrolledOff);
    expect(vt.cursor).toEqual(before.cursor);
  }, 30_000);
});
