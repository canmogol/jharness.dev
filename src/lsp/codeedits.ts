// Spec 180 (D-229): the requests behind api.code. Each finds the language server spec 166 runs for the file (started now if it isn't),
// sends it the file's text on disk, asks it, and turns its answer into an Edit: a plan of each file's text before and after and, for a code
// action that is a command, the command. Nothing here writes a file: the host checks the plan's paths, asks, and applies it. Code actions
// get ids the agent applies them by.
import type { LanguageServer } from "../config/languageserversettings.ts";
import * as F from "../events/files.ts";
import { writing, type Exact, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { Breath, inSlices, STEP } from "../events/slices.ts";
import { asBool, asInt, asText, at, finding, has, items, said, type Json } from "../process/serverjson.ts";
import { GET_MISSING, label, missesFromMaven, shortly } from "./diagnostics.ts";
import { lineEnd, lineStarts, MAX_FILE, path, uri } from "./documents.ts";
import type { LanguageServers, Located } from "./languageservers.ts";
import { LspException } from "./lspconnection.ts";
import type { LspServer, Sent } from "./lspserver.ts";
import { NONE, plan, read, Refused, type Plan } from "./workspaceedits.ts";

/** A request that couldn't be made: no server, no capability, a timeout, a bad argument. */
export class Failed extends Error { constructor(message: string) { super(said(message)); } }

/** The most actions one `actions` call lists, and the most ids kept. */
const MAX_ACTIONS = 50, MAX_IDS = 200, MAX_NAME = 200;
/** The most diagnostics that are shown of one action. */
const MAX_SHOWN = 100;
/** The most file names a rename's note lists, or lines of a name's symbols an error, and of a file's symbols an error. */
const MAX_NOTED = 20, MAX_SYMBOLS = 30;
/** How often a rename is asked again because its answer named files the server didn't have open. */
const MAX_ASKED_AGAIN = 2;
/** The most characters of a title, which goes into questions, events and results; the longest name of a command, whose saved rule is by its name. */
const MAX_TITLE = 500, MAX_COMMAND = 500;
const titled = (s: string): string => s.length > MAX_TITLE ? s.slice(0, MAX_TITLE) + "…" : s;
/** The longest name that is looked for in a text. */
const MAX_WORD = 1000;

/** What a request gave: a plan for the host to apply (perhaps empty), and a command to run after it, or null. */
export interface Edit {
  readonly op: "rename" | "organizeImports" | "apply";
  /** The server's name in settings, such as typescript. */
  readonly server: string;
  /** What it does, such as `rename foo to bar`. */
  readonly title: string;
  readonly plan: Plan;
  /** Spec 225: files that hold a renamed name as a word and that the rename doesn't change, as the workspace names them. */
  readonly unchanged: readonly string[];
  /** Spec 225: what the agent should check after the edit, or null: a rename that may have missed files. */
  readonly note: string | null;
  /** The command's name and its own title (or its name), or null when there is none. */
  readonly commandName: string | null;
  readonly commandTitle: string | null;
  /** For this module: the command as the server gave it, and the server. */
  readonly command: Json;
  readonly by: LspServer;
}
/** The files that hold a name. */
export interface Uses {
  /** Files that may be the project's own, the likeliest first: a rename opens these in the server. */
  readonly project: readonly string[];
  /** Files in folders of installed packages: only named, after the project's. */
  readonly others: readonly string[];
  /** Whether these are all of them; false when there were too many to list. */
  readonly complete: boolean;
  /** Files and folders the search didn't look into (too large, unreadable), which may hold it too. */
  readonly unsearched?: readonly string[];
}
/** Spec 225: the host's search of the workspace for a name, for a rename: the files that hold it as a whole word, or null when they can't be searched. */
export type Project = (word: string) => Uses | null | Promise<Uses | null>;
export interface Position { readonly line: number; readonly character: number }
/** What a command's run gave: how many edits the server sent, and its result. */
export interface CommandResult { readonly applyEdits: number; readonly result: string }
/** A listed action, kept until it is applied, its file changes or its server restarts. */
interface Stored { readonly server: LspServer; readonly file: string; readonly text: string; readonly action: Exact }

export class CodeEdits {
  readonly #servers: LanguageServers;
  readonly #workspace: string;
  readonly #ids = new Map<string, Stored>();
  #nextId = 0;
  constructor(servers: LanguageServers, workspace: string) { this.#servers = servers; this.#workspace = workspace; }

  // ---- Rename ----

  /**
   * Renames the symbol at a position (`line` and `column` from 1) or the one named `symbol` in the file.
   *
   * Spec 225: a server that is still loading the project answers from the files it has seen, and one answers for a file that isn't open
   * with whatever it last read. So the files that hold the name are opened in it first, then those its answer names, and it is asked once it
   * has checked them: the answer is then for the text the host has. They are closed again after it. Files that hold the name and stay as they
   * are, are named in the edit's note.
   */
  async rename(file: string, where: { line?: number | null; column?: number | null; symbol?: string | null }, newName: string | null,
    project: Project): Promise<Edit> {
    const { line = null, column = null, symbol = null } = where;
    if (newName === null || P.isBlank(newName) || newName.length > MAX_NAME || /[\n\r]/.test(newName))
      throw new Failed(`rename needs a newName of one line, at most ${MAX_NAME} characters`);
    if (symbol === null && (line === null || column === null))
      throw new Failed("rename needs line and column (from 1), or symbol: the name declared in the file");
    const to = await this.#servers.locate(file), srv = to.server, { config, rel } = to;
    need(srv, "renameProvider", "rename");
    const { text } = await synced(srv, file, rel), starts = await inSlices(lineStarts(text));
    let loaded = await srv.awaitLoaded(new Set([file]));
    const pos = symbol !== null ? await this.#symbolPosition(to, file, text, starts, symbol, loaded) : position(text, starts, line!, column!, rel);
    const old = wordAt(text, starts, pos), params = { textDocument: { uri: uri(file) }, position: pos, newName };
    const uses = old === "" ? null : await this.#uses(project, config, file, old), opened = new Set<string>(), asked = new Set([file]);
    try {
      if (uses) loaded = await this.#open(srv, uses.project.filter(u => P.startsWith(u, srv.root)), asked, opened) && loaded;
      let r = await ask(srv, "textDocument/rename", params);
      for (let i = 0; i < MAX_ASKED_AGAIN; i++) {
        const named = await this.#named(r, srv);
        if (named.length === 0) break;
        loaded = await this.#open(srv, named, asked, opened) && loaded;
        r = await ask(srv, "textDocument/rename", params);
      }
      if (r === undefined || r === null) throw new Failed(`${label(config)} found nothing to rename at ${rel}:${pos.line + 1}:${pos.character + 1}`);
      const e = edit("rename", `rename ${old === "" ? "the symbol" : old} to ${newName}`, await this.#plan(srv, r), undefined, srv);
      return { ...e, ...this.#note(e.plan, old, uses, loaded) };
    } finally { await srv.giveBack(opened); }
  }

  /** The server's files that hold `word`, without `file`; null when they couldn't be searched. */
  async #uses(project: Project, config: LanguageServer, file: string, word: string): Promise<Required<Uses> | null> {
    let found: Uses | null;
    try { found = await project(word); }
    catch { return null; }
    if (found === null) return null;
    const breath = new Breath(), some = async (files: readonly string[], ok: (f: string) => boolean): Promise<string[]> => {
      const out: string[] = [];
      for (const f of new Set(files)) { await breath.take(); if (ok(f)) out.push(f); }
      return out;
    };
    const checked = (u: string): boolean => u !== file && P.startsWith(u, this.#workspace) && this.#servers.checks(config, this.#servers.shown(u))
      && this.#servers.readable(u);
    return {
      project: await some(found.project, checked), others: await some(found.others, checked), complete: found.complete,
      unsearched: await some(found.unsearched ?? [], u => F.isRealDirectory(u) ? this.#servers.readable(u) : checked(u)),
    };
  }
  /**
   * Opens these files in the server, at most as many as one edit may touch, and waits for it to check them all; whether it did. One the
   * host may not read for it is left out.
   */
  async #open(srv: LspServer, files: readonly string[], asked: Set<string>, opened: Set<string>): Promise<boolean> {
    for (const f of files) {
      if (opened.size >= srv.config.edits.maxFiles) break;
      try { if (await srv.borrow(f, opened)) asked.add(f); }
      catch (e) { throw e instanceof LspException ? new Failed(`${label(srv.config)}: ${e.message}`) : e; }
    }
    return srv.awaitLoaded(asked);
  }
  /** The files a server's edit names that it checks and doesn't have open, and that the agent may read; no more than an edit may name. */
  async #named(edit: Json, srv: LspServer): Promise<string[]> {
    const { config } = srv, out = new Set<string>(), breath = new Breath(), changes = at(edit, "changes");
    const add = async (u: string): Promise<void> => {
      await breath.take();
      const f = path(u);
      if (f !== null && !out.has(f) && P.startsWith(f, this.#workspace) && this.#servers.checks(config, this.#servers.shown(f)) && srv.sent(f) === null
        && !srv.hides(f) && this.#servers.readable(f)) out.add(f);
    };
    const full = (): boolean => out.size > 2 * config.edits.maxFiles;
    for (const c of items(at(edit, "documentChanges"))) { if (full()) break; await add(asText(at(c, "textDocument", "uri"), "")); }
    if (changes instanceof Map) for (const u of changes.keys()) { if (full()) break; await add(u); }
    return [...out];
  }
  /** Says which files hold the old name and weren't changed: a wrong rename must not read as a plain success. */
  #note(p: Plan, old: string, uses: Required<Uses> | null, loaded: boolean): Pick<Edit, "unchanged" | "note"> {
    const loading = (uses && !uses.complete ? ` There were too many matches to list every file; search for ${old}.` : "")
      + (uses && uses.unsearched.length > 0
        ? ` Not searched for ${old} (too large or unreadable), so the list may be incomplete: ${listed(uses.unsearched.map(u => this.#servers.shown(u)))}.`
        : "")
      + (loaded ? "" : " The server may not have finished loading the project; the same rename may find more later.");
    if (uses === null)
      return { unchanged: [], note: `JHarness couldn't check whether other files still use ${old === "" ? "the old name" : old}; search for it.${loading}` };
    const changed = new Set(p.changes.map(c => c.movedFrom ?? c.path)),
      unchanged = [...uses.project, ...uses.others].filter(u => !changed.has(u)).map(u => this.#servers.shown(u));
    return {
      unchanged, note: unchanged.length > 0 ? `not changed, but the word ${old} is in: ${listed(unchanged)}. Check whether they use the renamed symbol`
        + ` (a comment, a string or another symbol of that name doesn't).${loading}` : loading === "" ? null : P.strip(loading),
    };
  }

  /** Where `symbol` is declared in the file, from the server's document symbols; exactly one must match. */
  async #symbolPosition({ server: srv, config, rel }: Located, file: string, text: string, starts: readonly number[], symbol: string,
    loaded: boolean): Promise<Position> {
    if (!truthy(at(srv.capabilities, "documentSymbolProvider")))
      throw new Failed(label(config) + " doesn't list a file's symbols (documentSymbolProvider); give line and column instead");
    const r = await ask(srv, "textDocument/documentSymbol", { textDocument: { uri: uri(file) } }), names = new Set<string>();
    const found = await inSlices(symbols(r, file, symbol, names)), [start] = found;
    // Not by its start, which a careless server may leave out.
    if (found.length === 0) {
      const known = names.size === 0 ? "" : ` (its symbols: ${[...names].join(", ")})`;
      throw new Failed(`no symbol ${symbol} in ${rel}${known}; give line and column instead${loaded ? "" : this.#notLoaded(srv)}`);
    }
    if (found.length > 1) {
      const lines = listed(found.slice(0, MAX_NOTED).map(n => String(asInt(at(n, "line")) + 1)), found.length);
      throw new Failed(`${symbol} names ${found.length} symbols in ${rel} (lines ${lines}); give line and column instead`);
    }
    // The name itself, at or after the symbol's start on its line (a range may start at a keyword).
    const line = asInt(at(start, "line")), character = asInt(at(start, "character")), from = starts[line];
    if (from !== undefined && symbol.length <= MAX_WORD) {
      const i = text.slice(0, starts[line + 1] ?? text.length).indexOf(symbol, from + character);
      if (i >= 0) return { line, character: i - from };
    }
    return { line, character };
  }
  /** What to add to a failure when the server never finished loading the project. */
  #notLoaded(srv: LspServer): string {
    const broken = srv.projectError();
    return broken === null ? " (the server hasn't finished loading the project; try again later)"
      : this.#servers.notLoaded(broken) + (missesFromMaven(broken.file, broken.error) ? ` (${GET_MISSING})` : "");
  }

  // ---- Organize imports ----

  /** The server's source.organizeImports action for the file; an empty plan when it offers none. */
  async organizeImports(file: string): Promise<Edit> {
    const { server: srv, config, rel } = await this.#servers.locate(file), want = "source.organizeImports";
    need(srv, "codeActionProvider", "code actions");
    const kinds = at(srv.capabilities, "codeActionProvider", "codeActionKinds");
    const offers = (k: string): boolean => want === k || want.startsWith(k + ".") || k.startsWith(want);
    if (Array.isArray(kinds) && kinds.length > 0 && await inSlices(finding(kinds, k => offers(asText(k, "")))) === undefined)
      throw new Failed(`${label(config)} doesn't offer ${want} (its code action kinds: ${(await inSlices(writing(kinds))).join("")})`);
    const { text } = await synced(srv, file, rel), starts = await inSlices(lineStarts(text)), last = starts.length - 1;
    await srv.awaitLoaded(new Set([file]));
    const range = { start: { line: 0, character: 0 }, end: { line: last, character: text.length - starts[last]! } };
    const r = await ask(srv, "textDocument/codeAction", actionParams(file, range, [], want));
    const isIt = (kind: string): boolean => kind === want || kind.startsWith(want + ".");
    const action = Array.isArray(r) ? await inSlices(finding(r, a => isIt(asText(at(a, "kind"), "")))) : undefined;
    return action !== undefined ? this.#fromAction("organizeImports", srv, await resolved(srv, action))
      : edit("organizeImports", "organize imports in " + rel, NONE, undefined, srv);
  }

  // ---- Code actions ----

  /**
   * The code actions the server offers for a range of the file (lines and columns from 1; the whole line by default), with the server's
   * diagnostics there, each with an id for `action`. `only` is quickfix, refactor or source.
   */
  async actions(file: string, line: number, column: number | null = null, endLine: number | null = null, endColumn: number | null = null,
    only: string | null = null): Promise<Fields> {
    if (only !== null && !["quickfix", "refactor", "source"].includes(only)) throw new Failed("only must be quickfix, refactor or source");
    const { server: srv, config, rel } = await this.#servers.locate(file);
    need(srv, "codeActionProvider", "code actions");
    const { text } = await synced(srv, file, rel), starts = await inSlices(lineStarts(text)), lastLine = endLine ?? line;
    const start = position(text, starts, line, column ?? 1, rel);
    let end = position(text, starts, lastLine, endColumn ?? 1, rel);
    if (endColumn === null) {
      const from = starts[lastLine - 1]!;
      end = { line: end.line, character: lineEnd(text, from, starts[lastLine] ?? text.length) - from };
    }
    if (end.line < start.line || end.line === start.line && end.character < start.character) throw new Failed("the range ends before it starts");
    // Its diagnostics for the text it has, after a short wait for them as after a step.
    await srv.settled(new Set([file]), performance.now() + Math.min(config.wait, config.edits.request));
    const here = srv.rawFor(file).filter(d => {
      const a = asInt(at(d, "range", "start", "line"), -1), b = asInt(at(d, "range", "end", "line"), a);
      return b >= start.line && a <= end.line;
    });
    const r = await ask(srv, "textDocument/codeAction", actionParams(file, { start, end }, here, only)), all = Array.isArray(r) ? r : [];
    const actions: Fields[] = [];
    for (const a of all.slice(0, MAX_ACTIONS)) {
      const command = at(a, "command"), bare = typeof command === "string", title = titled(asText(at(a, "title"), "(untitled)"));
      actions.push({
        id: this.#keep({ server: srv, file, text, action: a }), title, kind: bare ? "" : titled(asText(at(a, "kind"), "")), preferred: asBool(at(a,
          "isPreferred")),
        diagnostics: await inSlices(shown(items(at(a, "diagnostics")), MAX_SHOWN)), edit: !bare && has(a, "edit"), command: bare || command instanceof Map,
        ...has(a, "disabled") && { disabled: titled(asText(at(a, "disabled", "reason"), "disabled")) },
      });
    }
    return {
      server: config.name, path: rel, diagnostics: await inSlices(shown(here, Infinity)), actions,
      ...all.length > MAX_ACTIONS && { more: all.length - MAX_ACTIONS },
    };
  }
  #keep(s: Stored): string {
    const id = "a" + ++this.#nextId;
    this.#ids.set(id, s);
    for (const oldest of this.#ids.keys()) if (this.#ids.size > MAX_IDS) this.#ids.delete(oldest); else break;
    return id;
  }
  /** A listed action by its id, resolved; refused once its file changed or its server restarted. */
  async action(id: string | null): Promise<Edit> {
    const s = id === null ? undefined : this.#ids.get(id);
    if (!s) throw new Failed(`no code action ${id}; api.code({op: "actions", path, line}) lists them and their ids`);
    const { server: srv, file, action } = s, { config } = srv, rel = this.#servers.shown(file);
    if (!this.#servers.current(srv)) {
      this.#ids.delete(id!);
      throw new Failed(`${label(config)} restarted since action ${id} was listed; list the actions again`);
    }
    let now: string | null;
    try { now = await read(this.#workspace, file, config.edits.maxBytes); }
    catch (e) { throw e instanceof Refused ? new Refused(e.message, config.name) : e; }
    if (s.text !== now) {
      this.#ids.delete(id!);
      throw new Refused(`action ${id} is stale: ${rel} changed since it was listed; list the actions again`, config.name);
    }
    if (has(action, "disabled")) throw new Failed(`action ${id} is disabled: ${asText(at(action, "disabled", "reason"), "")}`);
    await synced(srv, file, rel);
    this.#ids.delete(id!);
    return this.#fromAction("apply", srv, await resolved(srv, action));
  }
  /** A code action (or a bare command) as an edit: its `edit` planned, its `command` kept to run after. */
  async #fromAction(op: Edit["op"], srv: LspServer, a: Exact): Promise<Edit> {
    const title = titled(asText(at(a, "title"), op)), command = at(a, "command");
    if (typeof command === "string") return edit(op, title, NONE, await commandOf(srv, a), srv);
    const p = await this.#plan(srv, at(a, "edit"));
    return edit(op, title, p, command instanceof Map ? await commandOf(srv, command) : undefined, srv);
  }

  // ---- Commands and edits ----

  /**
   * Runs the edit's command in the server; each workspace/applyEdit it sends meanwhile goes to `onEdit` with its WorkspaceEdit, which answers
   * with an ApplyWorkspaceEditResult.
   */
  async runCommand(e: Edit, onEdit: (workspaceEdit: Json) => Promise<unknown>): Promise<CommandResult> {
    const srv = e.by, name = label(srv.config);
    if (e.command === undefined) throw new Failed("the action has no command");
    if (!this.#servers.current(srv)) throw new Failed(name + " stopped before its command ran");
    try {
      const r = await srv.runCommand(e.command, srv.config.edits.request, params => onEdit(at(params, "edit")));
      const text = r.result === undefined || r.result === null ? "" : (await inSlices(writing(r.result))).join("");
      return { applyEdits: r.applyEdits, result: text.length > 2000 ? text.slice(0, 2000) + "…" : text };
    } catch (x) { throw x instanceof LspException ? new Failed(`${name}: ${x.message}`) : x; }
  }
  /** Plans a WorkspaceEdit the server sent for the edit's command, with the same checks as any other. */
  plan(e: Edit, workspaceEdit: Json): Promise<Plan> { return this.#plan(e.by, workspaceEdit); }

  async #plan(srv: LspServer, workspaceEdit: Json): Promise<Plan> {
    const { edits, name } = srv.config;
    try {
      const p = await plan(workspaceEdit, { workspace: this.#workspace, sent: f => srv.sent(f),
        mayBeOld: f => srv.mayHoldOldText(f), hidden: f => this.#servers.hidden(f), limits: edits,
        deadline: performance.now() + edits.request });
      // At another name its sandbox would no longer hide the file.
      for (const c of p.changes) for (const f of [c.path, c.movedFrom]) if (f !== null && srv.hides(f))
        throw new Refused(`the server's edit changes ${this.#servers.shown(f)}, which its sandbox hides from it (the deny list names it or a link to it,`
          + " or it is a hidden home file); api.code doesn't apply that");
      return p;
    } catch (e) { throw e instanceof Refused ? new Refused(e.message.replaceAll("languageServers.NAME.", () => `languageServers.${name}.`), name) : e; }
  }
  /**
   * After the host applied a plan: the server gets the new text of the files it checks or has open. Await it before a command's edit is
   * answered: the command goes on with that text. It never fails, and ends after a request's longest wait: the edit is applied all the same,
   * and the command's later ones are then refused.
   */
  async applied(e: Edit, p: Plan): Promise<void> {
    const changed = p.changes.map(c => c.path), files = changed.filter(f => e.by.sent(f) !== null || this.#servers.checks(e.by.config, this.#servers.shown(f)));
    if (changed.length > 0) await e.by.handOver(files, changed);
  }
}

/** @param all how many there are, when these are only the first */
const listed = (some: readonly string[], all = some.length): string => some.slice(0, MAX_NOTED).join(", ")
  + (all > MAX_NOTED ? ` and ${all - MAX_NOTED} more` : "");
const edit = (op: Edit["op"], title: string, p: Plan, command: Json, by: LspServer): Edit => {
  const commandName = command === undefined ? null : asText(at(command, "command"));
  const commandTitle = commandName === null ? null : titled(asText(at(command, "title"), commandName));
  return { op, server: by.config.name, title, plan: p, unchanged: [], note: null, commandName, commandTitle, command, by };
};
/** At most so many diagnostics as an action's list has them. */
function* shown(list: Iterable<Exact>, most: number): Generator<void, string[]> {
  const out: string[] = [];
  for (const d of list) {
    if (out.length >= most) break;
    out.push(shortly(d));
    if (out.length % (STEP / 8) === 0) yield;
  }
  return out;
}
const truthy = (v: Json): boolean => v instanceof Map || asBool(v);
function need(srv: LspServer, capability: string, what: string): void {
  if (!truthy(at(srv.capabilities, capability))) throw new Failed(`${label(srv.config)} doesn't offer ${what} (${capability})`);
}
async function synced(srv: LspServer, file: string, rel: string): Promise<Sent> {
  let s: Sent | null;
  try { s = await srv.ensureSynced(file); }
  catch (e) { throw e instanceof LspException ? new Failed(`${rel} couldn't be sent to the server: ${e.message}`) : e; }
  if (s === null) throw new Failed(`${rel} can't be opened in the server: it is missing, unreadable or over ${MAX_FILE >> 20} MB`);
  return s;
}
async function ask(srv: LspServer, method: string, params: unknown): Promise<Json> {
  const { config } = srv;
  try { return await srv.request(method, params, config.edits.request); }
  catch (e) {
    throw e instanceof LspException
      ? new Failed(`${label(config)}: ${method}: ${e.message}${e.message.includes("took longer") ? ` (languageServers.${config.name}.request)` : ""}`) : e;
  }
}
/** codeAction/resolve for an action without its edit, when the server resolves them. */
async function resolved(srv: LspServer, a: Exact): Promise<Exact> {
  if (typeof at(a, "command") === "string" || has(a, "edit") || !has(a, "data")
    || !asBool(at(srv.capabilities, "codeActionProvider", "resolveProvider"))) return a;
  const r = await ask(srv, "codeAction/resolve", a);
  return r instanceof Map ? r : a;
}
/** A command the server offered, checked against the commands it says it runs. */
async function commandOf(srv: LspServer, c: Exact): Promise<Exact> {
  const name = asText(at(c, "command"), ""), p = at(srv.capabilities, "executeCommandProvider"), list = at(p, "commands");
  if (name === "") throw new Failed("the action's command has no name");
  // Not cut: a saved rule allows a command by its name.
  if (name.length > MAX_COMMAND) throw new Failed(`${label(srv.config)} offered a command whose name has ${name.length} characters (at most ${MAX_COMMAND})`);
  if (!(p instanceof Map)) throw new Failed(`${label(srv.config)} offered command ${name} but doesn't run commands (executeCommandProvider)`);
  if (Array.isArray(list) && await inSlices(finding(list, n => asText(n) === name)) === undefined)
    throw new Failed(`${label(srv.config)} offered command ${name}, which isn't among the commands it runs`);
  return c;
}
const actionParams = (file: string, range: Fields, diagnostics: readonly Exact[], only: string | null): Fields =>
  ({ textDocument: { uri: uri(file) }, range, context: { diagnostics, ...only !== null && { only: [only] }, triggerKind: 1 } });

/** The position from a line and column from 1 (UTF-16 code units, as JavaScript counts), checked against the text. */
export function position(text: string, starts: readonly number[], line: number, column: number, rel: string): Position {
  const start = starts[line - 1];
  if (start === undefined) throw new Failed(`${rel} has ${starts.length} lines; line ${line} isn't one`);
  const length = lineEnd(text, start, starts[line] ?? text.length) - start;
  if (column < 1 || column > length + 1) throw new Failed(`line ${line} of ${rel} has ${length} characters; column ${column} isn't on it`);
  return { line: line - 1, character: column - 1 };
}
const inWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{Nd}_$]/u.test(c);
/** The identifier around a position, for the title; empty when there is none, or only one that is too long to be one. */
export function wordAt(text: string, starts: readonly number[], { line, character }: Position): string {
  const start = starts[line];
  if (start === undefined) return "";
  const at = Math.min(text.length, start + character);
  let a = at, b = at;
  while (inWord(text[a - 1]) && at - a <= MAX_WORD) a--;
  while (inWord(text[b]) && b - at <= MAX_WORD) b++;
  return b - a > MAX_WORD ? "" : text.slice(a, b);
}

/**
 * The start of every symbol named `name`: DocumentSymbol trees or SymbolInformation lists. The first names of all go into `names`. jdtls
 * lists a method as `add(int, int)`.
 */
function* symbols(list: Json, file: string, name: string, names: Set<string>): Generator<void, Json[]> {
  const found: Json[] = [];
  let steps = 0;
  function* of(some: Json): Generator<void, void> {
    if (!Array.isArray(some)) return;
    for (const s of some) {
      if (++steps % STEP === 0) yield;
      const n = asText(at(s, "name"), ""), isNamed = n === name || n.startsWith(name + "(");
      if (names.size < MAX_SYMBOLS) names.add(n);
      if (has(s, "location")) {
        if (isNamed && path(asText(at(s, "location", "uri"), "")) === file) found.push(at(s, "location", "range", "start"));
      } else {
        if (isNamed) found.push(at(s, has(s, "selectionRange") ? "selectionRange" : "range", "start"));
        yield* of(at(s, "children"));
      }
    }
  }
  yield* of(list);
  return found;
}
