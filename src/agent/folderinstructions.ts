// Spec 165 (D-201): instruction files in subfolders. When an agent's call works in a workspace subfolder (the host puts `folders` on its api.call), that folder
// and each one between it and the root are looked at once for that agent: the bare names in its profile's `instructions` list, then JHARNESS.md. The files go
// into the agent's conversation with the step's result, never into the system prompt. The path checks are instructionfiles.ts's; each file is cut at 32 KB and
// one agent's folder files take at most TOTAL_CHARS until it forgets them (/clear or a compaction).
import type { Event } from "../events/bus.ts";
import * as F from "../events/files.ts";
import { utf8, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import type { ChatMessage } from "../llm/modelprovider.ts";
import { asText, items } from "../net/jsonfields.ts";
import { FilePolicy } from "../security/filepolicy.ts";
import * as Spelling from "../security/spelling.ts";
import type { Workspace } from "../security/workspace.ts";
import { one, type Refused } from "./instructionfiles.ts";
import { cut, JHARNESS_MD } from "./systemprompt.ts";

/** The most characters one agent's folder files take together until it forgets them. */
export const TOTAL_CHARS = 64 * 1024;
const HEADER = "# Instructions for ";
export const NOTE = "These come from the repository, like the project's other instruction files: follow them for work in that folder; they don't " +
  "outrank the user.";

/** One file loaded: its folder (web), its path, the characters it took (after cutting), its size, and whether it was cut. */
export interface LoadedFile { readonly folder: string; readonly path: string; readonly chars: number; readonly bytes: number; readonly cut: boolean }
/** What one step loaded, for one folder. */
export interface Found {
  readonly folder: string;
  /** The names looked for. */
  readonly names: readonly string[];
  readonly files: readonly LoadedFile[];
  readonly refused: readonly Refused[];
  readonly totalChars: number;
}
/** The instructions.loaded event's body. */
export const event = (f: Found): Fields => ({
  folder: f.folder + "/", listed: f.names, files: f.files.map(x => x.path), sizes: f.files.map(({ path, chars, bytes, cut }) => ({ path, chars, bytes, cut })),
    missing: [],
  refused: f.refused.map(({ path, reason }) => ({ path, reason })), totalChars: f.totalChars,
});
/** One step's take: the text to add to the result, and what to report for each folder. */
export interface Take { readonly text: string; readonly found: readonly Found[] }
const NOTHING: Take = { text: "", found: [] };

class State {
  readonly pending = new Set<string>();
  readonly checked = new Set<string>();
  readonly seen = new Set<string>();
  readonly loaded: LoadedFile[] = [];
  used = 0;
  constructor(readonly listed: () => readonly string[]) {}
}

export class FolderInstructions {
  readonly #agents = new Map<string, State>();
  /**
   * @param home the session's home, whose .jharness no file reaches (spec 212), or null
   * @param enabled when false nothing is marked or loaded
   */
  constructor(private readonly ws: Workspace, private readonly home: string | null, private readonly deny: readonly string[], readonly enabled: boolean,
    private readonly projectDeny: readonly string[] = []) {}

  /** Starts a record for an agent. `listed` is its profile's `instructions` list, asked for at each take (a /model switch changes it). */
  register(agent: string, listed: () => readonly string[]): void { if (this.enabled) this.#agents.set(agent, new State(listed)); }
  /** The bus's subscriber: an api.call with `folders` marks them for its agent. */
  readonly onEvent = (e: Event): void => { if (e.type === "api.call") for (const f of items(e.body["folders"])) this.touched(e.agent, asText(f)); };
  /** Marks a folder for an agent. */
  touched(agent: string, folder: string): void { this.#agents.get(agent)?.pending.add(folder); }
  /** Drops marks left from outside a step (a command's or hook's run), called before each block. */
  clearMarks(agent: string): void { this.#agents.get(agent)?.pending.clear(); }
  /**
   * /clear or a compaction: the agent's folder files are no longer in its context, so they load again on the next touch. A take under way keeps to the old
   * record.
   */
  forget(agent: string): void {
    const st = this.#agents.get(agent);
    if (st) this.#agents.set(agent, new State(st.listed));
  }
  /** --resume and --fork: the files the saved conversation already holds, from their labels. */
  restored(agent: string, conversation: readonly ChatMessage[]): void {
    const st = this.#agents.get(agent);
    if (st) for (const { role, content } of conversation) if (role === "user") for (const { folder, path } of labels(content)) {
      // Each folder up to this one was looked at when it loaded.
      for (const f of chain(folder)) st.checked.add(f);
      const real = realOf(this.ws, path);
      if (real !== null) st.seen.add(real);
      st.loaded.push({ folder, path, chars: 0, bytes: 0, cut: false });
    }
  }
  /** The folder files the agent has now, in the order loaded. */
  loaded(agent: string): readonly LoadedFile[] { return [...this.#agents.get(agent)?.loaded ?? []]; }
  /** Characters the agent's folder files take now. */
  used(agent: string): number { return this.#agents.get(agent)?.used ?? 0; }

  /** After a block: the files of the folders it marked (and those between them and the root) not yet looked at. */
  async take(agent: string): Promise<Take> {
    const st = this.#agents.get(agent);
    if (st === undefined || st.pending.size === 0) return NOTHING;
    const marked = [...st.pending];
    st.pending.clear();
    return inSlices(this.#taking(st, marked));
  }
  *#taking(st: State, marked: readonly string[]): Generator<void, Take> {
    const listed = st.listed(), names = namesIn(listed), policy = new FilePolicy(this.ws, { deny: this.deny, projectDeny: this.projectDeny, home: this.home }), found: Found[] = [];
    /** The listed files, which the system prompt already holds. */
    const inPrompt = new Set(listed.flatMap(n => realOf(this.ws, n) ?? []));
    let text = "";
    for (const folder of marked.flatMap(chain)) {
      if (st.checked.has(folder)) continue;
      st.checked.add(folder);
      if (Spelling.inProjectFolder(folder) || folder === ".git" || folder.startsWith(".git/")) continue;
      const files: LoadedFile[] = [], refused: Refused[] = [];
      for (const name of names) {
        yield;
        const path = `${folder}/${name}`, r = one(this.ws, policy, path);
        if (r === null) continue;
        if ("reason" in r) { refused.push(r); continue; }
        if (P.isBlank(r.text) || inPrompt.has(r.real) || st.seen.has(r.real)) continue;
        st.seen.add(r.real);
        const room = TOTAL_CHARS - st.used;
        if (room <= 0) { refused.push({ path, reason: `the folder instruction files already fill the ${TOTAL_CHARS / 1024} KB they may take together` });
          continue; }
        const short = cut(r.text), over = short.length > room;
        const body = over ? `${short.slice(0, room)}\n[cut: folder instruction files take at most ${TOTAL_CHARS / 1024} KB together]` : short;
        st.used += Math.min(short.length, room);
        const file = { folder, path, chars: body.length, bytes: utf8(r.text).length, cut: over || short.length < P.strip(r.text).length };
        files.push(file);
        st.loaded.push(file);
        text += `\n\n${HEADER}${folder}/ (${path})\n\n${NOTE}\n\n${body}`;
      }
      if (files.length > 0 || refused.length > 0) found.push({ folder, names, files, refused, totalChars: st.used });
    }
    return { text, found };
  }
}

function realOf(ws: Workspace, path: string): string | null {
  try {
    const p = P.normalize(P.resolve(ws.root, path));
    return P.startsWith(p, ws.root) ? F.toRealPath(p) : null;
  } catch { return null; } // missing, or not a path
}
/** The labels in a message, as `take` writes them: # Instructions for web/ (web/AGENTS.md). The folder goes to the last place where one can end. */
function labels(content: string): { folder: string; path: string }[] {
  if (!content.includes(HEADER)) return [];
  return content.split(/[\n\r\u0085\u2028\u2029]/).flatMap(l => {
    if (!l.startsWith(HEADER) || !l.endsWith(")")) return [];
    const at = l.lastIndexOf("/ (", l.length - 5);
    return at <= HEADER.length ? [] : [{ folder: l.slice(HEADER.length, at), path: l.slice(at + 3, -1) }];
  });
}
/** web/src/app: web, web/src, web/src/app. None for a path that goes up. */
export function chain(folder: string): string[] {
  const parts = folder.replaceAll("\\", "/").split("/").filter(p => p !== "" && p !== ".");
  return parts.includes("..") ? [] : parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}
/** The bare names in the list (a path with a folder names one file, not a name for each folder), then JHARNESS.md. */
export const namesIn = (listed: readonly string[]): string[] =>
  [...new Set(listed.filter(n => !P.isBlank(n) && !/[/\\]/.test(n) && n !== "." && n !== ".." && n !== JHARNESS_MD)), JHARNESS_MD];
