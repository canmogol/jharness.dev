import { stripLeading } from "../events/paths.ts";

const OPEN = "<think>", CLOSE = "</think>";
/**
 * Splits a leading `<think>…</think>` off streamed reply text (spec 010 AC-03): what is inside the tags goes to `thinking`, the
 * rest to `text`. Tags may be split across chunks. Blank lines before the reply are dropped.
 */
export class ThinkSplitter {
  #held = "";
  #state: "start" | "think" | "after" | "text" = "start";
  constructor(readonly text: (s: string) => void, readonly thinking: (s: string) => void) {}

  feed(chunk: string): void {
    if (chunk === "") return;
    if (this.#state === "text") return this.text(chunk);
    // White space before a tag or the reply is dropped as it comes: a server that sends nothing else costs no time.
    this.#held = this.#state === "think" ? this.#held + chunk : stripLeading(this.#held + chunk);
    if (this.#state === "start" && this.#held !== "") {
      if (this.#held.startsWith(OPEN)) {
        this.#held = this.#held.slice(OPEN.length);
        this.#state = "think";
      } else if (OPEN.startsWith(this.#held)) return;
      else this.#state = "after";
    }
    if (this.#state === "think") {
      const end = this.#held.indexOf(CLOSE), safe = end >= 0 ? end : Math.max(0, this.#held.length - (CLOSE.length - 1));
      this.#think(this.#held.slice(0, safe));
      this.#held = this.#held.slice(end >= 0 ? end + CLOSE.length : safe);
      if (end < 0) return;
      this.#state = "after";
      this.#held = stripLeading(this.#held);
    }
    if (this.#state === "after") this.#reply();
  }
  #think(s: string): void { if (s !== "") this.thinking(s); }
  #reply(): void {
    if (this.#held === "") return;
    const t = this.#held;
    this.#held = "";
    this.#state = "text";
    this.text(t);
  }
  /** At the end of the stream: a `<think>` that wasn't closed is all thinking; a part of a tag at the start is text. */
  finish(): void {
    if (this.#state === "think") { this.#think(this.#held); this.#held = ""; }
    else this.#reply();
    this.#state = "text";
  }
}
