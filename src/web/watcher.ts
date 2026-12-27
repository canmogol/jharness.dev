// One browser on the event stream: Server-Sent Events with the backlog, then live lines, and a ping so that a closed tab is noticed.
import type { HostClock } from "../events/clock.ts";
import { utf8 } from "../events/json.ts";
import { MAX_BACKLOG, type EventFeed } from "./eventfeed.ts";

/** Live lines a slow browser may fall behind (past the backlog it was sent) before it is disconnected. */
export const CLIENT_QUEUE = 20_000;
const PING_MS = 15_000;
/** Spec 169: a write to a viewer stuck this long cuts it when the next line comes. */
const WRITE_STALL_MS = 15_000;
/** Lines are sent together up to about this many characters. */
const BATCH = 256 * 1024;

export class Watcher {
  readonly stream: ReadableStream<Uint8Array>;
  readonly #feed: EventFeed;
  readonly #clock: HostClock;
  readonly #gone: () => void;
  #out!: ReadableStreamDefaultController<Uint8Array>;
  #queue: string[] = [];
  /** How many of the queue's lines are sent. */
  #sent = 0;
  /** When the last write began, or null when the browser has taken it. */
  #writing: number | null = null;
  #wake: (() => void) | null = null;
  #over = false;

  /** @param gone called once, when the browser went away or was cut */
  constructor(feed: EventFeed, clock: HostClock, gone: () => void) {
    this.#feed = feed;
    this.#clock = clock;
    this.#gone = gone;
    // With no room of its own the stream asks for more only when the connection has taken what it was given.
    this.stream = new ReadableStream<Uint8Array>({
      start: c => { this.#out = c; feed.attach(this.#line); },
      pull: () => this.#more(),
      cancel: () => this.#end(),
    }, { highWaterMark: 0 });
  }

  /**
   * Spec 169: a viewer that stops reading is cut when its queue is full or a write has been stuck too long, which frees its slot;
   * the browser reconnects and gets the backlog, skipping what it has shown (app.js). The queue has room for the whole backlog too.
   */
  readonly #line = (line: string): void => {
    if (this.#over) return;
    const stalled = this.#writing !== null && this.#clock.now() - this.#writing > WRITE_STALL_MS;
    if (stalled || this.#queue.length - this.#sent >= MAX_BACKLOG + CLIENT_QUEUE) return this.close();
    this.#queue.push(line);
    this.#wake?.();
  };
  async #more(): Promise<void> {
    this.#writing = null;
    if (this.#sent === this.#queue.length)
      await new Promise<void>(resolve => {
        const cancel = this.#clock.after(PING_MS, () => this.#wake?.());
        this.#wake = () => { this.#wake = null; cancel(); resolve(); };
      });
    if (this.#over) return;
    let text = "";
    // JSON lines have no raw newlines; one data field each.
    while (this.#sent < this.#queue.length && text.length < BATCH) text += `data: ${this.#queue[this.#sent++]!.replaceAll("\r", "").replaceAll("\n", "\\n")}\n\n`;
    if (this.#sent === this.#queue.length) { this.#queue = []; this.#sent = 0; }
    this.#writing = this.#clock.now();
    this.#out.enqueue(utf8(text || ": ping\n\n"));
  }
  #end(): void {
    if (this.#over) return;
    this.#over = true;
    this.#feed.detach(this.#line);
    this.#queue = [];
    this.#wake?.();
    this.#gone();
  }
  /** Ends the stream from this side. */
  close(): void {
    if (this.#over) return;
    this.#end();
    this.#out.close();
  }
}
