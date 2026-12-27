import { AsyncLocalStorage } from "node:async_hooks";
import type { HostClock } from "../../src/events/clock.ts";

/** What a thread is in the original's tests: something that runs, and at times waits on the clock. */
export class Task<T = unknown> {
  alive = true;
  /** Settles as the task's body does. */
  readonly done: Promise<T>;
  constructor(readonly name: string, start: (self: Task) => Promise<T>) {
    this.done = start(this as Task).finally(() => { this.alive = false; });
    // A test may look at `alive` only; a failure still reaches whoever awaits `done`.
    this.done.catch(() => {});
  }
}
interface Waiter { readonly deadline: number; readonly fire: () => void; readonly task: Task | undefined }

const LIMIT_MS = 30_000;
const always = (): boolean => true;
const turn = (): Promise<void> => new Promise(r => { setImmediate(r); });

/**
 * Spec 183 (D-219): a simulated HostClock. Its time stands still until the test moves it, so a timed wait in the code under test
 * ends at the step the test chose, never because a busy machine took long. A test starts what waits as a `task`; it is parked
 * while one of its waits is on the clock. The test moves time by an amount (`advance`), to the next deadline, waking one waiter
 * (`advanceToNext`), or runs tasks until a condition holds, moving time only when all of them are parked (`runUntil`). Waiters with
 * the same deadline wake in the order they started waiting.
 */
export class SimClock implements HostClock {
  /** The wall clock it starts at: 2026-01-01T00:00:00Z, so every run reads the same times. */
  static readonly START_MILLIS = 1_767_225_600_000;
  /** The simulated milliseconds passed since the clock started. */
  elapsed = 0;
  readonly #waiters = new Set<Waiter>();
  readonly #tasks = new AsyncLocalStorage<Task>();

  // Any start works, as only differences count.
  now(): number { return 1_000_000 + this.elapsed; }
  millis(): number { return SimClock.START_MILLIS + Math.floor(this.elapsed); }
  after(ms: number, f: () => void): () => void {
    const w = { deadline: this.elapsed + ms, fire: f, task: this.#tasks.getStore() };
    this.#waiters.add(w);
    return () => { this.#waiters.delete(w); };
  }

  /** Starts something whose waits the clock then knows as its own. */
  task<T>(name: string, body: () => Promise<T>): Task<T> { return new Task(name, self => this.#tasks.run(self, body)); }

  /** Moves time by `ms`, waking every waiter whose deadline it reaches, earliest first. */
  advance(ms: number): void {
    if (ms < 0) throw new RangeError(`time only moves forward: ${ms}`);
    this.elapsed += ms;
    for (const w of this.#ordered()) if (w.deadline <= this.elapsed) this.#release(w);
  }
  /** Moves time to the earliest deadline (not back, if it has passed) and wakes that one waiter; false when there is none. */
  advanceToNext(): boolean {
    const next = this.#ordered()[0];
    if (!next) return false;
    this.elapsed = Math.max(this.elapsed, next.deadline);
    this.#release(next);
    return true;
  }
  /**
   * Moves time to `ms` after the start, one deadline at a time: each waiter whose deadline comes first wakes alone, and the tasks
   * settle before the next. A wait that ends exactly then ends before whatever the test does next.
   */
  async stepTo(ms: number, quiet: () => boolean = always, ...tasks: Task[]): Promise<void> {
    if (ms < this.elapsed) throw new RangeError(`time only moves forward: +${ms} ms is before ${this.describe()}`);
    await this.awaitQuiet(quiet, ...tasks);
    while ((this.#ordered()[0]?.deadline ?? Infinity) <= ms) {
      this.advanceToNext();
      await this.awaitQuiet(quiet, ...tasks);
    }
    this.advance(Math.max(0, ms - this.elapsed));
  }

  isParked(t: Task): boolean { return [...this.#waiters].some(w => w.task === t); }
  /** How many waits are on the clock now. */
  get parked(): number { return this.#waiters.size; }
  /** What waits on the clock now, for a failure message. */
  describe(): string {
    return `at +${this.elapsed} ms:` + this.#ordered().map(w => ` ${w.task?.name ?? "a timer"} (in ${w.deadline - this.elapsed} ms)`).join("");
  }

  /** Waits (in real time) until every task given has ended or waits on the clock, and `quiet` holds. */
  async awaitQuiet(quiet: () => boolean = always, ...tasks: Task[]): Promise<void> {
    for (const end = performance.now() + LIMIT_MS; ;) {
      await turn();
      if (this.#settled(quiet, tasks)) return;
      if (performance.now() > end) throw new Error(`timed out after ${LIMIT_MS / 1000} s waiting for the tasks to wait on the simulated clock, ${this.describe()}`);
    }
  }
  /**
   * Runs the tasks until `done` holds: whenever every one of them has ended or waits on the clock and `quiet` holds (nothing is on
   * its way to them, such as a key typed but not read yet), time moves to the next deadline and that waiter alone wakes. Fails if
   * nothing waits and `done` is still false, or after 30 s of real time.
   */
  async runUntil(what: string, done: () => boolean, quiet: () => boolean = always, ...tasks: Task[]): Promise<void> {
    for (const end = performance.now() + LIMIT_MS; ;) {
      await turn();
      if (done()) return;
      if (performance.now() > end) throw new Error(`timed out after ${LIMIT_MS / 1000} s waiting for ${what}, ${this.describe()}`);
      if (this.#settled(quiet, tasks) && !this.advanceToNext()) throw new Error(`nothing waits on the simulated clock, and still no ${what}, ${this.describe()}`);
    }
  }

  #settled(quiet: () => boolean, tasks: readonly Task[]): boolean { return quiet() && tasks.every(t => !t.alive || this.isParked(t)); }
  #ordered(): Waiter[] { return [...this.#waiters].sort((a, b) => a.deadline - b.deadline); }
  #release(w: Waiter): void {
    // An earlier one may have cancelled it.
    if (this.#waiters.delete(w)) w.fire();
  }
}
