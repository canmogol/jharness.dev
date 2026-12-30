// Spec 082: read-only mounts changed during a session. /mount and /unmount (the user) and api.requestMount (the model, after the user's yes) change the
// session's file policy at once and save the change in the project's settings (a trusted project) or the user's; the model is told in its next message.
import * as ProjectFolder from "../config/projectfolder.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import * as F from "../events/files.ts";
import { type Exact, parsing, write } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { readText } from "../events/readtext.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import type { FilePolicy } from "../security/filepolicy.ts";
import { userHome } from "../process/hostpaths.ts";
import { forChange, look, put, text, type Places } from "./extensionfiles.ts";

/** Where a mount lives: the project's settings, the user's, or only this session. */
export type Scope = "project" | "user" | "session";
/** One mount and where it is saved. */
export interface Mount { readonly path: string; readonly scope: Scope }
/** What `add` did: the scope the mount got, and the words for the user or the model. */
export interface Added { readonly scope: Scope; readonly said: string }
export const WHERE: Readonly<Record<Scope, string>> = {
  project: "saved in .jharness/settings.json", user: "saved in ~/.jharness/settings.json for every project", session: "for this session",
};
const FILE = "settings.json", MAX_BYTES = ProjectFolder.MAX_FILE_BYTES;
/** The most mounts of one settings file that `list` looks at: each is asked of the disk. */
const MAX_LISTED = 1000;

/**
 * Why a folder is never mounted, by /mount, by api.requestMount or by files.mounts in the settings (D-115): it is the whole file system, or a home or a folder
 * that holds one; null when it is neither. Both the session's home and the user's own count, by each path that macOS shows them at, and where one of these very
 * folders is mounted a second time. A folder that only holds such a second mount isn't noticed.
 * @param real the folder's real path
 */
export function tooWide(real: string, home: string): string | null {
  if (real === "/") return "/ is the whole file system; mount the folders the agent needs instead";
  for (const h of [home, userHome()]) {
    const at = RealPath.orAbsolute(h), holding: string[] = [];
    for (let up: string | null = at; up !== null; up = P.parent(up)) holding.push(up);
    if (RealPath.bothNames(at).some(n => P.startsWith(n, real)) || holding.includes(new RealPath.Places(holding).by(real) ?? ""))
      return real + " holds your home folder; mount a project folder inside it instead";
  }
  return null;
}

export class MountStore {
  readonly #home: string;
  readonly #workspace: string;
  readonly #trusted: boolean;
  /** For `add` and `remove`, which change the policy and then files. */
  readonly #changes = new Mutex();
  /** @param note tells the model with its next message */
  constructor({ home, workspace, trusted }: Places, private readonly files: FilePolicy, private readonly bus: EventBus, private readonly origin: () => Origin,
    private readonly note: (text: string) => void) {
    [this.#home, this.#workspace, this.#trusted] = [home, workspace, trusted];
  }

  /**
   * The scope a mount is saved in when none is asked for: the project's settings when trusted, or the user's in the home folder; else this session, as when the
   * project's settings are a link, which a project could bring.
   */
  defaultScope(): Scope {
    if (!this.#trusted || this.#linked()) return "session";
    return ProjectFolder.savesToUsers(this.#home, this.#workspace, FILE) ? "user" : "project";
  }
  /** Whether the project's settings file loads as its own: it isn't the user's, nor behind a link. */
  #projectHasOwn(): boolean { return this.#trusted && ProjectFolder.loads(this.#home, this.#workspace, FILE); }
  /** Whether the project's settings file or its folder is a link, so nothing is saved there. */
  #linked(): boolean { return ProjectFolder.linkOf(this.#workspace, FILE) !== null; }
  /** Why a mount lasts only this session by default, to tell the user; null when it is saved. */
  notSavedWhy(): string | null {
    return !this.#trusted ? "This project isn't trusted" : this.#linked() ? "This project's .jharness/settings.json is behind a link" : null;
  }

  /** The session's mounts and where each is saved. */
  async list(): Promise<Mount[]> {
    const user = await saved(this.#home), project = this.#projectHasOwn() ? await saved(this.#workspace) : [];
    return this.files.mounts.map(path => ({ path, scope: project.includes(path) ? "project" : user.includes(path) ? "user" : "session" }));
  }

  /**
   * Checks a folder to mount and gives its real path; an Error says why not. A mount is an absolute folder that exists, outside the workspace, not /, not the
   * home folder or above it, and not ~/.jharness.
   */
  check(path: string | null): string {
    if (path === null || P.isBlank(path)) throw new Error("give the folder's absolute path");
    const raw = P.of(this.#homely(path));
    if (!P.isAbsolute(raw)) throw new Error(path + " must be an absolute path");
    if (RealPath.reserved(raw)) throw new Error(path + " starts with a name macOS keeps for itself; give the folder's plain path");
    if (!F.isDirectory(raw)) throw new Error(path + " is not a folder");
    let real: string, home: string, workspace: string, wide: string | null;
    try { [real, home, workspace] = [RealPath.of(raw), RealPath.of(this.#home), RealPath.of(this.#workspace)]; wide = tooWide(real, this.#home); }
    catch (e) { throw new Error(`can't read ${path}: ${(e as Error).message}`); }
    if (wide !== null) throw new Error(wide);
    if (P.startsWith(real, workspace)) throw new Error(real + " is in the workspace, which the agent can already read");
    if (P.startsWith(real, P.resolve(home, ".jharness"))) throw new Error(real + " is JHarness's own folder");
    // Spec 212 (D-248): nor one in or holding any JHarness folder (the user's too, ignoring case, through links).
    const own = this.files.jharnessFolder(real, true), credential = this.files.credential(real, false);
    if (own !== null) throw new Error(`${real}${this.files.jharnessFolder(real, false) !== null ? " is in" : " holds"} JHarness's own folder ${own}, which ` +
      `the agent can't read`);
    if (credential !== null) throw new Error(`${real} is in ${credential}, a credential file or folder JHarness hides from the agent and every process`);
    return real;
  }
  #homely(path: string): string {
    const p = P.strip(path);
    return p === "~" || p.startsWith("~/") ? this.#home + p.slice(1) : p;
  }

  /**
   * Adds a mount now and saves it in `scope`, and only there. When it can't be saved there, it lasts this session and the words say why: the folder is
   * readable, and nothing is saved for more projects than the user agreed to.
   */
  add(real: string, scope: Scope, by: "user" | "agent"): Promise<Added> {
    return this.#changes.run(async () => {
      if (scope === "project" && !this.#trusted) throw new Error("this project isn't trusted, so its settings can't add mounts; use --user or --session");
      const added = this.files.addMount(real);
      let why = "";
      if (scope !== "session") {
        try {
          if (scope === "project" && this.defaultScope() === "user") throw new Error("the project's settings are now the ones for every project");
          await save(scope === "user" ? this.#home : this.#workspace, real, true);
        } catch (e) {
          why = "; it wasn't saved: " + (e as Error).message;
          scope = "session";
        }
      }
      if (!added && scope === "session") return { scope, said: `${real} is already mounted${why === "" ? "." : why}` };
      this.#changed(real, scope, "added", by);
      this.note(`[${by === "user" ? "The user" : "With the user's yes, you"} mounted ${real} read-only: read files there by their absolute path.]`);
      return { scope, said: `Mounted ${real} read-only${scope === "session" ? " " : ", "}${WHERE[scope]}${why === "" ? "." : why}` };
    });
  }
  /** Removes a mount now and from the settings that hold it; says what happened. */
  remove(path: string, by: "user" | "agent"): Promise<string> {
    return this.#changes.run(async () => {
      const real = this.#resolve(path), removed = this.files.removeMount(real), project = this.#projectHasOwn() && await save(this.#workspace, real, false);
      const user = await save(this.#home, real, false), from = [...project ? [".jharness/settings.json"] : [], ...user ? ["~/.jharness/settings.json"] : []];
      if (!removed && from.length === 0) throw new Error(path + " isn't mounted");
      this.#changed(real, project ? user ? "project,user" : "project" : user ? "user" : "session", "removed", by);
      this.note(`[The user unmounted ${real}: its files can't be read any more.]`);
      return `Unmounted ${real}${from.length === 0 ? "" : "; removed from " + from.join(" and ")}.`;
    });
  }
  #changed(path: string, scope: string, change: string, by: string): void { this.bus.publish(this.origin(), "files.mount_changed",
    { path, scope, change, by }); }
  #resolve(path: string): string {
    const raw = P.of(this.#homely(path));
    try { return RealPath.of(raw); }
    catch { return P.absolute(raw); }
  }
}

const parse = (t: string): Promise<Exact> => inSlices(parsing(t));
/** The settings below `base`, as text, or null when there are none. */
function settings(base: string): string | null {
  using dir = forChange(base, [".jharness"], false);
  return dir && look(dir, FILE) && text(dir, FILE, MAX_BYTES, { irregular: FILE + " isn't a regular file", large: `it is larger than ${MAX_BYTES >> 20} MB` });
}
const field = (v: Exact | undefined, name: string): Exact | undefined => v instanceof Map ? v.get(name) : undefined;
const asPath = (v: Exact): string => typeof v === "string" ? v : write(v);
/** The mounts a settings file lists, as real paths; none when it can't be read. */
async function saved(base: string): Promise<string[]> {
  const file = P.resolve(base, ".jharness/" + FILE), out: string[] = [];
  try {
    if (!F.isFile(file)) return out;
    // The user's own may be a link, or lie behind one.
    const list = field(field(await parse(readText(file, { limit: MAX_BYTES })), "files"), "mounts");
    await inSlices((function* () {
      for (const m of Array.isArray(list) ? list.slice(0, MAX_LISTED) : []) {
        yield;
        const p = P.of(asPath(m));
        try { out.push(RealPath.of(p)); }
        catch { out.push(p); }
      }
    })());
  } catch { /* unreadable settings were reported at the start */ }
  return out;
}
/** Adds or removes a mount in the settings file below `base`, keeping every other setting, in one step. Says whether the file changed. */
async function save(base: string, real: string, add: boolean): Promise<boolean> {
  const file = P.resolve(base, ".jharness/" + FILE);
  if (ProjectFolder.link(file) !== null) throw new Error(file + " is a link; JHarness doesn't write through it");
  const before = settings(base);
  if (before === null && !add) return false;
  let root: Exact = new Map();
  if (before !== null) {
    try { root = await parse(before); }
    catch (e) { throw new Error(`${file} isn't valid JSON, so it wasn't changed: ${(e as Error).message}`); }
    if (!(root instanceof Map)) throw new Error(`${file} isn't valid JSON, so it wasn't changed: expected a JSON object`);
  }
  const top = root, had = top.get("files"), files = had instanceof Map ? had : new Map<string, Exact>(), list = files.get("mounts"),
    mounts = Array.isArray(list) ? list : [];
  const others = await inSlices((function* () {
    const out: Exact[] = [];
    for (const m of mounts) {
      yield;
      if (!same(asPath(m), real)) out.push(m);
    }
    return out;
  })());
  const left = !add ? others : others.length < mounts.length ? mounts : [...mounts, real];
  if (left.length === mounts.length) return false;
  top.set("files", files.set("mounts", left));
  const after = await inSlices(indented(top));
  if (settings(base) !== before) throw new Error(file + " changed meanwhile");
  using dir = forChange(base, [".jharness"], true)!;
  put(dir, FILE, after + "\n", 0o600);
  return true;
}
/** A value as the original writes a settings file: a line for each key, lists on one. */
function* indented(v: Exact, indent = ""): Generator<void, string> {
  yield;
  const parts: string[] = [], deeper = indent + "  ";
  if (Array.isArray(v)) {
    for (const x of v) parts.push(yield* indented(x, indent));
    return parts.length === 0 ? "[ ]" : `[ ${parts.join(", ")} ]`;
  }
  if (!(v instanceof Map)) return write(v);
  for (const [k, x] of v) parts.push(`${deeper}${write(k)} : ${yield* indented(x, deeper)}`);
  return parts.length === 0 ? "{ }" : `{\n${parts.join(",\n")}\n${indent}}`;
}
function same(entry: string, real: string): boolean {
  try {
    const p = P.of(entry);
    if (p === real) return true;
    return RealPath.of(p) === real;
  } catch { return false; }
}
