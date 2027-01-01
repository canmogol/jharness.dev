// Spec 268 (D-321): api.savePlugin. What is saved here runs at each event it names, with the api methods it lists, after one yes. So the question leaves nothing
// out: it has every line that the yes starts, says in words which rights are new, and writes out what can't be seen. A request is checked as loading would,
// plugin.js runs once with every api call refused, and what is written is what was shown, to the letter.
import { createHash } from "node:crypto";
import { from, writeIndented } from "../config/jsonread.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { HOST_TYPES } from "../events/eventtypes.ts";
import { Interrupted } from "../events/cancel.ts";
import { isObject, parse, utf8, write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { find } from "../host/api/files.ts";
import { EVERY_LINE, folded, kinds, rowsIn, UNCUT, unified, type LineKind } from "../host/diffs.ts";
import { asText } from "../net/jsonfields.ts";
import * as UserFiles from "../security/userfiles.ts";
import { ALWAYS, API } from "./agentdefinition.ts";
import type { Definitions } from "./denieddefinitions.ts";
import { CHANGED, defaultScope, folder, forChange, isFile, look, putAll, request, scopeOf, writable, type Scope } from "./extensionfiles.ts";
import { covers } from "./gates.ts";
import { cut, grouped } from "./javatext.ts";
import { FILES, load, manifest, MAX_PLUGINS, NAME, path, plain, sameFiles, tooLarge, wants, type Manifest, type Plugin } from "./pluginlibrary.ts";
import type { SessionPlugins, Started } from "./sessionparts.ts";

/**
 * The most rows of a question at 80 columns. tmux keeps 2,000 lines unless it is told otherwise, and the least of the usual terminals 1,000: what is above them is
 * gone before anyone has read it.
 */
export const MAX_ROWS = 1000;
const COLUMNS = 80;
const FIELDS = ["name", "manifest", "code", "oldText", "newText", "scope"], JSON_FILE = "plugin.json", CODE = "plugin.js";

/** Both files; null for one that isn't there. */
interface Texts { readonly json: string | null; readonly code: string | null }
/** A checked save. */
export interface Change {
  readonly name: string;
  readonly scope: Scope;
  readonly path: string;
  readonly summary: string;
  readonly diff: string;
  /** What else the question says, or "". */
  readonly note: string;
  readonly before: Texts;
  readonly after: { readonly json: string; readonly code: string };
  /** What starts then. */
  readonly plugin: Plugin;
  /** Of all that the question shows and of both files, before and after. */
  readonly fingerprint: string;
}
/** The question's detail. `told` stands for the summary in what the agent reads of a refusal: a summary of the user's own plugin says what is in its files. */
export const detail = ({ path, name, scope, diff, note, fingerprint }: Change): Fields =>
  ({ path, name, scope, diff, ...note !== "" && { note }, ...scope === "user" && { told: `save the plugin ${name} (${path})` }, fingerprint });

/**
 * Written out as \u{…}: controls, all that shows as nothing or reorders what shows, such as a zero-width space or a filler that can be a name in code, and what
 * looks like a space or like nothing and is none: other spaces, the blank of Braille, characters that no font has.
 */
const visible = (s: string): string =>
  s.replace(/(?![ \n\t])[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
/** Line ends of JavaScript that don't look like one, so that a comment goes on as code; and NUL, which no source has. */
const MISLEADING = /\r(?!\n)|[\u2028\u2029\0]/;
/** What begins or ends a comment, a template or a string over lines: a change of it can turn lines that it doesn't touch from text into code. */
const SPANS = /\/\*|\*\/|`|\$\{|\\$/;
/** Whether the change of the code, as a diff, has any of that; in a template over lines a brace does it too. */
function spans(diff: string, texts: readonly (string | null)[]): boolean {
  const all = diff.split("\n"), of = kinds(all), changed = all.filter((_, i) => of[i] === "added" || of[i] === "removed");
  return changed.some(l => SPANS.test(l)) || changed.some(l => /[{}]/.test(l)) && texts.some(t => t?.split("\n").some(l => (l.replace(/\\./g, "").split("`").length & 1) === 0));
}
/** How much the change is: "+12 and -3 lines". */
function size(diff: string): string {
  const all = kinds(diff.split("\n")), count = (k: LineKind): string => grouped(all.filter(x => x === k).length);
  return `+${count("added")} and -${count("removed")} lines`;
}

/** The most of an error that is shown. */
const MAX_ERROR = 500;
const TYPES = Object.keys(HOST_TYPES), MAX_TYPE = 100, MAX_EVENTS = 5;
/** Whether a plugin can name these events: types of the host's, prefixes of them, all, those that agents' code sends, and a plugin's own. */
const isEvent = (e: string): boolean => e === "*" || e === "custom.*" || TYPES.includes(e) || e.endsWith(".*") && TYPES.some(t => t.startsWith(e.slice(0, -1)))
  || e.length <= MAX_TYPE && /^plugin\.[a-z0-9][a-z0-9-]{0,39}(\.[A-Za-z0-9_-]+)*(\.\*|\.[A-Za-z0-9_-]+)$/.test(e);

/** The rights of `now` that `known` doesn't have, in words, or "": the methods last and all of them, as they are what the yes is about. */
function gains(known: Manifest | null, now: Manifest): string {
  const then = known === null ? "" : "then also ",
    tools = [...now.tools].filter(t => known === null || !covers(known.tools, t)).map(t => t === "tool" ? "tool (each one)" : t),
    // A prefix is covered by a shorter one, as the types that it stands for are.
    events = [...new Set(now.events)].filter(e => known === null || !wants(known, e)).sort((a, b) => a.length - b.length).map(e => e === "*" ? "* (all)" : e),
    more = events.length - MAX_EVENTS, named = events.slice(0, MAX_EVENTS).join(", ") + (more > 0 ? ` and ${more} more` : "");
  const said = [...events.length > 0 ? [`${then}gets the events ${named}`] : [], ...tools.length > 0 ? [`may ${then}call ${tools.join(", ")}`] : []];
  return said.length === 0 ? "" : ", which " + said.join(", and ");
}

export interface PluginStoreParts {
  readonly at: Definitions;
  /** The plugins that the user's settings never load. */
  readonly disabled: readonly string[];
  readonly plugins: () => SessionPlugins | null;
  /** Why no plugins load in this session, or null. */
  readonly off: string | null;
  /** Loads a plugin to see whether it does, and ends it; throws what is wrong. */
  readonly probe: (p: Plugin) => Promise<void>;
  /** The names of the tool definitions that there are. */
  readonly tools: () => Iterable<string>;
  /** The api methods an agent may call; null for all. */
  readonly toolsOf: (agent: string) => ReadonlySet<string> | null;
  readonly bus: EventBus;
  readonly origin: () => Origin;
}
export class PluginStore {
  constructor(private readonly p: PluginStoreParts) {}
  #folder(scope: Scope, name: string, create: boolean): Folder | null {
    const { home, workspace } = this.p.at;
    return forChange(scope === "user" ? home : workspace, [".jharness", "plugins", name], create);
  }

  /**
   * Checks a save request from `caller`; throws for a bad one.
   *
   * @param run whether plugin.js is run: not for a second check of the same files
   */
  async check(json: string | null, caller: string, run = true): Promise<Change> {
    const { at } = this.p, q = await request(json, '{name: "changes", oldText: "…", newText: "…"}', FIELDS, true), name = asText(q["name"]);
    if (!NAME.test(name)) throw new Error("\"name\" uses lower-case letters, digits and '-', at most 40 (it's the folder's name)");
    // The user's own too: a plugin that runs in every project isn't taken from an agent that works on files nobody vouched for.
    if (!at.trusted) throw new Error("this project isn't trusted, so the agent can't save plugins here");
    const denied = (scope: Scope): Promise<string | null> =>
      inSlices(at.deny.namesFolder("plugins", scope, scope === "user" ? at.home : at.workspace, name, Object.keys(FILES), new Set(Object.keys(FILES))));
    const scope = scopeOf(at, "plugins", asText(q["scope"], defaultScope(at, false, await denied("project") !== null,
      base => isFile(P.resolve(folder(base, "plugins"), `${name}/${JSON_FILE}`))))), shown = path({ scope, name });
    if (await denied(scope) !== null) throw new Error(`the plugin ${name} is on the deny list, so JHarness doesn't change it; pick another name`);

    const before = this.#there(scope, name), exists = before.json !== null || before.code !== null, after = await written(q, scope, before);
    if (after.json === before.json && after.code === before.code)
      throw new Error("nothing would change: the files are like this already (the user loads them with /plugins reload, if they don't run)");
    if (scope === "user") {
      const all = P.resolve(at.home, ".jharness/plugins"), dir = P.resolve(all, name);
      try { UserFiles.check([all, dir, ...Object.keys(FILES).map(f => P.resolve(dir, f))]); }
      catch (e) { throw new Error("the plugin wouldn't load: " + (e as Error).message, { cause: e }); }
    }
    // What is wrong with a text that the agent didn't give may quote it. In a file of the user's own the agent can't read that, so the user gets it.
    const own = (given: boolean): boolean => scope === "user" && !given, hold = (e: unknown, what: string): Error => {
      this.p.bus.publish(this.p.origin(), "session.log_notice", { notice: `Plugin ${name} (user), as the agent wanted to save it: ${cut((e as Error).message, MAX_ERROR)}` });
      return new Error(`the plugin wouldn't load with the ${what} that is there; its own error is shown to the user`);
    };
    let read: Manifest;
    try { read = this.#manifest(after.json, caller); }
    catch (e) { throw own(q["manifest"] != null) ? hold(e, JSON_FILE) : e; }
    const plugin: Plugin = { name, scope, ...after, manifest: read }, { other, full } = await this.#others(name);
    if (scope === "project" && other?.scope === "user") throw new Error("a plugin of the user's own has this name, so the project's wouldn't be used; pick another name");
    if (full) throw new Error(`at most ${MAX_PLUGINS} plugins load, and there are as many already`);
    try {
      checkCode(after.code);
      if (run) await this.p.probe(plugin);
    } catch (e) {
      if (e instanceof Interrupted) throw e;
      throw own(q["code"] != null) ? hold(e, CODE) : new Error("the plugin wouldn't load: " + (e as Error).message, { cause: e });
    }

    // What the user has running already needs no second look. Anything else starts with this yes, so every line of it shows and each right counts as new. And
    // every line shows where the change may give lines around it another meaning.
    const live = this.p.plugins()?.running(name) ?? null, known = live !== null && before.json !== null && before.code !== null
      && sameFiles(live, { ...plugin, json: before.json, code: before.code });
    const plain = await unified(shown + CODE, before.code, after.code, undefined, UNCUT), wide = known && spans(plain, [before.code, after.code]),
      extent = known && !wide ? UNCUT : EVERY_LINE;
    const whole = await unified(shown + JSON_FILE, before.json, after.json, undefined, extent) + await unified(shown + CODE, before.code, after.code, undefined, extent),
      diff = visible(folded(whole));
    const summary = `${exists ? "replace" : "save"} the plugin ${name} (${shown})${scope === "user" ? " for every project" : ""}${
      scope === "user" && other?.scope === "project" ? ", in place of this project's own plugin of that name" : ""}, ${size(whole)}${gains(known ? live.manifest : null, read)}`,
      note = exists && !known ? "These files don't run as they are on the disk now. A yes starts all of them, so every line is shown."
        : wide ? "The change touches what begins or ends a comment, a template or a string over lines, so lines that stay as they are can mean something else. Every line is shown." : "";
    const rows = [diff, summary, note].reduce((n, t) => n + rowsIn(t, COLUMNS), 0);
    if (rows > MAX_ROWS) throw new Error(`the change is too long to show the user whole${scope === "user" ? "" : ` (${grouped(rows)} rows; the limit is ${grouped(MAX_ROWS)})`}. ` +
      (wide ? "It touches what begins or ends a comment, a template or a string over lines, so every line of the plugin has to show. Leave those as they are, or ask the user to make this change"
        : known ? scope === "user" ? "Save a shorter plugin.js, or ask the user to make this change" : 'Make it in several smaller ones, each with "oldText" and "newText"'
        : exists ? "Ask the user to type /plugins reload, as every line has to show while the files don't run as they are; then make several smaller changes"
        : 'Save a shorter plugin.js, then add to it with "oldText" and "newText"'));
    return { name, scope, path: shown, summary, diff, note, before, after, plugin,
      fingerprint: createHash("sha256").update(write([scope, name, summary, note, diff, before, after])).digest("hex") };
  }
  #there(scope: Scope, name: string): Texts {
    using dir = this.#folder(scope, name, false);
    return texts(dir);
  }
  /** plugin.json as the loader reads it, and stricter: its words go into the question, so it names only what there is. */
  #manifest(json: string, caller: string): Manifest {
    if (utf8(json).length > FILES[JSON_FILE]) throw new Error(tooLarge(JSON_FILE));
    const read = manifest(json), tools = new Set(this.p.tools());
    const method = [...read.tools].find(t => t.startsWith("tool:") ? !tools.has(t.slice(5)) : !API.includes(t)), event = read.events.find(e => !isEvent(e));
    if (method !== undefined) throw new Error(method.startsWith("tool:") ? `plugin.json: there is no tool ${write(method.slice(5))}; api.tools() lists them` : `plugin.json: there is no api method ${write(method)}`);
    if (event !== undefined) throw new Error(`plugin.json: there is no event type ${write(event)}; name one such as turn.completed, a prefix such as file.*, agent.* or custom.*, or * for all`);
    const mine = this.p.toolsOf(caller), wider = mine === null ? [] : [...read.tools].filter(t => !ALWAYS.includes(t) && !covers(mine, t)).sort();
    if (wider.length > 0) throw new Error("a plugin can't use api methods you can't: " + wider.join(", "));
    return read;
  }
  /** The plugin that loads under this name now, and whether there is no room for one more. */
  async #others(name: string): Promise<{ readonly other: Plugin | undefined; readonly full: boolean }> {
    const { at, disabled } = this.p;
    if (disabled.includes(name)) return { other: undefined, full: false };
    const { found } = await load(at, disabled), other = found.get(name);
    return { other, full: other === undefined && found.size >= MAX_PLUGINS };
  }

  /** After the user's yes: writes the files, starts this plugin with these texts, and says what happened, as JSON. */
  async apply({ name, scope, path, before, after, plugin }: Change): Promise<string> {
    const change = before.json === null && before.code === null ? "saved" : "replaced", made = this.#made(scope, name);
    try {
      using dir = this.#folder(scope, name, true)!;
      // Once more, right before the write and with no wait between them.
      const now = texts(dir);
      if (now.json !== before.json || now.code !== before.code) throw new Error(CHANGED);
      const was: Readonly<Record<string, string | null>> = { [JSON_FILE]: before.json, [CODE]: before.code };
      // plugin.json is away first and back last: without it nothing loads, so no old code ever has new rights.
      putAll(dir, new Map([[JSON_FILE, after.json], [CODE, after.code]].filter((f): f is [string, string] => was[f[0]!] !== f[1])));
    } catch (e) {
      if (made) this.#unmake(scope, name);
      throw e;
    }
    this.p.bus.publish(this.p.origin(), "plugins.saved", { name, scope, change });
    return write({ plugin: name, change, path, ...await this.#start(plugin) });
  }
  /** Whether the write makes the plugin's folder. */
  #made(scope: Scope, name: string): boolean { using dir = this.#folder(scope, name, false); return dir === null; }
  /** Takes the folder away again, unless somebody put something into it. */
  #unmake(scope: Scope, name: string): void {
    try {
      using above = forChange(scope === "user" ? this.p.at.home : this.p.at.workspace, [".jharness", "plugins"], false);
      above?.deleteFolder(name);
    } catch { /* the reason why nothing was written says more */ }
  }
  async #start(plugin: Plugin): Promise<Started> {
    const plugins = this.p.plugins();
    if (plugins === null) return { state: "not loaded", error: this.p.off ?? "plugins are off for this session" };
    if (this.p.disabled.includes(plugin.name)) return { state: "not loaded", error: 'it is in "plugins": {"disabled": [...]} in the user\'s settings' };
    return plugins.reloadOne(plugin, "savePlugin");
  }
}

/** Refuses code whose lines aren't what they look like, or that is too long. */
function checkCode(code: string): void {
  if (utf8(code).length > FILES[CODE]) throw new Error(tooLarge(CODE));
  const bad = MISLEADING.exec(code);
  if (bad) throw new Error(`plugin.js has the character ${visible(bad[0])} in line ${code.slice(0, bad.index).split("\n").length}, which the user couldn't see for what it is; `
    + "write it as an escape in a string, or leave it out");
}
/** What is there now. A file that can't be read whole can't be shown either, so it isn't replaced. */
function texts(dir: Folder | null): Texts {
  const one = (f: keyof typeof FILES): string | null => {
    if (dir === null || look(dir, f) === null) return null;
    try { return plain(dir, f); }
    catch (e) { throw new Error(`the ${f} that is there can't be shown, so the user has to remove it first: ${(e as Error).message}`, { cause: e }); }
  };
  return { json: one(JSON_FILE), code: one(CODE) };
}
/** Both files after the change; what the request leaves out stays. */
async function written(q: Fields, scope: Scope, before: Texts): Promise<{ json: string; code: string }> {
  const given = (k: string): string | null => {
    const v = q[k] ?? null;
    if (v !== null && typeof v !== "string") throw new Error(`"${k}" must be a string`);
    return v === null ? null : writable(k, v);
  };
  const whole = q["manifest"] ?? null, all = given("code"), old = given("oldText"), fresh = given("newText");
  if (whole === null && all === null && old === null && fresh === null) throw new Error('give "manifest", "code", or "oldText" and "newText"');
  let { json, code } = before;
  if (whole !== null) {
    if (!isObject(whole)) throw new Error('"manifest" is the whole plugin.json, an object such as {description: "…", events: ["turn.completed"], tools: []}');
    if (json === null || !means(json, whole)) json = writable("manifest", writeIndented(from(whole))) + "\n";
  }
  if (all !== null) {
    if (old !== null || fresh !== null) throw new Error('give either "code", the whole plugin.js, or "oldText" and "newText"');
    if (P.isBlank(all)) throw new Error('"code" is the whole plugin.js');
    code = all.endsWith("\n") ? all : all + "\n";
  } else if (old !== null || fresh !== null) {
    if (old === null || old === "" || fresh === null) throw new Error('a replacement needs a non-empty "oldText" and a "newText"');
    // The agent can't read those, and the answers would tell what is in them.
    if (scope === "user") throw new Error('"oldText" works for the project\'s plugins; for one of the user\'s own give the whole "code"');
    if (code === null) throw new Error("there is no plugin.js to replace text in; give \"code\"");
    const { first, count } = await inSlices(find(code, old));
    if (count !== 1) throw new Error(count === 0 ? "oldText was not found in plugin.js" : `oldText occurs ${count} times in plugin.js; include more context so it occurs once`);
    code = code.slice(0, first) + fresh + code.slice(first + old.length);
  }
  if (json === null || code === null) throw new Error(json === null && code === null || before.json === null && before.code === null
    ? 'a new plugin needs "manifest" and "code"' : `the plugin has no ${json === null ? 'plugin.json; give "manifest"' : 'plugin.js; give "code"'} too`);
  return { json, code };
}
/** Whether plugin.json says the same already, however it is laid out. */
function means(json: string, manifest: Fields): boolean {
  try { return write(parse(json)) === write(manifest); }
  catch { return false; }
}
