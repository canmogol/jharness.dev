// Spec 122: api.saveSkill. A request is checked as loading would, then asked as a config change that shows the whole skill: no mode or saved rule skips the
// question. The request is SKILL.md and helpers.js; other files in the folder stay as they are. Project skills are saved only in a trusted project.
import type { EventBus, Origin } from "../events/bus.ts";
import { utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asText } from "../net/jsonfields.ts";
import { detail, together } from "./agentstore.ts";
import { refuse, type Definitions } from "./denieddefinitions.ts";
import { defaultScope, folder, forChange, isFile, look, notOther, put, removeIfThere, request, scopeOf, writable, type Scope } from "./extensionfiles.ts";
import * as Skills from "./skilllibrary.ts";

export { detail };
/** A checked save. */
export interface Change {
  readonly name: string;
  readonly scope: Scope;
  /** The files to write; helpers.js is absent to remove it. */
  readonly files: ReadonlyMap<string, string>;
  /** What the question shows. */
  readonly text: string;
  readonly summary: string;
  readonly path: string;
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
      files.set("helpers.js", helpers.endsWith("\n") ? helpers : helpers + "\n");
    }
    refuse(await this.#denied(scope, name, files), "skill", name);
    using dir = this.#folder(scope, name, false);
    const exists = dir !== null && (look(dir, "SKILL.md")?.isFile ?? false), removes = exists && !files.has("helpers.js") && look(dir, "helpers.js") !== null,
      path = Skills.path({ scope, name });
    return { name, scope, files, text: P.strip(together(files) + (removes ? "\n\nhelpers.js: removed" : "")),
      summary: `${exists ? "replace" : "save"} the skill ${name} (${path})`, path };
  }

  /** After the user's yes: writes the files, and says what happened, as JSON. */
  apply({ name, scope, files, path }: Change): string {
    using dir = this.#folder(scope, name, true)!;
    const change = look(dir, "SKILL.md") ? "replaced" : "saved";
    notOther(dir, "SKILL.md");
    for (const f of Skills.FILES) {
      const t = files.get(f);
      if (t !== undefined) put(dir, f, t);
      else if (look(dir, f)?.isLink) throw new Error(f + " is a link; JHarness doesn't change it");
      else removeIfThere(dir, f);
    }
    this.bus.publish(this.origin(), "skill.changed", { name, scope, change });
    return write({ skill: name, change, path });
  }
}
