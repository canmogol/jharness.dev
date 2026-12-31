// Spec 197 (D-227): what a bubblewrap child's root holds on Linux. In place of a read-only view of /, the child gets an empty
// root with only these bound in, read-only: the system folders, the folders of the run's toolchain (its program, its PATH, paths
// in its environment and arguments), a few files in the home that tools read by themselves, and the folders the user's settings
// add. A Unix socket outside them isn't in the child's root, so it can't be reached however, whenever and wherever it was bound
// (F-08 to F-11). Spec 194's covers stay for the sockets inside them.
//
// A host link on the way to a folder is put back as a link, hop by hop, so a path through `current` or merged /usr's /bin works.
// Never bound: /, /tmp, the home or a folder above it, a folder above the session's temp folder. Under /tmp, the runtime folders,
// /dev, /proc and /sys other rules decide (specs 101, 194).
import { closeSync, constants, openSync, readlinkSync, readSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { REPLACED, resolved, sorted, TMP, underAny } from "./hostpaths.ts";
import { RUN } from "./hostsockets.ts";
import { NOT_CONFINED, type Confined } from "./policy.ts";

/** Bound when they exist; a link among them stays a link. */
export const SYSTEM = [
  "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/nix", "/gnu", "/var/lib/ca-certificates", "/var/run",
] as const;
/**
 * Read by tools by themselves, relative to the home: git's identity and ignores, rustup's toolchains (behind ~/.cargo/bin),
 * Python's user packages.
 */
const HOME_DEFAULTS = [".gitconfig", ".config/git", ".rustup", ".local/lib"];
/**
 * Folders other rules own: bubblewrap's own /dev and /proc, /sys bound whole, the private /tmp; and /run with the runtime
 * folders, which every child sees empty (spec 194).
 */
export const OWN: readonly string[] = [...REPLACED, TMP];
/** Links followed for one path at most, as the kernel's limit. */
const MAX_HOPS = 40;
/** Interpreters followed from a program's #! line, at most: a script run by a script's interpreter. */
const MAX_INTERPRETERS = 2;

/** How a path widens to what is bound. */
type Kind =
  /** The path itself, a folder or a file. */
  | "self"
  /** A program: its folder, and that folder's parent when it is bin (the toolchain's prefix). */
  | "program"
  /** A PATH entry: the folder, and its parent when it is bin. */
  | "path entry"
  /** An argument: a folder as it is, a file with its folder. */
  | "argument";

export interface Asked {
  /** The real user's home (children get it as HOME); never bound itself. */
  readonly home: string | null;
  /** The session's temp folder; nothing above it is bound. */
  readonly sessionTmp: string | null;
  /** The runtime folders every child sees empty (spec 194). */
  readonly runtime: readonly string[];
  /** What the user's settings add (processes.readable). */
  readonly readable?: readonly string[];
  /** The tool's own reads (spec 201). */
  readonly toolReads?: readonly string[];
  /** The program and its arguments, and the proxy bridge's when it starts the program. */
  readonly commands: readonly (readonly string[])[];
  /** The run's environment: each PATH entry, and each other value that is one absolute path. */
  readonly env?: Readonly<Record<string, string>>;
  readonly workspace?: string | null;
  /**
   * Only the host and the user are trusted: the argv entries and variables in here, which a trusted project's tool file or the
   * model chose, bring nothing in, nor does the #! line of a program in the workspace; what they name is seen only when it lies
   * in the workspace, a grant or a folder the root already holds, and otherwise a failed run names it in process.unlisted.
   */
  readonly confined?: Confined;
}

export class RootAllowlist {
  /**
   * @param folders the real folders and files bound read-only, each outside the others
   * @param links host links on the way to them, put back as links: where each is, and its target as written
   * @param readable those of `folders` that a processes.readable entry or a tool's own reads brought in, or that hold one; bound
   *   by descriptor where bubblewrap can (spec 201)
   * @param reads those of `readable` that a tool's own reads brought in, or that hold one: bound by descriptor or not at all
   */
  constructor(
    readonly folders: readonly string[], readonly links: ReadonlyMap<string, string> = new Map(),
    readonly readable: readonly string[] = [], readonly reads: readonly string[] = [],
  ) {}

  /** The allowlist for one run. */
  static of(o: Asked): RootAllowlist {
    const b = new Builder(o.home, o.sessionTmp, o.runtime), confined = o.confined ?? NOT_CONFINED, workspace = o.workspace ? resolved(o.workspace) : null;
    for (const s of SYSTEM) b.add(s, "self");
    if (o.home !== null) for (const d of HOME_DEFAULTS) b.add(P.resolve(o.home, d), "self");
    for (const r of o.readable ?? []) b.add(r, "self", [b.readable]);
    for (const r of o.toolReads ?? []) b.add(r, "self", [b.readable, b.reads]);
    for (const argv of o.commands) argv.forEach((a, i) => {
      if (!a.startsWith("/") || confined.args.includes(a)) return;
      if (i === 0) b.program(a, workspace);
      // A class path names several, separated by colons.
      else for (const part of a.split(":")) b.add(part, "argument");
    });
    for (const [name, v] of Object.entries(o.env ?? {}).sort(([x], [y]) => x < y ? -1 : 1)) {
      if (confined.env.includes(name)) continue;
      if (name === "PATH") for (const p of v.split(":")) b.add(p, "path entry");
      else if (v.startsWith("/") && !v.includes(":") && !v.includes(" ")) b.add(v, "self");
    }
    return b.build();
  }

  /** Whether p lies in a bound folder (or is a bound file). */
  shows(p: string): boolean { return underAny(p, this.folders); }

  /**
   * The bubblewrap arguments: each folder by `bind`, read-only, then each link; /sys read-only; the home as an empty folder when
   * nothing in it is bound, so it exists as it did.
   */
  args(home: string | null, bind = (f: string): string[] => ["--ro-bind", f, f]): string[] {
    const a = this.folders.flatMap(bind);
    for (const [at, target] of this.links) a.push("--symlink", target, at);
    a.push("--ro-bind", "/sys", "/sys");
    if (home !== null && home !== "/" && P.isAbsolute(home) && !this.shows(home)) a.push("--dir", home);
    return a;
  }
}

/** What stands after #! in a script's first line, or null. */
function firstLine(program: string): string | null {
  const head = Buffer.alloc(256);
  let n: number;
  try {
    const fd = openSync(program, constants.O_RDONLY | constants.O_NONBLOCK);
    try { n = readSync(fd, head, 0, head.length, null); }
    finally { closeSync(fd); }
  } catch { return null; }
  if (n < 3 || head.toString("latin1", 0, 2) !== "#!") return null;
  return head.toString("utf8", 2, n).split(/[\r\n]/, 1)[0]!.trim();
}
/** The absolute path a script's #! line starts with, or null. */
export function interpreter(program: string): string | null {
  const first = firstLine(program)?.split(/[ \t\v\f]/, 1)[0];
  return first?.startsWith("/") ? first : null;
}
/** The program that a script's #! line has env look for on PATH, such as npx's node, or null. */
export const soughtOnPath = (program: string): string | null =>
  /^\/usr\/bin\/env[ \t]+(?:-S[ \t]*)?([^\s/=-][^\s/=]*)(?!\S)/.exec(firstLine(program) ?? "")?.[1] ?? null;

class Builder {
  readonly #homes: string[] = [];
  /** JHarness's own folder, never bound, by whatever path or link. */
  readonly #forbidden: readonly string[];
  readonly #sessionTmp: string | null;
  readonly #own: readonly string[];
  readonly #folders = new Set<string>();
  readonly #links = new Map<string, string>();
  readonly readable = new Set<string>();
  readonly reads = new Set<string>();

  constructor(home: string | null, sessionTmp: string | null, runtime: readonly string[]) {
    if (home !== null) this.#homes.push(P.absolute(home), resolved(home));
    this.#forbidden = this.#homes.map(h => P.resolve(h, ".jharness"));
    this.#sessionTmp = sessionTmp === null ? null : resolved(sessionTmp);
    this.#own = [...OWN, RUN, ...runtime];
  }

  /**
   * A program: the folder it was started from, as a PATH entry, and where it really is (npm's bin/npm is a link into
   * lib/node_modules, and node sits next to the link); and the interpreter its #! line names, so a virtual environment's
   * bin/pytest brings the Python its bin/python leads to. Not when the program, followed through its links, lies in the
   * workspace: the repository chose its #! line.
   */
  program(a: string, workspace: string | null, depth = 0): void {
    const slash = a.lastIndexOf("/");
    if (slash > 0) this.add(a.slice(0, slash), "path entry");
    this.add(a, "program");
    if (depth >= MAX_INTERPRETERS || workspace !== null && [P.absolute(a), resolved(a)].some(p => P.startsWith(p, workspace))) return;
    const next = interpreter(a);
    if (next !== null) this.program(next, workspace, depth + 1);
  }

  /** Adds what p brings in, and notes the folder bound for it in `to`. */
  add(p: string, kind: Kind, to: readonly Set<string>[] = []): void {
    if (!P.isAbsolute(p)) return;
    let plain: string;
    try { plain = P.normalize(P.of(p)); }
    catch { return; } // not a path Bun can name
    const seen = new Map<string, string>(), real = walk(plain, seen);
    if (real === null) return;
    let bind: string | null = null;
    // Its own rule puts it there (a named path under /tmp, an emptied /run); a link on the way, such as /var/run, stays.
    if (!underAny(real, this.#own)) {
      bind = this.#widen(real, kind);
      if (bind === null || underAny(bind, this.#forbidden) || this.#forbidden.some(f => P.startsWith(f, bind!))) return;
    }
    for (const [at, target] of seen) this.#links.set(at, target);
    if (bind === null) return;
    this.#folders.add(bind);
    for (const s of to) s.add(bind);
  }

  /** What r, a real path, brings in; null when nothing may be bound for it. */
  #widen(r: string, kind: Kind): string | null {
    const dir = F.isRealDirectory(r), up = P.parent(r);
    const base = kind === "self" || kind === "path entry" || dir || kind === "argument" && this.#never(up) ? r : up;
    if (this.#never(base)) return kind === "program" && !this.#never(r) ? r : null;
    if ((kind === "program" || kind === "path entry") && P.fileName(base!) === "bin") {
      const prefix = P.parent(base!);
      if (!this.#never(prefix)) return prefix;
    }
    return base;
  }

  /** /, /tmp, the home and the folders above them, and the folders above the session's temp folder. */
  #never(x: string | null): boolean {
    return x === null || [TMP, ...this.#homes].some(h => P.startsWith(h, x)) || x !== this.#sessionTmp && this.#sessionTmp !== null && P.startsWith(this.#sessionTmp, x);
  }

  build(): RootAllowlist {
    const kept: string[] = [];
    for (const f of sorted(this.#folders)) if (!underAny(f, kept)) kept.push(f);
    const holding = (some: ReadonlySet<string>): string[] => kept.filter(f => [...some].some(r => P.startsWith(r, f)));
    return new RootAllowlist(kept, new Map([...this.#links].filter(([at]) => !underAny(at, kept) && !underAny(at, this.#own))),
      holding(this.readable), holding(this.reads));
  }
}

/**
 * p's real path, following each link on the way and noting where it is and what it says; null when the path doesn't exist or has
 * too many links.
 */
function walk(p: string, seen: Map<string, string>): string | null {
  const rest = P.names(p);
  let at = "/";
  for (let hops = 0, name = rest.shift(); name !== undefined; name = rest.shift()) {
    if (name === ".") continue;
    if (name === "..") {
      at = P.parent(at) ?? "/";
      continue;
    }
    const next = P.resolve(at, name);
    if (!F.isLink(next)) {
      if (!F.isThere(next)) return null;
      at = next;
      continue;
    }
    if (++hops > MAX_HOPS) return null;
    let target: string;
    try { target = P.of(readlinkSync(next)); }
    catch { return null; }
    if (!seen.has(next)) seen.set(next, target);
    rest.unshift(...P.names(target));
    if (P.isAbsolute(target)) at = "/";
  }
  return at;
}
