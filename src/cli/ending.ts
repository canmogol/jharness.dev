// Spec 228: a session that a signal ends (its terminal window closed, kill, a shutdown, Ctrl+C in a run without a terminal) goes the way of one the user ends:
// the turn and the session's processes stop, and its temp folder goes. When that takes too long, the program ends as it is.
import type { Opening } from "../agent/opening.ts";
import type { Session } from "../agent/session.ts";
import { SYSTEM, within } from "../events/clock.ts";
import { ignored } from "../events/libc.ts";

/** How long the run has to finish by itself, and then the close of its session, in milliseconds. */
export const FINISH = 8000, CLOSE = 4000;
const NUDGE = 100, INTERRUPTED = 130;
export const SIGNALS = { HUP: 1, INT: 2, TERM: 15 } as const;

export class Ending {
  #code = 0;
  #underWay = false;
  #byTime = false;
  /** The session whose work was told to stop. */
  #stopped: Session | null = null;
  readonly #done = Promise.withResolvers<void>();
  #finished = false;
  /**
   * @param session the open session, null while it opens
   * @param opening breaks that off
   * @param nudge ends what the run waits for at the terminal; called again until the run has finished
   */
  constructor(private readonly session: () => Session | null, private readonly opening: Opening, private readonly nudge: () => void = () => {},
    private readonly exit: (code: number) => void = code => process.exit(code), private readonly finish = FINISH, private readonly close = CLOSE) {}

  /** Takes these signals from now on; one that the program was started to ignore (nohup) stays ignored. */
  on(...names: (keyof typeof SIGNALS)[]): void {
    for (const n of names) if (!ignored(SIGNALS[n])) process.on(`SIG${n}`, () => this.end(128 + SIGNALS[n]));
  }
  /** The exit code of the signal that ended the session, 128 and its number as in a shell; 0 without one. */
  get code(): number { return this.#code; }
  get underWay(): boolean { return this.#underWay; }
  /** Whether the time limit ended the session, and no signal before it. */
  get byTime(): boolean { return this.#byTime; }
  /** The run is through with the session. */
  finished(): void {
    this.#finished = true;
    this.#done.resolve();
  }
  end(code: number): void {
    if (this.#code !== 0) {
      // A closing window's hangup comes from the system and again from its shell; only a second Ctrl+C is a user who doesn't want to wait.
      if (code === INTERRUPTED) this.exit(code);
      return;
    }
    this.#code = code;
    this.#start();
  }
  /** Spec 223: the run's --max-time is up. It ends as with a signal, and one that comes meanwhile says the exit code. */
  timeUp(): void {
    if (this.#underWay) return;
    this.#byTime = true;
    this.#start();
  }
  #start(): void {
    if (this.#underWay) return;
    this.#underWay = true;
    void this.#run();
  }
  async #run(): Promise<void> {
    try {
      void this.#stopWork();
      if (!await within(SYSTEM, this.finish, this.#done.promise)) await within(SYSTEM, this.close, this.session()?.close() ?? this.opening.close());
    } finally { if (!this.#finished) this.exit(this.#code || 1); }
  }
  /** The session may still be opening, and the run may start to wait right after a nudge: so, again and again. */
  async #stopWork(): Promise<void> {
    for (; !this.#finished; await within(SYSTEM, NUDGE, this.#done.promise)) this.look();
  }
  /** Stops what there is now, once the session is to end. For the moment when it has just opened, too: no first turn starts then. */
  look(): void {
    if (!this.#underWay) return;
    const s = this.session();
    this.nudge();
    if (s === null) { void this.opening.end().catch(() => {}); return; }
    // Its own failure would only repeat what the close says.
    if (this.#stopped !== s) void s.stopWork(this.#byTime).catch(() => {});
    this.#stopped = s;
    s.stopCommands();
  }
}
