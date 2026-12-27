// Configuration files as text, and why one can't be read.
import { closeSync, constants as c, fstatSync, openSync, readSync, type Stats } from "node:fs";

const SAYS: Record<string, string> = {
  ELOOP: "Too many levels of symbolic links or unable to access attributes of symbolic link", ENAMETOOLONG: "File name too long", ENOTDIR: "Not a directory",
  EPERM: "Operation not permitted", EIO: "Input/output error", ENOSPC: "No space left on device", EROFS: "Read-only file system", EMFILE: "Too many open files",
};
/** Why a file couldn't be used, in the original's words: only its path when it isn't there or may not be opened. */
export function reason(e: unknown, path: string): string {
  const { code = "", message } = e as NodeJS.ErrnoException;
  if (["ENOENT", "EACCES", "EEXIST"].includes(code)) return path;
  if (code === "EISDIR") return "Is a directory";
  return code === "" ? message : `${path}: ${SAYS[code] ?? message}`;
}

export class NotText extends Error { constructor() { super("it isn't valid UTF-8"); } }
export function decode(bytes: Uint8Array): string {
  // A byte order mark stays, so that the reader of the text refuses it.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new NotText(); }
}
const BLOCK = 64 * 1024;
/** More than a reader takes. */
export class TooLong extends Error {}
interface Reading {
  /** The most bytes the file may have. Its size is only a first look: some, such as those in /proc, say 0 and have no end. */
  readonly limit?: number;
  /** Sees what was opened, before anything else is asked of it. */
  readonly check?: (s: Stats) => void;
  readonly flags?: number;
}
/** The text of a plain file. Never waits for a pipe's other end. */
export function readText(path: string, { limit = Infinity, check = () => {}, flags = 0 }: Reading = {}): string {
  const fd = openSync(path, c.O_RDONLY | c.O_NONBLOCK | c.O_NOCTTY | flags);
  try {
    const s = fstatSync(fd), chunks: Buffer[] = [];
    check(s);
    if (s.isDirectory()) throw new Error("Is a directory");
    if (!s.isFile()) throw new Error("it isn't a regular file");
    if (s.size > limit) throw new TooLong();
    for (let total = 0; ; ) {
      // Whole blocks, as some files in /proc give nothing else: past the limit by less than one.
      const b = Buffer.allocUnsafe(Math.max(Math.min(s.size + 1, limit), BLOCK)), n = readSync(fd, b);
      if (n === 0) break;
      chunks.push(b.subarray(0, n));
      if ((total += n) > limit) throw new TooLong();
    }
    return decode(Buffer.concat(chunks));
  } finally { closeSync(fd); }
}
