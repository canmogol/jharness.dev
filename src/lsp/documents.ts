// Files as the language server protocol names them: file: URIs as java.nio.file.Path writes and reads them, language ids, and where
// lines start.
import { parse } from "../config/uri.ts";
import * as F from "../events/files.ts";
import { utf8 } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { CHUNK } from "../events/slices.ts";

/** Files larger than this aren't opened in a server. */
export const MAX_FILE = 4 << 20;
/** The longest URI that is looked at: a path has at most 4096 bytes, each of which may be escaped. */
const MAX_URI = 3 * 4096 + 16;

const escaped = (s: string): string => utf8(s).toHex().replace(/../g, h => "%" + h.toUpperCase());
/** A path's URI; a folder's ends with a slash. */
export function uri(p: string): string {
  const u = "file://" + p.replace(/[^a-zA-Z0-9_.!~*'():@&=+$,;/-]+/g, escaped);
  return u.endsWith("/") || !F.isDirectory(p) ? u : u + "/";
}
/** The path a server's file: URI names, or null. */
export function path(text: string): string | null {
  if (text.length > MAX_URI) return null;
  const u = parse(text);
  if (u?.scheme !== "file" || !u.path.startsWith("/") || u.authority !== null || u.query !== null || u.fragment !== null) return null;
  // The original reads this form byte by byte, with everything beyond ASCII escaped.
  if (text.startsWith("file:///") && /[^\0-\x7f]/.test(u.path)) return null;
  const bytes = Buffer.from(utf8(u.path).toString("latin1").replace(/%(..)/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
  let p: string;
  try { p = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  // Its name isn't text, and Bun would open another file by it.
  catch { return null; }
  return p.includes("\0") ? null : P.normalize(P.of(p));
}

const LANGUAGES: Record<string, string> = {
  java: "java", ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact", js: "javascript", mjs: "javascript", cjs: "javascript",
    jsx: "javascriptreact",
  py: "python", pyi: "python", go: "go", rs: "rust", kt: "kotlin", kts: "kotlin", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
    rb: "ruby",
};
export function languageIdFor(file: string, fallback: string): string {
  const dot = file.lastIndexOf("."), ext = dot < 0 ? "" : file.slice(dot + 1).toLowerCase();
  return Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext]! : fallback;
}

/** Where each line starts; lines end at \n, \r\n or \r. A text that ends with one has an empty last line. */
export function* lineStarts(t: string): Generator<void, number[]> {
  const out = [0];
  for (let i = 0, pause = CHUNK; i < t.length; i++) {
    if (i >= pause) { yield; pause = i + CHUNK; }
    const c = t.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    if (c === 13 && t.charCodeAt(i + 1) === 10) i++;
    out.push(i + 1);
  }
  return out;
}
/** Where the line that starts at `from` ends, before its line break; `next` is where the one after it starts. */
export function lineEnd(t: string, from: number, next: number): number {
  let end = next;
  while (end > from && (t[end - 1] === "\n" || t[end - 1] === "\r")) end--;
  return end;
}
