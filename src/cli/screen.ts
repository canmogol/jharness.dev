// The rows at the bottom of the screen (specs 042, 068, 110, 111, 128, 263): the plugins' rows, dictation, the waiting line, the waiting questions, what the main
// agent waits for, and the status line; the start of the screen; and what a new window size does.
import type { Session } from "../agent/session.ts";
import type { ExtensionChange } from "../agent/extensionchange.ts";
import { main, type Event } from "../events/bus.ts";
import * as F from "../events/files.ts";
import { readText } from "../events/readtext.ts";
import { answer } from "./terminal.ts";
import { MainWaits, waitsRow, type Waits } from "./mainwaits.ts";
import { PluginRows } from "./pluginrows.ts";
import { StatusLine } from "./statusline.ts";
import * as Script from "./statusscript.ts";
import { StatusScript } from "./statusscript.ts";
import { escape } from "./terminalsafe.ts";
import type { Tui } from "./tui.ts";
import { FRAME_MS, WaitingLine } from "./waitingline.ts";

export class Screen {
  statusLine: StatusLine | null = null;
  waiting: WaitingLine | null = null;
  /** Whether its row is on the screen. */
  #waits = false;
  plugins: PluginRows | null = null;
  /** Spec 263: the subagents that work, and the row that says what the main agent waits for; the row as it was made last, and for what and which second. */
  readonly subagents = new MainWaits();
  #mainRow: { readonly key: string; readonly second: number; readonly text: string } | null = null;
  /** Whether a dumb terminal was told that main waits, since its last turn. */
  #told = false;
  #asking = 0;
  /** Why the user's status script isn't used, told with the other lines of the start. */
  problem: string | null = null;
  /** Whether there are rows at the bottom at all: not on a dumb terminal, nor before the session shows. */
  on = false;
  #text = "";
  #frame = 0;
  #moved = false;
  #frames: ReturnType<typeof setInterval> | null = null;
  constructor(private readonly tui: Tui) { tui.terminal.onResize(() => this.#resized()); }

  // ---- The start and the end

  async start(session: Session): Promise<void> {
    const { tui } = this, { ui, sandbox } = session.settings;
    this.subagents.clock = () => session.clock.millis();
    if (!tui.live) return;
    let script: StatusScript | null = null;
    // With ui.statusLine off its row is empty, but the questions' row still shows.
    try { if (ui.statusLine.length > 0) script = StatusScript.load(session.home, sandbox, tui.engine); }
    catch (e) {
      const why = "~/.jharness/statusline.js " + (e as Error).message;
      session.bus.publish(main(0), "statusline.failed", { reason: "file", error: why });
      this.problem = escape(`Status line script not used: ${why}; showing the default line`);
    }
    this.on = true;
    const s = this.statusLine = new StatusLine(session, ui.statusLine, script, line => { this.#text = line; this.redraw(); }, text => this.notice(text)),
      { clock } = session;
    s.state.clock = () => clock.millis();
    s.state.waitedFor = () => {
      const w = this.tui.busy ? null : this.waits, agents = w?.how === "waits" ? w.agents : [];
      return { all: agents.length, held: agents.filter(a => a.held).length };
    };
    await s.readCost();
    if (ui.waitingLine) {
      this.waiting = new WaitingLine(ui.thinking === "show");
      this.waiting.clock = () => clock.millis();
    }
    // Whenever plugins may load, so that one that a reload starts gets its row too; what they showed while the session opened isn't told again.
    if (session.pluginsOff === null) {
      this.plugins = new PluginRows(ui.pluginRows);
      this.plugins.seed(session.plugins?.list().map(p => [p.name, p.line] as const) ?? []);
    }
    this.#frames = setInterval(() => this.#nextFrame(), FRAME_MS);
  }
  /** Spec 078: the screen is empty but for the banner at its top. */
  clear(): void { if (this.tui.live) this.tui.reader.clearScreen(); }
  /**
   * The prompt starts at the bottom, and output pushes the screen up from there (spec 058): the cursor goes to where the thin line is, above the prompt and the
   * status line. A terminal that doesn't say where the cursor is keeps it where it is.
   */
  async startAtBottom(): Promise<void> {
    const { terminal: t, live, reader } = this.tui;
    if (!live) return;
    await this.statusLine?.refreshNow();
    const giveBack = t.raw();
    try {
      t.write("\x1b[6n");
      const said = await answer(t.input, /\x1b\[[0-9]+;[0-9]+R/), row = Number(/\[([0-9]+);/.exec(said ?? "")?.[1] ?? NaN) - 1;
      if (t.rows > 0 && row >= 0) t.write("\r\n".repeat(Math.max(0, t.rows - 3 - row)));
      reader.display.leave();
    } finally { giveBack(); }
  }
  stop(): void {
    if (this.#frames !== null) clearInterval(this.#frames);
    this.#frames = null;
    this.statusLine?.close();
    this.statusLine = this.waiting = this.plugins = null;
    if (this.on) this.tui.reader.display.close();
    this.on = false;
  }
  #resized(): void {
    this.tui.reader.resized();
    this.statusLine?.request();
  }

  // ---- The rows

  /** One frame of what moves, and one more to take it away. */
  #nextFrame(): void {
    const s = this.statusLine;
    if (s === null) return;
    this.waiting?.follow(s.state.agent);
    if (this.#mainRow !== null && this.#second() !== this.#mainRow.second) this.redraw();
    const moves = (this.waiting?.active ?? false) || (this.tui.dictation?.active ?? false);
    if (!moves && !this.#moved) return;
    this.#moved = moves;
    this.#frame++;
    this.redraw();
  }
  /**
   * What waited is over: its row goes before anything prints what came. Taken away later, it would stay empty under a prompt that was drawn meanwhile. At a
   * step's end the next wait is about to take it over.
   */
  follow(e: Event): void {
    const { waiting } = this;
    waiting?.onEvent(e);
    const ends = e.type === "model.delta" || e.type === "turn.completed" || e.type === "loop.result";
    const others = this.subagents.onEvent(e);
    if (e.type === "turn.started" && e.agent === "main") this.#told = false;
    if (ends && this.#waits && !waiting?.active || others) this.redraw();
  }
  /** The terminal asks something now, or that was answered: the user is the one waited for meanwhile. */
  asking(now: boolean): void {
    this.#asking = Math.max(0, this.#asking + (now ? 1 : -1));
    this.waiting?.asking(now);
    this.plugins?.asking(now);
    this.redraw();
  }
  redraw(): void { if (this.on) this.tui.reader.display.status(this.#rows()); }
  #rows(): string[] {
    const { tui: { terminal: { rows, columns, unicode }, styler: s, dictation }, statusLine } = this, out: string[] = [];
    for (const r of this.plugins?.render(rows, columns) ?? []) {
      const text = escape(r.text);
      out.push((r.name === "" ? "" : s.dim(escape(r.name) + " · ")) + (r.tone === "error" ? s.error(text) : r.tone === "dim" ? s.dim(text) : text));
    }
    out.push(...dictation?.rows(this.#frame, unicode, columns, rows) ?? []);
    if (statusLine === null) return out;
    const wait = this.waiting?.render(statusLine.state.profile, this.#frame, unicode, columns) ?? null, asks = statusLine.state.waitingRow(columns);
    this.#waits = wait !== null;
    if (wait !== null) { const line = escape(wait), space = line.indexOf(" "); out.push(s.bold("step", line.slice(0, space)) + line.slice(space)); }
    if (asks !== null) out.push(s.bold("warning", escape(asks)));
    const main = this.#mainWaits();
    if (main !== null) out.push(s.bold(main.how === "written" || main.how === "switch" ? "warning" : "step", main.text.slice(0, 1)) + main.text.slice(1));
    if (this.#text !== "") out.push(s.dim(this.#text));
    return out;
  }

  // ---- What the main agent waits for (spec 263)

  get waits(): Waits | null { return this.subagents.waits(this.tui.mainNow, this.tui.talking ?? "main"); }
  #second(): number { return Math.trunc(this.subagents.clock() / 1000); }
  /** The row, made anew once a second, or when it is about others or for another window. */
  #mainWaits(): { how: Waits["how"]; text: string } | null {
    const { tui: { terminal: { rows, columns, unicode, grouping }, following } } = this, w = rows < 10 || this.#asking > 0 ? null : this.waits;
    if (w === null) { this.#mainRow = null; return null; }
    const second = this.#second(), key = JSON.stringify([w.how, following, columns, w.agents.map(a => [a.name, a.label, a.since, a.held])]);
    if (this.#mainRow?.key !== key || this.#mainRow.second !== second)
      this.#mainRow = { key, second, text: waitsRow(w, { now: this.subagents.clock(), columns, unicode, grouping, following }) };
    return { how: w.how, text: this.#mainRow.text };
  }
  /** On a dumb terminal one line says it, before the prompt that comes after main's turn. */
  tellWaits(): void {
    const { tui } = this, { columns, unicode, grouping } = tui.terminal, w = tui.live || this.#told ? null : this.waits;
    if (w?.how !== "waits") return;
    this.#told = true;
    tui.print(waitsRow(w, { now: 0, columns: columns > 1 ? columns : 80, unicode, grouping, printed: true }));
  }

  // ---- Lines above the prompt

  /** A line from beside the prompt, as an error. */
  notice(text: string): void { this.tui.line(this.tui.styler.error(this.tui.wrap(escape(text)))); }
  /** Spec 097: what the browser did. */
  browserNote(text: string): void { this.tui.line(this.tui.styler.dim(escape("▸ from the browser: " + text))); }

  // ---- The user's script (spec 175)

  /** How the script on disk differs from the one that runs; null when it doesn't, or no status line would run it. */
  scriptChange(session: Session): ExtensionChange | null {
    const s = this.statusLine, f = Script.file(session.home);
    if (s === null || session.settings.ui.statusLine.length === 0) return null;
    let now: string | null;
    try { now = F.isThere(f) ? readText(f) : null; } catch { now = ""; }
    const was = s.scriptSource;
    return was === now ? null : { kind: "statusline", name: "~/.jharness/statusline.js", scope: "user",
      what: was === null ? "added" : now === null ? "removed" : "changed", detail: "" };
  }
  /** /extensions reload loads it again when it changed; gives what it did, or null. */
  async reloadScript(session: Session): Promise<ExtensionChange | null> {
    const c = this.scriptChange(session);
    if (c === null) return null;
    let next: StatusScript | null;
    try { next = StatusScript.load(session.home, session.settings.sandbox, this.tui.engine); }
    catch (e) {
      const detail = (e as Error).message;
      session.bus.publish(main(0), "statusline.failed", { reason: "file", error: "~/.jharness/statusline.js " + detail });
      return { ...c, what: "broken", detail };
    }
    await this.statusLine?.useScript(next);
    session.bus.publish(main(0), "statusline.reloaded", { from: next ? "script" : "default" });
    return c;
  }
}
