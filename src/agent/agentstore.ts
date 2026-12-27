// Spec 080: api.customAgents, api.saveAgent and api.deleteAgent. A request is checked as loading would, so the user is asked only about an agent that loads;
// every change is a config change, always asked. An agent can only narrow: its tools can't be wider than the saving agent's own.
import { ConfigError } from "../config/check.ts";
import { from, writeIndented, type Node } from "../config/jsonread.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { code } from "../events/safefs.ts";
import { asText } from "../net/jsonfields.ts";
import * as Agents from "./agentdefinition.ts";
import { refuse, type Definitions } from "./denieddefinitions.ts";
import { defaultScope, folder, forChange, isFile, look, put, removeIfThere, request, scopeOf, shown, toShow, writable, type Scope } from "./extensionfiles.ts";

const FIELDS = ["name", "description", "prompt", "helpers", "model", "tools", "maxSteps", "mode", "scope"];

/** A checked change. */
export interface Change {
  readonly name: string;
  readonly scope: Scope;
  /** The new files; empty for a delete. */
  readonly files: ReadonlyMap<string, string>;
  /** What the question shows. */
  readonly text: string;
  readonly summary: string;
  readonly path: string;
}
/** The question's detail. */
export const detail = ({ path, name, scope, text }: Change): Fields => ({ path, name, scope, text });
/** Files as a question shows them, one after the other. */
export const together = (files: Iterable<readonly [string, string]>): string => P.strip([...files].map(([f, t]) => `${f}:\n${P.strip(t)}\n\n`).join(""));

export class AgentStore {
  /**
   * @param knownModel whether a model profile has the name
   * @param toolsOf the api methods an agent may call, by agent name; null for all
   */
  constructor(private readonly at: Definitions, private readonly knownModel: (name: string) => boolean,
    private readonly toolsOf: (agent: string) => ReadonlySet<string> | null,
    private readonly bus: EventBus, private readonly origin: () => Origin) {}
  #base(scope: Scope): string { return scope === "user" ? this.at.home : this.at.workspace; }

  /** api.customAgents(). */
  async list(): Promise<string> {
    const { home, workspace, trusted, deny } = this.at, agents: Fields[] = [], errors: Fields[] = [];
    // Of those that the deny list names only the user's list tells.
    const all = (await Agents.find(home, workspace, trusted, deny)).filter(f => f.denied === null);
    const read = await Agents.readAll(all.filter(f => !f.ignored));
    for (const f of all) {
      const path = `${shown(f.source, "agents")}${f.name}/`, d = f.ignored ? null : read.shift()!;
      if (d === null || d instanceof ConfigError) errors.push({ path, error: d?.message ?? "ignored: the project isn't trusted" });
      else agents.push({
        name: d.name, scope: d.source, description: d.description, model: d.model, tools: d.tools && [...d.tools].sort(), maxSteps: d.maxSteps, mode: d.mode,
          path,
        prompt: d.prompt !== null, helpers: d.helpers !== null,
      });
    }
    for (const [path, error] of await Agents.notListed(home, workspace, trusted)) errors.push({ path, error });
    return write({ agents, errors });
  }

  /** Checks a save or delete request from `caller`; throws for a bad one. */
  async check(json: string | null, remove: boolean, caller: string): Promise<Change> {
    const q = await request(json, remove ? '{name: "reviewer"}' : '{name: "reviewer", description: "…", prompt: "…"}', remove ? ["name", "scope"] : FIELDS,
      true), name = asText(q["name"]);
    if (!Agents.NAME.test(name)) throw new Error("\"name\" uses lower-case letters, digits and '-', at most 40 (it's the folder's name)");
    const names = [".jharness", "agents", name];
    const there = (base: string): boolean => isFile(P.resolve(folder(base, "agents"), name + "/agent.json"));
    // An agent always has an agent.json, so its name decides for a delete too.
    const denied = (scope: Scope, written: readonly string[] = []): Promise<string | null> =>
      inSlices(this.at.deny.namesFolder("agents", scope, this.#base(scope), name, Agents.FILES, new Set([...written, "agent.json"])));
    const scope = scopeOf(this.at, "agents", asText(q["scope"], defaultScope(this.at, remove, await denied("project") !== null, there))),
      path = `${shown(scope, "agents")}${name}/`, files = remove ? new Map<string, string>() : filesOf(q);
    refuse(await denied(scope, [...files.keys()]), "agent", name);
    using dir = forChange(this.#base(scope), names, false);
    const exists = dir !== null && (look(dir, "agent.json")?.isFile ?? false);
    if (remove) {
      if (!exists) throw new Error(`there is no ${"scope" in q ? scope + " " : ""}agent ${name}`);
      const texts = Agents.FILES.flatMap(f => { const t = toShow(dir!, f); return t === null ? [] : [[f, t] as const]; });
      return { name, scope, files, text: together(texts), summary: `delete the agent ${name} (${path})`, path };
    }
    const def = this.#asLoaded(name, scope, files), mine = this.toolsOf(caller);
    if (def.model !== null && !this.knownModel(def.model)) throw new Error(`"model" ${def.model} isn't a model profile; api.models() lists them`);
    if (mine !== null) {
      if (def.tools === null) throw new Error(`you may use only some api methods, so the agent must list its "tools", within yours: ` +
        `${[...mine].sort().join(", ")}`);
      const wider = [...def.tools].filter(t => t !== "readContext" && t !== "help" && !mine.has(t)).sort();
      if (wider.length > 0) throw new Error("an agent can't use api methods you can't: " + wider.join(", "));
    }
    return { name, scope, files, text: together(files), summary: `${exists ? "replace" : "save"} the agent ${name} (${path})`, path };
  }
  #asLoaded(name: string, source: Scope, files: ReadonlyMap<string, string>): Agents.AgentDefinition {
    const file = (f: string): string | null => {
      const t = files.get(f) ?? null;
      if (t !== null && Buffer.byteLength(t) > Agents.MAX_FILE_BYTES) throw new ConfigError(`${shown(source, "agents")}${name}/${f}: larger than ` +
        `${Agents.MAX_FILE_BYTES / 1024} KB`);
      return t;
    };
    try {
      const json = files.get("agent.json")!;
      if (Buffer.byteLength(json) > Agents.MAX_JSON_BYTES) throw new ConfigError(`agent.json: larger than ${Agents.MAX_JSON_BYTES / 1024} KB`);
      return Agents.define({ name, source, dir: P.resolve(folder(this.#base(source), "agents"), name) }, json, () => file("prompt.md"),
        () => file("helpers.js"));
    } catch (e) { throw e instanceof ConfigError ? new Error("the agent wouldn't load: " + e.message) : e; }
  }

  /** After the user's yes: writes or removes the files, and says what happened, as JSON. */
  apply(c: Change): string {
    const { name, scope, path } = c, names = [".jharness", "agents", name], remove = c.files.size === 0;
    using dir = forChange(this.#base(scope), names, !remove);
    if (dir === null) throw new Error(`there is no agent ${name}`);
    const change = remove ? "deleted" : look(dir, "agent.json") ? "replaced" : "saved";
    for (const f of Agents.FILES) {
      const t = c.files.get(f);
      if (t === undefined) removeIfThere(dir, f);
      else put(dir, f, t);
    }
    if (remove) {
      using above = forChange(this.#base(scope), names.slice(0, -1), false);
      try { above?.deleteFolder(name); }
      catch (e) { if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(code(e))) throw e; } // the user keeps other files there
    }
    this.bus.publish(this.origin(), "agent.changed", { name, scope, change });
    return write({ agent: name, change, path });
  }
}
/** The agent's files from the request: agent.json always, the others when given. */
function filesOf(q: Fields): Map<string, string> {
  if (typeof q["description"] !== "string") throw new Error('"description" says what the agent is for, in 1 to 200 characters');
  const given = (k: string): string | undefined => {
    const v = q[k] ?? undefined;
    if (v !== undefined && typeof v !== "string") throw new Error(`"${k}" must be a string`);
    return v;
  };
  const a: Record<string, unknown> = { description: q["description"], model: given("model"), mode: given("mode"), tools: q["tools"] ?? undefined,
    maxSteps: q["maxSteps"] ?? undefined };
  const files = new Map([["agent.json", writable("description", writeIndented(from(a) as Node)) + "\n"]]);
  for (const [k, f] of [["prompt", "prompt.md"], ["helpers", "helpers.js"]] as const) {
    const t = given(k);
    if (t !== undefined && !P.isBlank(t)) files.set(f, writable(k, t.endsWith("\n") ? t : t + "\n"));
  }
  return files;
}
