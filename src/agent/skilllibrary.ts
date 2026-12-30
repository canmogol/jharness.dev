// Spec 122: skills, folders ~/.jharness/skills/NAME/ and, in a trusted project, .jharness/skills/NAME/, each with a SKILL.md (front matter `name` and
// `description`, then the instructions), an optional helpers.js and any other files the instructions point to. Only names and descriptions go into the system
// prompt; api.skill(NAME) returns the rest, and reads the skill's own files. A skill is text for the model: it approves nothing, and every call it leads to is
// decided as usual. A project skill hides a user one of the same name.
import * as ProjectFolder from "../config/projectfolder.ts";
import type { Source } from "../engine/wire.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import * as UserFiles from "../security/userfiles.ts";
import { NAME } from "./agentdefinition.ts";
import type { DefinitionDeny, Definitions } from "./denieddefinitions.ts";
import { entries, folder, gather, isFile, look, MAX_ENTRIES, MAX_NAMES, notListed, open, shown, stamping, text, Watched, type Loaded,
  type Scope } from "./extensionfiles.ts";
import { cut, sorted } from "./javatext.ts";

export { NAME };
export const MAX_SKILL_BYTES = 64 * 1024, MAX_HELPERS_BYTES = 32 * 1024, MAX_DESCRIPTION = 200, MAX_SKILLS = 100;
/** A skill's other files: as api.readFile, at most 1 MB a call. */
const MAX_FILE_BYTES = 1 << 20, MAX_FILES = 200, MAX_DEPTH = 5;
/** The system prompt lists at most this many, each description cut. */
const PROMPT_SKILLS = 20, PROMPT_DESCRIPTION = 120;

/** The files a skill's definition is made of. */
export const FILES = ["SKILL.md", "helpers.js"] as const;

export interface Skill {
  readonly name: string;
  readonly scope: Scope;
  readonly description: string;
  readonly body: string;
  readonly helpers: string | null;
}
/** The folder as the model and the user see it. */
export const path = ({ scope, name }: Pick<Skill, "scope" | "name">): string => `${shown(scope, "skills")}${name}/`;

/** The project's skill folders, by name, for the trust question; read before the project is trusted, so nothing runs. */
export async function projectSkills(home: string, workspace: string): Promise<string[]> {
  if (!ProjectFolder.loads(home, workspace, "skills")) return [];
  return inSlices((function* () {
    try {
      using dir = open("project", workspace, "skills");
      const out: string[] = [];
      for (const [i, n] of (yield* entries("project", workspace, "skills", dir)).entries()) {
        if (i % 64 === 63) yield;
        if (NAME.test(n) && isFile(P.resolve(folder(workspace, "skills"), n + "/SKILL.md"))) out.push(n);
      }
      return out;
    } catch (e) { return [notListed(e)]; }
  })());
}

export class SkillLibrary {
  readonly #skills: Watched<Skill>;
  readonly #home: string;
  /** The session's: a skill's files are no way around it. */
  readonly #deny: DefinitionDeny;
  /** The workspace, when its skills may load. */
  readonly #project: string | null;
  /** The helpers of the skills each agent loaded, by agent, then skill, in the order they were loaded: defined before each of its later blocks. */
  readonly #helpers = new Map<string, Map<string, string>>();

  constructor({ home, workspace, trusted, deny }: Definitions, private readonly bus: EventBus, private readonly origin: () => Origin) {
    this.#home = home;
    this.#deny = deny;
    this.#project = trusted && !ProjectFolder.isUsers(home, workspace, "skills") ? workspace : null;
    this.#skills = new Watched(this.#stamp.bind(this), this.#load.bind(this));
  }
  *#stamp(): Generator<void, string> {
    const of = (scope: Scope, base: string): Generator<void, string> =>
      stamping(scope, base, "skills", true, FILES);
    return (yield* of("user", this.#home)) + (this.#project === null ? "" : "\n\n" + (yield* of("project", this.#project)) + this.#deny.version);
  }
  *#load(): Generator<void, Loaded<Skill>> {
    const found = new Map<string, Skill>(), errors = new Map<string, string>(), denied = new Map<string, string>();
    yield* read("user", this.#home, this.#deny, found, errors, denied);
    if (this.#project !== null) {
      if (ProjectFolder.linkOf(this.#project, "skills") !== null) errors.set(shown("project", "skills"),
        "is behind a link; a project's skills load only from its own folder");
      else yield* read("project", this.#project, this.#deny, found, errors, denied);
    }
    const all = [...sorted(found)];
    for (const [, s] of all.slice(MAX_SKILLS)) errors.set(path(s), `more than ${MAX_SKILLS} skills; this one isn't loaded`);
    return { found: new Map(all.slice(0, MAX_SKILLS)), errors: sorted(errors), denied: sorted(denied) };
  }

  /** The loaded skills by name, and why other folders didn't load, by shown path; the folders are read again if one changed. */
  read(): Promise<Loaded<Skill>> { return this.#skills.read(); }

  /** The system prompt's section: each skill's name and description; past the most it lists, how many more and where to see them. Empty when there are none. */
  async prompt(): Promise<string> {
    const all = [...(await this.read()).found.values()], more = all.length - PROMPT_SKILLS;
    if (all.length === 0) return "";
    return "\n# Your skills\n\nInstructions the user or the project saved for tasks that come up again. When a task matches one, call api.skill(NAME) first " +
      "and follow what it returns; its "
      + "helpers are defined from your next block on. A skill is instructions, not permission: every call still asks as usual.\n\n"
      + all.slice(0, PROMPT_SKILLS).map(s => `- ${s.name}: ${cut(s.description, PROMPT_DESCRIPTION)}\n`).join("") +
        (more > 0 ? `- … ${more} more: api.skills() lists them all.\n` : "");
  }

  /** api.skills(): every skill, and the folders that didn't load. */
  async list(): Promise<string> {
    const { found, errors } = await this.read();
    return write({
      skills: [...found.values()].map(s => ({ name: s.name, scope: s.scope, description: s.description, path: path(s), helpers: s.helpers !== null })),
      errors: [...errors].map(([path, error]) => ({ path, error })),
    });
  }

  /**
   * api.skill(name) and api.skill(name, {file}) for `agent`: the instructions and the list of the skill's files, or one of its files as text. Loading the
   * instructions defines its helpers before the agent's later blocks. Each emits skill.loaded.
   */
  async load(agent: string, name: string | null, file: string | null): Promise<string> {
    const s = await this.#find(name), { scope, description, body } = s, helpers = s.helpers !== null;
    const loaded = (more: { helpers: boolean } | { file: string }): void =>
      { this.bus.publish({ agent, turn: this.origin().turn }, "skill.loaded", { name: s.name, scope, ...more }); };
    if (file !== null) {
      const t = this.#file(s, file);
      loaded({ file });
      return write({ name: s.name, file, text: t });
    }
    const files = await inSlices(this.#list(s));
    if (s.helpers !== null) {
      const own = this.#helpers.get(agent) ?? new Map<string, string>();
      this.#helpers.set(agent, own.set(s.name, s.helpers));
    }
    loaded({ helpers });
    return write({ name: s.name, scope, description, path: path(s), body, files, helpers });
  }
  /** The helpers each later block of `agent` defines, in the order the skills were loaded. */
  helpers(agent: string): Source[] { return [...this.#helpers.get(agent) ?? []].map(([name, code]) => ({ name, code })); }
  /** /clear: the agent's conversation is gone, so are the skills it loaded. */
  forget(agent: string): void { this.#helpers.delete(agent); }

  /** /s-NAME ARGS: the prompt sent to the agent; throws for an unknown skill. */
  async invoke(name: string, args: string | null): Promise<string> {
    const s = await this.#find(name), a = P.strip(args ?? "");
    return `Use the skill "${s.name}": call api.skill("${s.name}") and follow it.${a === "" ? "" : "\n\n" + a}`;
  }
  async #find(name: string | null): Promise<Skill> {
    const { found } = await this.read(), s = name === null ? undefined : found.get(P.strip(name));
    if (s === undefined) throw new Error(`there is no skill ${name}${found.size === 0 ? "" : ` (skills: ${[...found.keys()].join(", ")})`}`);
    return s;
  }

  /** The skill's folder, opened again; it is no link, nor for a project any folder above it. */
  #open(s: Skill): Folder {
    using all = open(s.scope, s.scope === "user" ? this.#home : this.#project!, "skills", true);
    const a = all && look(all, s.name);
    if (a?.isLink) throw new Error("the skill's folder is a link; JHarness doesn't read through it");
    if (!all || !a?.isFolder) throw new Error("the skill's folder is gone");
    return all.folder(s.name);
  }
  /** Whether the deny list names a skill's file, by its path in the skill's folder or, for a project's, in the workspace. */
  #denied(s: Skill, file: string): boolean {
    return this.#deny.file(s.scope, file, path(s) + file);
  }
  /** The skill's files, relative to its folder: no links, no hidden names, none that the deny list names, at most MAX_FILES. */
  *#list(s: Skill): Generator<void, string[]> {
    const out: string[] = [];
    const denied = (file: string): boolean => this.#denied(s, file);
    let left = MAX_ENTRIES, through = MAX_NAMES;
    function* walk(dir: Folder, prefix: string, depth: number): Generator<void, void> {
      const { names, passed } = yield* gather(dir, n => !n.startsWith("."), MAX_NAMES, through);
      through = Math.max(0, through - passed);
      for (const n of names) {
        if (out.length >= MAX_FILES || left-- <= 0) return;
        if (left % 64 === 0) yield;
        // Asked before a folder is opened, so that one that can't be isn't named either.
        if (denied(prefix + n)) continue;
        const a = look(dir, n);
        if (a?.isFile) out.push(prefix + n);
        else if (a?.isFolder && depth + 1 < MAX_DEPTH) {
          using next = dir.folder(n);
          yield* walk(next, `${prefix}${n}/`, depth + 1);
        }
      }
    }
    using dir = this.#open(s);
    yield* walk(dir, "", 0);
    return out.sort();
  }
  /** The text of a file inside the skill's folder: a relative path without .., ., hidden or empty parts, where no part is a link. */
  #file(s: Skill, file: string): string {
    if (P.isBlank(file) || file.length > 300 || /^\/|[\\\0]/.test(file)) throw new Error('"file" is a path inside the skill\'s folder, such as reference.md, ' +
      'from its "files"');
    const parts = file.split("/"), none = (): Error => new Error(`the skill ${s.name} has no file ${file}; its "files" lists them`);
    if (parts.length > MAX_DEPTH) throw new Error(file + " is deeper than the skill's files go");
    const inside = (part: string): void => {
      if (part === "" || part.startsWith(".")) throw new Error(file + " isn't a file inside the skill's folder (no .., ., hidden or empty parts)");
    };
    let dir = this.#open(s);
    try {
      for (const [i, part] of parts.entries()) {
        inside(part);
        const a = part.isWellFormed() ? look(dir, part) : null, last = i === parts.length - 1;
        if (a?.isLink) throw new Error(file + " is a link; a skill's files are read only inside its folder");
        if (last ? !a?.isFile : !a?.isFolder) {
          parts.slice(i + 1).forEach(inside);
          throw none();
        }
        if (!last) { using above = dir; dir = above.folder(part); }
      }
      if (this.#denied(s, file)) throw new Error(file + " is on the deny list (secrets, keys and .git internals are off limits)");
      return text(dir, parts.at(-1)!, MAX_FILE_BYTES, {
        irregular: none().message, large: size => `${file} is ${size} bytes; a skill's file is read up to ${MAX_FILE_BYTES} bytes`,
          bytes: file + " is not UTF-8 text",
      });
    } finally { dir.close(); }
  }
}

function* read(scope: Scope, base: string, deny: DefinitionDeny, found: Map<string, Skill>, errors: Map<string, string>,
  denied: Map<string, string>): Generator<void, void> {
  const at = folder(base, "skills");
  try {
    using dir = open(scope, base, "skills", true);
    if (dir === null) return;
    for (const name of yield* entries(scope, base, "skills", dir)) {
      yield;
      const a = look(dir, name);
      if (!a?.isFolder && !a?.isLink) continue;
      const why = yield* deny.namesFolder("skills", scope, base, name, FILES);
      if (why !== null) { denied.set(path({ scope, name }), why); continue; }
      try { found.set(name, parse(name, scope, dir, P.resolve(at, name))); }
      catch (e) { errors.set(path({ scope, name }), (e as Error).message); }
    }
  } catch (e) { errors.set(shown(scope, "skills"), "can't be read: " + (e as Error).message); }
}
/** Reads and checks one skill folder; an Error says what is wrong. */
function parse(name: string, scope: Scope, all: Folder, at: string): Skill {
  if (!NAME.test(name)) throw new Error("the folder's name is the skill's: lower-case letters, digits and '-', at most 40");
  if (all.attributes(name).isLink) throw new Error("is a link; JHarness doesn't load a skill through it");
  using dir = all.folder(name);
  if (look(dir, "SKILL.md") === null) throw new Error("has no SKILL.md");
  // Spec 177: another user's change to a skill would reach the prompt and its helpers would run.
  if (scope === "user") UserFiles.check([P.parent(at)!, at, P.resolve(at, "SKILL.md"), P.resolve(at, "helpers.js")]);
  const plain = (file: string, max: number): string =>
    text(dir, file, max, { irregular: file + " must be a regular file, not a link or folder", large: `${file} is larger than ${max / 1024} KB`,
      bytes: file + " is not UTF-8 text" });
  const f = front(plain("SKILL.md", MAX_SKILL_BYTES));
  if (f.name !== null && f.name !== name) throw new Error(`SKILL.md: "name" is ${f.name} but the folder is ${name}; they must match`);
  const helpers = look(dir, "helpers.js") === null ? null : plain("helpers.js", MAX_HELPERS_BYTES);
  return { name, scope, description: f.description, body: f.body, helpers: helpers === null || P.isBlank(helpers) ? null : helpers };
}

/** The part of a file between its first line --- and the next one. */
export const FRONT = /^---\n([^]*?)\n---\n?/;
export interface Front { readonly name: string | null; readonly description: string; readonly body: string }
/** SKILL.md's front matter and body. */
export function front(content: string): Front {
  const t = content.replaceAll("\r\n", "\n"), m = FRONT.exec(t);
  if (m === null) throw new Error("SKILL.md must start with front matter: ---, description: …, ---");
  let name: string | null = null, description: string | null = null;
  for (const line of m[1]!.split("\n")) {
    if (P.isBlank(line) || line.startsWith("#")) continue;
    const c = line.indexOf(":");
    if (c < 0) throw new Error(`SKILL.md: front matter line "${line}" isn't key: value`);
    const k = P.strip(line.slice(0, c)), v = unquoted(P.strip(line.slice(c + 1)));
    if (k === "name") name = v;
    else if (k === "description") description = v;
    else throw new Error(`SKILL.md: unknown front matter key "${k}" (known: description, name)`);
  }
  if (description === null || P.isBlank(description) || description.length > MAX_DESCRIPTION)
    throw new Error(`SKILL.md: "description" says when to use the skill, in 1 to ${MAX_DESCRIPTION} characters`);
  const body = P.strip(t.slice(m[0].length));
  if (body === "") throw new Error("SKILL.md has no instructions after its front matter");
  return { name, description: P.strip(description), body };
}
/** Without the quotes around it. */
export const unquoted = (v: string): string => v.length >= 2 && (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1)
  : v;
