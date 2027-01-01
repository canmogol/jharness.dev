/** How many parts are joined at once. */
const MANY = 256;
/**
 * A text that comes in many small parts. `text += part` makes a chain as long as the parts are many, and a list of them is no better: with some 100,000 the
 * garbage collector stops the thread for up to half a second to go through them, and the first look at the text costs tens of milliseconds more. Here a few
 * hundred parts at a time become one.
 */
export class Gathered {
  #length = 0;
  #joined: string[] = [];
  #last: string[] = [];
  add(part: string): void {
    if (part === "") return;
    this.#length += part.length;
    if (this.#last.push(part) < MANY) return;
    this.#joined.push(this.#last.join(""));
    this.#last = [];
  }
  /** In characters; asking for it joins nothing. */
  get length(): number { return this.#length; }
  get text(): string {
    if (this.#joined.length + this.#last.length > 1) { this.#joined = [this.#joined.join("") + this.#last.join("")]; this.#last = []; }
    return this.#joined[0] ?? this.#last[0] ?? "";
  }
}
