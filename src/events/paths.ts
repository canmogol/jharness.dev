// Paths as strings with java.nio.file.Path's rules: compared name by name, never by a plain string prefix.
export class InvalidPath extends Error {}

/** As Path.of: one '/' between names, none at the end; '.' and '..' stay. */
export function of(p: string): string {
  if (p.includes("\0")) throw new InvalidPath("path contains a NUL character");
  // Bun would write a lone surrogate as U+FFFD, so the name checked and the name opened would differ.
  if (!p.isWellFormed()) throw new InvalidPath("path isn't valid Unicode");
  const s = p.replace(/\/{2,}/g, "/");
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
}
export const isAbsolute = (p: string): boolean => p.startsWith("/");
export const names = (p: string): string[] => p.split("/").filter(n => n !== "");
const build = (absolute: boolean, parts: string[]): string => (absolute ? "/" : "") + parts.join("/");

/** Without '.' and, where a name is before it, '..'. */
export function normalize(p: string): string {
  const abs = isAbsolute(p), out: string[] = [];
  for (const n of names(p)) {
    if (n === ".") continue;
    if (n !== "..") out.push(n);
    else if (out.length > 0 && out.at(-1) !== "..") out.pop();
    else if (!abs) out.push(n);
  }
  return build(abs, out);
}
export function resolve(base: string, other: string): string {
  const o = of(other);
  if (isAbsolute(o) || base === "") return o;
  if (o === "") return base;
  return base === "/" ? "/" + o : base + "/" + o;
}
export const absolute = (p: string): string => normalize(resolve(process.cwd(), p));

/** Whether p is dir or lies below it, by whole names. */
export function startsWith(p: string, dir: string): boolean {
  if (p === dir) return true;
  if (dir === "") return false;
  return dir === "/" ? isAbsolute(p) : p.startsWith(dir + "/");
}
/** The folder above, or null for the root and a single name. */
export function parent(p: string): string | null {
  const at = p.lastIndexOf("/");
  return at < 0 || p === "/" ? null : at === 0 ? "/" : p.slice(0, at);
}
/** The last name, or null for the root. */
export const fileName = (p: string): string | null => p === "/" ? null : p.slice(p.lastIndexOf("/") + 1);

export function relativize(from: string, to: string): string {
  if (isAbsolute(from) !== isAbsolute(to)) throw new InvalidPath("one path is absolute, the other isn't");
  const a = names(from), b = names(to);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return build(false, [...a.slice(i).map(() => ".."), ...b.slice(i)]);
}
/** Java's white space: not a no-break space or a byte order mark, unlike for trim(). */
const WHITE = "[\\t-\\r\\x1c-\\x20\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u2028\\u2029\\u205f\\u3000]";
const BLANK = new RegExp(`^${WHITE}*$`), LEADING = new RegExp(`^${WHITE}+`);
/** One UTF-16 unit of it, by number: megabytes of white space may be at a text's end. */
const isWhite = (c: number): boolean => c <= 0x20 ? c >= 0x1c || c >= 9 && c <= 13
  : c >= 0x1680 && (c === 0x1680 || c >= 0x2000 && c <= 0x200a && c !== 0x2007 || c === 0x2028 || c === 0x2029 || c === 0x205f || c === 0x3000);
/** As String.isBlank. */
export const isBlank = (s: string): boolean => BLANK.test(s);
/** As String.stripLeading. */
export const stripLeading = (s: string): string => s.replace(LEADING, "");
/** As String.strip. */
export function strip(s: string): string {
  let end = s.length;
  // A pattern for the end would try every run of white space in the middle too.
  while (end > 0 && isWhite(s.charCodeAt(end - 1))) end--;
  return stripLeading(s.slice(0, end));
}
/** Without the slashes at its end, however many. Not by a pattern: one takes the square of the length of a run elsewhere. */
export function withoutSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}
