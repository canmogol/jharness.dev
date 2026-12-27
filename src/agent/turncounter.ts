import type { Origin } from "../events/bus.ts";

/** The current turn number for event envelopes; turn 0 is session setup. */
export class TurnCounter {
  #turn = 0;
  /** @param follows for a subagent, the parent's counter, whose turn its events carry (spec 026), so that checkpoints and undo line up */
  constructor(readonly agent: string, readonly follows: TurnCounter | null = null) {}
  next(): number { return this.follows?.current ?? ++this.#turn; }
  /** A resumed session goes on from its last turn (spec 043). */
  startAt(last: number): void { this.#turn = last; }
  get current(): number { return this.follows?.current ?? this.#turn; }
  readonly origin = (): Origin => ({ agent: this.agent, turn: this.current });
}
