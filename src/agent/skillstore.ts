// Spec 122: api.saveSkill. A request is checked as loading would, then asked as a config change that shows the whole skill: no mode or saved rule skips the
// question. The request is SKILL.md and helpers.js; other files in the folder stay as they are. Project skills are saved only in a trusted project.
import type { EventBus, Origin } from "../events/bus.ts";
import { utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asText } from "../net/jsonfields.ts";
import { together } from "./agentstore.ts";
import { ask, checkCode, HIDES, hidesUsers, unchanged, type Asked } from "./askedchange.ts";
import { refuse, type Definitions } from "./denieddefinitions.ts";
import { defaultScope, folder, forChange, isFile, look, putAll, request, scopeOf, was, writable, type Scope, type Was } from "./extensionfiles.ts";
import * as Skills from "./skilllibrary.ts";

/** A checked save. */
export interface Change extends Asked {
  readonly name: string;
  readonly scope: Scope;
  /** The files after it; null for helpers.js that goes. */
  readonly files: ReadonlyMap<string, string | null>;
  /** The whole skill as one text, for hooks. */
  readonly text: string;
  /** What is done to what. */
  readonly what: string;
  readonly path: string;
  readonly before: ReadonlyMap<string, Was>;
}

export class SkillStore {
  constructor(private readonly at: Definitions, private readonly bus: EventBus, private readonly origin: () => Origin) {}
  #base(scope: Scope): string { return scope === "user" ? this.at.home : this.at.workspace; }
  #folder(scope: Scope, name: string, create: boolean) { return forChange(this.#base(scope), [".jharness", "skills", name], create); }
  #denied(scope: Scope, name: string, written: Pick<ReadonlySet<string>, "has">): Promise<string | null> {
    return inSlices(this.at.deny.namesFolder("skills", scope, this.#base(scope), name, Skills.FILES, written));
  }

  /** Checks a save request; throws for a bad one. */
  async check(json: string | null): Promise<Change> {
    const q = await request(json, '{name: "release-notes", description: "…", body: "…"}', ["name", "description", "body", "helpers", "scope"], true),
      name = asText(q["name"]);
    if (!Skills.NAME.test(name)) throw new Error("\"name\" uses lower-case letters, digits and '-', at most 40 (it's the folder's name)");
    const scope = scopeOf(this.at, "skills", asText(q["scope"], defaultScope(this.at, false, await this.#denied("project", name, new Set(["SKILL.md"])) !== null,
      base => isFile(P.resolve(folder(base, "skills"), name + "/SKILL.md")))));
    const given = (k: string): string => {
      const v = q[k] ?? "";
      if (typeof v !== "string") throw new Error(`"${k}" must be a string`);
      return writable(k, v);
    };
    const [description, body, helpers] = [P.strip(given("description")), P.strip(given("body")), given("helpers")];
    if (description === "" || description.length > Skills.MAX_DESCRIPTION || description.includes("\n"))
      throw new Error(`"description" says when to use the skill, in one line of 1 to ${Skills.MAX_DESCRIPTION} characters`);
    if (body === "") throw new Error('"body" holds the skill\'s instructions, as Markdown');
    const md = `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`, files = new Map([["SKILL.md", md]]);
    if (utf8(md).length > Skills.MAX_SKILL_BYTES) throw new Error(`SKILL.md would be larger than ${Skills.MAX_SKILL_BYTES / 1024} KB`);
    let read: Skills.Front;
    try { read = Skills.front(md); }
    catch (e) { throw new Error("the skill wouldn't load: " + (e as Error).message); }
    if (read.description !== description) throw new Error('"description" doesn\'t read back the same; leave out the quotes around it');
    if (!P.isBlank(helpers)) {
      if (utf8(helpers).length > Skills.MAX_HELPERS_BYTES) throw new Error(`"helpers" is larger than ${Skills.MAX_HELPERS_BYTES / 1024} KB`);
      checkCode("helpers.js", helpers);
      files.set("helpers.js", helpers.endsWith("\n") ? helpers : helpers + "\n");
    }
    refuse(await this.#denied(scope, name, files), "skill", name);
    using dir = this.#folder(scope, name, false);
    const before = new Map(Skills.FILES.map(f => [f as string, was(dir, f)])), exists = dir !== null && look(dir, "SKILL.md") !== null, removes = exists && !files.has("helpers.js") && look(dir, "helpers.js") !== null,
      path = Skills.path({ scope, name }), what = `${exists ? "replace" : "save"} the skill ${name} (${path})`;
    const all = new Map(Skills.FILES.map(f => [f as string, files.get(f) ?? null])), hides = !exists && scope === "project"
      && await hidesUsers(this.at, "skills", [[name + "/SKILL.md", () => this.#denied("user", name, new Set())]]);
    const then = `${hides ? HIDES : ""}, which agents follow for a task that it fits${files.has("helpers.js") ? ", and whose helpers.js runs in their blocks" : ""}`;
    return { name, scope, files: all, text: P.strip(together(files) + (removes ? "\n\nhelpers.js: removed" : "")), what, path, before,
      ...await ask([...all].map(([f, after]) => ({ path: path + f, before: before.get(f)!, after })), what, then, scope) };
  }

  /** After the user's yes: writes the files, and says what happened, as JSON. */
  apply({ name, scope, files, path, before }: Change): string {
    using dir = this.#folder(scope, name, true)!;
    const change = look(dir, "SKILL.md") ? "replaced" : "saved";
    unchanged(f => was(dir, f), before);
    putAll(dir, files);
    this.bus.publish(this.origin(), "skill.changed", { name, scope, change });
    return write({ skill: name, change, path });
  }
}
