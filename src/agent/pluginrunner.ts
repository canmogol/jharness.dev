// The session's plugins (spec 128, D-167; pluginrun.ts has one of them): loading, the events each named, and reloads (spec 175, D-211).
//
// The set of plugins is replaced whole, in one step, so that no reader sees it change. Reloads go one at a time (`#reloads`). They don't take part in the
// session's turnstile: a plugin's question may wait for minutes, and no reload is to wait for that; one that meets a tool or a server which is being changed
// gets an error and has its next events.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Event } from "../events/bus.ts";
import { toJson } from "../events/bus.ts";
import { sleep, SYSTEM } from "../events/clock.ts";
import { isObject, write, type Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import type { Operation } from "../security/operation.ts";
import type { Answer, Prompter, Reply } from "../security/permissions.ts";
import { cut as shortened, sorted } from "./javatext.ts";
import type { Held } from "./heldquestions.ts";
import type { ExtensionChange } from "./extensionchange.ts";
import type { Loaded } from "./extensionfiles.ts";
import { load, path, projectNames, sameFiles, wants, type Plugin } from "./pluginlibrary.ts";
import { LivePlugin, type PluginOptions } from "./pluginrun.ts";
import type { PluginInfo, PluginsFactory, SessionParts, SessionPlugins, Started } from "./sessionparts.ts";

export const MAX_EVENT_BYTES = 16 * 1024;
const ENVELOPE = ["id", "ts", "session", "agent", "turn", "source", "type"];
const AGENT = "plugin-";
/** How long api.savePlugin waits for the first run, and how much of its error the agent reads: a plugin's own words, as a build's output is a build's. */
const FIRST_RUN_MS = 5000, MAX_ERROR = 500;
const messageOf = (e: unknown): string => (e as Error).message;

/** Whether a value has a string over `max`. */
const long = (v: unknown, max: number): boolean => typeof v === "string" ? v.length > max : typeof v === "object" && v !== null &&
  Object.values(v).some(x => long(x, max));
const shorter = (v: unknown, max: number): unknown => typeof v === "string" ? shortened(v, max) : Array.isArray(v) ? v.map(x => shorter(x, max))
  : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorter(x, max)])) : v;
/** An event as JSON of at most 16 KB: long strings are cut with … and the event is marked `truncated`. */
export function cut(event: Fields): string {
  const fits = (json: string): boolean => Buffer.byteLength(json) <= MAX_EVENT_BYTES;
  if (!long(event, MAX_EVENT_BYTES)) {
    const json = write(event);
    if (fits(json)) return json;
  }
  for (const max of [2000, 500, 100]) {
    const json = write({ ...shorter(event, max) as Fields, truncated: true });
    if (fits(json)) return json;
  }
  // Still too large (many fields): the envelope alone.
  return write({ ...Object.fromEntries(ENVELOPE.filter(f => f in event).map(f => [f, event[f]])), truncated: true });
}

/** The plugin's name in the path of its folder. */
const nameOf = (shown: string): string => shown.slice(shown.indexOf("plugins/") + "plugins/".length, -1);
const change = (name: string, scope: string, what: ExtensionChange["what"], detail = ""): ExtensionChange => ({ kind: "plugins", name, scope, what, detail });
/**
 * What differs between the plugin folders on disk and the plugins that run: new folders, changed files, removed or broken ones, and a project's folders while
 * it isn't trusted.
 */
export function diff(running: readonly Plugin[], disk: Loaded<Plugin>, untrusted: readonly string[]): ExtensionChange[] {
  const was = new Map(running.map(p => [p.name, p])), out: ExtensionChange[] = [], broken = new Set<string>();
  for (const p of disk.found.values()) {
    const old = was.get(p.name);
    if (!old) out.push(change(p.name, p.scope, "added")); else if (!sameFiles(old, p)) out.push(change(p.name, p.scope, "changed"));
  }
  for (const [shown, why] of disk.errors) {
    const name = nameOf(shown);
    broken.add(name);
    out.push(change(name, shown.startsWith("~/") ? "user" : "project", "broken", why));
  }
  for (const old of was.values()) if (!disk.found.has(old.name) && !broken.has(old.name)) out.push(change(old.name, old.scope, "removed"));
  return [...out, ...untrusted.map(n => change(n, "project", "untrusted"))];
}

export class PluginRunner implements SessionPlugins {
  errors: ReadonlyMap<string, string> = new Map();
  /** By name, in the order they loaded. */
  #live: ReadonlyMap<string, LivePlugin> = new Map();
  /** Those whose plugin.js is run for the first time. */
  readonly #trying = new Set<LivePlugin>();
  /** Plugins whose plugin.js failed its check, by shown path: their files then, and why. */
  readonly #failed = new Map<string, { readonly plugin: Plugin; readonly why: string }>();
  /** Those that the user turned off, also while a version of one doesn't load. */
  readonly #off = new Set<string>();
  readonly #reloads = new Mutex();
  /** What a reload starts belongs to the session, not to the call that asked for the reload. */
  readonly #outside = AsyncLocalStorage.snapshot();
  #closed = false;

  constructor(private readonly s: SessionParts, private readonly o: PluginOptions = {}) {}
  /** Loads and checks the plugins, publishes plugins.loaded and starts them. */
  async start(): Promise<this> {
    const { s } = this, disk = await load(s, s.settings.plugins.disabled), errors = new Map(disk.errors), live = new Map<string, LivePlugin>();
    for (const plugin of disk.found.values()) {
      const p = await this.#add(plugin, errors);
      if (p) live.set(plugin.name, p);
    }
    this.#live = live;
    this.errors = sorted(errors);
    s.bus.publish(s.turns.origin(), "plugins.loaded", this.#described());
    s.bus.subscribe(this.#onEvent);
    for (const p of live.values()) p.start();
    return this;
  }
  #described(): Fields { return { plugins: [...this.#live.values()].map(p => p.describe()), errors: Object.fromEntries(this.errors) }; }
  /** One that is checked but not started, or null, and why in `errors`. */
  async #add(plugin: Plugin, errors: Map<string, string>): Promise<LivePlugin | null> {
    const at = path(plugin), p = new LivePlugin(plugin, this.s, this.o);
    this.#trying.add(p);
    try {
      await p.load();
      this.#failed.delete(at);
      return p;
    } catch (e) {
      await p.end();
      errors.set(at, messageOf(e));
      this.#failed.set(at, { plugin, why: messageOf(e) });
      return null;
    } finally { this.#trying.delete(p); }
  }

  /** The bus's subscriber: it only looks who named the event, and queues it. */
  readonly #onEvent = (e: Event): void => {
    const { type, agent } = e;
    if (this.#closed) return;
    if (agent.startsWith(AGENT)) {
      if (type === "api.call") this.#owner(agent)?.called(e.body);
      return;
    }
    if (type.startsWith("plugin.") || type.startsWith("plugins.") || type === "model.delta" || type === "model.thinking_delta") return;
    // What is for the user alone: a plugin could write it where the agent reads it.
    if (e.body["private"] === true) return;
    let json: string | null = null;
    const text = (): string => {
      const { told, ...body } = e.body;
      return cut(toJson(told === undefined ? e : { ...e, body: { ...body, summary: told } }));
    };
    for (const p of this.#live.values()) if (p.on && wants(p.plugin.manifest, type)) p.offer(json ??= text());
  };

  // ---- Reloads

  async #changes(): Promise<{ disk: Loaded<Plugin>; changes: ExtensionChange[] }> {
    const { s } = this, disk = await load(s, s.settings.plugins.disabled), untrusted = s.trusted ? [] : await projectNames(s.home, s.workspace);
    return { disk, changes: diff([...this.#live.values()].map(p => p.plugin), disk, untrusted) };
  }
  /** What /plugins reload would change; nothing starts. One whose plugin.js failed its check is broken until its files change. */
  async pending(): Promise<ExtensionChange[]> {
    const { disk, changes } = await this.#changes();
    return changes.map(c => {
      const plugin = c.what === "added" ? disk.found.get(c.name) : undefined, failed = plugin && this.#failed.get(path(plugin));
      return failed && sameFiles(failed.plugin, plugin) ? change(c.name, c.scope, "broken", failed.why) : c;
    });
  }
  /**
   * /plugins reload: reads both folders again under the same trust rule as at the start, starts new plugins, stops removed ones and restarts changed ones; one
   * whose files are the same keeps running with its state. Says what it did.
   */
  reload(by: string): Promise<ExtensionChange[]> { return this.#reloads.run(() => this.#outside(() => this.#reload(by))); }
  /**
   * After api.savePlugin (spec 268): the same for this one alone, as the user said yes to no other, and only with the texts that the user said yes to. One that the
   * user turned off stays off. Says how it went, with the error of its first run.
   */
  async reloadOne(plugin: Plugin, by: string): Promise<Started> {
    const { name } = plugin, done = await this.#reloads.run(() => this.#outside(() => this.#reload(by, plugin))), p = this.#live.get(name);
    if (done === null) return { state: "not loaded", error: "its files changed right after they were written, so what is there now didn't start; the user looks at it and types /plugins reload" };
    if (!p) return { state: "not loaded", error: this.#told(plugin, "", done[0]?.detail || "its folder isn't among those that load") };
    if (this.#off.has(name)) return { state: "off" };
    const error = await p.firstError(FIRST_RUN_MS);
    if (error === undefined) return { state: "starting" };
    return { state: p.on ? "started" : "off", ...error !== null && { error: this.#told(plugin, p.on ? "init failed" : "init failed, which turned it off (plugins.failuresToDisable)", error) } };
  }
  /** What the agent reads of an error. A plugin of the user's own may quote in it what the agent can't read, so that goes to the user alone. */
  #told({ name, scope }: Plugin, what: string, error: string): string {
    if (scope === "project") return what === "" ? error : `${what}; the plugin's own words: ${shortened(error, MAX_ERROR)}`;
    this.s.bus.publish(this.s.turns.origin(), "session.log_notice", { private: true, notice: `Your plugin ${name}: ${shortened(error, MAX_ERROR)}` });
    return `${what === "" ? "it doesn't load" : what}; its own error is shown to the user`;
  }
  /** The plugin that runs, or is turned off, as it was loaded. */
  running(name: string): Plugin | null { return this.#live.get(name)?.plugin ?? null; }
  #reload(by: string): Promise<ExtensionChange[]>;
  #reload(by: string, one: Plugin): Promise<ExtensionChange[] | null>;
  /** @param one the only plugin that it is about, as it has to be on the disk, else the answer is null; the others stay as they are, whatever is there */
  async #reload(by: string, one: Plugin | null = null): Promise<ExtensionChange[] | null> {
    const { s } = this, only = one?.name ?? null, all = await this.#changes(), before = this.#live, meant = (name: string): boolean => only === null || name === only,
      changes = all.changes.filter(c => meant(c.name)), disk = [...all.disk.found.values()].filter(p => meant(p.name)),
      errors = new Map([...all.disk.errors].filter(([at]) => meant(nameOf(at))));
    if (only !== null) for (const [at, why] of this.errors) if (!meant(nameOf(at))) errors.set(at, why);
    if (this.#closed) return [];
    if (one !== null && disk.length > 0 && !sameFiles(one, disk[0]!)) return null;
    // Stopped first, so that a restarted plugin never runs twice at once.
    await Promise.all(changes.map(async ({ name, what }) => {
      const old = before.get(name);
      if (!old || what === "added" || what === "untrusted") return;
      await old.end();
      s.bus.publish({ agent: old.agent, turn: s.turns.current }, "plugins.unloaded", { plugin: name, reason: what, by });
    }));
    const next = new Map([...before].filter(([name]) => !meant(name))), started: LivePlugin[] = [], done: ExtensionChange[] = [];
    for (const plugin of disk) {
      const { name, scope } = plugin, old = before.get(name);
      if (old && sameFiles(old.plugin, plugin)) { next.set(name, old); continue; }
      const p = this.#closed ? null : await this.#add(plugin, errors);
      if (p) {
        next.set(name, p);
        started.push(p);
      }
      done.push(p ? change(name, scope, old ? "changed" : "added") : change(name, scope, "broken", errors.get(path(plugin)) ?? "the session is closed"));
    }
    if (this.#closed) {
      await Promise.all(started.map(p => p.end()));
      return [];
    }
    done.push(...changes.filter(c => c.what !== "added" && c.what !== "changed"));
    // One alone keeps its place among the others.
    this.#live = only === null ? next : new Map([...before.keys(), ...next.keys()].flatMap(n => next.has(n) ? [[n, next.get(n)!] as const] : []));
    this.errors = sorted(errors);
    s.bus.publish(s.turns.origin(), "plugins.reloaded", { by, ...this.#described(),
      changes: done.map(({ name, scope, what, detail }) => ({ name, scope, what, detail })) });
    for (const p of started) {
      const { name } = p.plugin;
      if (only !== null && this.#off.has(name)) p.toggle(false, by, "it was off before");
      else {
        this.#off.delete(name);
        p.start();
      }
    }
    return done;
  }

  // ---- Their questions

  #owner(agent: string): LivePlugin | undefined { return agent.startsWith(AGENT) ? this.#live.get(agent.slice(AGENT.length)) : undefined; }
  owns(agent: string): boolean { return this.#owner(agent) !== undefined; }
  networkQuestion(agent: string, op: Operation, real: Prompter, settled?: () => boolean): Promise<Reply> {
    return this.#owner(agent)?.networkQuestion(op, real, settled) ?? Promise.resolve({ answer: "deny" });
  }
  heldQuestions(): Map<string, Held> {
    return new Map([...this.#live.values()].flatMap(p => p.questions.waiting ? [[p.agent, p.questions.waiting]] : []));
  }
  held(): string[] { return [...this.heldQuestions().keys()]; }
  async answer(agent: string): Promise<boolean> { return await this.#owner(agent)?.questions.answer() ?? false; }
  /** "Always" is taken as yes: no rule is saved (P-13). */
  answerWith(agent: string, id: string, a: Answer): string | null {
    const p = this.#owner(agent);
    return p ? p.questions.answerWith(id, a === "always" ? "once" : a) : this.refusal(agent, id);
  }
  refusal(agent: string, id: string): string | null {
    const p = this.#owner(agent);
    return p ? p.questions.refusal(id) : agent + " isn't waiting for an answer.";
  }

  // ---- The user's side

  #named(name: string): LivePlugin {
    const p = this.#live.get(name);
    if (!p) throw new Error(`No plugin ${name}.`);
    return p;
  }
  pick(name: string, action: string, by: string): string | null { return this.#named(name).pick(action, by); }
  toggle(name: string, on: boolean, by: string): void {
    this.#named(name).toggle(on, by);
    if (on) this.#off.delete(name); else this.#off.add(name);
  }
  list(): PluginInfo[] { return [...this.#live.values()].map(p => p.info()); }
  get idle(): boolean { return [...this.#live.values()].every(p => p.idle); }
  async awaitIdle(ms: number): Promise<boolean> {
    for (const until = SYSTEM.now() + ms; !this.idle; await sleep(SYSTEM, 10)) if (SYSTEM.now() > until) return false;
    return true;
  }
  /** Ends them all, those that a reload is starting too. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#live.values(), ...this.#trying].map(p => p.end()));
    await this.#reloads.run(() => {});
  }
}
export const plugins = (o?: PluginOptions): PluginsFactory => s => new PluginRunner(s, o).start();
