// Spec 166 (D-202): the session's language servers. It follows each agent's file changes; after a step that changed files a server
// checks, it starts that server if it isn't running (lazily, so nothing waits for a slow start), opens or changes and saves the files in
// it, waits a short while for its diagnostics, and gives their text for the step's result. Servers run through ProcessRunner in the OS
// sandbox, without network unless the user's settings allow it through the proxy, within memory and CPU-time limits, and stop when idle,
// on /lsp off and at exit. A crashed server restarts once; a second crash turns it off for the session.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import type { LanguageServer, LanguageServerSettings } from "../config/languageserversettings.ts";
import * as Units from "../config/units.ts";
import type { Event, EventBus, Origin } from "../events/bus.ts";
import { SYSTEM, within } from "../events/clock.ts";
import * as F from "../events/files.ts";
import { glob } from "../events/glob.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { counted, type Line, type Piece } from "../events/pieces.ts";
import { Breath, inSlices } from "../events/slices.ts";
import { Cancel } from "../process/cancel.ts";
import { resolve, type Executable } from "../process/executables.ts";
import { grants } from "../process/policy.ts";
import type { Live, ProcessRunner } from "../process/runner.ts";
import { CodeEdits, Failed } from "./codeedits.ts";
import { count, GET_MISSING, isError, isWarning, label, missesFromMaven, seconds, type Diagnostic } from "./diagnostics.ts";
import { MAX_FILE } from "./documents.ts";
import { LspServer, type Waited } from "./lspserver.ts";
import * as Usage from "./processusage.ts";
import { bytes, decoded, Refused } from "./workspaceedits.ts";

export const HEAD = "Language server diagnostics after this step (languageServers in settings):";
const CRASHES_ALLOWED = 1, WATCH_EVERY = 2000, PENDING_FOR = 10 * Units.MINUTE;
/** Spec 202: how long `close` waits for a start that is already running. */
const START_WAIT = 10_000;

/** @param unavailable why it isn't used: its program isn't on PATH, or the settings turn it off */
interface Config {
  readonly server: LanguageServer;
  readonly exe: Executable | null;
  readonly unavailable: string | null;
  readonly matches: (rel: string) => boolean;
}
/** A file whose diagnostics haven't reached the agent that changed it yet. */
interface Pending { readonly key: string; readonly file: string; readonly since: number }
/** One server's report for a step, for /lsp. */
interface Report { readonly at: string; readonly errors: number; readonly warnings: number; readonly files: number; readonly lines: readonly string[] }
/** The server for a file, ready, and what the settings say about it. */
export interface Located { readonly server: LspServer; readonly config: LanguageServer; readonly rel: string }

export interface Options {
  readonly settings: LanguageServerSettings;
  readonly runner: ProcessRunner;
  /** The workspace's real path. */
  readonly workspace: string;
  /** Where ~/… folders and the servers' caches are. */
  readonly home: string;
  /** Whether the project is trusted: servers may run its code (a workspace typescript, Gradle build scripts, a .venv), so they start only in a trusted one. */
  readonly trusted: boolean;
  readonly bus: EventBus;
  readonly origin: () => Origin;
  /** Whether the agent may read a workspace path and it goes through no link (FilePolicy.readsPlain): asked before every read of a file for a server. */
  readonly readable: (path: string) => boolean;
  /** Whether a path, in the workspace or not, is hidden from the agent, so that no message names it. */
  readonly hidden?: (path: string) => boolean;
}

const tracked = (agent: string): boolean => !agent.startsWith("hook-") && !agent.startsWith("plugin-") && agent !== "dictation";
/** What tells whether a workspace path is one that a glob names; without '/' it names a file at any depth. */
export function matcher(g: string): (rel: string) => boolean {
  const deep = g.includes("/") ? g : "**/" + g, m = glob(deep);
  if (!deep.startsWith("**/")) return m;
  // "**/x" also matches x at the root.
  const root = glob(deep.slice(3));
  return rel => m(rel) || root(rel);
}
const keyOf = (server: string, root: string): string => server + "\0" + root;

export class LanguageServers {
  readonly #o: Options;
  readonly #configs = new Map<string, Config>();
  /** By server and root. */
  readonly #running = new Map<string, LspServer>();
  readonly #crashes = new Map<string, number>();
  readonly #disabled = new Map<string, string>();
  readonly #lastStop = new Map<string, string>();
  readonly #last = new Map<string, Report>();
  readonly #stepChanges = new Map<string, Set<string>>();
  readonly #pending = new Map<string, Map<string, Pending>>();
  /** Agents told that a server was turned off for the session, so that each hears it once. */
  readonly #told = new Set<string>();
  /** One start at a time. */
  readonly #starting = new Mutex();
  /**
   * Runs something as whoever made this, the session: a server outlives the step it was started in, so it isn't the step's agent whose
   * proxy password it gets, nor Esc in that step that ends its start.
   */
  readonly #asSession = AsyncLocalStorage.snapshot();
  #on = true;
  #closed = false;
  #watching: ReturnType<typeof setTimeout> | undefined;
  /** Runs right before a server's process starts; tests use it to order a stop against a start. */
  beforeStart: () => void | Promise<void> = () => {};
  /** Spec 180 (D-229): rename, organize imports and code actions through these servers, for api.code. */
  readonly code: CodeEdits;

  constructor(o: Options) {
    this.#o = o;
    for (const s of o.settings.values()) {
      let exe: Executable | null = null, unavailable: string | null = null;
      if (!s.enabled) unavailable = "turned off in settings";
      else try {
        exe = resolve(s.command, o.workspace);
        if (exe === null) unavailable = s.command + " not found on PATH";
      } catch (e) { if (!(e instanceof RangeError)) throw e; unavailable = e.message; }
      const files = s.files.map(matcher);
      this.#configs.set(s.name, { server: s, exe, unavailable, matches: rel => files.some(m => m(rel)) });
    }
    this.code = new CodeEdits(this, o.workspace);
    o.bus.subscribe(e => this.#onEvent(e));
    this.#watchLater();
  }
  /** Whether any server could start here: trusted, and one has its program. */
  get any(): boolean { return this.#o.trusted && [...this.#configs.values()].some(c => c.unavailable === null); }
  /** `/lsp on|off`, for this session; off stops every running server. */
  async turn(value: boolean, by: string): Promise<void> {
    this.#on = value;
    if (!value) await this.#stopAll("off");
    this.#o.bus.publish(this.#o.origin(), "lsp.toggled", { on: value, by });
  }

  // ---- Following changes ----

  #onEvent(e: Event): void {
    const path = e.body["path"];
    if (this.#closed || e.type !== "file.changed" && e.type !== "folder.deleted" || !tracked(e.agent) || typeof path !== "string" || path === "") return;
    const changes = this.#stepChanges.get(e.agent);
    if (changes) changes.add(path); else this.#stepChanges.set(e.agent, new Set([path]));
  }
  /** Before a step's code runs: its changes start from nothing. */
  beginStep(agent: string): void { this.#stepChanges.delete(agent); }

  /** The first server, in settings order, whose globs match a workspace-relative path; null for none. */
  serverFor(rel: string): LanguageServer | null {
    for (const c of this.#configs.values()) if (c.matches(rel)) return c.server;
    return null;
  }
  /** Whether a workspace-relative path is one of a server's files. */
  checks(server: LanguageServer, rel: string): boolean { return this.#configs.get(server.name)?.matches(rel) ?? false; }
  /** The nearest folder above the file, inside the workspace, that holds a root marker; the workspace otherwise. */
  rootFor(s: LanguageServer, file: string): string {
    const { workspace } = this.#o;
    for (let dir = P.parent(file); dir !== null && P.startsWith(dir, workspace); dir = P.parent(dir))
      if (s.rootMarkers.some(m => F.exists(P.resolve(dir!, m)))) return dir;
    return workspace;
  }

  // ---- After a step ----

  /**
   * After an agent's step: the diagnostics for the files it changed, and any that came late for earlier steps; "" for nothing to say.
   * Waits at most the servers' `wait`, less once `signal` says so (Esc).
   */
  async afterStep(who: Origin, step: number, signal: AbortSignal | undefined = Cancel.current()): Promise<string> {
    const { agent } = who, { workspace, trusted } = this.#o, changed = [...this.#stepChanges.get(agent) ?? []], earlier = this.#pending.get(agent),
      breath = new Breath();
    this.#stepChanges.delete(agent);
    this.#pending.delete(agent);
    if (!this.#on || !trusted || this.#closed || changed.length === 0 && !earlier) return "";
    const t0 = performance.now(), lines: string[] = [], byServer = new Map<string, { server: LanguageServer; root: string; files: string[] }>();
    // Which server and root each changed file goes to.
    for (const rel of changed) {
      await breath.take();
      const abs = P.normalize(P.resolve(workspace, rel)), s = P.startsWith(abs, workspace) ? this.serverFor(P.relativize(workspace, abs)) : null;
      if (s === null || this.#configs.get(s.name)!.unavailable !== null) continue;
      const off = this.#disabled.get(s.name), teller = `${agent}/${s.name}`;
      if (off !== undefined) {
        if (!this.#told.has(teller)) lines.push(`- ${label(s)}: off for this session: ${off}`);
        this.#told.add(teller);
        continue;
      }
      const root = this.rootFor(s, abs), key = keyOf(s.name, root), of = byServer.get(key);
      if (of) of.files.push(abs); else byServer.set(key, { server: s, root, files: [abs] });
    }
    const used = new Map<string, { server: LspServer; files: Set<string>; late: boolean }>();
    for (const [key, { server, root, files }] of byServer) {
      const srv = this.#obtain(server, root);
      if (srv === null) continue;
      // Not awaited: it never fails, and what isn't sent when the wait is over has no diagnostics either.
      void srv.sync(files);
      // A deleted or too large file is closed or never opened: there is nothing to wait for.
      const checked = new Set<string>();
      for (const f of files) { await breath.take(); if (this.#opens(f) && !srv.hides(f)) checked.add(f); }
      if (checked.size > 0) used.set(key, { server: srv, files: checked, late: false });
    }
    for (const p of earlier?.values() ?? []) {
      const srv = this.#running.get(p.key), of = used.get(p.key);
      if (performance.now() - p.since > PENDING_FOR || !srv || srv.state === "stopped") continue;
      if (of) of.files.add(p.file); else used.set(p.key, { server: srv, files: new Set([p.file]), late: true });
    }
    for (const { server: srv, files, late } of used.values()) {
      const { wait } = srv.config;
      // A server that has been starting for longer than its wait gets no more of this step's time.
      const deadline = late ? performance.now() : srv.state === "starting" ? Math.min(t0, srv.launchedAt) + wait : t0 + wait;
      const w = await srv.settled(files, deadline, () => signal?.aborted ?? false);
      // Known once it runs: a file its sandbox hides was never sent, so nothing will come for it.
      for (const f of files) if (srv.hides(f)) files.delete(f);
      if (files.size > 0) lines.push(...this.#report(who, step, srv, files, w, late, t0));
    }
    return lines.length === 0 ? "" : `\n\n${HEAD}\n${lines.join("\n")}`;
  }
  /** Whether a changed file is one a server opens: the agent may read it, and it is a file that isn't too large. */
  #opens(f: string): boolean {
    if (!this.#o.readable(f)) return false;
    const s = lstatSync(f, { throwIfNoEntry: false });
    return s !== undefined && s.isFile() && s.size <= MAX_FILE;
  }

  /** The running server for a root, started now if there is none. Null when it is off for the session. */
  #obtain(s: LanguageServer, root: string): LspServer | null {
    const srv = this.#running.get(keyOf(s.name, root));
    if (srv && srv.state !== "stopped") return srv;
    return this.#disabled.has(s.name) || this.#closed ? null : this.#launch(s, root, []);
  }
  /** Starts a server; `reopen` are files a crashed one had open. */
  #launch(config: LanguageServer, root: string, reopen: readonly string[]): LspServer {
    const { bus, origin } = this.#o;
    const s = new LspServer(config, root, f => this.#textFor(f), {
      ready: (srv, durationMs) => {
        bus.publish(origin(), "lsp.started", { server: srv.name, command: srv.config.command, root: this.shown(srv.root), durationMs });
      },
      ended: (srv, why, reason) => this.#crashed(srv, why, reason),
      // Spec 180: a server asked to edit files by itself; nothing changed.
      applyEditRefused: (srv, reason) => { bus.publish(origin(), "code.refused", { op: "applyEdit", server: srv.name, via: "applyEdit", reason }); },
    });
    this.#running.set(keyOf(config.name, root), s);
    void s.sync(reopen); // only queued: it is starting
    this.#asSession(() => this.#starting.run(async () => {
      if (this.#closed) return; // Spec 202: the session closed before this start ran
      let live: Live;
      try {
        await this.beforeStart();
        live = await this.#start(config, root);
      } catch (e) { return s.failed("it couldn't start: " + ((e as Error).message || (e as Error).name)); }
      const route = this.#o.runner.sandbox.route();
      await s.attach(live, config.network && route ? [route.password] : []);
    })).catch(() => {}); // whoever hears of a failed start has failed; the server is off all the same
    return s;
  }
  /** Starts the process: its program, arguments and environment with {cache} filled in, in the OS sandbox. */
  async #start(s: LanguageServer, root: string): Promise<Live> {
    const { runner, workspace, home } = this.#o, { exe } = this.#configs.get(s.name)!, cache = this.cacheFor(s.name, root);
    const dirs = new Set([exe!.searchDir]);
    for (const p of s.programs) {
      // A shell or a command runner, which never is one of them.
      try { const x = resolve(p, workspace); if (x) dirs.add(x.searchDir); } catch (e) { if (!(e instanceof RangeError)) throw e; }
    }
    const env = new Map([["PATH", [...dirs, "/usr/bin:/bin:/usr/sbin:/sbin"].join(":")]]);
    for (const [k, v] of s.env) env.set(k, v.replaceAll("{cache}", () => cache).replaceAll("{home}", () => home));
    const writable = [cache, ...s.writable.map(w => {
      const p = P.normalize(P.resolve(home, w.slice(2)));
      mkdirSync(p, { recursive: true });
      return p;
    })];
    runner.sandbox.mustRun(exe!.name);
    if (s.network) {
      const route = runner.sandbox.route();
      if (route === null) throw new Error("network: true needs the egress proxy, and this session has none");
      const proxy = `http://${route.user}:${route.password}@127.0.0.1:${route.port}`;
      for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) env.set(k, proxy);
      for (const k of ["NO_PROXY", "no_proxy"]) env.set(k, "localhost,127.0.0.1");
    }
    return runner.start(exe!, s.args.map(a => a.replaceAll("{cache}", () => cache)), root,
      { env: Object.fromEntries(env), grants: grants({ writable, network: s.network }) });
  }
  /**
   * The server's own cache folder for this root, outside the workspace and ~/.jharness (which children can't read):
   * ~/.cache/jharness/lsp/NAME/HASH, owner-only.
   */
  cacheFor(server: string, root: string): string {
    const dir = P.resolve(this.#o.home, `.cache/jharness/lsp/${server}/${createHash("sha256").update(root).digest("hex").slice(0, 16)}`);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
    return dir;
  }

  /** A server ended by itself, failed to start or went over a limit: restart it once, then turn it off for the session. */
  async #crashed(srv: LspServer, why: string, reason: string): Promise<void> {
    const { name, root } = srv, key = keyOf(name, root), n = (this.#crashes.get(name) ?? 0) + 1;
    if (this.#running.get(key) !== srv) return;
    this.#running.delete(key);
    if (this.#closed) return;
    const off = n > CRASHES_ALLOWED;
    this.#crashes.set(name, n);
    this.#lastStop.set(name, why);
    if (off) this.#disabled.set(name, `${n === 2 ? "it stopped twice" : `it stopped ${n} times`}; last: ${why}`);
    else if (this.#on) this.#launch(srv.config, root, srv.files);
    this.#stopped(srv, reason, why, !off && this.#on, off);
    if (off) await this.#stopAll("disabled", name);
  }
  #stopped(srv: LspServer, reason: string, message: string, restarting: boolean, disabled: boolean): void {
    this.#o.bus.publish(this.#o.origin(), "lsp.stopped", {
      server: srv.name, root: this.shown(srv.root), reason, message, restarting, disabled, durationMs: Math.trunc(performance.now() - srv.launchedAt),
    });
  }

  /** Builds one server's lines for the step and records them for /lsp. */
  #report(who: Origin, step: number, srv: LspServer, files: ReadonlySet<string>, w: Waited, late: boolean, t0: number): string[] {
    const s = srv.config, body = { server: s.name, root: this.shown(srv.root), step, files: files.size, waitedMs: Math.trunc(performance.now() - t0),
      outcome: w, late };
    const publish = (errors: number, warnings: number, shown: number): void => {
      this.#o.bus.publish(who, "lsp.diagnostics", { ...body, errors, warnings, shown });
    };
    if (w === "starting" || w === "stopped") {
      if (w === "starting") this.#keepPending(who.agent, srv, files);
      if (late) return [];
      publish(0, 0, 0);
      const stopped = "stopped while checking" + (srv.endedFor === null ? "" : ": " + srv.endedFor);
      return [`- ${label(s)}: ${w === "starting" ? "still starting; its diagnostics come with a later step" : stopped}`];
    }
    const mine = srv.freshFor(files);
    this.#keepPending(who.agent, srv, [...files].filter(f => !mine.has(f)));
    if (late && mine.size === 0) return [];
    // Errors first, then warnings; the edited files before the others, each file's in the server's order.
    const others = srv.othersSince(t0, files), counts = [0, 0], shown: string[] = [];
    let notDownloaded = false;
    for (const [i, wanted] of [isError, isWarning].entries()) for (const group of [mine, others]) for (const [file, list] of group) for (const d of list) {
      if (!wanted(d)) continue;
      counts[i]!++;
      if (shown.length < s.maxDiagnostics) shown.push("  - " + this.line(file, d));
      notDownloaded ||= missesFromMaven(file, d);
    }
    const [errors = 0, warnings = 0] = counts, all = errors + warnings, hidden = all - shown.length, broken = srv.projectError();
    const where = mine.size === 1 ? this.shown([...mine.keys()][0]!) : `${mine.size} files`;
    let head = `- ${label(s)}${late ? " (for earlier edits)" : ""}: `;
    if (all > 0) head += `${count(errors, "error")}, ${count(warnings, "warning")}${mine.size === 0 ? "" : ` (checked ${where})`}`;
    else if (mine.size > 0) head += "no errors or warnings in " + where;
    else {
      notDownloaded = broken !== null && missesFromMaven(broken.file, broken.error);
      head += `no diagnostics yet within ${seconds(s.wait)}${broken === null ? "; they come with a later step" : this.notLoaded(broken)}`;
    }
    publish(errors, warnings, shown.length);
    this.#last.set(s.name, { at: new Date().toTimeString().slice(0, 8), errors, warnings, files: mine.size, lines: shown });
    return [head, ...shown, ...hidden > 0 ? [`  - ${hidden} more not shown (languageServers.${s.name}.maxDiagnostics)`] : [],
      ...notDownloaded ? ["  - " + GET_MISSING] : []];
  }
  #keepPending(agent: string, srv: LspServer, files: Iterable<string>): void {
    const of = this.#pending.get(agent) ?? new Map<string, Pending>(), key = keyOf(srv.name, srv.root);
    for (const file of files) if (!of.has(key + "\0" + file)) of.set(key + "\0" + file, { key, file, since: performance.now() });
    if (of.size > 0) this.#pending.set(agent, of);
  }

  /** `src/Main.java:12:5: error: cannot find symbol [javac 1234]`, in one line. */
  line(file: string, d: Diagnostic): string {
    return `${this.shown(file)}:${d.line}:${d.column}: ${isError(d) ? "error" : "warning"}: ${d.message}${d.tag === "" ? "" : ` [${d.tag}]`}`;
  }
  /** Spec 225: why the server has nothing to say about a file: its project file has an error. */
  notLoaded(broken: { file: string; error: Diagnostic }): string { return "; the server couldn't load the project: " + this.line(broken.file, broken.error); }

  /**
   * The text of a file for a server: the only way the host reads one for it, on opening, changing and after a restart (LspServer leaves
   * out what that server's own sandbox hides). Each time the file must be one the agent may read, and it is opened folder by folder
   * without following a link. UTF-8, or Latin-1 when it isn't; null when it may not be read, isn't a plain file or is too large.
   */
  async #textFor(f: string): Promise<string | null> {
    if (!this.readable(f)) return null;
    try {
      const b = await inSlices(bytes(this.#o.workspace, f, MAX_FILE));
      return b === null ? null : await inSlices(decoded(b)) ?? b.toString("latin1");
    } catch (e) { if (e instanceof Refused) return null; throw e; }
  }
  /** Whether the agent may read this workspace path and it goes through no link. */
  hidden(f: string): boolean { return this.#o.hidden?.(f) ?? false; }
  readable(f: string): boolean { return P.startsWith(f, this.#o.workspace) && f !== this.#o.workspace && this.#o.readable(f); }
  /** A path as the workspace names it (`.` for its root), or absolute outside it. */
  shown(p: string): string { return P.startsWith(p, this.#o.workspace) ? P.relativize(this.#o.workspace, p).replaceAll("\\", "/") || "." : p; }

  // ---- Spec 180: api.code ----

  /**
   * The ready server that checks `file` (a real path in the workspace), started now if it isn't running, waiting for its start at most its
   * `request`. Fails saying why there is none.
   */
  async locate(file: string): Promise<Located> {
    const { trusted, workspace } = this.#o;
    if (!trusted)
      throw new Failed("language servers don't start in an untrusted project (they may run its code), and api.code needs one; the user can trust the project");
    if (this.#closed) throw new Failed("the session is ending");
    if (!this.#on) throw new Failed("language servers are off for this session (the user turned them off with /lsp off; /lsp on turns them on)");
    if (!P.startsWith(file, workspace) || file === workspace) throw new Failed(file + " is outside the workspace");
    const rel = this.shown(file), s = this.serverFor(rel);
    if (s === null) {
      const all = [...this.#configs.values()].map(c => `${c.server.name} ${c.server.files.join(" ")}`).join(", ");
      throw new Failed(`no language server checks ${rel} (languageServers in settings: ${all})`);
    }
    const { unavailable } = this.#configs.get(s.name)!, off = this.#disabled.get(s.name);
    if (unavailable !== null) throw new Failed(`${label(s)} checks ${rel} but can't run here: ${unavailable}`);
    if (off !== undefined) throw new Failed(`${label(s)} is off for this session: ${off}`);
    const server = this.#obtain(s, this.rootFor(s, file));
    if (server === null) throw new Failed(label(s) + " is off for this session");
    const state = await server.awaitReady(performance.now() + s.edits.request);
    if (state === "stopped") throw new Failed(`${label(s)} stopped${server.endedFor === null ? "" : ": " + server.endedFor}`);
    if (state !== "ready")
      throw new Failed(`${label(s)} is still starting after ${Units.text(s.edits.request)} (languageServers.${s.name}.request); try again later`);
    return { server, config: s, rel };
  }
  /** Whether a server is still the running, ready one for its root. */
  current(s: LspServer): boolean { return this.#running.get(keyOf(s.name, s.root)) === s && s.state === "ready"; }

  // ---- Watching ----

  #watchLater(): void {
    if (this.#closed) return;
    // Whatever goes wrong, the next round tries again.
    this.#watching = setTimeout(() => { this.watchOnce().catch(() => {}).finally(() => this.#watchLater()); }, WATCH_EVERY);
  }
  /** Every few seconds: stops servers idle for longer than `idle`, and kills those over their memory or CPU-time limit. */
  async watchOnce(now = performance.now()): Promise<void> {
    for (const s of [...this.#running.values()]) {
      if (s.state === "ready" && now - s.lastUsedAt > s.config.idle) await this.#stopOne(s, "idle", "not used for " + Units.text(s.config.idle));
      else if (s.state !== "stopped" && s.live?.alive) {
        const over = overLimit(s.config, await Usage.of(s.live.pid));
        if (over !== null) await s.kill(over);
      }
    }
  }
  async #stopOne(s: LspServer, reason: string, message: string): Promise<void> {
    const key = keyOf(s.name, s.root);
    if (this.#running.get(key) !== s) return;
    this.#running.delete(key);
    await s.stop();
    this.#stopped(s, reason, message, false, false);
  }
  /** Stops every running server, or every one of `server`'s. */
  async #stopAll(reason: "off" | "exit" | "disabled", server?: string): Promise<void> {
    const message = { off: "turned off for this session with /lsp off", exit: "the session ended", disabled: "turned off for this session" }[reason];
    await Promise.all([...this.#running.values()].filter(s => server === undefined || s.name === server).map(s => this.#stopOne(s, reason, message)));
  }

  // ---- /lsp ----

  /** `/lsp`: each server, its state, and its last diagnostics. */
  describe(): Line[] {
    const title: Piece = ["heading", "Language servers"], out: Line[] = [!this.#o.trusted
      ? [["warning", "Language servers don't start in an untrusted project: they may run its code. Trust the project to use them."]]
      : !this.#on ? [title, " are ", ["warning", "off for this session"], ["dim", "; /lsp on turns them on."]]
        : [title, ["dim", " (languageServers in settings; /lsp off turns them off for this session)"], ["heading", ":"]]];
    for (const { server: s, unavailable } of this.#configs.values()) {
      const mine = [...this.#running.values()].filter(x => x.name === s.name), off = this.#disabled.get(s.name), last = this.#lastStop.get(s.name),
        r = this.#last.get(s.name);
      const state: readonly Piece[] = unavailable !== null ? [[s.enabled ? "warning" : "dim", unavailable]]
        : off !== undefined ? [["error", "off for this session: " + off]]
        : mine.length > 0 ? mine.flatMap((x, i): Piece[] => [i === 0 ? "" : "; ", x.state === "ready" ? ["step", "running"]
          : [x.state === "starting" ? "dim" : "warning", x.state], ` in ${this.shown(x.root)}, ${count(x.openFiles, "file")} open`])
        : [["dim", `starts when the agent edits ${s.files.join(", ")}${last === undefined ? "" : ` (last stop: ${last})`}`]];
      out.push(["  ", ["code", label(s)], ": ", ...state]);
      // The errors come first in a report's lines.
      if (r) out.push([["dim", `    last diagnostics at ${r.at}: `], counted(r.errors, "error", count(r.errors, "error")), ["dim", ", "],
        counted(r.warnings, "warning", count(r.warnings, "warning")), ["dim", ` in ${count(r.files, "file")}`]],
        ...r.lines.slice(0, 10).map((l, i): Line => ["    ", [i < r.errors ? "error" : "warning", P.strip(l)]]));
    }
    return out;
  }
  /** The numbers of the running servers' processes, for tests that check that none is left behind. */
  get processes(): number[] { return [...this.#running.values()].flatMap(s => s.live ? [s.live.pid] : []); }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#watching);
    await this.#stopAll("exit");
    // Spec 202: a start already running finishes here and its process is stopped at once (LspServer.attach), so nothing it makes (the
    // server's cache folder, its process) comes after close.
    await within(SYSTEM, START_WAIT, this.#starting.run(() => {}));
  }
}

/** Why a reading is over the server's limits, or null. */
export function overLimit(s: LanguageServer, r: Usage.Reading): string | null {
  if (r.residentBytes > s.memoryBytes) return `it used more than ${Math.trunc(s.memoryBytes / Units.MB)} MB of memory (languageServers.${s.name}.memory)`;
  return r.cpu > s.cpu ? `it used more than ${Units.text(s.cpu)} of CPU time (languageServers.${s.name}.cpu)` : null;
}
