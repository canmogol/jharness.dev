// Whose a workspace's .jharness folder is, and whether what it holds may load.
//
// It is really the user's own ~/.jharness when the workspace is the home folder. The user's files must not be read a second
// time as the project's: they would get a project's limits, which turned the user's own tools off, and hooks would run twice.
// A yes only ever leaves the project's side out; it gives nothing to files a project brought. Files are compared by identity,
// so links and other spellings of the path count, and whatever can't be compared stays the project's, the untrusted side.
//
// A project's own configuration loads only from a real folder with real entries (D-263). Only .jharness itself is kept from the
// agent and from builds; a file that a link leads to may be one they can write.
import { opendirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import * as F from "../events/files.ts";
import { fail } from "./check.ts";
import { readText, reason, TooLong } from "../events/readtext.ts";

/** The kinds that are one file. Some of what makes them stricter counts behind a link too. */
const FILES = ["settings.json", "network.rules"];
/** The kinds that are a folder: the names of its entries that load, and how many levels down they are looked for. */
const FOLDERS: Record<string, { readonly loads: RegExp; readonly depth: number }> = {
  tools: { loads: /^[^/]+\.json$/, depth: 1 },
  agents: { loads: /^[^./][^/]*(\/(agent\.json|prompt\.md|helpers\.js))?$/, depth: 2 },
  // A skill's files are read five deep.
  skills: { loads: /^[^./][^/]*(\/[^./][^/]*)*$/, depth: 6 },
  functions: { loads: /^[^/]+\.js$/, depth: 1 },
  hooks: { loads: /^[^/]+\.js$/, depth: 1 },
  commands: { loads: /^[^/]+\.(md|js)$/, depth: 1 },
  plugins: { loads: /^[^./][^/]*(\/plugin\.(json|js))?$/, depth: 2 },
};
/** The most entries of one kind's folder looked at for links, and the most links one notice names. */
const MAX_ENTRIES = 10_000, NAMED = 10;
/** The most bytes a project's settings or rules file may have. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Whether the workspace's .jharness/KIND, such as tools or settings.json, is the user's own. */
export function isUsers(home: string | null, workspace: string | null, kind: string): boolean {
  if (home === null || workspace === null) return false;
  const users = join(home, ".jharness"), project = join(workspace, ".jharness");
  return same(home, workspace) || same(users, project) || same(join(users, kind), join(project, kind));
}
function same(a: string, b: string): boolean {
  const k = F.fileKey(a);
  return a === b || k !== null && k === F.fileKey(b);
}
/**
 * Whether a save for the project lands in the user's own folder, so it is a save for every project and must be named as one.
 * Not through a link in the workspace: a project could plant one, and the stores refuse to write through it.
 */
export const savesToUsers = (home: string | null, workspace: string, kind: string): boolean => isUsers(home, workspace, kind) && linkOf(workspace, kind) === null;
/**
 * Whether the workspace's .jharness/KIND may load as the project's: it isn't the user's own, and neither it nor .jharness is a
 * link, wherever that leads. Its entries are for the reader to check, as it opens them.
 */
export const loads = (home: string | null, workspace: string, kind: string): boolean => linkOf(workspace, kind) === null && !isUsers(home, workspace, kind);

/** The link that .jharness/KIND is behind: .jharness or the kind's own; null when neither is one. */
export const linkOf = (workspace: string, kind: string): string | null => link(join(workspace, ".jharness", kind));
/** `linkOf` for the path of a kind's file or folder. */
export const link = (file: string): string | null => F.isLink(dirname(file)) ? dirname(file) : F.isLink(file) ? file : null;

/**
 * What to tell the user at the start of a session in a trusted project: which of its configuration is a link, so doesn't load,
 * and what to do; null when none is, or only what is the user's own.
 */
export function linkNotice(home: string, workspace: string): string | null {
  const found = links(home, workspace), more = found.length - NAMED, one = found.length === 1, all = found.includes(".jharness");
  if (found.length === 0) return null;
  return found.slice(0, NAMED).join(", ") + (more > 0 ? ` and ${more} more` : "") + (one ? " is a link" : " are links")
    + ", and a project's configuration loads only from a real .jharness folder with real files in it"
    + (all || found.includes(".jharness/settings.json")
      ? '; of linked settings only files.deny, a stricter permission mode, "offline": true and "folderInstructions": false count' : "")
    + (all || found.includes(".jharness/network.rules") ? "; of linked network rules only deny lines and a stricter default count" : "")
    + `. To load ${one ? "it, replace the link" : "them, replace each link"} with the real file or folder.`;
}
/** The links in the project's .jharness that keep something from loading, as .jharness/... paths. */
export function links(home: string, workspace: string): string[] {
  const root = join(workspace, ".jharness"), kinds = [...FILES, ...Object.keys(FOLDERS)].filter(k => !isUsers(home, workspace, k));
  if (F.isLink(root)) return kinds.length === 0 ? [] : [".jharness"];
  return kinds.flatMap(kind => {
    const at = join(root, kind), folder = FOLDERS[kind], found: string[] = [];
    if (F.isLink(at)) return [".jharness/" + kind];
    if (folder) walk(at, "", folder.depth, { left: MAX_ENTRIES }, found);
    return found.filter(p => folder?.loads.test(p)).sort().map(p => `.jharness/${kind}/${p}`);
  });
}
/** The links in a folder, `depth` levels down; it follows none, and a folder that can't be listed hides no other's. */
function walk(dir: string, prefix: string, depth: number, budget: { left: number }, found: string[]): void {
  if (!F.isRealDirectory(dir)) return;
  try {
    const d = opendirSync(dir);
    try {
      for (let e = d.readSync(); e; e = d.readSync()) {
        if (budget.left-- <= 0) return;
        const p = join(dir, e.name);
        if (F.isLink(p)) found.push(prefix + e.name);
        else if (depth > 1) walk(p, `${prefix}${e.name}/`, depth - 1, budget, found);
      }
    } finally { d.closeSync(); }
  } catch { /* What is in it doesn't load either; its reader says so. */ }
}

/**
 * The text of a project's settings or rules file, or null when there is none, as behind a link to nothing or where
 * .jharness is a plain file. What it leads to must
 * be a regular file of at most MAX_FILE_BYTES: a pipe or device would hold the start up or never end. One that can't be read
 * so stops the start, since leaving it out could leave out what it denies.
 */
export function read(file: string): string | null {
  const none = (e: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");
  try {
    // Looked at first: opening some devices does something.
    try { if (!statSync(file).isFile()) throw new Error("it isn't a regular file"); }
    catch (e) { if (none(e)) return null; throw e; }
    return readText(file, { limit: MAX_FILE_BYTES });
  } catch (e) {
    if (F.isNotFound(e)) return null;
    const why = e instanceof TooLong ? `it is larger than ${MAX_FILE_BYTES >> 20} MB` : reason(e, file);
    fail(`cannot read ${file}: ${why}. Put a real file in its place, or remove it if the project needs none`);
  }
}
