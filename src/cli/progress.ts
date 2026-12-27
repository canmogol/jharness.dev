/**
 * A download's progress (spec 087): on a terminal one line drawn again in place, `125 of 449 MB (27%)`; elsewhere, such as in a log, a line at each tenth. It
 * writes unescaped: there are only numbers, and escaping would drop the carriage return.
 */
export class Progress {
  #shown = -1;
  #drawn = false;
  constructor(private readonly write: (s: string) => void, private readonly terminal: boolean, private readonly total: number) {}
  update(bytes: number): void {
    const { terminal, total } = this, mb = Math.trunc(bytes / 1_000_000), percent = total <= 0 ? 0 : Math.min(100, Math.trunc(bytes * 100 / total)),
      step = terminal ? mb * 101 + percent : Math.trunc(percent / 10);
    if (step === this.#shown) return;
    this.#shown = step;
    const line = `  ${mb} of ${Math.trunc(total / 1_000_000)} MB (${percent}%)`;
    this.write(terminal ? "\r" + line : line + "\n");
    this.#drawn = terminal;
  }
  /** Ends the line that is drawn in place, so that what follows starts on one of its own. */
  done(): void {
    if (this.#drawn) this.write("\n");
    this.#drawn = false;
  }
}
