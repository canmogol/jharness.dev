import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isFile } from "../events/files.ts";
import { strip } from "../events/paths.ts";
import { Breath } from "../events/slices.ts";
import type { EventFeed } from "./eventfeed.ts";

const POLL_MS = 250;
// A byte order mark is a character of the line, as in Java.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Follows a session log for `jharness view` (spec 048): every line already there, then each line appended, checked every 250 ms.
 * A line is added only once it is complete.
 */
export class LogTail {
  readonly #file: string;
  readonly #feed: EventFeed;
  #position = 0;
  /** The start of a line whose end isn't there yet. */
  #partial: Buffer[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;
  #reading: Promise<void> = Promise.resolve();

  private constructor(file: string, feed: EventFeed) {
    if (!isFile(file)) throw new Error(file + " is not a session log");
    this.#file = file;
    this.#feed = feed;
  }
  /** Ends when what the log holds already is in the feed, or the tail was closed; `made` gets it before, so that it can be. */
  static async start(file: string, feed: EventFeed, made: (t: LogTail) => void = () => {}): Promise<LogTail> {
    const t = new LogTail(file, feed);
    made(t);
    await t.readAvailable();
    t.#again();
    return t;
  }
  #again(): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      // The log may be gone; keep what was shown and try again.
      void this.readAvailable().catch(() => {}).then(() => this.#again());
    }, POLL_MS);
    this.#timer.unref();
  }

  /** Reads what was appended since the last time, once a read that already goes on is over. */
  readAvailable(): Promise<void> {
    const read = this.#reading.then(() => this.#read());
    this.#reading = read.catch(() => {});
    return read;
  }
  /** In slices: a log may be large, and browsers and signals wait meanwhile. */
  async #read(): Promise<void> {
    const fd = openSync(this.#file, "r"), breath = new Breath();
    try {
      const length = fstatSync(fd).size;
      // The file was replaced or cut; start again.
      if (length < this.#position) { this.#position = 0; this.#partial = []; }
      const buffer = Buffer.allocUnsafe(64 * 1024);
      while (this.#position < length && !this.#closed) {
        const n = readSync(fd, buffer, 0, Math.min(buffer.length, length - this.#position), this.#position);
        if (n === 0) break;
        this.#position += n;
        let from = 0;
        for (let end = buffer.indexOf(10); end >= 0 && end < n; end = buffer.indexOf(10, from)) {
          const line = strip(utf8.decode(Buffer.concat([...this.#partial, buffer.subarray(from, end)])));
          this.#partial = [];
          from = end + 1;
          if (line !== "") this.#feed.add(line);
          await breath.take();
          if (this.#closed) return;
        }
        if (from < n) this.#partial.push(Buffer.from(buffer.subarray(from, n)));
      }
    } finally { closeSync(fd); }
  }
  close(): void {
    this.#closed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
  }
}
