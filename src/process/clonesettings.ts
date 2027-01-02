// Spec 271: settings that the user's files include for some folders only (includeIf "gitdir:~/work/"). git makes a clone in another folder than its own, so it
// gets copies of those files, in which each such condition is turned to the folder that the clone is made in when it holds for the clone's place, and is left out
// when it doesn't. git itself says what holds and what includes what; nothing else of a file is changed, as it can hold secrets, and none of its text is logged.
import { realpathSync, writeFileSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { code, Folder } from "../events/safefs.ts";
import type { Git } from "./gitwords.ts";
import { OperationException } from "./operationexception.ts";

/** More levels than anybody has, and fewer than git takes (10), whose own error for a circle would name a copy. */
const MAX_LEVELS = 6, MAX_BYTES = 1 << 20;
const PATHS = ["config", "--null", "--no-includes", "--get-regexp", "^include(if\\..*)?\\.path$"];
/** Of text that is bytes, one to a character, as a file's encoding is nobody's to say. */
const bytesOf = (s: string): string => Buffer.from(s).toString("latin1"), textOf = (s: string): string => Buffer.from(s, "latin1").toString();
const quoted = (s: string): string => `"${s.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"`;
/** A pattern for this path and no other. */
const literal = (p: string): string => p.replace(/[\\*?[]/g, "\\$&");
const lower = (s: string): string => s.replace(/[A-Z]/g, c => c.toLowerCase());

interface Include { readonly cond: string | null; readonly path: string; readonly file: Settings | null; holds: boolean }
/** One of the user's files, and what it includes, in the file's order. */
interface Settings { readonly file: string; readonly includes: readonly Include[]; readonly turns: boolean }
const FOLDER = /^(gitdir|worktree)(\/i)?:/;
const HEADER = /^\s*\[(?:include|includeif\s+"((?:[^"\\]|\\.)*)")\s*\]\s*(?:[#;].*)?$/i, PATH = /^\s*path\s*(?:=|$)/i;

export interface Turned {
  /** What git gets as GIT_CONFIG_GLOBAL. */
  readonly file: string;
  /** git's words with the user's own files in place of the copies. */
  readonly named: (words: string) => string;
}
/**
 * @param tops the user's own files, in git's order
 * @param own where git makes the clone, and `place` where it goes; both as `worktree`
 * @param folder where the copies go, for this run alone
 * @returns null when no file has settings for some folders only, and git gets what it always gets
 */
export async function turned(git: Git, tops: readonly string[], own: string, place: string, folder: string): Promise<Turned | null> {
  const refuse = (file: string, why: string): never => {
    throw new OperationException(`${file} ${why}, so what it sets for some folders only (includeIf) can't be told for a clone; `
      + "the user can change that file, or clone in a terminal");
  };
  const ask = async (args: readonly string[], file: string): Promise<string> => {
    const r = await git.run(true, args);
    if (r.timedOut) throw new OperationException("git config ran out of time");
    return r.exitCode === 0 && !r.stdoutCut ? r.stdout.toString("latin1") : r.exitCode === 1 ? "" : refuse(file, "can't be read by git");
  };
  /** What git makes of a path that may begin with `~` or `~user`; null when nothing. */
  const expanded = async (p: string): Promise<string | null> => {
    if (!/^(?:~|%\()/.test(p)) return p;
    const r = await git.run(true, ["-c", "jharness.path=" + textOf(p), "config", "--null", "--type=path", "--get", "jharness.path"]);
    return r.exitCode === 0 ? r.stdout.toString("latin1").replace(/\0$/, "") : null;
  };
  const read = async (file: string, level: number): Promise<Settings> => {
    if (level > MAX_LEVELS) refuse(file, `is included over more than ${MAX_LEVELS} levels`);
    const includes: Include[] = [];
    for (const entry of (await ask(["config", "-f", file, ...PATHS.slice(1)], file)).split("\0").slice(0, -1)) {
      const at = entry.indexOf("\n"), key = at < 0 ? entry : entry.slice(0, at), given = entry.slice(key.length + 1), whole = await expanded(given);
      const path = whole === null || whole === "" || whole.startsWith("/") ? whole : bytesOf(P.parent(file)!) + "/" + whole, there = path ? textOf(path) : "";
      if (bytesOf(there) !== (path ?? "")) refuse(file, "includes a path that isn't valid text");
      includes.push({ cond: key.length > "include.path".length ? key.slice("includeif.".length, -".path".length) : null, path: path || given, holds: false,
        file: there !== "" && F.isThere(there) ? await read(there, level + 1) : null });
    }
    return { file, includes, turns: includes.some(i => i.file?.turns === true || i.cond !== null && FOLDER.test(i.cond)) };
  };
  const all: Settings[] = [];
  for (const top of tops) if (F.isThere(top)) all.push(await read(top, 1));
  if (!all.some(s => s.turns)) return null;
  const copies: string[] = [], originals = new Map<string, string>();
  const write = (text: string): string => {
    const file = P.resolve(folder, String(copies.length));
    writeFileSync(file, text, { encoding: "latin1", mode: 0o600, flag: "wx" });
    copies.push(file);
    return file;
  };

  // ---- Which conditions hold
  const conditions: { readonly at: Settings; readonly include: Include }[] = [], gather = (s: Settings): void => {
    for (const i of s.includes) { if (i.cond !== null && FOLDER.test(i.cond)) conditions.push({ at: s, include: i }); if (i.file) gather(i.file); }
  };
  all.forEach(gather);
  const home = await expanded("~/"), yes = write("[jharness]\n\tsure = yes\n");
  /** What git makes of a pattern before it compares (config.c). */
  const pattern = async (given: string, file: string): Promise<string> => {
    let p = given.startsWith("~/") && home !== null ? bytesOf(realpathSync(textOf(home))) + given.slice(1) : await expanded(given) ?? given;
    if (p.startsWith("./")) p = literal(bytesOf(P.parent(realpathSync(file))!)) + p.slice(1);
    else if (!p.startsWith("/")) p = "**/" + p;
    return p.endsWith("/") ? p + "**" : p;
  };
  // A remote's address is compared as a folder is, and may be any path. So each group of conditions is asked for with its path as the address.
  for (const kind of ["gitdir", "gitdir/i", "worktree", "worktree/i"]) {
    const mine = conditions.filter(c => c.include.cond!.startsWith(kind + ":")), any = kind.endsWith("/i");
    if (mine.length === 0) continue;
    const at = bytesOf(kind.startsWith("gitdir") ? place + "/.git" : place);
    let text = `[remote "x"]\n\turl = ${quoted(any ? lower(at) : at)}\n[includeIf "hasconfig:remote.*.url:**"]\n\tpath = ${quoted(bytesOf(yes))}\n`;
    for (const [n, { at: { file }, include }] of mine.entries()) {
      const p = await pattern(include.cond!.slice(kind.length + 1), file);
      // git's rules for these are its own.
      if (any && p.includes("[")) refuse(file, "has a condition gitdir/i: with a [");
      text += `[includeIf ${quoted("hasconfig:remote.*.url:" + (any ? lower(p) : p))}]\n\tpath = ${quoted(bytesOf(write(`[jharness]\n\tholds = ${n}\n`)))}\n`;
    }
    const said = (await ask(["config", "-f", write(text), "--null", "--includes", "--get-regexp", "^jharness\\."], mine[0]!.at.file)).split("\0");
    if (!said.includes("jharness.sure\nyes")) refuse(mine[0]!.at.file, "has conditions that this git can't tell for another folder (it takes git 2.36)");
    for (const [n, { include }] of mine.entries()) include.holds = said.includes("jharness.holds\n" + n);
  }

  // ---- The copies
  const copy = async (s: Settings): Promise<string> => {
    let text: string;
    try {
      const real = realpathSync(s.file);
      using dir = Folder.open(P.parent(real)!);
      using f = dir.forReading(P.fileName(real)!, dir.attributes(P.fileName(real)!).key);
      if (f.size > MAX_BYTES) refuse(s.file, "is over 1 MB");
      text = f.read(0, MAX_BYTES + 1).toString("latin1");
    } catch (e) {
      if (code(e) === "") throw e;
      return refuse(s.file, "can't be read");
    }
    const lines = text.split("\n"), left = [...s.includes], expected: string[] = [], out: string[] = [];
    for (const [n, line] of lines.entries()) {
      const header = HEADER.exec(line);
      if (header === null) {
        if (!/^\s*[#;]/.test(line) && /\[\s*include(?:if)?\b/i.test(line))
          refuse(s.file, `has an include in line ${n + 1} that doesn't stand on a line of its own`);
        out.push(line);
        continue;
      }
      if (n > 0 && /\\\r?$/.test(lines[n - 1]!)) refuse(s.file, `has an include in line ${n + 1} after a line that goes on`);
      const cond = header[1]?.replace(/\\(.)/gs, "$1") ?? null;
      for (let m = n + 1; m < lines.length && !/^\s*\[/.test(lines[m]!); m++) if (PATH.test(lines[m]!)) {
        const i = left.shift();
        if (i?.cond !== cond) return refuse(s.file, `has an include in line ${n + 1} that git reads otherwise`);
        const folder = cond === null ? null : FOLDER.exec(cond);
        if (folder && !i.holds) continue;
        const key = folder ? `${folder[1]}:${literal(bytesOf(own))}/` : cond, path = i.file?.turns ? bytesOf(await copy(i.file)) : i.path;
        out.push(key === null ? "[include]" : `[includeIf ${quoted(key)}]`, `\tpath = ${quoted(path)}`);
        expected.push(`${key === null ? "include" : "includeif." + key}.path\n${path}\0`);
      }
      // What follows is the include's own path, and means nothing here.
      out.push('[jharness "read"]');
    }
    const file = write(out.join("\n"));
    originals.set(file, s.file);
    if (left.length > 0 || await ask(["config", "-f", file, ...PATHS.slice(1)], s.file) !== expected.join(""))
      refuse(s.file, "has includes that git reads otherwise");
    return file;
  };
  let first = "";
  for (const s of all) first += `[include]\n\tpath = ${quoted(bytesOf(s.turns ? await copy(s) : s.file))}\n`;
  const whole = (c: string): RegExp => new RegExp(RegExp.escape(c) + "(?![0-9])", "g");
  return { file: write(first), named: words => [...originals].reduce((w, [c, o]) => w.replace(whole(c), () => o), words) };
}
