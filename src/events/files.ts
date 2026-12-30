// The few java.nio.file.Files calls the module needs. The checks never throw, as in Java.
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let finds: ((p: string) => string) | null = null, says: (p: string) => string = realpathSync.native;
/** For tests of a disk that ignores letter case, on one that doesn't: gives the path that such a disk finds for one, and its realpath; null for the host's own. */
export function diskForTests(f: ((p: string) => string) | null, real: (p: string) => string = realpathSync.native): void { [finds, says] = [f, real]; }
/** The path itself, but in such tests. Whatever looks at a file of the workspace by its path goes through here. */
export const onDisk = (p: string): string => finds === null ? p : finds(p);
const stat = (p: string, follow: boolean): BigIntStats | null => {
  // Most of what is asked about isn't there, and an error costs more than the look.
  try { return (follow ? statSync : lstatSync)(onDisk(p), { bigint: true, throwIfNoEntry: false }) ?? null; }
  catch { return null; }
};
export const exists = (p: string): boolean => stat(p, true) !== null;
/** Whether a name is there, though it may be a link that leads nowhere. */
export const isThere = (p: string): boolean => stat(p, false) !== null;
export const isLink = (p: string): boolean => stat(p, false)?.isSymbolicLink() ?? false;
/** What the disk says about a file, links followed, or null. */
export const info = (p: string): BigIntStats | null => stat(p, true);
/** The same of the name itself, a link not followed; null also for one that can't be looked at. */
export const linkInfo = (p: string): BigIntStats | null => stat(p, false);
export const isFile = (p: string): boolean => stat(p, true)?.isFile() ?? false;
export const isDirectory = (p: string): boolean => stat(p, true)?.isDirectory() ?? false;
export const isRealDirectory = (p: string): boolean => stat(p, false)?.isDirectory() ?? false;
/**
 * The deepest part of an absolute, normalized path that is there. Looked for from the root down unless it is near the end, as agent code can give a path with
 * thousands of names, and each may be asked about several times.
 */
export function existing(p: string, there: (p: string) => boolean = isThere): string {
  if (there(p)) return p;
  let found = "/";
  for (let at = p.indexOf("/", 1); at > 0; at = p.indexOf("/", at + 1)) {
    const next = p.slice(0, at);
    if (!there(next)) break;
    found = next;
  }
  return found;
}
export const toRealPath = (p: string): string => says(p);
/** What the disk says a file is, or null. */
export function fileKey(p: string): string | null {
  const s = stat(p, true);
  return s && `${s.dev}:${s.ino}`;
}
export const isNotFound = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === "ENOENT";
/** The name a folder keeps for the entry that `name` finds in it: another case of it where the file system ignores case. */
export function nameOnDisk(dir: string, name: string): string {
  const names = readdirSync(dir), key = (n: string): string => { const s = stat(join(dir, n), false); return s ? `${s.dev}:${s.ino}` : ""; };
  return names.includes(name) ? name : names.find(n => n.toLowerCase() === name.toLowerCase() && key(n) === key(name)) ?? name;
}
/** Java's java.io.tmpdir: /tmp whatever TMPDIR says, but on macOS the user's own, as TMPDIR names it there. */
export const tempFolder = (): string => process.platform === "darwin" ? tmpdir() : "/tmp";

const REASONS: Record<string, string> = {
  EACCES: "Permission denied", EBADF: "Bad file descriptor", EDQUOT: "Disk quota exceeded", EEXIST: "File exists", EFBIG: "File too large", EIO: "Input/output error",
  EILSEQ: "Illegal byte sequence", EISDIR: "Is a directory", ELOOP: "Too many levels of symbolic links", EMFILE: "Too many open files", ENAMETOOLONG: "File name too long",
  ENOENT: "No such file or directory", ENOSPC: "No space left on device", ENOTDIR: "Not a directory", ENOTEMPTY: "Directory not empty", EPERM: "Operation not permitted", EROFS: "Read-only file system",
};
/** What went wrong with a file, in the system's words, as Java's messages have it. */
export const reason = (e: unknown): string => REASONS[(e as NodeJS.ErrnoException | null)?.code ?? ""] ?? (e as Error).message;
/** A user's name where the system keeps a plain list of them, else the number; only for a message. */
export function userName(uid: number): string {
  try { return readFileSync("/etc/passwd", "utf8").split("\n").map(l => l.split(":")).find(p => p[2] === String(uid))?.[0] ?? String(uid); }
  catch { return String(uid); }
}
