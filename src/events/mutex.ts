/** One holder at a time, in the order they asked: for what the original guards with `synchronized` around a wait. */
export class Mutex {
  #last: Promise<unknown> = Promise.resolve();

  /** Runs `body` once everyone before it is done; a failure is the caller's, not the next one's. */
  run<T>(body: () => T | Promise<T>): Promise<T> {
    const mine = this.#last.then(body);
    this.#last = mine.catch(() => {});
    return mine;
  }
}
