// The lines and events of a session's log, read a piece at a time, so that the prompt stays live and memory small however long the log is.
import { open } from "node:fs/promises";
import { isBlank } from "../events/paths.ts";
import { isObject, parse, parseExact, type Exact, type Fields } from "../events/json.ts";
import { Breath, CHUNK } from "../events/slices.ts";

/** Where a line lies in its file, in bytes, and its number from 1. */
export interface Line { readonly number: number; readonly at: number; readonly length: number }

/** Calls `each` with every line of a file in order, without its end; a CR ends one too, as for Java's readAllLines. Goes on once `each` has. */
export async function eachLine(path: string, each: (bytes: Buffer, line: Line) => void | Promise<void>): Promise<void> {
  const file = await open(path, "r"), breath = new Breath(), kept: Buffer[] = [];
  let at = 0, number = 0, position = 0, cr = false;
  const one = async (last: Buffer): Promise<void> => {
    const bytes = kept.length > 0 ? Buffer.concat([...kept.splice(0), last]) : last;
    const done = each(bytes, { number: ++number, at, length: bytes.length });
    if (done) await done;
    await breath.take();
  };
  try {
    for (;;) {
      const b = Buffer.allocUnsafe(CHUNK), { bytesRead } = await file.read(b, 0, CHUNK, position);
      if (bytesRead === 0) break;
      const read = b.subarray(0, bytesRead);
      let from = 0, nextCr = read.indexOf(13);
      // The second half of a CR LF whose first ended the piece before.
      if (cr && read[0] === 10) { from = 1; at++; }
      cr = false;
      for (let lf = read.indexOf(10, from); lf >= 0 || nextCr >= 0;) {
        const isCr = nextCr >= 0 && (lf < 0 || nextCr < lf), end = isCr ? nextCr : lf;
        await one(read.subarray(from, end));
        from = end + (isCr && read[end + 1] === 10 ? 2 : 1);
        cr = isCr && end === bytesRead - 1;
        at = position + from;
        if (isCr) nextCr = read.indexOf(13, from);
        if (lf >= 0 && lf < from) lf = read.indexOf(10, from);
      }
      if (from < bytesRead) kept.push(read.subarray(from));
      position += bytesRead;
    }
    if (kept.length > 0) await one(Buffer.alloc(0));
  } finally { await file.close(); }
}

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** The event a line holds, or null when it isn't one: torn by a crash, still being written, or not from JHarness. */
export function eventOf(bytes: Uint8Array): Fields | null {
  try { const e = parse(strict.decode(bytes)); return isObject(e) ? e : null; } catch { return null; }
}
/** The same with each number and the order of the names as they stand in the line. */
export function exactEvent(bytes: Uint8Array): ReadonlyMap<string, Exact> | null {
  try { const e = parseExact(strict.decode(bytes)); return e instanceof Map ? e : null; } catch { return null; }
}
export const blank = (bytes: Buffer): boolean => bytes.length < 1024 && isBlank(bytes.toString());

/** Calls `each` with every event of a log, in order; other lines are skipped. */
export const eachEvent = (path: string, each: (e: Fields) => void): Promise<void> => eachLine(path, bytes => { const e = eventOf(bytes); if (e) each(e); });
