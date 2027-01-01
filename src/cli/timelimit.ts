// --max-time (spec 223): a run without a terminal ends by itself, so early that its result is out and its processes are gone before the limit.
import type { HostClock } from "../events/clock.ts";

const UNITS: Readonly<Record<string, number>> = { "": 1000, s: 1000, m: 60_000, h: 3_600_000 };
/** The milliseconds of a time such as 90, 90s, 10m or 1.5h, or null when it is none. */
export function millisOf(given: string): number | null {
  const [, n, unit = ""] = /^(\d+(?:\.\d+)?|\.\d+)([smh]?)$/.exec(given) ?? [], ms = Number(n) * UNITS[unit]!;
  return ms > 0 && Number.isFinite(ms) ? ms : null;
}
/** A git that is asked to end may take 2 s, and all else took under 0.3 s on a busy machine (the plan of spec 223). */
const MARGIN = 3000;
/** How long before the limit the run stops: a short limit keeps most of its time for the work. */
export const margin = (ms: number): number => Math.min(MARGIN, ms / 4);

export class TimeLimit {
  #elapsed: number | null = null;
  #listener: (() => void) | null = null;
  readonly #cancel: () => void;
  /**
   * @param given the limit as the user wrote it
   * @param began when the program started, by `clock`
   * @param stop ends the run
   */
  constructor(private readonly given: string, private readonly ms: number, private readonly clock: HostClock, private readonly began: number, stop: () => void) {
    this.#cancel = clock.after(Math.max(0, ms - margin(ms) - (clock.now() - began)), () => {
      this.#elapsed = clock.now() - began;
      this.#listener?.();
      stop();
    });
  }
  /** Runs `f` when the time is up, before anything is stopped; at once when it is already. */
  onUp(f: () => void): void { if (this.#elapsed === null) this.#listener = f; else f(); }
  cancel(): void { this.#cancel(); }
  /** The milliseconds until the limit itself. */
  get left(): number { return this.ms - (this.clock.now() - this.began); }
  /** Once the time is up: why the run ended, and the event's fields. */
  get error(): string { return `stopped after ${((this.#elapsed ?? 0) / 1000).toFixed(1)} s, to end within --max-time ${this.given}`; }
  get fields(): { readonly limitMs: number; readonly elapsedMs: number } { return { limitMs: Math.ceil(this.ms), elapsedMs: Math.floor(this.#elapsed ?? 0) }; }
}
