// Checks of project files that a tool reads as instructions (spec 118). A requirements file and a .yarnrc.yml are project content, possibly from a
// repository the user hasn't read; each can turn an install into running code, which the tool's flags and variables don't stop.
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { readText, reason, TooLong } from "../events/readtext.ts";
import type { Workspace } from "../security/workspace.ts";
import { OperationException } from "./operationexception.ts";

/** The largest requirements file or .yarnrc.yml read. */
const MAX_BYTES = 1 << 20;
const S = "[ \\t\\n\\v\\f\\r]", NAME = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?", EXTRAS = `\\[${S}*(?:${NAME}(?:${S}*,${S}*${NAME})*)?${S}*\\]`;
const SPEC = `(?:===|==|!=|~=|<=|>=|<|>)${S}*[A-Za-z0-9.*+!_-]+`, SPECS = `${SPEC}(?:${S}*,${S}*${SPEC})*`;
/** Environment markers: names, quoted values, comparisons and parentheses; never @ / \ : $. */
const MARKER = ";[A-Za-z0-9_. \\t\\n\\v\\f\\r'\"<>=!~(),*+-]*";
/**
 * One requirement by name: no option line, path, URL, direct reference or include. Its --hash options are taken off first, and its runs of white space made
 * one space, so the pattern sees a short line with no runs to split (spec 160: a run of spaces took minutes).
 */
const REQUIREMENT = new RegExp(`^ ?${NAME} ?(?:${EXTRAS})? ?(?:${SPECS}|\\( ?${SPECS} ?\\))? ?(?:${MARKER})?$`);
/** One --hash option, a word of its own after the requirement. */
const HASH_OPTION = /^--hash=(?:sha256|sha384|sha512):[0-9a-fA-F]{64,128}$/;
/** The longest requirement checked, without its hashes and with its runs of white space made one space (spec 160). */
const MAX_LINE = 1024;
/** Where pip's lines end: Python's str.splitlines, which pip reads a requirements file with (spec 160). */
const LINE_END = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

const no = (why: string): never => { throw new OperationException(why); };
function textOf(path: string, name: string): string {
  try { return readText(path, { limit: MAX_BYTES }); }
  catch (e) { return no(e instanceof TooLong ? name + " is larger than 1 MB" : `cannot read ${name}: ${reason(e, path)}`); }
}

/**
 * Refuses a requirements file with anything but requirements by name (pip reads options such as --no-binary :all:, -e, --find-links, -r and local paths from
 * the file itself, and those make it build source code).
 */
export function* pipRequirements(workspace: Workspace, file: string): Generator<void, void> {
  let p: string;
  try { p = workspace.resolve(file); }
  catch (e) { return no((e as Error).message); }
  if (!F.isFile(p)) no(file + " is not a file in the project");
  const wrong = yield* requirementsError(textOf(p, file));
  if (wrong !== null) no(`${file} ${wrong}. pip installs only packages named in it, with versions, extras, markers and --hash: options (such as --no-binary, -e, --find-links, -r), paths`
    + " and URLs would make it build code");
}
/** Why the requirements text isn't only requirements by name, or null. */
export function* requirementsError(text: string): Generator<void, string | null> {
  let line = "", first = 0;
  const raw = text.split(LINE_END);
  for (const [i, l] of raw.entries()) {
    yield;
    if (line === "") first = i + 1;
    const goesOn = l.endsWith("\\");
    line += goesOn ? l.slice(0, -1) + " " : l;
    if (goesOn && i < raw.length - 1) continue;
    const wrong = lineError(line, first);
    if (wrong !== null) return wrong;
    line = "";
  }
  return null;
}
function lineError(line: string, number: number): string | null {
  // Runs of white space first: what looks for a comment then sees single spaces.
  const one = line.replace(/[ \t\n\v\f\r]+/g, " "), comment = one.startsWith("#") ? 0 : one.indexOf(" #"), l = comment < 0 ? one : one.slice(0, comment);
  if (P.isBlank(l)) return null;
  const req = withoutHashes(P.strip(l));
  if (req.length > MAX_LINE) return `line ${number} is longer than ${MAX_LINE} characters without its hashes`;
  if (REQUIREMENT.test(req)) return null;
  const shown = P.strip(l);
  return `line ${number} is not a requirement by name ("${shown.length > 80 ? shown.slice(0, 80) + "…" : shown}")`;
}
/** The line without its last words that are --hash options. */
function withoutHashes(l: string): string {
  for (let end = l.length; ;) {
    const space = end === 0 ? -1 : l.lastIndexOf(" ", end - 1);
    if (space < 0 || !HASH_OPTION.test(l.slice(space + 1, end))) return l.slice(0, end);
    end = space;
  }
}

/** Refuses a .yarnrc.yml in a folder of the workspace that loads plugins, which run as soon as yarn starts (spec 150). */
export function yarnPlugins(workspace: Workspace, dir: string): void {
  const rc = P.resolve(dir, ".yarnrc.yml"), at = workspace.relative(dir), name = at === "." ? ".yarnrc.yml" : at + "/.yarnrc.yml";
  if (F.exists(rc) && namesPlugins(textOf(rc, name)))
    no(`the project's ${name} loads Yarn plugins, which run as soon as yarn starts; JHarness doesn't run them. Run yarn yourself, or remove the plugins`);
}
/** Whether a line begins with the key `plugins`. Looked for from the key back, as a pattern would try every empty line with all the next ones. */
export function namesPlugins(text: string): boolean {
  for (const m of text.matchAll(/["']?plugins["']?[ \t\n\v\f\r]*:/g)) {
    let at = m.index;
    while (at > 0 && " \t\v\f".includes(text[at - 1]!)) at--;
    if (at === 0 || "\n\r\x85\u2028\u2029".includes(text[at - 1]!)) return true;
  }
  return false;
}
