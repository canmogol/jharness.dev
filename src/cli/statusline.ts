// The status line under the input (spec 042, D-080): drawn again after the events that change it, at most every quarter of a second, and never for the pieces
// of a stream. A refresh takes what StatusState has, or what the user's script makes of it.
import { AsyncLocalStorage } from "node:async_hooks";
import { threshold } from "../agent/agentloop.ts";
import type { Session } from "../agent/session.ts";
import { main, type Event } from "../events/bus.ts";
import * as P from "../events/paths.ts";
import { StatusState } from "./statusstate.ts";
import type { StatusScript } from "./statusscript.ts";
import { escape } from "./terminalsafe.ts";
import { Usage } from "./usage.ts";

export const MIN_GAP_MS = 250;

export class StatusLine {
  readonly state = new StatusState();
  /** An event's listener runs in the publisher's context, whose end isn't that of this line's script. */
  readonly #own = AsyncLocalStorage.snapshot();
  readonly #tick: ReturnType<typeof setInterval>;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #lastDraw = 0;
  #lastFailure: string | null = null;
  #closed = false;
  /** The refresh under way, and whether one more was asked for meanwhile: a script takes a while, and an older line never replaces a newer one. */
  #painting: Promise<void> | null = null;
  #again = false;

  /**
   * @param paint draws one line of safe text
   * @param notice prints a line above the prompt, for a script that failed
   */
  constructor(private readonly session: Session, private readonly items: readonly string[], private script: StatusScript | null,
    private readonly paint: (line: string) => void, private readonly notice: (text: string) => void) {
    const { state: s } = this, { provider } = session.loop, c = session.loop.context(), head = session.branch.head;
    s.profile = session.profile;
    s.provider = provider.provider;
    s.model = provider.model;
    s.contextTokens = c.tokens;
    s.contextWindow = c.window;
    s.compactAt = threshold(c);
    s.priceTier = c.priceTier;
    s.workspace = P.fileName(session.workspace) ?? session.workspace;
    s.branch = head?.name ?? null;
    s.detached = head?.detached ?? false;
    this.#readMode();
    session.bus.publish(main(0), "statusline.ready", { from: script ? "script" : "default", items: [...items] });
    // The seconds of a turn that runs.
    this.#tick = setInterval(() => { if (s.busy) this.request(); }, 1000);
  }
  /** What a resumed session cost before counts too; read once, before any turn of this run. */
  async readCost(): Promise<void> {
    try {
      const { total } = await Usage.ofLog(this.session.logPath);
      Object.assign(this.state, { cost: total.cost, estimated: total.estimated, about: total.about });
      this.state.priced = total.requests > total.unpriced;
    } catch { /* it starts at nothing */ }
  }
  #readMode(): void {
    this.state.mode = this.session.mode;
    this.state.plan = this.state.mode === "plan";
  }
  onEvent(e: Event): void { if (!e.type.startsWith("statusline.") && this.state.apply(e)) this.request(); }

  /** The conversation got shorter without a model's answer, which would say its size. */
  recount(): void {
    const { tokens, estimated } = this.session.loop.context();
    this.state.contextTokens = tokens;
    this.state.contextEstimated = estimated;
    this.request();
  }
  /** Asks for a refresh: now, or when enough time has passed since the last. */
  request(): void {
    if (this.#timer !== null || this.#closed) return;
    this.#timer = setTimeout(() => { this.#timer = null; void this.#own(() => this.refreshNow()); }, Math.max(0, this.#lastDraw + MIN_GAP_MS - Date.now()));
  }
  /** Without a script the line is drawn before this returns. */
  refreshNow(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#lastDraw = Date.now();
    if (this.script === null) { this.paint(this.#builtIn()); return Promise.resolve(); }
    if (this.#painting) { this.#again = true; return this.#painting; }
    return this.#painting = (async () => {
      try {
        do {
          this.#again = false;
          const line = await this.render();
          if (!this.#closed) this.paint(line);
        } while (this.#again && !this.#closed);
      } finally { this.#painting = null; }
    })();
  }
  /** Spec 115: the built-in line with these items, not made safe for a terminal, for the browser's header. */
  plain(items: readonly string[]): string { this.#readMode(); return this.state.line(items); }
  #builtIn(): string { return escape(this.plain(this.items)); }
  /** The script's line, or the built-in one when there is none or it failed. */
  async render(): Promise<string> {
    const line = this.#builtIn(), { script } = this;
    if (script === null || script.off && this.#lastFailure !== null) return line;
    const o = await script.run(this.state.snapshot(this.items));
    // Another script took its place, or the session is over: how this one ended is nobody's concern.
    if (this.#closed || script !== this.script) return line;
    if ("line" in o) { this.#lastFailure = null; return o.line; }
    const failure = `${o.reason}: ${o.error}`;
    if (failure !== this.#lastFailure) {
      this.#lastFailure = failure;
      this.session.bus.publish(main(this.state.turn), "statusline.failed", { reason: o.reason, error: o.error });
      this.notice(`Status line script failed (${o.reason}): ${o.error}; showing the default line`);
    }
    return line;
  }
  /** Spec 175: the script's text, or null for the built-in line. */
  get scriptSource(): string | null { return this.script?.source ?? null; }
  /** Another script, or none, from now on. */
  useScript(next: StatusScript | null): Promise<void> {
    this.script?.close();
    this.script = next;
    this.#lastFailure = null;
    return this.refreshNow();
  }
  close(): void {
    this.#closed = true;
    clearInterval(this.#tick);
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.script?.close();
  }
}
