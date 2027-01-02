// One api call. All of them go through `run`, the only place where something is done: the hooks before, the permission gate, the body as its caller, the
// events, the hooks after. A method checks its arguments and paths first; what it throws before `run` is the caller's mistake and asks nobody anything.
//
// A run of agent code makes one call at a time, but other agents' calls go on whenever this one waits. So a body checks again what it was allowed, right before
// it changes something and without waiting in between. When the run ends while its call is under way, the call ends at its next step: `live`.
import type { Clock } from "../../engine/engine.ts";
import type { Origin } from "../../events/bus.ts";
import { EventError, type HostType } from "../../events/eventtypes.ts";
import { isObject, JsonError, parse, parsing, plainly, writing, type Exact, type Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import { code, FileError, NotAFile, NotTheFileChecked } from "../../events/safefs.ts";
import { reason } from "../../events/files.ts";
import { CHUNK, chunkEnd, inSlices } from "../../events/slices.ts";
import { Interrupted } from "../../events/cancel.ts";
import type { Target } from "../../security/filepolicy.ts";
import { summaries, told, type Kind } from "../../security/operation.ts";
import { Caller, type Decision } from "../../security/permissions.ts";
import type { ApiServices, Status } from "../apiservices.ts";
import { NotPlain } from "../plainfiles.ts";

export type Later<T> = T | Promise<T>;
/** What the agent's code gets: the method's text, or the message of the error it throws there. */
export type Answer = { readonly value: string } | { readonly error: string };
/** A call that can't be made as it is, in words for the agent. */
export class ApiError extends Error {}

/** The longest text one call returns, in UTF-16 units. As JSON it may be six times as long, which the engine still takes. */
export const MAX_VALUE = 16 << 20;
/** How long the end of a run waits for a call that is `heard` out: git has some seconds to go, and then says what it left. */
const HEARD_MS = 30_000;
/** The most fields of a request object; no method knows more than a few. */
const MAX_FIELDS = 1000;

/** JSON text of a value of any size, made in slices. */
export const json = async (v: unknown): Promise<string> => (await inSlices(writing(v))).join("");
/** Text for events and messages, cut when agent code made it that long: it goes into the log several times. */
const shown = (s: string): string => s.length > CHUNK ? s.slice(0, chunkEnd(s, 0)) + "…" : s;

let made = 0;
export class Call {
  /** Tells it from the process's other calls. */
  readonly id = ++made;
  readonly origin: Origin;
  /** Spec 165: the workspace folders that the call works in, for its api.call. */
  #folders = new Set<string>();
  /** What its lookups say that they are for (spec 262), so that its api.call closes theirs and no other call's. */
  lookup: string | null = null;
  /** Whether its run ended without it, so that its api.call comes in another step or turn. */
  #late = false;

  constructor(readonly s: ApiServices, readonly api: string, readonly clock: Clock, readonly signal: AbortSignal) {
    this.origin = s.origin();
    clock.unheard = this.#unheard;
  }
  readonly #unheard = (): Fields => { this.#late = true; return {}; };

  get #about(): Fields { return this.lookup === null ? {} : { lookup: this.lookup }; }
  get late(): boolean { return this.#late; }
  get root(): string { return this.s.files.workspace.root; }
  get turn(): number { return this.origin.turn; }
  publish(type: HostType, body: Fields): void { this.s.bus.publish(this.origin, type, body); }

  /** Throws once the run is over. Called before each change, so that nothing goes on in the name of a run that ended. */
  live(): void { if (this.signal.aborted) throw new Interrupted("interrupted"); }
  /** What may take as long as it likes, while the run's clock stands still: questions, hooks, and processes, which have their own time limit (D-028). */
  async outside<T>(body: () => Later<T>): Promise<T> {
    this.clock.pause();
    try { return await body(); }
    finally { this.clock.resume(); }
  }
  /**
   * The same for what still has something to say when the run is stopped, so that the run's end waits longer for it.
   *
   * @param more how much longer than others, in ms
   * @param unheard what there is to say when that was too short
   */
  async heard<T>(body: () => Later<T>, more = 0, unheard: () => Fields = () => ({})): Promise<T> {
    const { clock } = this, { endMs } = clock;
    clock.endMs = (this.s.heardMs ?? HEARD_MS) + more;
    clock.unheard = () => ({ ...this.#unheard(), ...unheard() });
    try { return await this.outside(body); }
    finally { [clock.endMs, clock.unheard] = [endMs, this.#unheard]; }
  }
  /** The same for what may not notice the run's end, as questions: then nobody waits for it any more. */
  asking<T>(body: () => Later<T>): Promise<T> {
    return this.outside(async () => {
      this.live();
      const over = Promise.withResolvers<never>(), stop = (): void => over.reject(new Interrupted("interrupted"));
      this.signal.addEventListener("abort", stop);
      try { return await Promise.race([body(), over.promise]); }
      finally { this.signal.removeEventListener("abort", stop); }
    });
  }

  /**
   * Asks the hooks and the gate, runs the body, and tells everyone how it ended. The body runs only after the gate's yes.
   *
   * @param more what the body adds to the call's api.call, however it ends; asked then, as the call may be `late` by that time
   * @param own the result is this agent's alone, so the hooks after the call don't get it (spec 248)
   */
  async run(kind: Kind, summary: string, detail: Fields, body: () => Later<string>, more: () => Fields = () => ({}), own = false): Promise<Answer> {
    const { api, s: { hooks = null, gate } } = this, { agent } = this.origin, folders = [...this.#folders];
    this.#folders = new Set();
    summary = shown(summary);
    const said = summaries({ summary, detail });
    const ended = async (status: Status, result: string | null, error: string | null, more: Fields = {}): Promise<void> => {
      this.publish("api.call", { api, status, ...said, ...this.#late && { late: true }, ...this.#about, ...more });
      // These hooks only watch: one that fails changes nothing that was done, and none runs in the name of a run that is over.
      if (hooks) await this.asking(() => hooks.postTool(agent, api, kind, summary, status, result, error, told({ summary, detail }))).catch(() => {});
    };
    if (hooks) {
      // Before the gate, so that a blocked call asks nobody (spec 034).
      const blocked = await this.asking(() => hooks.preTool(agent, api, kind, summary, detail));
      if (blocked !== null) {
        await ended("blocked", null, blocked, { error: blocked });
        return { error: "blocked by hook " + blocked };
      }
    }
    const d = await this.asking(() => gate.decide({ api, kind, summary, detail }));
    // Spec 120: `by` is who answered the question.
    this.publish("permission.decided", { api, kind, allowed: d.allowed, reason: d.reason, ...said, ...d.by !== null && { by: d.by } });
    if (!d.allowed) {
      await ended("denied", null, d.reason);
      return { error: "permission denied: " + d.reason };
    }
    const where = folders.length > 0 ? { folders } : {};
    let value: string;
    try {
      this.live();
      // As this caller, so that the egress proxy's questions for its requests and its processes' connections name it and go where its other questions go.
      value = await Caller.as(agent, async () => body());
      if (value.length > MAX_VALUE) throw new ApiError(`the result has ${value.length} characters; a call returns up to ${MAX_VALUE}`);
    } catch (e) {
      const error = this.said(e);
      await ended("error", null, error, { error, ...more(), ...where });
      return { error };
    }
    await ended("ok", own ? null : value, null, { ...more(), ...where });
    return { value };
  }

  /** An answer for what a method does; what it throws outside `run` is a call that wasn't made. */
  async answer(method: () => Promise<Answer>): Promise<Answer> {
    try { return await method(); }
    catch (e) { return this.reject(e); }
  }
  /** For failures before the gate: bad arguments, paths outside the workspace. */
  reject(e: unknown): Answer {
    const error = this.said(e);
    this.publish("api.call", { api: this.api, status: "error", summary: this.api, error, ...this.#about });
    return { error };
  }
  /**
   * The refusals that the caller's gate makes without a question (a narrowed agent's or a plugin's tools, plan mode for a plugin), checked before a method does
   * any work ahead of the gate, such as loading submitted code to check it. Null when the method may go on.
   */
  precheck(): Answer | null {
    const { api } = this, op = { api, kind: "config", summary: api, detail: {} } as const, d: Decision | null = this.s.gate.precheck?.(op) ?? null;
    if (d === null || d.allowed) return null;
    this.publish("permission.decided", { api, kind: op.kind, allowed: false, reason: d.reason, summary: api });
    this.publish("api.call", { api, status: "denied", summary: api });
    return { error: "permission denied: " + d.reason };
  }

  /** Spec 165: marks the folder a call works in: a file's parent, or the folder itself. Only workspace subfolders, never a mount or the root. */
  touch(t: Target, folder = false): Target {
    if (!t.mounted) this.touchFolder(folder ? t.relative : t.relative.slice(0, Math.max(0, t.relative.lastIndexOf("/"))));
    return t;
  }
  touchFolder(rel: string): void { if (rel !== "" && rel !== "." && !rel.startsWith("..") && !rel.startsWith("/")) this.#folders.add(rel); }

  /** The request object of a call, sent as JSON; none is an empty one. */
  async args(text: string | null): Promise<Fields> {
    if (text === null || text === "undefined" || text === "null" || P.isBlank(text)) return {};
    const e = text.length <= CHUNK ? parse(text) : await inSlices(parsing(text), this.signal);
    // Refused by its size, as each method goes through the names.
    if (e instanceof Map && e.size > MAX_FIELDS) throw new ApiError(`the request has ${e.size} fields; a call takes up to ${MAX_FIELDS}`);
    const v = text.length <= CHUNK ? e : await inSlices(plainly(e as Exact), this.signal);
    if (!isObject(v)) throw new JsonError("expected a JSON object");
    return v;
  }
  /** What the agent is told about an error. */
  said(e: unknown): string { return this.signal.aborted && e === this.signal.reason ? "interrupted" : shown(this.#withoutHidden(message(e), e)); }
  /** An error of the system's has its file's whole path, which is left out when it is a hidden one: the agent may not have named it. */
  #withoutHidden(said: string, e: unknown): string {
    const hides = (path: string): boolean => {
      try { return this.s.files.hiddenAt(P.resolve(this.root, path)); }
      catch { return true; }
    };
    for (let at = e, n = 0; at instanceof Error && n < 8; at = at.cause, n++) {
      const { path, dest } = at as NodeJS.ErrnoException & { dest?: string };
      const found: (string | null)[] = [path, dest].filter((p): p is string => p !== undefined && p !== "" && hides(p));
      // Ours start with the path; where it ends is where one that is hidden does.
      if ((at instanceof FileError || at instanceof NotPlain) && at.message.startsWith("/")) found.push(startOf(at.message, hides));
      for (const p of found) if (p) said = said.replaceAll(p, "a file hidden from the agent");
    }
    return said;
  }
}
/** The shortest start of the text, up to the end of a word, that is a hidden path; null for none. */
function startOf(text: string, hides: (path: string) => boolean): string | null {
  let n = 0;
  for (const { index } of text.matchAll(/(?<=[^\s:'])(?=[\s:']|$)/g)) {
    const p = text.slice(0, index);
    if (hides(p)) return p;
    if (++n > 100) return text;
  }
  return null;
}

/** A text field, or null when it is missing. */
export function optText(a: Fields, name: string): string | null {
  const v = a[name] ?? null;
  if (v !== null && typeof v !== "string") throw new ApiError(`"${name}" must be a string`);
  return v;
}

/** Waits for a record of a change that has already failed, whose own error says more; false when the record can't be made either. */
export async function quietly(record: Promise<unknown> | undefined): Promise<boolean> {
  try { await record; return true; }
  catch { return false; }
}

/** The names that the original's messages give the system's errors. */
const JAVA: Record<string, string> = { EACCES: "AccessDeniedException", EPERM: "AccessDeniedException", EEXIST: "FileAlreadyExistsException",
  ENOTDIR: "NotDirectoryException" };
export function message(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  if (e instanceof EventError) return e.message;
  if (e instanceof NotPlain || e instanceof NotAFile || e instanceof NotTheFileChecked) return `${e.constructor.name}: ${e.message}`;
  const c = code(e);
  // What a path no check foresaw ends in: without the system call that Bun's own message names.
  if (e instanceof FileError) {
    if (c === "ENOENT") return "no such file: " + e.message;
    // One that was to be opened as a folder says in brackets what it is instead; the original's names tell that from a system call's own no.
    return `${c === "ENOTDIR" && !e.message.endsWith(")") ? "FileSystemException" : JAVA[c] ?? "FileSystemException"}: ${e.message}`;
  }
  if (/^E[A-Z0-9]+$/.test(c)) {
    const path = (e as NodeJS.ErrnoException).path ?? "";
    return c === "ENOENT" ? "no such file: " + path : `${JAVA[c] ?? "FileSystemException"}: ${path}${JAVA[c] === undefined ? `: ${reason(e)}` : ""}`;
  }
  // The original wraps the system's error in one of its own where a message says more.
  return e.constructor === Error && isSystem(e.cause) ? "UncheckedIOException: " + e.message : e.message;
}
const isSystem = (e: unknown): boolean => e instanceof NotPlain || code(e) !== "" || e instanceof Error && e.cause !== undefined && isSystem(e.cause);
