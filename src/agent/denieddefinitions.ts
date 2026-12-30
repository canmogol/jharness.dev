// Spec 220: the skills, commands, functions and agents that the deny list names. They don't load, the user sees why, and nothing the agent reads names them.
import { DenyList } from "../security/denylist.ts";
import { SHIPPED, type Line } from "../security/protectedfiles.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import type { LinkedFiles } from "../security/linkedfiles.ts";
import type { Kind, Loaded, Places, Scope } from "./extensionfiles.ts";
import { sorted } from "./javatext.ts";

/** What deny-listed links in the workspace lead to. */
interface Linked { readonly files: LinkedFiles; readonly workspace: string }
/**
 * Whose list names a definition. Only the user's own globs, and the built-in ones, are asked about the user's own definitions: a project, trusted or not, turns
 * off none of them (D-309). Its globs count for its own.
 */
export class DefinitionDeny {
  /** The user's own files.deny, that as a list, that with the lines of their files of protected files and what is fixed, and those lines alone. */
  readonly #settings: readonly string[];
  readonly #own: DenyList;
  #users!: DenyList;
  #lines!: DenyList;
  #reloads = 0;
  readonly #projects: DenyList | null;
  readonly #linked: Linked | null;
  /**
   * @param deny all globs of the settings; `projectDeny` those that only the project's file has; `lines` those of the user's files of protected files
   * @param linked what deny-listed links lead to (spec 254). It counts for the project's definitions alone, as the links are the project's
   */
  constructor({ deny, projectDeny = [], lines = SHIPPED }: { readonly deny: readonly string[]; readonly projectDeny?: readonly string[]; readonly lines?: readonly Line[] }, onSpent?: () => void, linked: Linked | null = null) {
    this.#linked = linked;
    this.#settings = deny.filter(g => !projectDeny.includes(g));
    this.#own = new DenyList(this.#settings, { builtIn: false });
    this.use(lines);
    this.#projects = projectDeny.length === 0 ? null : new DenyList(projectDeny, { builtIn: false, bounded: projectDeny, onSpent });
  }

  /** Puts other lines in force. */
  use(lines: readonly Line[]): void {
    this.#users = new DenyList(this.#settings, { lines });
    this.#lines = new DenyList([], { builtIn: false, lines });
    this.#reloads++;
  }

  /** Changes when a definition that was read may be hidden now, or a hidden one open. */
  get version(): string { return `\n${this.#reloads}${this.#linked === null ? "" : ` ${this.#linked.files.size} linked`}`; }
  /** Whether a deny-listed link leads to it. One that leads to all definitions of a kind turns none off, as a glob that names their folder doesn't. */
  #isLinked(kind: Kind, path: string): boolean {
    if (this.#linked === null) return false;
    const { files, workspace } = this.#linked, folder = P.resolve(workspace, ".jharness/" + kind), at = P.resolve(folder, path), over = files.over(at);
    return over !== null && over.path !== folder && P.startsWith(over.path, folder) && files.hides(at);
  }

  /**
   * Why a definition's file or folder doesn't load, or null when no list names it. One does by its path in the folder of its kind (reviewer,
   * reviewer/SKILL.md, deploy.md), and for a project's also by its path in the workspace (.jharness/skills/reviewer), where file calls refuse it too. A list
   * that names .jharness or the folder of a kind as a whole keeps the agent out of the files and turns no definition off. A glob anchored at the workspace's
   * top (/release) counts by the path in the workspace only. The user's own files have no path in a workspace.
   */
  *names(kind: Kind, scope: Scope, path: string): Generator<void, string | null> {
    const folder = ".jharness/" + kind, project = scope === "project";
    if (yield* this.#users.namesEntry(folder, path, project)) {
      if (yield* ALWAYS.namesEntry(folder, path, project)) return "is on the built-in deny list, so it doesn't load";
      const line = (yield* this.#lines.namesEntry(folder, path, project)) && !(yield* this.#own.namesEntry(folder, path, project))
        && [path, ...project ? [`${folder}/${path}`] : []].map(p => this.#lines.why(p)).find(w => w?.by === "line")?.line;
      return line ? `is on the deny list (line ${line.at} of ${line.file}), so it doesn't load` : of("~/.jharness/settings.json");
    }
    if (project && this.#projects && (yield* this.#projects.namesEntry(folder, path, true))) return of("the project's .jharness/settings.json");
    return project && this.#isLinked(kind, path) ? "is hidden like the files on the deny list, so it doesn't load" : null;
  }
  /**
   * The same for the definition that is the folder `name` of `base`'s, or for one of `files` that it has. For a change that writes `written` and removes the
   * others, the name alone of a file to write decides, whether there is one or not. One to remove counts when it is there, as it does for loading.
   */
  *namesFolder(kind: Kind, scope: Scope, base: string, name: string, files: readonly string[],
    written: Pick<ReadonlySet<string>, "has"> = new Set()): Generator<void, string | null> {
    const dir = P.resolve(base, `.jharness/${kind}/${name}`);
    let why = yield* this.names(kind, scope, name);
    for (const f of files) if (why === null && (written.has(f) || F.isThere(P.resolve(dir, f)))) why = yield* this.names(kind, scope, `${name}/${f}`);
    return why;
  }
  /** Whether a file inside a definition's folder is denied: by its path there, or for a project's in the workspace. */
  file(scope: Scope, path: string, inWorkspace: string): boolean {
    const lists = scope === "project" && this.#projects ? [this.#users, this.#projects] : [this.#users];
    return lists.some(l => scope === "project" ? l.deniedByEither(path, inWorkspace) : l.denied(path))
      || scope === "project" && this.#linked !== null && this.#linked.files.hides(P.resolve(this.#linked.workspace, inWorkspace));
  }
}
const ALWAYS = new DenyList([], { lines: [] }), of = (settings: string): string => `is on the deny list (files.deny in ${settings}), so it doesn't load`;
/** A list that names nothing but what the shipped one does. */
export const NO_MORE = new DefinitionDeny({ deny: [] });
/** Where definitions are, and the session's deny lists. */
export interface Definitions extends Places { readonly deny: DefinitionDeny }

/** Refuses to save or delete one, before anything of an existing one is read. */
export function refuse(denied: string | null, what: string, name: string): void {
  if (denied !== null) throw new Error(`the ${what} ${name} is on the deny list, so JHarness neither loads nor changes it; pick another name`);
}
/** Why some didn't load, by shown path, for the user: `errors`, which the agent reads too, and those the deny list names. */
export const allErrors = ({ errors, denied }: Omit<Loaded<unknown>, "found">): Map<string, string> => sorted(new Map([...errors, ...denied ?? []]));
