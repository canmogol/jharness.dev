// The files of protected files (D-318): ~/.jharness/protected-files for all projects, and ~/.jharness/projects/PROJECT/protected-files on top of it for one. A
// line protects what its glob names, or with a "!" opens it again; denylist.ts says which one decides. They are the user's: nothing in a repository is read
// here, and a file that says something other than its author may think stops the start.
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fail } from "../config/check.ts";
import * as F from "../events/files.ts";
import * as Glob from "../events/glob.ts";
import { parseObject, write, type Fields } from "../events/json.ts";
import { aloneNow } from "../events/privatefile.ts";
import { readText, reason } from "../events/readtext.ts";
import { projectFolder } from "../events/sessionlog.ts";
import type { DenyList } from "./denylist.ts";
import * as UserFiles from "./userfiles.ts";
import text from "../../assets/protected-files.txt" with { type: "text" };
import sums from "../../assets/protected-files-shipped.txt" with { type: "text" };

export interface Line {
  /** Without the "!". */
  readonly glob: string;
  readonly opens: boolean;
  /** The file as a message shows it, and the line's number in it. */
  readonly file: string;
  readonly at: number;
}
interface OneFile {
  /** As a message shows it. */
  readonly shown: string;
  readonly there: boolean;
  /** Whether it is neither missing nor one that JHarness shipped. */
  readonly edited: boolean;
  readonly lines: readonly Line[];
}
export interface Protected { readonly general: OneFile; readonly project: OneFile }
/** The order in which they count. */
export const linesOf = ({ general, project }: Protected): readonly Line[] => [...general.lines, ...project.lines];

const NAME = "protected-files", GENERAL = `~/.jharness/${NAME}`;
const generalFile = (home: string): string => join(home, ".jharness", NAME);

/** An exception without the marks at its start that say from the top; what is left is a whole path then, also without a '/'. */
export const withoutTop = (glob: string): string => glob.replace(/^(?:\.?\/)+/, "");
/** The most globs in a file. Each path is matched against all of them, and what is denied against each alone. */
const MAX_GLOBS = 1000;
function parse(text: string, source: string, shown: string): Line[] {
  let globs = 0;
  return text.split(/\r\n|\n|\r/).flatMap((written, i) => {
    // Whitespace of every kind, a byte order mark too: with it a glob would name nothing, and nobody would see why.
    const line = written.trim(), where = `${source}: line ${i + 1}`;
    if (line === "" || line.startsWith("#")) return [];
    const opens = line.startsWith("!"), glob = opens ? line.slice(1).trimStart() : line;
    if (glob === "") fail(`${where}: "!" names nothing to open`);
    if (/\s#/.test(glob)) fail(`${where}: "${Glob.shown(glob)}" has a comment behind the glob; a comment needs a line of its own (write \\# for a # in a name)`);
    if (glob.includes("\0")) fail(where + ": glob contains a NUL character");
    try { Glob.check(glob); }
    catch (e) { fail(`${where}: "${Glob.shown(glob)}" is not a valid glob: ${(e as Glob.GlobError).why}`); }
    if (++globs > MAX_GLOBS) fail(`${where}: a file may have at most ${MAX_GLOBS} globs`);
    return [{ glob, opens, file: shown, at: i + 1 }];
  });
}
/** What counts where the user has no file. */
export const SHIPPED: readonly Line[] = parse(text, "the shipped list", GENERAL);

const sum = (s: string): string => new Bun.CryptoHasher("sha256").update(s).digest("hex");
/** Whether a JHarness shipped this text, so that nobody edited it. */
const isShipped = (t: string): boolean => sums.split("\n").includes(sum(t));

/** The text of a file, or null when there is none. */
function textOf(file: string): string | null {
  try { return readText(file); }
  catch (e) { return F.isNotFound(e) ? null : fail(`cannot read ${file}: ${reason(e, file)}`); }
}
function read(file: string, shown: string, shipped: typeof isShipped): OneFile {
  const t = textOf(file);
  if (t === null) return { shown, there: false, edited: false, lines: [] };
  // Such a text protects no less than JHarness itself, whoever can write it.
  if (shipped(t)) return { shown, there: true, edited: false, lines: SHIPPED };
  try { UserFiles.check([dirname(file), file, dirname(F.toRealPath(file))]); }
  catch (e) { fail(`${file}: ${(e as Error).message}`); }
  return { shown, there: true, edited: true, lines: parse(t, file, shown) };
}
/**
 * Both files as they are now. An invalid line, or a file that can't count, is a ConfigError.
 *
 * @param shipped tells whether a text is one that was shipped; tests know more of them
 */
export function load(home: string, workspace: string, shipped = isShipped): Protected {
  const general = read(generalFile(home), GENERAL, shipped), folder = projectFolder(workspace), path = `projects/${folder}/${NAME}`;
  return { general: general.there ? general : { ...general, lines: SHIPPED }, project: read(join(home, ".jharness", path), `~/.jharness/${path}`, () => false) };
}

/** What a reload tells: how much came from where, and where the project's own lines would go. */
export function summary({ general, project }: Protected): string {
  const count = ({ lines }: OneFile): string => {
    const opens = lines.filter(l => l.opens).length;
    return `${lines.length} ${lines.length === 1 ? "pattern" : "patterns"}${opens === 0 ? "" : ` (${opens} with "!")`}`;
  };
  return `Protected files: ${count(general)} ${general.there ? `from ${general.shown}` : `that JHarness ships, as ${general.shown} isn't there`}; ${project.there ? `${count(project)} from ${project.shown}`
    : `for this project alone none, as ${project.shown} isn't there`}.`;
}
/** The same for the event: counts and paths, and never a glob. */
export const counts = ({ general, project }: Protected) => ({
  path: general.shown, found: general.there, patterns: general.lines.length, opens: general.lines.filter(l => l.opens).length,
  projectPath: project.shown, projectFound: project.there, projectPatterns: project.lines.length, projectOpens: project.lines.filter(l => l.opens).length,
});

/**
 * The exceptions that can't open anything, a line for the user each. Only of files that the user wrote: a project's files.deny may well close what the shipped
 * exceptions open.
 */
export function idle({ general, project }: Protected, list: DenyList): string[] {
  return [general, project].filter(f => f.edited).flatMap(f => f.lines.filter(l => l.opens)).flatMap(({ glob, file, at }) => {
    const says = (why: string): string[] => [`!${Glob.shown(glob)} (line ${at} of ${file}) opens nothing: ${why}`];
    const path = withoutTop(glob), parts = path.split("/"), stars = parts.findIndex(p => /[\\*?[{]/.test(p)), all = stars < 0;
    if (path === "" || path.endsWith("/")) return says('an exception is read as it is written, and no path ends with "/".');
    for (let i = 1; i < (all ? parts.length : stars + 1); i++) {
      const folder = parts.slice(0, i).join("/"), why = list.why(folder);
      if (why !== null) return says(why.by === "line" ? wayTo(parts, i, all || stars === parts.length - 1 && !path.includes("**"), why.each, why.line.file === project.shown ? null : project.shown) : closed(why.by, `the folder ${folder}`, folder));
    }
    const why = all ? list.why(path) : null;
    if (why === null) {
      const line = all ? list.keepsAllIn(path) : null, order = [...general.lines, ...project.lines], other = (l: Line): boolean => l.opens && l.glob !== glob && (!l.glob.includes("/") || withoutTop(l.glob).startsWith(path + "/"));
      // One behind that line may open something in the folder, which then needs this one.
      return line === null || order.slice(order.indexOf(line)).some(other) ? []
        : says(`line ${line.at} of ${line.file} protects each file in that folder by itself. One opens with a line of its own beside this one, such as !/${path}/a.`);
    }
    if (why.by !== "line") return says(closed(why.by, "it", path));
    // A project's line closes on purpose what the general file opens.
    return why.line.file !== file ? [] : says(`line ${why.line.at} protects it again, and the last line that matches decides. Put it below that line.`);
  });
}
/**
 * The lines that open a path in a protected folder, the first `i` of its parts, and nothing else. They never change the line that protects: made narrower, that
 * would open other files. An exception for the whole folder leaves what other lines name in it protected.
 *
 * @param each whether the line protects each file in the folder by itself too
 * @param into the project's own file, as a path from the top belongs to one project; null when the line that protects stands there itself
 */
function wayTo(parts: readonly string[], i: number, part: boolean, each: boolean, into: string | null): string {
  const at = (n: number): string => "/" + parts.slice(0, n).join("/"), out: string[] = [], here = into === null ? "" : " in this project", folder = "the folder " + parts.slice(0, i).join("/");
  if (!part && each) return `${folder} is protected, and each file in it by itself. One opens only with a line for each protected folder down to it and one for itself, such as !${at(i)} then !${at(i)}/a.${
    into === null ? "" : ` In this project alone they go into ${into}.`}`;
  if (!part) return `${folder} is protected as a whole. To open all of it${here}, but what other lines protect, put this line ${into === null ? "below the one that protects it" : "into " + into}: !${at(i)}`;
  for (let n = i; n < parts.length; n++) out.push("!" + at(n), at(n) + "/*");
  return `${folder} is protected as a whole. To open that part alone${here}, put these lines ${into === null ? "below the one that protects it" : "into " + into}, in the place of this one: ${[...out, "!" + at(parts.length)].join(" then ")}`;
}
const closed = (by: "fixed" | "settings" | "project", what: string, name: string): string => by === "fixed" ? `JHarness always protects ${what === "it" ? name : what}.` : `${denies(by)} names ${what}.`;
/** Whose files.deny it is. */
export const denies = (by: "settings" | "project"): string => `files.deny in ${by === "settings" ? "~/" : "the project's "}.jharness/settings.json`;

// ---- The shipped file in the user's folder

/** Writes the shipped text whole, unless the file has another by now than `was`. */
function put(file: string, was: string | null): boolean {
  const dir = dirname(file), made = join(dir, `.${NAME}-${crypto.randomUUID()}.tmp`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return aloneNow(dir, () => {
    // Not over a link either, nor one that leads nowhere: a dotfile manager's.
    if (was === null ? F.isThere(file) : F.isLink(file) || textOf(file) !== was) return false;
    try {
      writeFileSync(made, text, { mode: 0o600, flag: "wx" });
      renameSync(made, file);
      return true;
    } finally { rmSync(made, { force: true }); }
  });
}
const named = (lines: readonly Line[]): Set<string> => new Set(lines.filter(l => !l.opens).map(l => l.glob));
/**
 * At a start: writes the shipped file when there is none, replaces one that nobody edited by this version's (as D-184 does for tools), and tells which shipped
 * lines an edited one lacks, once for each text of it. Gives the lines for the user. None of it changes what counts now.
 *
 * @param deny the user's own files.deny, which may name what the file lacks
 */
export function prepare(home: string, { general }: Protected, deny: readonly string[]): string[] {
  const file = generalFile(home);
  try {
    if (!general.there) { put(file, null); return []; }
    const t = textOf(file);
    if (t === null || t === text) return [];
    if (!general.edited) return !put(file, t) ? []
      : [`Updated ${GENERAL} to the one this JHarness ships${newIn(t)}; you hadn't changed it.`];
    const has = named(general.lines), lacks = [...named(SHIPPED)].filter(g => !has.has(g) && !deny.includes(g));
    return lacks.length === 0 || !isNews(home, GENERAL, t + "\0" + text) ? []
      : [`${GENERAL} lacks ${lacks.length === 1 ? "a line" : "lines"} that JHarness ships: ${lacks.join(", ")}. What only ${lacks.length === 1 ? "it names" : "they name"} isn't protected.`];
  } catch { return []; /* a home that can't be written: the list counts all the same */ }
}
/** At a start: `idle`, once for the same words in the same project. */
export function idleNews(home: string, files: Protected, list: DenyList): string[] {
  const all = idle(files, list);
  return isNews(home, files.project.shown, all.join("\n")) ? all : [];
}
/** Whether the user wasn't told this yet, by what it is about; it counts as told from now on, unless that can't be kept. */
function isNews(home: string, about: string, words: string): boolean {
  const file = join(home, ".jharness", `${NAME}-notified.json`), now = sum(words);
  let told: Fields = {};
  try { told = parseObject(readText(file)); } catch { /* nothing told yet */ }
  if (Object.hasOwn(told, about) ? told[about] === now : words === "") return false;
  try { writeFileSync(file, write({ ...told, [about]: now }) + "\n", { mode: 0o600 }); } catch { /* told again next time */ }
  return true;
}
function newIn(old: string): string {
  const had = new Set(old.split("\n")), added = text.split("\n").filter(l => l !== "" && !l.startsWith("#") && !had.has(l));
  return added.length === 0 ? "" : ` (new: ${added.join(", ")})`;
}
