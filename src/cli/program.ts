// The jharness command. Exit codes: 0 done, 1 a turn that failed or was stopped, 2 a wrong command line, settings or files, or a -p run where no agent
// code can run (spec 247), 3 an internal error with a crash report (spec 021), and 128 and its number for a signal.
import type { AgentDefinition } from "../agent/agentdefinition.ts";
import { DefinitionDeny } from "../agent/denieddefinitions.ts";
import { resolve as agentNamed } from "../agent/agentdefinition.ts";
import { Ended, Opening } from "../agent/opening.ts";
import type { Session } from "../agent/session.ts";
import { openSession, type SessionOptions } from "../agent/sessionopen.ts";
import { find, type Resume } from "../agent/sessionstate.ts";
import { ConfigError, fail } from "../config/check.ts";
import { MODES } from "../config/permissionsettings.ts";
import type { SettingsSource } from "../agent/sessionmodels.ts";
import { layered as layers, type Layered, type Settings } from "../config/settings.ts";
import type { ModelPrice } from "../config/modelprice.ts";
import { unlisted, type Kind } from "../agent/extensionfiles.ts";
import { projectHooks } from "../agent/hookrunner.ts";
import { projectPlugins } from "../agent/pluginlibrary.ts";
import { projectSkills } from "../agent/skilllibrary.ts";
import { main as ofMain, type Event } from "../events/bus.ts";
import { Interrupted } from "../events/cancel.ts";
import { SYSTEM, within, type HostClock } from "../events/clock.ts";
import * as Environment from "../events/environment.ts";
import * as F from "../events/files.ts";
import { ignored } from "../events/libc.ts";
import type { HostType } from "../events/eventtypes.ts";
import { lastEnded } from "../events/kin.ts";
import { JsonError, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { LookupError } from "../events/sessionlogs.ts";
import { VERSION } from "../events/version.ts";
import { ReplayProvider } from "../llm/replay.ts";
import { userHome } from "../process/hostpaths.ts";
import { changed as changedTools, describeProject, projectHashes } from "../process/tooldefinitions.ts";
import * as Protected from "../security/protectedfiles.ts";
import { TrustStore } from "../security/truststore.ts";
import { openViewer } from "./browsercontrol.ts";
import * as Crash from "./crashreport.ts";
import { dictation } from "./dictation.ts";
import { dictationKey } from "./dictationkey.ts";
import { Ending, SIGNALS } from "./ending.ts";
import { headless, jsonLine, notOpened, OUTPUTS, startFailed, type Format } from "./headless.ts";
import { log } from "./logcommand.ts";
import { models } from "./modelscommand.ts";
import { complaint, help, parse, type Command, type Options } from "./options.ts";
import { output, type Output } from "./output.ts";
import { atTerminal, places, type Run, type Subcommand } from "./subcommand.ts";
import { open as openTerminal, type Tty } from "./terminal.ts";
import * as Safe from "./terminalsafe.ts";
import { millisOf, TimeLimit } from "./timelimit.ts";
import { tools } from "./toolscommand.ts";
import { askProjectTools, askTrust } from "./trustquestions.ts";
import { historyFile, Tui, type TuiOptions } from "./tui.ts";
import { update } from "./updatecommand.ts";
import { usage } from "./usagecommand.ts";
import { view } from "./viewcommand.ts";
import { wrapText } from "./wrap.ts";

export interface Program {
  readonly out: Output;
  readonly err: Output;
  /** Whether help may use colors; by default when it goes to a terminal and there is no NO_COLOR. */
  readonly color?: boolean;
  /** Whether signals end a session in order: in the program, not in tests that run it in their process. */
  readonly signals?: boolean;
  /** When the program started, by `clock`, for --max-time; without it that is now. */
  readonly began?: number;
  readonly clock?: HostClock;
  /** What other parts add to the terminal UI, and for tests a terminal of their own. */
  readonly tui?: TuiOptions;
  readonly terminal?: Tty;
  /** For tests: more for the session or a subcommand, and what runs once it is open, before the first turn. */
  readonly session?: Partial<SessionOptions>;
  readonly subcommand?: Partial<Subcommand>;
  readonly afterOpen?: (s: Session, crashed: (e: unknown, where: string) => void) => void | Promise<void>;
}
const LAST_MS = 2000;
/** Runs the program and ends it. */
export async function main(args: readonly string[]): Promise<never> {
  const p: Program = { out: output(process.stdout), err: output(process.stderr), signals: true, /* its clock's zero */ began: 0 };
  const code = await run(args, p);
  const read = Promise.all([p.out.flushed(), p.err.flushed()]);
  // After a signal nobody may read any more, such as a terminal that was stopped.
  if (code > 128) await within(SYSTEM, LAST_MS, read); else await read;
  // Those that were just stopped are gone in a moment, and then there is nothing left to guard.
  await within(SYSTEM, 100, lastEnded());
  process.exit(code);
}
const colors = (): boolean => (process.stdout.isTTY ?? false) && !Environment.get("NO_COLOR") && Environment.get("TERM") !== "dumb";

/** A failure of the user's files, settings or disk, which has a message for them; anything else is a mistake of ours. */
const isTheirs = (e: unknown): e is Error => e instanceof ConfigError || e instanceof Error &&
  (e.constructor === Error || typeof (e as { code?: unknown }).code === "string");

export async function run(args: readonly string[], p: Program): Promise<number> {
  const { out, err, color = colors() } = p, c = parse(args);
  if ("error" in c) { err.write(complaint(c, color)); return 2; }
  // A subcommand has no version of its own, and says nothing.
  if ("show" in c) { out.write(c.show === "help" ? help(color, c.of) : c.of === "" ? `jharness ${VERSION}\n` : ""); return 0; }
  const say = (line: string): void => err.write(`jharness: ${line}\n`);
  if ("sub" in c) return subcommand(c, p, color, say);
  return new Main(c.run, p, say).call();
}

const SUBCOMMANDS: Readonly<Record<Extract<Command, { sub: string }>["sub"], Run>> = { log, models, tools, update, usage, view };
async function subcommand({ sub, given, options }: Extract<Command, { sub: string }>, p: Program, color: boolean, say: (line: string) =>
  void): Promise<number> {
  const { home, workspace } = places(given, options), unnamed = unnamedFolder(sub === "models" || sub === "update" ? [home, userHome()] : [home, workspace, userHome()]);
  if (unnamed !== null) { say(Safe.escape(unnamed)); return 2; }
  const end = new AbortController();
  let code = 0;
  const signals = sub === "view" || sub === "models" || sub === "update" ? (Object.keys(SIGNALS) as (keyof typeof SIGNALS)[]) : [];
  const ended = (): AbortSignal => {
    // Only once each: a second Ctrl-C ends the program as it is.
    for (const n of p.signals ? signals.splice(0) : []) if (!ignored(SIGNALS[n])) process.once(`SIG${n}`, () => { code ||= 128 + SIGNALS[n]; end.abort(); });
    return end.signal;
  };
  try {
    const n = await SUBCOMMANDS[sub]({ given, options, home, workspace, color, out: p.out, err: p.err, utc: false, now: Date.now, ask: atTerminal(p.out), ended,
      ...p.subcommand });
    return code || n;
  } catch (e) {
    if (!isTheirs(e) && !(e instanceof LookupError)) throw e;
    p.err.write(Safe.text(`jharness ${sub}: ${e.message}`) + "\n");
    return 2;
  }
}

/** Without a place for it the answer would be asked for each time, and nobody would know why: the start ends and says what to do. */
async function kept(workspace: string, saved: Promise<void>): Promise<void> {
  try { await saved; }
  catch (e) {
    const { message, cause } = e as Error;
    throw new Error(`your answer about ${workspace} couldn't be saved: ${message}${cause instanceof Error ? ` (${cause.message})` : ""}. Put that right, then ` +
      "start jharness again; it asks again", { cause: e });
  }
}

class Main {
  readonly #opening = new Opening();
  #session: Session | null = null;
  #tui: Tui | null = null;
  #limit: TimeLimit | null = null;
  /** The terminal's width once the UI started; 0 wraps nothing. */
  #columns = 0;
  readonly #home: string;
  constructor(private readonly o: Options, private readonly p: Program, private readonly say: (line: string) => void) {
    this.#home = RealPath.shorter(P.absolute(o.home ?? userHome()));
  }
  /** What is wrong with the options themselves, or null. */
  #wrong(): string | null {
    const { output, prompt, maxCost, maxTime, mode, resume, fork } = this.o;
    if (output !== undefined && !(OUTPUTS as readonly string[]).includes(
      output)) return `--output must be text, json or stream-json, not ${Safe.escape(output)}`;
    if (output !== undefined && prompt === undefined) return "--output works with -p";
    // Such as a script's variable that isn't set; the provider would refuse it, and the message would blame the server.
    if (prompt !== undefined && P.isBlank(prompt)) return "the prompt after -p is empty";
    if (maxCost !== undefined && prompt === undefined) return "--max-cost works with -p";
    if (maxCost !== undefined && !(maxCost > 0 && Number.isFinite(maxCost))) return "--max-cost must be a positive number of US dollars";
    if (maxTime !== undefined && prompt === undefined) return "--max-time works with -p";
    if (maxTime !== undefined && millisOf(maxTime) === null)
      return "--max-time must be a positive number of seconds, or a number with s, m or h, such as 90, 90s, 10m or 1.5h";
    if (mode !== undefined && !(MODES as readonly string[]).includes(mode)) return `--mode must be ask, accept-edits, plan or auto, not ${Safe.escape(mode)}`;
    return resume !== undefined && fork !== undefined ? "use --resume or --fork, not both" : null;
  }
  async call(): Promise<number> {
    const { o: { cwd = "", prompt, output, maxTime }, p: { signals = false, clock = SYSTEM, began = clock.now() }, say } = this,
      workspace = RealPath.shorter(P.normalize(P.absolute(cwd)));
    const unnamed = unnamedFolder([this.#home, workspace, userHome()]);
    if (unnamed !== null) { say(Safe.escape(unnamed)); return 2; }
    if (!F.isDirectory(workspace)) { say(Safe.text(workspace) + " is not a folder"); return 2; }
    const wrong = this.#wrong();
    if (wrong !== null) { say(wrong); return 2; }
    // Its nudge ends what the UI waits for at the terminal; there is none while there is no UI.
    const ending = signals || maxTime !== undefined ? new Ending(() => this.#session, this.#opening, () => this.#tui?.end()) : null,
      format = (output ?? "text") as Format;
    /** A promise nobody waited for, or an event's handler: a report and a line, and the session goes on. */
    const beside = (e: unknown): void => this.#beside(e, "main");
    if (maxTime !== undefined) this.#limit = new TimeLimit(maxTime, millisOf(maxTime)!, clock, began, () => ending!.timeUp());
    if (signals) for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, beside);
    // A signal says the exit code, whenever it comes: also while the session closes, or while a slow reader takes the rest. That reader is waited for here, as
    // an ending waits only so long.
    try {
      const code = await this.#outcome(workspace, prompt, format, ending);
      if (ending) await Promise.all([this.p.out.flushed(), this.p.err.flushed()]);
      // What was just stopped may take a while to go on a busy machine, and there is time until the limit.
      if (ending?.byTime) await within(SYSTEM, this.#limit!.left, lastEnded());
      return ending?.code || code;
    } finally {
      this.#limit?.cancel();
      ending?.finished();
    }
  }
  async #outcome(workspace: string, prompt: string | undefined, format: Format, ending: Ending | null): Promise<number> {
    const { say } = this;
    try { return prompt === undefined ? await this.#interactive(workspace, ending) : await this.#headless(workspace, prompt, format, ending); }
    catch (e) {
      if (e instanceof Ended || e instanceof Interrupted && ending?.underWay) {
        if (!ending?.byTime) return 1;
        const { error } = this.#limit!;
        if (format === "text") say(`stopped: max_time (${error})`); else this.p.out.write(jsonLine(notOpened(error, ending.code || 1)));
        return 1;
      }
      if (!isTheirs(e)) return this.#crashed(e);
      // Spec 123 (F-07): wrapped at words once the UI ran.
      say(wrapText("jharness: " + Safe.text(e.message), this.#columns).slice("jharness: ".length));
      if (this.o.debug && !(e instanceof ConfigError)) this.p.err.write(Safe.text(Crash.trace(e)));
      if (format !== "text") this.p.out.write(jsonLine(startFailed(e.message)));
      return 2;
    } finally { this.#session = null; }
  }

  async #headless(workspace: string, prompt: string, format: Format, ending: Ending | null): Promise<number> {
    const { o, p, say } = this, home = this.#home, resume = await this.#resume(workspace);
    // Such a run never asks: a folder that isn't marked trusted is untrusted (D-043).
    const store = TrustStore.load(home), trusted = store.trusted(workspace) ?? false;
    const { agent, layered: { settings, ignored, reason } } = await this.#settings(workspace, trusted), price = priceOf(settings);
    // Spec 214 (D-252): a limit needs every request priced.
    if (o.maxCost !== undefined && price === null) fail('--max-cost needs a "price" in the model profile, to count what the run costs');
    // New or changed project tools are left out until the user confirms them in the UI (D-066).
    const hashes = trusted ? await projectHashes(home, workspace) : new Map<string, string>(), changed = changedTools(hashes, store.confirmedTools(workspace));
    if (changed.length > 0) say(`the project's tools ${Safe.text(changed.join(", "))} are new or changed since you confirmed them; they are left out (start ` +
      "jharness in this folder to review them)");
    // Ctrl+C too: there is no key handling here.
    if (p.signals) ending?.on("HUP", "TERM", "INT");
    const before: Event[] = [];
    let opened = false;
    const s = await openSession({
      home, workspace, settings, trusted, agent, resume, projectTools: changed.length === 0 && trusted ? hashes : null, opening: this.#opening,
      listener: e => { if (!opened) before.push(e); }, ...o.replay !== undefined && { provider: this.#replay(o.replay, price) }, ...p.session,
    });
    this.#session = s;
    ending?.look();
    try {
      if (ignored.length > 0) s.bus.publish(ofMain(0), "settings.ignored", { keys: ignored, reason });
      if (changed.length > 0) s.bus.publish(ofMain(0), "tools.project_ignored", { reason: "headless runs can't ask about changed project tools",
        tools: changed });
      opened = true;
      try {
        await p.afterOpen?.(s, (e, where) => this.#beside(e, where));
        return await headless(s, { prompt, format, debug: o.debug, maxCost: o.maxCost ?? null, time: this.#limit, out: p.out, err: p.err, before,
          ended: () => ending?.code ?? 0 });
      } catch (e) {
        if (e instanceof ConfigError || typeof (e as { code?: unknown }).code === "string") throw e;
        return this.#crashed(e);
      }
    } finally { await s.close(); }
  }
  /** The terminal UI: what must be asked before a session opens, the session, and its end; the terminal is given back in every case. */
  async #interactive(workspace: string, ending: Ending | null): Promise<number> {
    const { o, p } = this, home = this.#home, resume = await this.#resume(workspace), store = TrustStore.load(home),
      terminal = p.terminal ?? await openTerminal();
    this.#columns = terminal.dumb ? 0 : terminal.columns;
    const tui = this.#tui = new Tui(terminal, historyFile(home, workspace), { viewer: openViewer, dictation, dictationKey, ...p.tui }),
      interrupted = (): void => {
      // Between two reads the terminal makes a signal of Ctrl-C: it ends what a command does, or an opening that takes long.
      if (this.#session === null) ending?.end(130); else tui.interrupt();
    };
    if (ending) { ending.on("HUP", "TERM"); process.on("SIGINT", interrupted); }
    try {
      const saved = store.trusted(workspace), hashes = await projectHashes(home, workspace), confirmed = store.confirmedTools(workspace);
      let trusted = saved ?? false, projectTools = true;
      if (saved === null) {
        // What can't be listed is only named, by its kind.
        const cant = await unlisted(home, workspace),
          names = async (kind: Kind, of: typeof projectHooks): Promise<string[]> => cant.includes(kind) ? [] : of(home, workspace);
        const [tools, hooks, skills, plugins] = await Promise.all([describeProject(home, workspace), names("hooks", projectHooks),
          names("skills", projectSkills), names("plugins", projectPlugins)]);
        const said = await askTrust(tui, workspace, { tools, hooks, skills, plugins, unlisted: cant });
        // A signal and a closed window are no answer, and what nobody could show isn't trusted for good.
        if (tui.ending) throw new Ended();
        trusted = said ?? false;
        if (said === false || said && cant.length === 0) await kept(workspace, store.record(workspace, trusted, hashes));
      } else if (trusted) {
        const changed = changedTools(hashes, confirmed);
        if (changed.length > 0) projectTools = await askProjectTools(tui, (await describeProject(home, workspace)).filter(t => changed.includes(t.name)));
        if (tui.ending) throw new Ended();
        if (projectTools && (changed.length > 0 || !same(hashes, confirmed))) await kept(workspace, store.confirmTools(workspace, hashes));
      }
      const { agent, layered: { settings, ignored, reason }, source } = await this.#settings(workspace, trusted), price = priceOf(settings);
      const s = await openSession({
        home, workspace, settings, source, trusted, agent, resume, projectTools: trusted && projectTools ? hashes : null, opening: this.#opening,
          prompter: op => tui.prompter.ask(op),
        interactive: true, plugins: !o.noPlugins, ...o.replay !== undefined && { provider: this.#replay(o.replay, price) }, ...p.session,
      });
      this.#session = s;
      try {
        const publish = (type: HostType, body: Fields): void => { s.bus.publish(ofMain(0), type, body); };
        if (ignored.length > 0) publish("settings.ignored", { keys: ignored, reason });
        if (!projectTools) publish("tools.project_ignored", { reason: "the user didn't confirm the changed project tools",
          tools: changedTools(hashes, confirmed) });
        if (saved === null) publish("project.trusted", { trusted });
        if (o.debug) tui.debug();
        try {
          await p.afterOpen?.(s, (e, where) => this.#beside(e, where));
          await tui.run(s);
        } catch (e) {
          if (isTheirs(e)) throw e;
          await terminal.close();
          return this.#crashed(e);
        }
      } finally { await s.close(); }
      return ending?.code ?? 0;
    } finally {
      this.#tui = null;
      process.off("SIGINT", interrupted);
      if (!p.terminal) await terminal.close();
    }
  }
  /** The saved session to start from, found before anything opens (spec 043). */
  async #resume(workspace: string): Promise<Resume | null> {
    const { resume, fork } = this.o;
    return resume === undefined && fork === undefined ? null : { state: await find(this.#home, workspace, resume ?? fork!), fork: fork !== undefined };
  }
  /**
   * The user's, the project's and the command line's settings (D-043), and the custom agent, whose model profile counts unless --model names another (D-032).
   */
  async #settings(workspace: string, trusted: boolean): Promise<{ agent: AgentDefinition | null; layered: Layered; source: SettingsSource }> {
    const { o } = this,
      // Its deny list doesn't depend on the command line's layer, which the agent's own model goes into.
      agent = o.agent === undefined ? null : await agentNamed(this.#home, workspace, trusted, o.agent,
        new DefinitionDeny({ ...layers(this.#home, workspace, trusted, {}).settings.files, lines: Protected.linesOf(Protected.load(this.#home, workspace)) })),
      model = o.model ?? agent?.model ?? undefined;
    const read = (model?: string): Layered => {
      const layered = layers(this.#home, workspace, trusted, { ...model !== undefined && { model }, ...o.offline && { offline: true }, ...o.mode !== undefined &&
        { permissions: { mode: o.mode } } });
      // Spec 206 (D-235): every profile's requests and responses, and the reviewer's, go to the body log in this run.
      return o.logModelBodies ? { ...layered, settings: { ...layered.settings, models: layered.settings.models.logAllBodies() } } : layered;
    }, first = read(model);
    return { agent, layered: first, source: { first, again: () => read() } };
  }
  /** Spec 214: replies are priced as the default profile when it has a price, so that --max-cost can be tested. */
  #replay(given: string, price: ModelPrice | null): NonNullable<SessionOptions["provider"]> {
    const file = P.absolute(given);
    return (bus, origin) => {
      try { return ReplayProvider.load(file, bus, origin).claim(price === null ? {} : { price }); }
      catch (e) {
        if (F.isNotFound(e)) throw new Error(`--replay ${file}: no such file`, { cause: e });
        if (e instanceof RangeError ||
          e instanceof JsonError) throw new Error(`--replay ${file}: not a recording: each line is a JSON object with "reply" or "error"`, { cause: e });
        throw e;
      }
    };
  }

  // ---- Mistakes of ours

  /** Writes a report, and says so in the session's log if there is one; null when it can't be written. */
  #report(e: unknown, where: string): string | null {
    const s = this.#session;
    let report: string | null = null;
    try { report = Crash.write(this.#home, e, where, s ? { session: s.id, log: s.logPath } : Crash.NOWHERE); }
    catch (x) { this.say("could not write a crash report: " + Safe.text((x as Error).message)); }
    try { s?.bus.publish(ofMain(0), "session.crashed", { exception: e instanceof Error ? e.name : typeof e, report: report ?? "" }); }
    catch { /* the session's log may be what failed */ }
    return report;
  }
  #crashed(e: unknown): number {
    const report = this.#report(e, "main");
    this.say(`internal error (${Safe.text(Crash.summary(e))})${report === null ? "" : "; crash report: " + report}`);
    if (this.o.debug) this.p.err.write(Safe.text(Crash.trace(e))); else this.say("--debug prints the stack trace.");
    return 3;
  }
  #beside(e: unknown, where: string): void {
    const report = this.#report(e, where);
    const line = `internal error in thread ${where} (${Safe.text(Crash.summary(e))})${report === null ? "" : "; crash report: " + report}`;
    // On the UI's screen only the UI writes.
    if (this.#tui?.session) { this.#tui.line(this.#tui.styler.error("jharness: " + line)); return; }
    this.say(line);
    if (this.o.debug) this.p.err.write(Safe.text(Crash.trace(e)));
  }
}
/** Why one of these folders can't be used by the path given, or null when all can. */
function unnamedFolder(folders: readonly string[]): string | null {
  for (const f of folders) {
    try { RealPath.ofExisting(P.absolute(f)); }
    catch (e) { if (e instanceof RealPath.Reserved) return e.message; /* else said where it is opened */ }
  }
  return null;
}
const same = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
/** The price of the default profile, or null when it has none or there is none. */
function priceOf({ models }: Settings): ModelPrice | null {
  try { return models.resolve(null).price; }
  catch (e) { if (e instanceof ConfigError) return null; throw e; }
}
