// What a session that is still opening has made so far (spec 228): its log, proxy, temp folder and processes. An opening that fails takes them with it, and
// `end` breaks it off: it can wait long, for a server that doesn't answer.

/** The opening was broken off by `Opening.end`. */
export class Ended extends Error { constructor() { super("the program is ending"); } }
type Close = () => unknown;

export class Opening {
  readonly #made: Close[] = [];
  readonly #cut = new AbortController();
  #processes: { end(): Promise<void> } | null = null;
  #over = false;
  #closing: Promise<void> | null = null;

  /** For every step that waits; it ends with an Ended as its reason. */
  get signal(): AbortSignal { return this.#cut.signal; }
  get ended(): boolean { return this.#cut.signal.aborted; }
  /** Throws once the opening was broken off. For the steps that take no signal. */
  check(): void { if (this.ended) throw this.#cut.signal.reason; }

  /**
   * A step that takes no signal: its answer, or the Ended as soon as the opening is broken off. What such a step still makes after that goes to `late`, which
   * closes it.
   */
  async during<T>(step: Promise<T>, late: (made: T) => unknown = () => {}): Promise<T> {
    const over = Promise.withResolvers<never>(), stop = (): void => over.reject(this.#cut.signal.reason);
    this.#cut.signal.addEventListener("abort", stop);
    if (this.ended) stop();
    try { return await Promise.race([step, over.promise]); }
    catch (e) {
      // Its own failure is told above, or no longer of interest.
      if (this.ended) step.then(late).catch(() => {});
      throw e;
    } finally { this.#cut.signal.removeEventListener("abort", stop); }
  }
  /** `close` runs when the opening fails, before what was kept earlier. After an `end` it throws, and `close` still runs with the rest. */
  keep(close: Close): void {
    // The opening went on in a step that didn't notice its end, and the rest is closed already.
    if (this.#closing) this.#closing = this.#closing.then(() => quietly(close));
    else this.#made.push(close);
    this.check();
  }
  /** The runner every process of the opening starts through. */
  processes(r: { end(): Promise<void> }): void {
    this.#processes = r;
    this.keep(() => r.end());
  }
  /** The session is open and closes what it holds itself from here on. */
  finish(): void {
    this.check();
    this.#made.length = 0;
    this.#over = true;
  }
  /** Breaks the opening off; nothing once the session is open. The opening's own failure then closes what it made. */
  async end(): Promise<void> {
    if (this.#over) return;
    this.#cut.abort(new Ended());
    await this.#processes?.end();
  }
  /** Closes what was made, the newest first, as far as it can; a second caller waits until the first has. */
  close(): Promise<void> {
    this.#over = true;
    return this.#closing ??= (async () => { for (let c = this.#made.pop(); c; c = this.#made.pop()) await quietly(c); })();
  }
}
/** The rest still goes when one fails. */
async function quietly(close: Close): Promise<void> {
  try { await close(); }
  catch { /* there is no one left to tell */ }
}
