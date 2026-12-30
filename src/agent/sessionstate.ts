// What --resume and --fork start from (spec 043, D-081): the main agent's conversation at the end of its last turn, in <session-id>.state.json next to the
// session log, mode 0600, replaced in one step.
import { randomBytes } from "node:crypto";
import { opendirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDirectory, isNotFound } from "../events/files.ts";
import { parseInSlices, utf8, write, writing } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import { readText } from "../events/readtext.ts";
import * as RealPath from "../events/realpath.ts";
import { createPrivateDirs, pathFor as logFor } from "../events/sessionlog.ts";
import { Breath, inSlices } from "../events/slices.ts";
import type { ChatMessage } from "../llm/modelprovider.ts";
import { asInt, asText, at, items } from "../net/jsonfields.ts";
import type { SavedResults } from "./oldresults.ts";

const VERSION = 1;
/** More than any conversation has; the file isn't read past it. */
const MAX_BYTES = 256 << 20;

export interface SessionState {
  readonly session: string;
  readonly workspace: string;
  readonly profile: string | null;
  readonly model: string | null;
  /** The last turn's number. */
  readonly turn: number;
  readonly conversation: readonly ChatMessage[];
  /** Turns up to this one are in a summary (D-077). */
  readonly compactedThrough: number;
  /** The session this one was forked from, or null. */
  readonly forkedFrom: string | null;
  /** When it was written, ISO-8601. */
  readonly updated: string;
  readonly firstPrompt: string | null;
  /** The conversation's results and the copies of those let go (spec 248), as the file has them: `OldResults.restore` checks them. None from 0.0.7 and before. */
  readonly oldResults?: SavedResults | null;
}
/** --resume continues the session (same id and log); --fork starts a new one from a copy. */
export interface Resume { readonly state: SessionState; readonly fork: boolean }

export const pathFor = (home: string, workspace: string, session: string): string => join(dirname(logFor(home, workspace, session)), session + ".state.json");

const saves = new Mutex();
/** Writes the state: a private temporary file, then a move over the old one. Saves end in the order they were asked for, each with the state as it was then. */
export function save(s: SessionState, home: string, workspace: string): Promise<void> {
  const { session, profile, model, turn, compactedThrough, forkedFrom, updated, firstPrompt } = s, file = pathFor(home, workspace, session),
    dir = dirname(file);
  const all = { version: VERSION, session, workspace: s.workspace, profile, model, turn, compactedThrough, forkedFrom, updated, firstPrompt,
    conversation: s.conversation.map(({ role, content }) => ({ role, content })), ...s.oldResults && { oldResults: s.oldResults } };
  return saves.run(async () => {
    const text = (await inSlices(writing(all))).map(utf8), tmp = join(dir, `.${session}${randomBytes(8).toString("hex")}.tmp`);
    createPrivateDirs(home, dir);
    try {
      writeFileSync(tmp, Buffer.concat(text), { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
    } finally { rmSync(tmp, { force: true }); }
  });
}

/** A saved state's text; an Error says what is wrong with it. */
export async function parse(text: string): Promise<SessionState> {
  const o = await parseInSlices(text).catch(() => { throw new Error("is not valid JSON"); }),
    field = (k: string): string | null => (at(o, k) ?? null) === null ? null : asText(at(o, k));
  const version = at(o, "version");
  if (asInt(version) !== VERSION) throw new Error("has an unknown version " + (version === undefined ? "" : write(version)));
  const conversation = items(at(o, "conversation")).map((m): ChatMessage => {
    const role = at(m, "role"), content = at(m, "content");
    if (role !== "user" && role !== "assistant" || typeof content !== "string") throw new Error("has a message that isn't a user or assistant text");
    return { role, content };
  });
  const session = asText(at(o, "session"));
  if (!/^s-[0-9A-Za-z-]+$/.test(session)) throw new Error("has no session id");
  return {
    session, workspace: asText(at(o, "workspace")), profile: field("profile"), model: field("model"), turn: asInt(at(o, "turn")), conversation,
      compactedThrough: asInt(at(o, "compactedThrough")),
    forkedFrom: field("forkedFrom"), updated: asText(at(o, "updated")), firstPrompt: field("firstPrompt"),
    oldResults: (at(o, "oldResults") ?? null) as SavedResults | null,
  };
}

/** A session's saved state as it is now, or null when it has none. */
export async function readState(home: string, workspace: string, session: string): Promise<SessionState | null> {
  const file = pathFor(home, workspace, session);
  let text: string;
  try { text = readText(file, { limit: MAX_BYTES }); }
  catch (e) { if (isNotFound(e)) return null; throw e; }
  try { return await parse(text); }
  catch (e) { throw new Error(`${file} ${(e as Error).message}`, { cause: e }); }
}

/** The saved sessions of a workspace, newest first. Unreadable files are skipped. */
export async function list(home: string, workspace: string): Promise<SessionState[]> {
  const dir = dirname(pathFor(home, workspace, "x")), out: SessionState[] = [], breath = new Breath();
  if (!isDirectory(dir)) return out;
  using all = opendirSync(dir);
  for (let e = all.readSync(); e; e = all.readSync()) {
    if (!e.name.endsWith(".state.json")) continue;
    await breath.take();
    try { out.push(await parse(readText(join(dir, e.name), { limit: MAX_BYTES }))); }
    catch { /* not one we can resume */ }
  }
  // Not as texts: a time on a full second has no fraction, and its Z comes after the "." of the later ones.
  const at = (x: SessionState): number => Date.parse(x.updated) || 0;
  return out.sort((a, b) => at(b) - at(a));
}
/**
 * The session to resume or fork: `last` (or null) for the newest, else an id or a unique start of one. An Error for the user when there is none, or several.
 */
export async function find(home: string, workspace: string, ref: string | null): Promise<SessionState> {
  const real = RealPath.of(workspace), all = await list(home, real), newest = all[0];
  if (newest === undefined) throw new Error(`no session to resume in ${real} (a session is saved when its first turn ends)`);
  let s = newest;
  if (ref !== null && ref !== "last") {
    const same = all.filter(x => x.session === ref), m = same.length > 0 ? same : all.filter(x => x.session.startsWith(ref));
    if (m.length === 0) throw new Error(`no session ${ref} in ${real}; jharness log lists them`);
    if (m.length > 1) throw new Error(`${ref} matches ${m.length} sessions: ${m.slice(0, 5).map(x => x.session).join(", ")}`);
    s = m[0]!;
  }
  if (s.workspace !== real) throw new Error(`session ${s.session} belongs to ${s.workspace}, not ${real}`);
  return s;
}
