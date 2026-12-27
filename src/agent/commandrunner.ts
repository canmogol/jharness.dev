// Slash commands (spec 035, D-074): NAME.md prompt templates and NAME.js commands in ~/.jharness/commands/ and, in a trusted project, .jharness/commands/. A
// template's text, with $ARGUMENTS replaced, becomes the prompt. A JS command's run(args) returns a prompt string, {prompt}, {print} or nothing; `const
// description` or a first-line // comment describes it (spec 079).
//
// How a script runs is the session's: in an engine of its own with the subagent limits, its api calls going through the gate and the hooks. Here is what is
// run, and what its answer means.
import * as ProjectFolder from "../config/projectfolder.ts";
import type { RunResult } from "../engine/agentengine.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { parseInSlices, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asText, at as within } from "../net/jsonfields.ts";
import type { PermissionGate } from "../security/permissions.ts";
import * as UserFiles from "../security/userfiles.ts";
import type { DefinitionDeny, Definitions } from "./denieddefinitions.ts";
import { entries, folder, open, shown, text, type Scope } from "./extensionfiles.ts";
import { cut, firstLine, sorted } from "./javatext.ts";
import { FRONT, unquoted } from "./skilllibrary.ts";

export const NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const MAX_FILE_BYTES = 64 * 1024;
const MAX_ARGS = 50, ARG = /^[^ \t\n\x0b\f\r]{1,60}$/u;

export interface Command {
  readonly name: string;
  readonly source: Scope;
  readonly kind: "md" | "js";
  /** The file's name. */
  readonly file: string;
  readonly description: string;
  readonly body: string;
  /** The choices Tab offers for its argument (spec 041), from `args:` or a JS `args` array. */
  readonly args: readonly string[];
}
/** What a command gives: a prompt to send to the agent, text to show, or nothing. */
export interface Expansion { readonly prompt: string | null; readonly print: string | null }
/**
 * Runs a script of the command `name` in an engine of its own, which the session can stop. With `checking` it is only loaded to be checked, before the user has
 * seen it: every change is refused and no hook runs, and its other calls go through that gate, of the caller that asked to save it (a plugin's, a narrowed
 * agent's), never the session's.
 */
export type RunScript = (name: string, js: string, checking: PermissionGate | null) => Promise<RunResult>;
export const CHECKING = "a command only loads to be checked; it changes nothing";

export class CommandRunner {
  #commands = new Map<string, Command>();
  #errors = new Map<string, string>();
  #denied = new Map<string, string>();
  private constructor(private readonly runs: RunScript, private readonly bus: EventBus, private readonly origin: () => Origin) {}

  /** Spec 069: commands are /c-NAME, so a file may take any name, a built-in's too. */
  static async load({ home, workspace, trusted, deny }: Definitions, runs: RunScript, bus: EventBus, origin: () => Origin,
    signal?: AbortSignal): Promise<CommandRunner> {
    const r = new CommandRunner(runs, bus, origin);
    await r.#read("user", home, deny, signal);
    if (trusted && ProjectFolder.loads(home, workspace, "commands")) await r.#read("project", workspace, deny, signal);
    // Thousands of them take their time to sort, and their event to write.
    await inSlices((function* () {
      yield;
      [r.#commands, r.#errors, r.#denied] = [sorted(r.#commands), sorted(r.#errors), sorted(r.#denied)];
    })());
    await new Promise<void>(next => { setImmediate(next); });
    bus.publish(origin(), "commands.loaded", {
      commands: [...r.#commands.values()].map(({ name, source, kind }) => ({ name, source, kind })),
        errors: r.#errors.size === 0 ? undefined : Object.fromEntries(r.#errors),
    });
    return r;
  }
  async #read(source: Scope, base: string, deny: DefinitionDeny, signal?: AbortSignal): Promise<void> {
    const at = folder(base, "commands");
    let files: { name: string; text: string | Error }[];
    // All of a folder at once: running the scripts takes long, and what was looked at first and last would be from different times.
    try { files = await this.#texts(source, base, deny, at, signal); }
    catch (e) {
      signal?.throwIfAborted();
      this.#errors.set(shown(source, "commands"), "can't be read: " + (e as Error).message);
      return;
    }
    for (const { name: fn, text: t } of files) {
      signal?.throwIfAborted();
      const kind = fn.endsWith(".md") ? "md" : "js", name = fn.slice(0, -3);
      try {
        if (t instanceof Error) throw t;
        const c = kind === "md" ? template(name, source, fn, t) : await this.#script(name, source, fn, t, null), before = this.#commands.get(name);
        if (before?.source === source) throw new Error(`/${name} is defined twice (${before.file} and ${fn})`);
        this.#commands.set(name, c);
      } catch (e) { this.#errors.set(shown(source, "commands") + fn, (e as Error).message); }
    }
  }
  #texts(source: Scope, base: string, deny: DefinitionDeny, at: string, signal?: AbortSignal): Promise<{ name: string; text: string | Error }[]> {
    const denied = this.#denied;
    return inSlices((function* () {
      using dir = open(source, base, "commands");
      const out: { name: string; text: string | Error }[] = [];
      for (const fn of yield* entries(source, base, "commands", dir)) {
        yield;
        const why = yield* deny.names("commands", source, fn);
        if (why !== null) { denied.set(shown(source, "commands") + fn, why); continue; }
        try {
          if (!NAME.test(fn.slice(0, -3))) throw new Error("command names use lower-case letters, digits and '-', starting with a letter");
          const t = text(dir!, fn, MAX_FILE_BYTES, { irregular: "must be a regular file, not a link", large: "is larger than 64 KB" });
          // Spec 179 (D-215): owned by the user or root, and neither it nor its folder writable by others.
          if (source === "user") UserFiles.check([at, P.resolve(at, fn)]);
          out.push({ name: fn, text: t });
        } catch (e) { out.push({ name: fn, text: e as Error }); }
      }
      return out;
    })(), signal);
  }

  /** A JS command: run once to see what it defines. */
  async #script(name: string, source: Scope, file: string, code: string, checking: PermissionGate | null): Promise<Command> {
    const r = await this.runs(name, `${code}\n;JSON.stringify([typeof run, typeof description === 'string' ? description : '', typeof args !== 'undefined' ` +
      `&& Array.isArray(args) ? args.map(String) : []])`,
      checking);
    if (r.status !== "ok") throw new Error("doesn't run: " + (r.error ?? r.status));
    const v = await answer(r), args = within(v, 2);
    if (asText(within(v, 0)) !== "function") throw new Error("defines no run(args) function");
    const description = asText(within(v, 1));
    // Spec 079: as for functions, a first-line // comment describes the command when no const description does.
    return { name, source, kind: "js", file, description: description === "" ? commentDescription(code) : description, body: code,
      args: choices(Array.isArray(args) ? args.map(a => asText(a)) : []) };
  }

  /** The commands by name. */
  get commands(): ReadonlyMap<string, Command> { return this.#commands; }
  /** Why other files didn't load, by shown path; not those that the deny list names, as the agent reads these. */
  get errors(): ReadonlyMap<string, string> { return this.#errors; }
  /** Those that the deny list names, for the user. */
  get denied(): ReadonlyMap<string, string> { return this.#denied; }

  /** Spec 069: checks a command's text before it is saved, as loading it would; throws with the reason. */
  async check(name: string, kind: Command["kind"], file: string, content: string, gate: PermissionGate): Promise<void> {
    if (kind === "md") template(name, "project", file, content);
    else await this.#script(name, "project", file, content, gate);
  }

  /** Expands /c-NAME args; throws with a message the user can read when the command fails. */
  async run(name: string, args: string): Promise<Expansion> {
    const c = this.#commands.get(name);
    if (c === undefined) throw new Error("no command /" + name);
    const t0 = performance.now(), ran = (body: Record<string, unknown>): void =>
      { this.bus.publish(this.origin(), "command.ran", { name, from: c.source, kind: c.kind, ...body }); };
    let x: Expansion;
    try { x = c.kind === "md" ? { prompt: P.strip(c.body.replaceAll("$ARGUMENTS", () => args)), print: null } : await this.#runScript(c, args); }
    catch (e) {
      ran({ outcome: "error", error: (e as Error).message });
      throw e;
    }
    ran({ outcome: x.prompt !== null ? "prompt" : x.print !== null ? "print" : "none", durationMs: Math.floor(performance.now() - t0) });
    return x;
  }
  async #runScript(c: Command, args: string): Promise<Expansion> {
    const r = await this.runs(c.name, `${c.body}\n;(function () { const r = run(${write(args)}); return r === undefined || r === null ? 'null' : ` +
      `JSON.stringify(r); })()`, null);
    if (r.status !== "ok") throw new Error(`/${c.name} failed: ${r.error ?? r.status}`);
    const v = await answer(r), field = (k: string): string | null => (within(v, k) ?? null) === null ? null : asText(within(v, k));
    if (typeof v === "string") return { prompt: v, print: null };
    const prompt = field("prompt");
    return { prompt, print: prompt === null ? field("print") : null };
  }

  /** /commands and /help: one line for each command. */
  describe(): string[] {
    return [...this.#commands.values()].map(c => `  ${("/c-" + c.name).padEnd(15)} ` +
      `${c.description === "" ? `(${c.kind})` : c.description}${c.source === "project" ? " [project]" : ""}`);
  }
}
const answer = (r: RunResult): Promise<unknown> => parseInSlices(r.value ?? "");

function template(name: string, source: Scope, file: string, content: string): Command {
  const t = content.replaceAll("\r\n", "\n"), m = FRONT.exec(t), args: string[] = [];
  let description = "";
  if (m === null) return { name, source, kind: "md", file, description: cut(firstLine(P.strip(content)), 80), body: content, args };
  for (const line of m[1]!.split("\n")) {
    if (line.startsWith("description:")) description = P.strip(line.slice("description:".length));
    else if (line.startsWith("args:")) {
      const v = P.strip(line.slice("args:".length));
      for (const a of (v.startsWith("[") && v.endsWith("]") ? v.slice(1, -1) : v).split(",")) {
        const x = unquoted(P.strip(a));
        if (x !== "") args.push(x);
      }
    }
  }
  return { name, source, kind: "md", file, description, body: t.slice(m[0].length), args: choices(args) };
}
/** The text of a first-line // comment, cut at 80 characters; empty without one. */
export function commentDescription(code: string): string {
  const first = P.strip(firstLine(P.strip(code)));
  return !first.startsWith("//") || first.startsWith("///") ? "" : cut(P.strip(first.slice(2)), 80);
}
function choices(args: readonly string[]): string[] {
  if (args.length > MAX_ARGS) throw new Error(`args lists more than ${MAX_ARGS} choices`);
  for (const a of args) if (!ARG.test(a)) throw new Error(`args: each choice is one word of up to 60 characters, not "${a}"`);
  return [...new Set(args)];
}
