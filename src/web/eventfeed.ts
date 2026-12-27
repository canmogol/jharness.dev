// The JSON event lines a viewer shows (spec 048, D-083): the lines so far, then each new one, in order. The same lines as
// `jharness -p --output stream-json` (D-082).
import { stampLine } from "../events/eventlevel.ts";

/** Most lines kept for a viewer that connects later; older ones are dropped. */
export const MAX_BACKLOG = 100_000;
/** Gets one line; called while a line is added, so it must not wait. */
export type Listener = (line: string) => void;

export class EventFeed {
  /** The backlog. Once it is full it is a ring, whose oldest line is at #first, so that a line takes the place of the one it drops. */
  readonly #lines: string[] = [];
  #first = 0;
  #dropped = 0;
  readonly #listeners = new Set<Listener>();

  /** Adds one JSON line; spec 176: one without a level (an older log's) gets it. */
  add(line: string): void {
    const stamped = stampLine(line);
    if (this.#lines.length < MAX_BACKLOG) this.#lines.push(stamped);
    else {
      this.#lines[this.#first] = stamped;
      this.#first = (this.#first + 1) % MAX_BACKLOG;
      this.#dropped++;
    }
    for (const l of [...this.#listeners]) l(stamped);
  }
  /** Sends the backlog to the listener, then every new line, until `detach`. */
  attach(listener: Listener): void {
    for (let i = 0; i < this.size; i++) listener(this.#lines[(this.#first + i) % MAX_BACKLOG]!);
    this.#listeners.add(listener);
  }
  detach(listener: Listener): void { this.#listeners.delete(listener); }
  get size(): number { return this.#lines.length; }
  get dropped(): number { return this.#dropped; }
}
