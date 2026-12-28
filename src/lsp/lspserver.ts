// One running language server for one root folder (spec 166, D-202): its process, its connection, the documents it has open and the
// diagnostics it last published for each file. LanguageServers starts, watches and stops it.
import { lstatSync } from "node:fs";
import type { LanguageServer } from "../config/languageserversettings.ts";
import { Bell, SYSTEM } from "../events/clock.ts";
import { parseExact, type Exact, type Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { inSlices, STEP } from "../events/slices.ts";
import { TimedOut } from "../net/httpclient.ts";
import { Cancel } from "../process/cancel.ts";
import type { Live } from "../process/runner.ts";
import { asText, at, finding, has, isInt, items, type Json } from "../process/serverjson.ts";
import { waiting } from "../process/serverpipe.ts";
import { diagnostic, isError, isWarning, type Diagnostic } from "./diagnostics.ts";
import { languageIdFor, path, uri } from "./documents.ts";
import { failure, LspConnection, LspException, refusedEdit } from "./lspconnection.ts";

const STOP_WAIT = 500;
/** File times are coarser than the clock and can lag behind it. */
const FILE_TIME_LAG = 100;
/** How often a wait looks again, for what no message tells it. */
const LOOK_AGAIN = 50;
/** The most workspace/applyEdit requests one command may send (D-229). */
export const MAX_APPLY_EDITS = 10;
/** The most events about edits that a server asked for by itself: one could ask for ever. */
const MAX_REFUSALS = 100;
/** The most diagnostics of one file that are looked at, and the most files and diagnostics that are kept of files that aren't open. */
const MAX_DIAGNOSTICS = 10_000, MAX_FILES = 10_000, MAX_KEPT = 100_000;

export type State = "starting" | "ready" | "stopped";
/** What a wait for diagnostics found. */
export type Waited = "settled" | "partial" | "starting" | "stopped";
/** What the manager hears back. */
export interface Events {
  ready(s: LspServer, durationMs: number): void;
  /**
   * The server ended without being asked to, or failed to start.
   * @param reason crashed, limit (killed over a limit) or start_failed
   */
  ended(s: LspServer, why: string, reason: "crashed" | "limit" | "start_failed"): void | Promise<void>;
  /** Spec 180: the server asked to apply an edit outside a command the host runs, and was told no. */
  applyEditRefused?(s: LspServer, why: string): void;
}
/** The version and text the server has of a file. */
export interface Sent { readonly version: number; readonly text: string }
interface Doc {
  readonly uri: string;
  version: number;
  syncedAt: number;
  /** The text the server has, as the host last sent it. */
  text: string;
  /** Open for as long as the server runs, because an agent changed the file or asked about it. */
  kept: boolean;
}
/** What the server last published for a file; `raw` as it sent them, for a file that is open. */
interface Published { readonly diagnostics: readonly Diagnostic[]; readonly at: number; readonly version: number | null; readonly raw: readonly Exact[] }
/**
 * While a command that the host sent runs: the edits the server asks for, waiting for their answers, and how many there were; and whether
 * they may be made for an older text than the host's, as the server didn't take the newer one in time.
 */
interface Window {
  readonly queue: Asked[];
  asked: number;
  stale: boolean;
  /** The files that an edit changed meanwhile, and when the server had their new texts. */
  readonly changed: Map<string, number>;
}
/** An edit that the server asks for, and when that began to come. */
interface Asked { readonly id: Exact; readonly params: Json; readonly at: number }
export interface CommandRun { readonly result: Json; readonly applyEdits: number }

export class LspServer {
  readonly config: LanguageServer;
  /** The root's real path. */
  readonly root: string;
  readonly launchedAt = performance.now();
  lastUsedAt = performance.now();
  state: State = "starting";
  /** The server's `capabilities` from initialize; empty before it is ready. */
  capabilities: Json = new Map();
  /** Why it ended by itself, once it has; null before or when stopped on purpose. */
  endedFor: string | null = null;
  live: Live | null = null;

  readonly #events: Events;
  /** The text the host may give a server of a file, or null for none. */
  readonly #reader: (file: string) => Promise<string | null>;
  readonly #docs = new Map<string, Doc>();
  readonly #published = new Map<string, Published>();
  /** How many diagnostics those are. */
  #kept = 0;
  /** Files to sync once the server is ready. */
  readonly #queued = new Set<string>();
  /** Files on their way to the server, and how often: what it published before says nothing of them. */
  readonly #going = new Map<string, number>();
  /** Rings when the state changes or something was published. */
  readonly #bell = new Bell();
  #window: Window | null = null;
  /** How many texts that an edit left are on their way to the server. */
  #handing = 0;
  #refusals = 0;
  /** Why it was killed on purpose (a limit), for the message its end gives. */
  #killedFor: string | null = null;
  #stopping = false;
  #publishedAt = -Infinity;
  /** Spec 225: when it started, by the clock file times use. */
  readonly #launchedMillis = Date.now();
  /** Spec 225: files it doesn't have open that it was told changed on disk, and the change time it was told about. */
  readonly #toldChanged = new Map<string, bigint>();
  /** Spec 225: whether a request has waited for its first diagnostics, which come once it has loaded the project. */
  #waitedToLoad = false;
  /** Whether it published anything yet, and whether it had not when the longest wait for it ended: it may never publish. */
  #publishedAny = false;
  #silent = false;
  /**
   * Held from reading a file to sending its text, and while who uses it is decided: so the server never gets an older text after a
   * newer one, and a file is never closed as someone starts to use it.
   */
  readonly #sending = new Mutex();
  /**
   * Spec 225: the renames that need a file open, each known by its own set of borrowed files. By path and not by document, so a file
   * closed and opened again meanwhile is still theirs.
   */
  readonly #borrowers = new Map<string, Set<ReadonlySet<string>>>();
  #conn: LspConnection | null = null;

  constructor(config: LanguageServer, root: string, reader: (file: string) => Promise<string | null>, events: Events) {
    this.config = config;
    this.root = root;
    this.#reader = reader;
    this.#events = events;
  }
  get name(): string { return this.config.name; }
  get openFiles(): number { return this.#docs.size; }
  /** The files it has open or waiting to open, for a restart; not those only a rename opened. */
  get files(): string[] { return [...[...this.#docs].filter(([, d]) => d.kept).map(([f]) => f), ...[...this.#queued].filter(f => !this.#docs.has(f))]; }

  // ---- Start and end ----

  /** Takes the started process and begins the handshake, whose end `ready` or `ended` tells. */
  async attach(process: Live, secrets: readonly string[] = []): Promise<void> {
    const folders = [{ uri: uri(this.root), name: P.fileName(this.root) ?? "root" }];
    const c = new LspConnection(process.stdout, process.stdin, {
      notification: (method, params) => method === "textDocument/publishDiagnostics" ? this.#publish(params) : undefined,
      closed: why => { this.#ended(why).catch(() => {}); }, // whoever hears of it has failed, and the server is stopped all the same
      applyEdit: (conn, id, params, at) => this.#editRequested(conn, { id, params, at }),
    }, folders, secrets);
    // Spec 202: stopped (the session closing, /lsp off) while its process was starting: nothing may outlive the stop.
    if (this.#stopping) {
      c.close();
      await process.close();
      return;
    }
    this.live = process;
    this.#conn = c;
    this.#handshake(c, folders).catch((e: Error) => this.#ended("it didn't start: " + e.message)).catch(() => {});
  }
  async #handshake(c: LspConnection, folders: readonly Fields[]): Promise<void> {
    const { config } = this;
    try {
      const init = await c.request("initialize", {
        // No processId: inside the sandbox's process namespace this process's id names nothing, and servers that watch it would exit at once.
        processId: null, clientInfo: { name: "jharness", version: "0.1" }, rootUri: uri(this.root), rootPath: this.root, workspaceFolders: folders,
        capabilities: CAPABILITIES, ...config.initializationOptions !== null && { initializationOptions: parseExact(config.initializationOptions) },
      }, config.start), given = at(init, "capabilities");
      if (given instanceof Map) this.capabilities = given;
      await waiting(c.notify("initialized"), config.start);
    } catch (e) {
      if (!this.#stopping) await this.#ended("it didn't start: " + (e as Error).message);
      return;
    }
    if (this.state !== "starting") return;
    this.state = "ready";
    const flush = [...this.#queued];
    this.#queued.clear();
    this.#bell.ring();
    // On its way before anyone hears that it is ready.
    const sent = this.sync(flush, false);
    this.#events.ready(this, Math.trunc(performance.now() - this.launchedAt));
    await sent;
  }

  async #ended(reported: string): Promise<void> {
    let why = this.#killedFor ?? reported;
    if (!this.#stopping && this.live) {
      await this.live.awaitExit(STOP_WAIT);
      const err = P.strip(this.live.stderr);
      if (this.live.endedFor && this.#killedFor === null) why = "it was ended: " + this.live.endedFor;
      else if (err !== "") why += ` (stderr: ${cause(err)})`;
    }
    // Stopped by someone, or ended twice, such as by a failed start whose process then goes.
    if (this.state === "stopped") return;
    if (!this.#stopping) this.endedFor = why;
    this.state = "stopped";
    this.#bell.ring();
    if (this.#stopping) return;
    await this.kill();
    await this.#events.ended(this, why, this.#killedFor === null ? "crashed" : "limit");
  }
  /** The start failed before a process ran. */
  async failed(why: string): Promise<void> {
    this.endedFor = why;
    this.state = "stopped";
    this.#bell.ring();
    await this.#events.ended(this, why, "start_failed");
  }
  /** Ends it at once, with no goodbye: for a crash, or for a limit it went over, which its end is then reported with. */
  async kill(why: string | null = null): Promise<void> {
    this.#killedFor ??= why;
    this.#conn?.close();
    await this.live?.close();
  }
  /** Stops it on purpose: `shutdown` and `exit` if it is up, then the process tree goes. */
  async stop(): Promise<void> {
    const c = this.#conn, ready = this.state === "ready";
    this.#stopping = true;
    this.state = "stopped";
    this.#bell.ring();
    if (c && ready) try {
      await c.request("shutdown", {}, STOP_WAIT);
      await waiting(c.notify("exit"), STOP_WAIT);
    } catch { /* it goes anyway */ }
    await this.kill();
  }
  /** Waits until the server is ready, stops, or the deadline passes; answers with its state then. */
  async awaitReady(deadline: number): Promise<State> {
    const signal = Cancel.current();
    while (this.state === "starting" && performance.now() < deadline && !signal?.aborted)
      await this.#bell.wait(SYSTEM, Math.min(deadline - performance.now(), LOOK_AGAIN));
    return this.state;
  }

  // ---- The texts it has ----

  /** Opens, changes and saves these files in the server; queued until it is ready. It never fails, and ends once they are sent. */
  async sync(files: readonly string[], used = true): Promise<void> {
    if (used) this.lastUsedAt = performance.now();
    if (this.state === "starting") for (const f of files) this.#queued.add(f);
    const c = this.#conn;
    if (this.state !== "ready" || !c) return;
    for (const f of files) this.#going.set(f, (this.#going.get(f) ?? 0) + 1);
    let gone = false;
    for (const f of files) {
      try { if (!gone) await this.#sending.run(async () => { await this.#give(c, f, await this.#textFor(f)); this.#keep(f); }); }
      // It ended, and the rest needn't be tried; or this one file can't be read.
      catch (e) { gone = e instanceof LspException; }
      const left = this.#going.get(f)! - 1;
      if (left > 0) this.#going.set(f, left); else this.#going.delete(f);
    }
  }
  /**
   * Gives the server the texts that an edit left, before it hears that the edit was applied: its next one is made for them. Waits a request's
   * longest time at most. Past it the running command's later edits are refused, and all those of a command that starts before they are there.
   *
   * @param changed every file that the edit changed, also those that the server gets no text of
   */
  async handOver(files: readonly string[], changed: readonly string[]): Promise<void> {
    this.#handing++;
    const sent = this.sync(files).finally(() => { this.#handing--; });
    try { await waiting(sent, this.config.edits.request, Cancel.current()); }
    catch { if (this.#window) this.#window.stale = true; }
    for (const f of changed) this.#window?.changed.set(f, performance.now());
  }
  #keep(f: string): void { const d = this.#docs.get(f); if (d) d.kept = true; }
  /** Whether the sandbox this server runs in hides a file from it; false before it runs. */
  hides(f: string): boolean { return this.live?.hides(f) ?? false; }
  /**
   * A file's text for this server, null for none: every text it gets of a file is read here. Nothing its sandbox hides, whichever way
   * the file came up.
   */
  async #textFor(f: string): Promise<string | null> { return this.live === null || this.hides(f) ? null : this.#reader(f); }

  /** Sends a file's text, null to close it. Call holding #sending. */
  async #give(c: LspConnection, f: string, text: string | null): Promise<void> {
    const d = this.#docs.get(f);
    if (text === null) {
      if (!d) return;
      this.#docs.delete(f);
      this.#forget(f);
      return c.notify("textDocument/didClose", { textDocument: { uri: d.uri } });
    }
    if (d) {
      Object.assign(d, { version: d.version + 1, syncedAt: performance.now(), text });
      await c.notify("textDocument/didChange", { textDocument: { uri: d.uri, version: d.version }, contentChanges: [{ text }] });
    } else {
      const doc: Doc = { uri: uri(f), version: 1, syncedAt: performance.now(), text, kept: false };
      this.#docs.set(f, doc);
      // A reopened file starts from version 1 again: what the server published before doesn't count.
      this.#forget(f);
      await c.notify("textDocument/didOpen", { textDocument: { uri: doc.uri, languageId: this.#languageId(f), version: 1, text } });
    }
    await c.notify("textDocument/didSave", { textDocument: { uri: this.#docs.get(f)?.uri ?? uri(f) } });
  }
  #languageId(f: string): string { return this.config.languageId ?? languageIdFor(P.fileName(f) ?? "", this.config.name); }
  sent(f: string): Sent | null { return this.#docs.get(f) ?? null; }

  /** For a request that needs a file's text there: ends after the request's longest wait, though the sending goes on. */
  async #inTime<T>(body: () => Promise<T>): Promise<T> {
    const ms = this.config.edits.request;
    this.lastUsedAt = performance.now();
    try { return await waiting(this.#sending.run(body), ms, Cancel.current()); }
    catch (e) { throw failure(e, "sending a file", ms); }
  }
  /**
   * Sends the file's text on disk if the server has another or none, so that a request about it sees what the agent sees. Answers with
   * what the server then has; null when the file can't be opened (too large, unreadable, gone).
   */
  ensureSynced(f: string): Promise<Sent | null> {
    return this.#inTime(async () => {
      const now = await this.#giveNewer(f);
      if (now) this.#keep(f);
      return now && { version: now.version, text: now.text };
    });
  }
  /** Sends the text on disk unless the server has it; what it then has, null for none. Call holding #sending. */
  async #giveNewer(f: string): Promise<Sent | null> {
    const c = this.#conn;
    if (!c) throw new LspException("the server isn't running");
    const text = await this.#textFor(f);
    if (text === null) return null;
    if (this.sent(f)?.text !== text) await this.#give(c, f, text);
    return this.sent(f);
  }
  /**
   * Spec 225: gives the server a file's text for one request, unless it has it. Whether the server has it now; false when the host may
   * not read it. It stays open at least until `giveBack` after the request.
   *
   * @param borrowed the request's own files, which this one is added to; the set itself stands for the request
   */
  borrow(f: string, borrowed: Set<string>): Promise<boolean> {
    return this.#inTime(async () => {
      if (!await this.#giveNewer(f)) return false;
      borrowed.add(f);
      const by = this.#borrowers.get(f);
      if (by) by.add(borrowed); else this.#borrowers.set(f, new Set([borrowed]));
      return true;
    });
  }
  /**
   * Spec 225: closes the files a request borrowed, so that the server reads them from disk again; not those another request has borrowed
   * too, or that an agent uses by now.
   */
  async giveBack(borrowed: ReadonlySet<string>): Promise<void> {
    // After what is still on its way for the request: a file may be added to the set only then.
    const back = this.#sending.run(async () => {
      for (const f of borrowed) {
        const by = this.#borrowers.get(f), c = this.#conn;
        if (!by?.delete(borrowed) || by.size > 0) continue;
        this.#borrowers.delete(f);
        if (c && this.#docs.get(f)?.kept === false) await this.#give(c, f, null);
      }
    });
    // It ended, and so did its open files; or it reads nothing now, and the rest goes on without the caller.
    try { await waiting(back, this.config.edits.request); } catch { /* as said */ }
  }
  /**
   * Spec 225: whether a file the server doesn't have open changed on disk since the server started or was last told so here, so that it
   * may hold an older text. If so it is told now, and the next answer is for the new one.
   */
  mayHoldOldText(f: string): boolean {
    let changed: bigint;
    // The status change time: tools that restore a file's modification time can't set this one.
    try { changed = lstatSync(f, { bigint: true }).ctimeNs; }
    catch { return true; }
    if (Number(changed / 1_000_000n) < this.#launchedMillis - FILE_TIME_LAG || changed === this.#toldChanged.get(f)) return false;
    this.#toldChanged.set(f, changed);
    // Goes out before whatever is asked next. When it can't, the server ended, and the next request starts it again.
    this.#conn?.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: uri(f), type: 2 }] }).catch(() => {});
    return true;
  }

  // ---- Requests ----

  /** One request to the ready server; fails with an LspException. */
  async request(method: string, params: unknown, ms: number): Promise<Json> { return this.#ready().request(method, params, ms); }
  #ready(): LspConnection {
    this.lastUsedAt = performance.now();
    if (this.state !== "ready" || !this.#conn) throw new LspException("the server isn't running");
    return this.#conn;
  }
  /**
   * Runs workspace/executeCommand and, while it runs, hands each workspace/applyEdit the server sends to `onEdit`, answering the server
   * with what it gives; at most MAX_APPLY_EDITS, later ones refused. Edits after the command answered are refused as outside a command.
   */
  async runCommand(command: Json, ms: number, onEdit: (params: Json) => Promise<unknown>): Promise<CommandRun> {
    const c = this.#ready(), signal = Cancel.current(), method = "workspace/executeCommand";
    if (this.#window) throw new LspException("another command of this server is running");
    const w: Window = this.#window = { queue: [], asked: 0, stale: this.#handing > 0, changed: new Map() };
    let deadline = performance.now() + ms, isAnswered = false;
    const p = c.ask(method, { command: asText(at(command, "command")), ...has(command, "arguments") && { arguments: at(command, "arguments") } });
    const done = (): void => { isAnswered = true; this.#bell.ring(); };
    p.answer.then(done, done);
    try {
      for (;;) {
        // Read before the queue: an edit the server sent before its answer is already queued when the answer is there.
        const answered = isAnswered;
        // Before one is taken from the queue: what is left there gets its answer below.
        if (signal?.aborted) throw new LspException("interrupted");
        const r = w.queue.shift();
        if (r) {
          const asked = performance.now();
          let answer: unknown;
          try {
            const why = w.stale ? "the server hadn't taken the text after the edit before in time" : await this.#madeBefore(w, r);
            if (why !== null) this.#events.applyEditRefused?.(this, why);
            answer = why === null ? await onEdit(r.params) : refusedEdit(why);
          }
          catch (e) { answer = refusedEdit((e as Error).message); }
          // The user's time on the edit's question isn't the server's.
          deadline += performance.now() - asked;
          await this.#tell(c, r.id, answer);
        } else if (answered) return { result: await c.result(p, method, STOP_WAIT), applyEdits: Math.min(w.asked, MAX_APPLY_EDITS) };
        else if (performance.now() >= deadline) throw failure(new TimedOut(), method, ms);
        else await this.#bell.wait(SYSTEM, Math.min(deadline - performance.now(), LOOK_AGAIN));
      }
    } finally {
      p.drop();
      this.#window = null;
      await Promise.all(w.queue.map(r => this.#tell(c, r.id, refusedEdit("the command it came with had ended"))));
    }
  }
  /**
   * Why an edit can't be taken for one of the text the host has, or null: the server asked for it before it had the text that another edit
   * left in the same file, and gives no version that would say which one it is for. Applied, it would garble the file.
   */
  async #madeBefore(w: Window, { params, at: came }: Asked): Promise<string | null> {
    if (w.changed.size === 0) return null;
    const edit = at(params, "edit"), documents = at(edit, "documentChanges") ?? null, changes = at(edit, "changes");
    let file: string | null = null;
    const isOne = (uri: Json): boolean => {
      const f = typeof uri === "string" ? path(uri) : null, had = f === null ? undefined : w.changed.get(f);
      if (had === undefined || came > had) return false;
      file = f;
      return true;
    };
    // As the plan reads it: `changes`, which has no versions, only without documentChanges.
    if (documents !== null) await inSlices(finding(items(documents), c => has(c, "kind") ? ["uri", "oldUri", "newUri"].some(n => isOne(at(c, n)))
      : (at(c, "textDocument", "version") ?? null) === null && isOne(at(c, "textDocument", "uri"))));
    else if (changes instanceof Map) await inSlices(finding(changes.keys(), isOne));
    return file && `the server's edit of ${file} is stale: an edit before it changed the file since, and it gives no version; nothing of it was applied`;
  }
  /** Answers one of a command's edits, of which there are at most MAX_APPLY_EDITS; a server that reads nothing doesn't hold the command up. */
  async #tell(c: LspConnection, id: Exact, answer: unknown): Promise<void> {
    try { await waiting(c.reply(id, answer), STOP_WAIT); } catch { /* it is read later, or never */ }
  }
  /** A workspace/applyEdit came: queued for the running command, else refused at once. */
  async #editRequested(c: LspConnection, asked: Asked): Promise<void> {
    const { id } = asked;
    const w = this.#window;
    if (w) {
      if (++w.asked > MAX_APPLY_EDITS) return c.reply(id, refusedEdit(`a command may send at most ${MAX_APPLY_EDITS} edits`));
      w.queue.push(asked);
      return this.#bell.ring();
    }
    const why = "JHarness applies a language server's edits only for api.code, and only while a command it ran is running";
    if (++this.#refusals <= MAX_REFUSALS) this.#events.applyEditRefused?.(this, why);
    await c.reply(id, refusedEdit(why));
  }

  // ---- Diagnostics ----

  async #publish(params: Json): Promise<void> {
    const f = path(asText(at(params, "uri"), "")), given = at(params, "diagnostics"), v = at(params, "version");
    if (f === null) return;
    const [list, first] = await inSlices((function* (): Generator<void, [Diagnostic[], Exact[]]> {
      const out: Diagnostic[] = [], raw: Exact[] = [];
      for (const d of items(given)) {
        if (raw.length === MAX_DIAGNOSTICS) break;
        out.push(diagnostic(d));
        raw.push(d);
        if (out.length % (STEP / 8) === 0) yield;
      }
      return [out, raw];
    })());
    const version = isInt(v) ? Number(v.text) : null, kept = this.#published.get(f), open = this.#docs.has(f);
    // A version names an open document's text; one for a file closed since is late, and kept it would make the guard below drop every
    // publication of the reopened file until its version caught up.
    if (version !== null && !open) return;
    // One for an older version that arrives late (a server's threads can reorder them) never replaces a newer one, or the file would wait
    // for fresh diagnostics until the deadline.
    if (version !== null && kept && kept.version !== null && version < kept.version) return;
    this.#publishedAt = performance.now();
    this.#kept += list.length - (kept?.diagnostics.length ?? 0);
    this.#published.set(f, { diagnostics: list, at: this.#publishedAt, version, raw: open && Array.isArray(given) ? first : [] });
    this.#publishedAny = true;
    this.#forgetOldest();
    this.#bell.ring();
  }
  /** A server may publish for any number of files: when there are too many, the oldest half of those that aren't open is forgotten. */
  #forgetOldest(): void {
    if (this.#published.size <= MAX_FILES && this.#kept <= MAX_KEPT) return;
    const closed = [...this.#published].filter(([f]) => !this.#docs.has(f)).sort(([, a], [, b]) => a.at - b.at);
    for (const [f] of closed.slice(0, closed.length / 2)) this.#forget(f);
  }
  #forget(f: string): void {
    this.#kept -= this.#published.get(f)?.diagnostics.length ?? 0;
    this.#published.delete(f);
  }
  /** Whether the file's last publication came after its last sync and isn't for an older version. */
  #fresh(f: string): boolean {
    const p = this.#published.get(f), d = this.#docs.get(f);
    if (!p || this.#going.has(f)) return false;
    return !d || p.at >= d.syncedAt && (p.version === null || p.version >= d.version);
  }
  /**
   * Waits until every file has fresh diagnostics and the server has published nothing for `settle`, until the deadline, until it stops,
   * or until `stop` says so.
   */
  async settled(files: ReadonlySet<string>, deadline: number, stop: () => boolean = () => Cancel.cancelled()): Promise<Waited> {
    for (;;) {
      const now = performance.now();
      if (this.state === "stopped") return "stopped";
      // A file its sandbox hides was never opened: there is nothing to wait for.
      if (this.state === "ready" && now - this.#publishedAt >= this.config.settle && [...files].every(f => this.#fresh(f) || this.hides(f))) return "settled";
      if (now >= deadline || stop()) return this.state === "starting" ? "starting" : "partial";
      await this.#bell.wait(SYSTEM, Math.max(1, Math.min(deadline - now, LOOK_AGAIN)));
    }
  }
  /**
   * Spec 225: waits until these files have diagnostics for the text the server has and it was quiet for `settle`: a server publishes them
   * once it has loaded the project, and one asked earlier answers from the files it has seen. At most `wait`; the first time at most
   * `request`, since loading takes longer than checking a file. A server that published nothing at all in that first wait may never do
   * so: it isn't waited for until it does. Whether they have them.
   */
  async awaitLoaded(files: ReadonlySet<string>): Promise<boolean> {
    if (this.#silent && !this.#publishedAny) return false;
    const { wait, edits } = this.config, first = !this.#waitedToLoad, most = first ? edits.request : wait, now = performance.now();
    this.#waitedToLoad = true;
    // A project file with an error may be why nothing comes: then it isn't worth the longer wait.
    const w = await this.settled(files, now + most, () => Cancel.cancelled() || performance.now() >= now + wait && this.projectError() !== null);
    // The whole wait went by, so it wasn't cut short.
    if (first && w === "partial" && performance.now() - now >= most) this.#silent = true;
    return w === "settled";
  }
  /** Spec 225: a project file (one of the root markers) with an error, and the first one: the project didn't load. */
  projectError(): { file: string; error: Diagnostic } | null {
    for (const [file, p] of this.#published) {
      const error = this.config.rootMarkers.includes(P.fileName(file) ?? "") ? p.diagnostics.find(isError) : undefined;
      if (error) return { file, error };
    }
    return null;
  }
  /** The files' latest diagnostics that came after their last sync. */
  freshFor(files: Iterable<string>): Map<string, readonly Diagnostic[]> {
    return new Map([...files].filter(f => this.#fresh(f)).map(f => [f, this.#published.get(f)!.diagnostics]));
  }
  /** Spec 180: an open file's last published diagnostics as the server sent them, if they are fresh; empty otherwise. */
  rawFor(f: string): readonly Exact[] { return this.#fresh(f) ? this.#published.get(f)!.raw : []; }
  /** Other files' diagnostics published since then, with an error or a warning. */
  othersSince(since: number, except: ReadonlySet<string>): Map<string, readonly Diagnostic[]> {
    const says = (p: Published): boolean => p.at >= since && p.diagnostics.some(d => isError(d) || isWarning(d));
    return new Map([...this.#published].filter(([f, p]) => !except.has(f) && says(p)).map(([f, p]) => [f, p.diagnostics]));
  }
}

/** Spec 180 (D-229): edits come back for the host to apply; only file creates and renames, and an edit fails whole. */
const CAPABILITIES = {
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: true, willSave: false }, publishDiagnostics: { relatedInformation: false, versionSupport: true },
    rename: { dynamicRegistration: false, prepareSupport: false },
    codeAction: {
      dynamicRegistration: false, isPreferredSupport: true, dataSupport: true,
      codeActionLiteralSupport: { codeActionKind: { valueSet: ["", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source",
        "source.organizeImports", "source.fixAll"] } },
      resolveSupport: { properties: ["edit"] },
    },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
  },
  workspace: {
    configuration: true, workspaceFolders: true, applyEdit: true,
    workspaceEdit: { documentChanges: true, failureHandling: "abort", normalizesLineEndings: false, resourceOperations: ["create", "rename"] },
    executeCommand: { dynamicRegistration: false },
  },
  general: { positionEncodings: ["utf-16"] },
  window: { workDoneProgress: false },
};

const STDERR_CHARS = 300;
/** A line that names an error, as Java, Python and Node write it. */
const ERROR_LINE = /^(?:Caused by: )?[\w.$]*(?:Exception|Error)\b[^\n\r\x85\u2028\u2029]*$/;
/**
 * Spec 225: what a server's stderr says went wrong, at most STDERR_CHARS: all of it when it is short, else the last line naming an error
 * (a trace's last "Caused by" is its root), else its end. A long stack trace's end alone says nothing.
 */
export function cause(err: string): string {
  if (err.length <= STDERR_CHARS) return err;
  const found = err.split("\n").map(P.strip).findLast(l => ERROR_LINE.test(l));
  if (found === undefined) return "…" + err.slice(-STDERR_CHARS);
  return found.length > STDERR_CHARS ? found.slice(0, STDERR_CHARS) + "…" : found;
}
