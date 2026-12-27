// Finds session logs under ~/.jharness/sessions (D-038) for `jharness log` (spec 021).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import * as F from "./files.ts";
import * as P from "./paths.ts";
import { FOLDER, projectFolder } from "./sessionlog.ts";

/** What a session argument may be when it isn't a path: no separators, so it can't leave the logs folder (AC-06). */
export const ARG = /^[A-Za-z0-9-]{1,64}$/;
/** A session id (D-070); logs with other names, such as the old base-36 ones, are ignored. */
export const ID = /^s-(\d{4}-\d{2}-\d{2}T)(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{4}$/;

/** A log file and when its session started, both times in milliseconds since the epoch. */
export interface Entry {
  readonly id: string;
  readonly file: string;
  readonly started: number;
  /** The file's last write, which orders sessions that started in the same second. */
  readonly modified: number;
}
/** The session argument names no log, or more than one. */
export class LookupError extends Error {}

const newestFirst = (a: Entry, b: Entry): number => b.started - a.started || b.modified - a.modified || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const root = (home: string): string => join(home, ".jharness", "sessions");
/** This workspace's logs, newest first. */
export const project = (home: string, workspace: string): Entry[] => entries(join(root(home), projectFolder(workspace))).sort(newestFirst);
/** Every project's logs, newest first. Only folders in the D-070 format; old hash-named ones are left alone. */
export const all = (home: string): Entry[] => !F.isDirectory(root(home)) ? []
  : readdirSync(root(home)).filter(d => FOLDER.test(d)).flatMap(d => entries(join(root(home), d))).sort(newestFirst);

function entries(dir: string): Entry[] {
  if (!F.isDirectory(dir)) return [];
  return readdirSync(dir).flatMap(name => {
    const id = name.replace(/\.jsonl$/, ""), m = id === name ? null : ID.exec(id), file = join(dir, name);
    const started = m === null ? NaN : Date.parse(`${m[1]}${m[2]}:${m[3]}:${m[4]}Z`);
    const s = Number.isNaN(started) ? null : F.info(file);
    return s?.isFile() ? [{ id, file, started, modified: Number(s.mtimeNs) / 1e6 }] : [];
  });
}

/**
 * A path to a .jsonl file; "last", the newest log of this workspace; or an id or unique prefix, looked up in this workspace and
 * then in every project.
 */
export function resolve(home: string, workspace: string, arg: string): string {
  if (arg.endsWith(".jsonl") || arg.includes("/") || arg.includes("\\")) {
    const p = P.resolve(process.cwd(), arg);
    if (!F.isFile(p)) throw new LookupError("no such file: " + p);
    return p;
  }
  if (!ARG.test(arg)) throw new LookupError("not a session id: use letters, digits and '-', or a path to a .jsonl file");
  const here = project(home, workspace);
  if (arg === "last") {
    if (here.length === 0) throw new LookupError("no sessions for " + workspace);
    return here[0]!.file;
  }
  let m = matching(here, arg);
  if (m.length === 0) m = matching(all(home), arg);
  if (m.length === 0) throw new LookupError("no session " + arg);
  if (m.length > 1) throw new LookupError(`${arg} matches ${m.length} sessions: ${m.slice(0, 10).map(e => e.id).join(", ")}${m.length > 10 ? ", …" : ""}`);
  return m[0]!.file;
}
function matching(entries: readonly Entry[], arg: string): readonly Entry[] {
  const same = entries.find(e => e.id === arg);
  return same ? [same] : entries.filter(e => e.id.startsWith(arg));
}
