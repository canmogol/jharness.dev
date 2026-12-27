// Frames between host and worker: 4 bytes of length, 1 byte of type, then UTF-8. The host trusts none of it.
export const enum Kind { Ready = 82, Stage = 83, Call = 67, Output = 79, Errors = 69, Done = 68, Job = 74, Answer = 65 }

export const MB = 1 << 20;
/** The largest api call: writeFile's 10 MB, which JSON can make six times as long. The worker refuses a larger one itself. */
export const MAX_FRAME = 64 * MB;
/** The largest frame of each other kind from the worker. One of output or of errors also depends on its limit. */
export const MAX_SMALL = 64;
export const MAX_RESULT = 4 * MB;
/** The largest result: its text and an error, as JSON at its longest. */
export const MAX_DONE = 6 * MAX_RESULT + MB;

/** A file by its name: a saved function, or a skill's helpers. */
export interface Source { name: string; code: string }

export interface Job {
  code: string;
  parseOnly: boolean;
  outputLimit: number;
  errorLimit: number;
  functions: Source[];
  /** A custom agent's helpers.js, run before the block. */
  helpers: string | null;
  /** The helpers.js of each skill the agent loaded; one that fails says so in the output. */
  skillHelpers: Source[];
  /** For the tests of step A4: code that runs outside the context, with all of Bun in its hands. */
  owned: boolean;
}

/** Sent as a list of texts, like a call: "ok" or "error", the value or null, the error, the line. */
export interface Done { ok: boolean; value: string | null; error: string; line: number }

export function frame(kind: Kind, text: string): Buffer {
  const n = Buffer.byteLength(text);
  const b = Buffer.allocUnsafe(5 + n);
  b.writeUInt32LE(n, 0);
  b[4] = kind;
  b.write(text, 5);
  return b;
}

/**
 * A list of at most `most` texts or nulls, or null when the JSON is anything else. Its shape is checked before it is parsed: a
 * few bytes of `{}` each become an object, so that a frame of the allowed size could cost a gigabyte.
 */
export function texts(json: string, most: number): (string | null)[] | null {
  if (!json.startsWith("[") || !json.endsWith("]") || json.length < 3) return null;
  let n = 0;
  for (let at = 1; ; at++) {
    if (++n > most) return null;
    if (json.startsWith("null", at)) at += 4;
    else if (json[at] === '"') {
      // The next quote with an even number of backslashes before it ends the text.
      for (let from = at + 1; ; ) {
        const end = json.indexOf('"', from);
        if (end < 0) return null;
        let k = end;
        while (json[k - 1] === "\\" && k - 1 > at) k--;
        from = end + 1;
        if ((end - k) % 2 === 0) { at = from; break; }
      }
    } else return null;
    if (json[at] === "]") { if (at !== json.length - 1) return null; break; }
    if (json[at] !== ",") return null;
  }
  try { return JSON.parse(json) as (string | null)[]; }
  catch { return null; }
}
