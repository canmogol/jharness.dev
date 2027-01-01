// Spec 268 (D-321): api.savePlugin. What is saved here runs at each event it names, with the api methods it lists, after one yes. So the question leaves nothing
// out: it has every line that the yes starts, says in words which rights are new, and writes out what can't be seen. A request is checked as loading would,
// plugin.js runs once with every api call refused, and what is written is what was shown, to the letter.
import { createHash } from "node:crypto";
import { from, writeIndented } from "../config/jsonread.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { isObject, parse, utf8, write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { find } from "../host/api/files.ts";
import { EVERY_LINE, UNCUT, unified } from "../host/diffs.ts";
import { asText } from "../net/jsonfields.ts";
import * as UserFiles from "../security/userfiles.ts";
import { ALWAYS } from "./agentdefinition.ts";
import type { Definitions } from "./denieddefinitions.ts";
import { CHANGED, defaultScope, folder, forChange, isFile, look, putAll, request, scopeOf, writable, type Scope } from "./extensionfiles.ts";
import { covers } from "./gates.ts";
import { grouped } from "./javatext.ts";
import { FILES, load, manifest, MAX_PLUGINS, NAME, path, plain, sameFiles, tooLarge, wants, type Manifest, type Plugin } from "./pluginlibrary.ts";
import type { SessionPlugins, Started } from "./sessionparts.ts";

/** The longest diff that a question shows whole, in the terminal and in the browser. */
export const MAX_DIFF = 190_000;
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
  readonly text: string;
  readonly before: Texts;
  readonly after: { readonly json: string; readonly code: string };
  /** Of all that the question shows and of both files, before and after. */
  readonly fingerprint: string;
}
/** The question's detail. */
export const detail = ({ path, name, scope, diff, text, fingerprint }: Change): Fields =>
  ({ path, name, scope, diff, ...text !== "" && { text }, fingerprint });

/** Written out as \u{…}: controls, and all that shows as nothing or reorders what shows, such as a zero-width space or a filler that can be a name in code. */
const visible = (s: string): string =>
  s.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
/** Line ends of JavaScript that don't look like one, so that a comment goes on as code; and NUL, which no source has. */
const MISLEADING = /\r(?!\n)|[\u2028\u2029\0]/;

/** The rights of `now` that `known` doesn't have, in words: ", which may then also call git, and then also gets the events file.*"; "" for none. */
function gains(known: Manifest | null, now: Manifest): string {
  const then = known === null ? "" : "then also ",
    tools = [...now.tools].filter(t => known === null || !covers(known.tools, t)).map(t => t === "tool" ? "tool (each one)" : t),
    // A prefix is covered by a shorter one, as the types that it stands for are.
    events = [...new Set(now.events)].filter(e => known === null || !wants(known, e)).map(e => e === "*" ? "* (all)" : e);
  const said = [...tools.length > 0 ? [`may ${then}call ${tools.join(", ")}`] : [], ...events.length > 0 ? [`${then}gets the events ${events.join(", ")}`] : []];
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
    const plugin = await this.#loads({ name, scope, ...after }, caller);
    if (run) try { await this.p.probe(plugin); }
    catch (e) { throw new Error("the plugin wouldn't load: " + (e as Error).message, { cause: e }); }

    // What the user has running already needs no second look. Anything else starts with this yes, so every line of it shows and each right counts as new.
    const live = this.p.plugins()?.running(name) ?? null, known = live !== null && before.json !== null && before.code !== null
      && sameFiles(live, { ...plugin, json: before.json, code: before.code }), extent = known ? UNCUT : EVERY_LINE;
    const diff = visible(await unified(shown + JSON_FILE, before.json, after.json, undefined, extent) + await unified(shown + CODE, before.code, after.code, undefined, extent));
    if (diff.length > MAX_DIFF) throw new Error(`the change is too long to show the user whole (${grouped(diff.length)} characters; the limit is ${grouped(MAX_DIFF)}). ` +
      (known ? 'Make it in several smaller ones, each with "oldText" and "newText"'
        : exists ? 'Ask the user to type /plugins reload, as it has every line while the files don\'t run as they are; then make several smaller changes with "oldText" and "newText"'
        : 'Save a shorter plugin.js, then add to it with "oldText" and "newText"'));
    const summary = `${exists ? "replace" : "save"} the plugin ${name} (${shown})${scope === "user" ? " for every project" : ""}${gains(known ? live.manifest : null, plugin.manifest)}`,
      text = exists && !known ? "These files don't run as they are on the disk now. A yes starts all of them, so every line is shown." : "";
    return { name, scope, path: shown, summary, diff, text, before, after,
      fingerprint: createHash("sha256").update(write([scope, name, summary, text, diff, before, after])).digest("hex") };
  }
  #there(scope: Scope, name: string): Texts {
    using dir = this.#folder(scope, name, false);
    return texts(dir);
  }
  /** The plugin as the loader would take it. */
  async #loads({ name, scope, json, code }: { readonly name: string; readonly scope: Scope; readonly json: string; readonly code: string }, caller: string): Promise<Plugin> {
    for (const [f, t] of [[JSON_FILE, json], [CODE, code]] as const) if (utf8(t).length > FILES[f]) throw new Error(tooLarge(f));
    const bad = MISLEADING.exec(code);
    if (bad) throw new Error(`plugin.js has the character ${visible(bad[0])} in line ${code.slice(0, bad.index).split("\n").length}, which the user couldn't see for what it is; `
      + "write it as an escape in a string, or leave it out");
    const read = manifest(json), mine = this.p.toolsOf(caller), wider = mine === null ? [] : [...read.tools].filter(t => !ALWAYS.includes(t) && !covers(mine, t)).sort();
    if (wider.length > 0) throw new Error("a plugin can't use api methods you can't: " + wider.join(", "));
    const { at, disabled } = this.p;
    if (!disabled.includes(name)) {
      const { found } = await load(at, disabled), other = found.get(name);
      if (scope === "project" && other?.scope === "user") throw new Error("a plugin of the user's own has this name, so the project's wouldn't be used; pick another name");
      if (other === undefined && found.size >= MAX_PLUGINS) throw new Error(`at most ${MAX_PLUGINS} plugins load, and there are as many already`);
    }
    return { name, scope, json, code, manifest: read };
  }

  /** After the user's yes: writes the files, loads this plugin anew, and says what happened, as JSON. */
  async apply({ name, scope, path, before, after }: Change): Promise<string> {
    const change = before.json === null && before.code === null ? "saved" : "replaced";
    {
      using dir = this.#folder(scope, name, true)!;
      // Once more, right before the write and with no wait between them.
      const now = texts(dir);
      if (now.json !== before.json || now.code !== before.code) throw new Error(CHANGED);
      const was = new Map([[CODE, before.code], [JSON_FILE, before.json]]);
      // The code first: should all end in the middle, no old code has new rights, and a new plugin without its plugin.json doesn't load.
      putAll(dir, new Map([[CODE, after.code], [JSON_FILE, after.json]].filter((f): f is [string, string] => was.get(f[0]!) !== f[1])), was);
    }
    this.p.bus.publish(this.p.origin(), "plugins.saved", { name, scope, change });
    return write({ plugin: name, change, path, ...await this.#start(name) });
  }
  async #start(name: string): Promise<Started> {
    const plugins = this.p.plugins();
    if (plugins === null) return { state: "not loaded", error: this.p.off ?? "plugins are off for this session" };
    if (this.p.disabled.includes(name)) return { state: "not loaded", error: 'it is in "plugins": {"disabled": [...]} in the user\'s settings' };
    return plugins.reloadOne(name, "savePlugin");
  }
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
