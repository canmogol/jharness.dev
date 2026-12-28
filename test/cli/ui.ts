// The terminal UI on a terminal that a test plays: what it writes is kept, and its keys come from a script.
import type { Session } from "../../src/agent/session.ts";
import { Speaker } from "../../src/cli/abovewriter.ts";
import { KeyInput } from "../../src/cli/keys.ts";
import type { Tty } from "../../src/cli/terminal.ts";
import { Tui, type TuiOptions } from "../../src/cli/tui.ts";
import type { Grouping } from "../../src/cli/width.ts";
import type { Event } from "../../src/events/bus.ts";
import { levelOf } from "../../src/events/eventlevel.ts";
import type { HostClock } from "../../src/events/clock.ts";
import type { Fields } from "../../src/events/json.ts";
import { open, TEST_ENGINE, type Opened, type Setup } from "../agent/opened.ts";
import { letGo } from "../support/agentwaits.ts";
import { until } from "../support/until.ts";
import { Vt } from "../support/vt.ts";

export interface Size { readonly columns?: number; readonly rows?: number }
export class Fake implements Tty {
  readonly input: KeyInput;
  text = "";
  readonly unicode = true;
  readonly echoes = false;
  grouping: Grouping = null;
  columns: number;
  rows: number;
  /** Whether somebody holds it in raw mode. */
  held = 0;
  stops = 0;
  #resized: (() => void)[] = [];
  #stop: () => Promise<void> = async () => {};
  /** Gets every write, for a test that watches. */
  onWrite: (s: string) => void = () => {};
  constructor(readonly dumb: boolean, { columns = 200, rows = 50 }: Size = {}, clock?: HostClock) {
    this.input = new KeyInput(clock);
    [this.columns, this.rows] = [columns, rows];
  }
  write(s: string): void { this.text += s; this.onWrite(s); }
  raw(): () => void { this.held++; let given = false; return () => { if (!given) this.held--; given = true; }; }
  onResize(f: () => void): void { this.#resized.push(f); }
  resize(columns: number, rows: number): void { [this.columns, this.rows] = [columns, rows]; for (const f of this.#resized) f(); }
  drops = 0;
  onDropped(f: () => void): void { this.dropped = f; }
  dropped: () => void = () => {};
  /** Whether it takes what is written, for a test that stalls it. */
  takes = true;
  async flushed(ms: number): Promise<boolean> { if (!this.takes) await Bun.sleep(ms); return this.takes; }
  onStop(f: () => Promise<void>): void { this.#stop = f; }
  askStop(): void { void this.#stop(); }
  async stop(): Promise<void> { this.stops++; }
  async close(): Promise<void> {}
}
/** Text without what moves the cursor and colors it, and without the carriage returns. */
export const plain = (s: string): string => s.replace(/\x1b(?:\[[0-9;?>=]*[a-zA-Z]|[78=>D])|\r/g, "");
/** What sets the scroll region again and gets the cursor out of the status rows; on a terminal where all is well it changes nothing. */
export const HOLD = /\x1b7\x1b\[r\x1b8(?:\x1bD)+\x1b\[\d+A\x1b7\x1b\[1;\d+r\x1b8/g;
export const times = (s: string, part: string): number => s.split(part).length - 1;
export const wait = (ms: number): (() => boolean) => { let end = 0; return () => performance.now() > (end ||= performance.now() + ms); };

/** A key that is none: lets the agent code go that waits for this name (`runsUntilLetGo`). */
export const lets = (u: Ui, name?: string) => (): boolean => { letGo(u.opened.root, name); return true; };

let made = 0;
export const event = (agent: string, type: string, body: Fields = {}, turn = 1): Event =>
  ({ id: `e-${++made}`, ts: new Date().toISOString(), session: "s", agent, turn, source: "host", type, body, level: levelOf(agent, type, body) }) as Event;

/** What is typed: strings, and conditions that hold the rest back until they are true. */
export type Key = string | (() => boolean);
export interface UiOptions extends Size, TuiOptions {
  /** A terminal without cursor keys, which gets all its input at once; it ends there. */
  readonly input?: string;
  /** The input stays open after it. */
  readonly open?: boolean;
  /** Without `input`: the keys of a real terminal, in order; it ends there. */
  readonly keys?: readonly Key[];
  readonly history?: string;
}
export class Ui {
  readonly term: Fake;
  readonly tui: Tui;
  readonly #keys: readonly Key[];
  opened!: Opened;
  constructor({ input, open: stays = false, keys = [], columns, rows, history, ...o }: UiOptions = {}) {
    this.term = new Fake(input !== undefined, { ...columns !== undefined && { columns }, ...rows !== undefined && { rows } });
    this.#keys = keys;
    if (input !== undefined) { this.term.input.type(input); if (!stays) this.term.input.end(); }
    this.tui = new Tui(this.term, history ?? null, { env: () => undefined, engine: TEST_ENGINE, ...o });
  }
  /** What was written, without carriage returns. */
  get screen(): string { return this.term.text.replaceAll("\r", ""); }
  get plain(): string { return plain(this.term.text); }
  /** The screen as a terminal shows it. */
  get vt(): Vt { return Vt.play(this.term.columns, this.term.rows, this.term.text); }
  get session(): Session { return this.opened.session; }
  /** The prompt reads, nothing runs, and nobody was asked anything, for a moment. */
  settled(ms = 130): () => boolean {
    let since = 0;
    return () => {
      const { reader, busy, prompter } = this.tui;
      if (!reader.reading || busy || prompter.holding || reader.buffer.text !== "") { since = 0; return false; }
      if (performance.now() - (since ||= performance.now()) <= ms) return false;
      since = 0;
      return true;
    };
  }
  shows(text: string, n = 1): () => boolean { return () => times(this.screen, text) >= n || times(this.plain, text) >= n; }
  async type(): Promise<void> {
    let last = "the start";
    for (const k of this.#keys) {
      if (typeof k === "string") { this.term.input.type(k); last = JSON.stringify(k); }
      else await until(() => `what follows ${last}; busy ${this.tui.busy}, reading ${this.tui.reader.reading}: ${JSON.stringify(this.plain.slice(-1500))}`, k);
    }
    this.term.input.end();
  }
  event(agent: string, type: string, body: Fields = {}, turn = 1): void { Speaker.as(agent, () => this.tui.printer.onEvent(event(agent, type, body, turn))); }
  /** Opens a session whose model plays the replies, runs the UI in it to its end, and closes it; `also` runs beside, and `after` before the close. */
  async run(setup: Setup = {}, { also, after, before }: { also?: () => Promise<void>; after?: (o: Opened) => unknown; before?: (o: Opened) => unknown } =
    {}): Promise<string> {
    const o = this.opened = await open({ prompter: op => this.tui.prompter.ask(op), ...setup });
    try {
      await before?.(o);
      const typing = this.#keys.length > 0 ? this.type() : Promise.resolve();
      // A failure of the script ends the input, so that the UI ends too, and is told then.
      typing.catch(() => this.term.input.end());
      await Promise.all([this.tui.run(o.session), typing, also?.()]);
      await after?.(o);
    } finally { await o.close(); }
    return this.screen;
  }
}
/** A live UI: each message is sent once the turn before it ended, then /exit. */
export function live(messages: readonly string[], o: UiOptions = {}): Ui {
  const u: Ui = new Ui({ ...o, keys: [...messages.flatMap(m => [m, () => settled()]), "/exit\r"] }), settled = u.settled();
  return u;
}
