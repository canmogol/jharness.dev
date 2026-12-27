// Texts that a code edit keeps for a moment, as their names go round in a ring, such as two files that swap names: the first name is written over before its text
// is under the other. They lie in the session's checkpoint folder, never in the workspace, where another agent or git would find them:
// <turn>/kept/<id>/<path in the workspace>. What the edit couldn't put back, and what a program that was killed left, moves on to <turn>/found, and is told once.
import * as fs from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { OpenFile } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import * as Plain from "./plainfiles.ts";

export interface Kept {
  /** The folder of its own that it is in. */
  readonly dir: string;
  /** Its file in the workspace, relative. */
  readonly rel: string;
}
/** Below this age, another session's may be in use, where the file system has no locks to tell. */
const IN_USE_MS = 60_000;
/** The end of a text's folder while the text is being written. The file has it still then, so a kill there leaves nothing to tell. */
const PART = ".part";

/** @param turn the turn's folder, which only the user can read */
export async function keep(turn: string, rel: string, data: Uint8Array): Promise<Kept> {
  const whole = join(turn, "kept", crypto.randomUUID()), dir = whole + PART, path = join(dir, rel);
  try {
    fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const f = await open(path, "wx", 0o600);
    try {
      await f.writeFile(data);
      await f.sync();
    } finally { await f.close(); }
    // The names on the way too, else a power cut may leave a text without one.
    for (let d = dirname(path); d.startsWith(dir); d = dirname(d)) await flushed(d);
    fs.renameSync(dir, whole);
    for (let d = dirname(whole); d.startsWith(turn); d = dirname(d)) await flushed(d);
  } catch (e) {
    for (const d of [dir, whole]) fs.rmSync(d, { recursive: true, force: true });
    throw e;
  }
  return { dir: whole, rel };
}
async function flushed(path: string): Promise<void> {
  const folder = await open(path, "r");
  try { await folder.sync(); }
  finally { await folder.close(); }
}
/** Its text is in the workspace again. */
export function drop({ dir }: Kept): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmdirSync(dirname(dir));
  } catch { /* another one is there still, or it is told at the next start */ }
}
/** Leaves it for the user, who finds it at the path given. */
export function leave({ dir, rel }: Kept): string {
  const kept = dirname(dir), found = join(dirname(kept), "found"), to = join(found, dir.slice(kept.length + 1));
  try {
    fs.mkdirSync(found, { recursive: true, mode: 0o700 });
    fs.renameSync(dir, to);
    drop({ dir, rel });
    return join(to, rel);
  } catch { return join(dir, rel); }
}

const isFolder = (path: string): boolean => fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
const names = (path: string): string[] => { try { return isFolder(path) ? fs.readdirSync(path) : []; } catch { return []; } };
/** The text, only from a plain file: anything else that another program of the user's put there may hold up whoever opens it, or lead elsewhere. */
function textOf(path: string): Buffer | null {
  try {
    if (!fs.lstatSync(path).isFile()) return null;
    using f = new OpenFile(fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW));
    return f.attributes().isFile ? f.read(0, f.size) : null;
  } catch { return null; }
}

/**
 * What programs that were killed left of the project's texts, but for those whose file has the text still.
 * @param project the folder of the project's checkpoints
 * @param own this session, which no other program has
 * @param runs whether another program has a session, whose texts are its own business; null when that can't be told
 */
export const left = (project: string, own: string, workspace: string, runs: (session: string) => boolean | null, now = Date.now())
  : Promise<{ rel: string; path: string }[]> => inSlices(leaving(project, own, workspace, runs, now));
function* leaving(project: string, own: string, workspace: string, runs: (session: string) => boolean | null, now: number): Generator<void, { rel: string; path: string }[]> {
  const out: { rel: string; path: string }[] = [];
  for (const session of names(project)) for (const turn of names(join(project, session))) {
    yield;
    const kept = join(project, session, turn, "kept");
    for (const id of names(kept)) {
      yield;
      const dir = join(kept, id), at: string[] = [];
      if (session !== own && (runs(session) ?? now - (fs.lstatSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? now) < IN_USE_MS)) continue;
      for (let inside = names(dir); inside.length === 1; inside = names(join(dir, ...at))) at.push(inside[0]!);
      const k = { dir, rel: at.join("/") }, text = id.endsWith(PART) ? null : textOf(join(dir, k.rel));
      if (id.endsWith(PART) || text !== null && hasIt(workspace, k.rel, text)) drop(k);
      else if (text !== null) out.push({ rel: k.rel, path: leave(k) });
    }
  }
  return out;
}
function hasIt(workspace: string, rel: string, text: Buffer): boolean {
  try { return Plain.read(workspace, join(workspace, rel))?.equals(text) ?? false; }
  catch { return false; }
}
