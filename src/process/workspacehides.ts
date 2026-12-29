// What the deny list hides of the workspace from one run (spec 177), found by walking it: `hide`, the files and folders the
// run can't read, and `readOnly`, those a tool's reads globs give back to it. A denied folder is one entry. .git, which builds
// and git read, is left out, and so is what a real node_modules or target folder holds (D-249). No link is followed; a denied
// link hides the file it leads to. One to the workspace, to a folder above it or to the system's programs hides nothing: no run
// would have anything left to work on or with.
//
// Two rules hold whatever files.deny and reads say: another deny glob never shows a file that was hidden without it, and a
// reads glob never shows what the home's hidden list holds.
import { closeSync, constants, lstatSync, openSync, readdirSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { BUILD_FOLDERS, DenyList } from "../security/denylist.ts";
import { linkFreeBelow, realOrAbsolute, TMP, underAny } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { MAX_HIDDEN_FILES, type Policy } from "./policy.ts";

export interface WorkspaceHides { readonly hide: readonly string[]; readonly readOnly: readonly string[] }

/** What the walk does with a folder. */
type Folder =
  /** Not denied: each entry in it is decided on its own. */
  | "open"
  /** Not looked into: .git, or a build folder the deny list doesn't name. */
  | "left alone"
  /** Hidden whole. */
  | "hidden"
  /** Given back whole, as files.deny names it as written. */
  | "given back"
  /**
   * Given back, and each entry in it still decided on its own: only the wider reading of a glob such as a/vault/ denies it
   * (D-255), and before that reading its secrets were hidden from the tool.
   */
  | "given back without secrets";

/** Whether x or a folder above it is one of these. */
export function atOrUnder(x: string, any: ReadonlySet<string>): boolean {
  for (let up: string | null = x; up !== null; up = P.parent(up)) if (any.has(up)) return true;
  return false;
}
const isBuild = (path: string): boolean => BUILD_FOLDERS.includes(P.fileName(path) ?? "");
const isGit = (path: string): boolean => P.fileName(path) === ".git";
const message = (e: unknown): string => (e as Error).message;

const unnameable = (path: string, why: string): OperationException => new OperationException(`${path} ${why}, and its name isn't valid Unicode,`
  + " so the OS sandbox can't hide it and nothing runs. Rename it, or move it out of the workspace");
/** Where a link leads, asked and answered in bytes; null when that is nowhere. Refuses a place that no rule can name. */
function target(link: Buffer, rel: string): string | null {
  // On macOS a link through /.nofollow and the like opens nothing, but it names a file to hide all the same.
  for (let at = link.toString(), hops = 0; process.platform === "darwin" && F.isLink(at) && hops < 40; hops++) {
    at = P.normalize(P.resolve(P.parent(at)!, readlinkSync(at)));
    if (RealPath.reserved(at)) throw new OperationException(`the OS sandbox can't hide where the deny-listed link ${rel} leads: ${new RealPath.Reserved(at).message}`);
  }
  let real: Buffer;
  try { real = realpathSync.native(link, "buffer"); }
  catch { return null; }
  const s = real.toString();
  if (!Buffer.from(s).equals(real)) throw unnameable(s, `is where the deny-listed link ${rel} leads`);
  return s;
}

/**
 * Where the system's programs lie, with what they load: without one of these nothing starts. A link to one, or to what holds it, is no secret's; what lies in one
 * may well be: NixOS keeps a project's own files in its store, and macOS all of the user's below /System/Volumes/Data. So nothing in them is spared, nor is
 * /usr/local, /etc or /opt, which a deny list may mean.
 */
const programs = (): string[] => ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", ...process.platform === "darwin"
  ? ["/dev", "/System/Library", "/System/Cryptexes", "/System/Volumes/Preboot"]
  : ["/lib", "/lib32", "/lib64", "/libx32", "/usr/lib32", "/usr/lib64", "/nix/store", "/gnu/store",
    // Debian's and Ubuntu's libraries, the loader among them.
    ...["x86_64", "aarch64"].map(m => `/usr/lib/${m}-linux-gnu`)]].flatMap(d => [d, realOrAbsolute(d)]);

class Walk {
  readonly #ws: string;
  readonly #tmp: string;
  readonly #deny: DenyList;
  /** The deny globs as written, without the wider reading. */
  readonly #asWritten: DenyList;
  readonly #reads: DenyList;
  readonly #homeHidden: string[];
  readonly #homeBack: readonly string[];
  readonly #hide = new Set<string>();
  readonly #readOnly = new Set<string>();
  /** Where denied links lead: hidden only for that, not because the deny list names it itself. */
  readonly #linked = new Set<string>();
  /** The folder hidden or given back whole that the walk is in, where it looks at links only; else null. */
  #whole: string | null = null;
  /** What `#needed` asks about, made when the first link needs it. */
  #need: readonly string[] | null = null;
  /** DenyList.each, made when the first link needs it. */
  #each: DenyList[] | null = null;

  readonly #names: (dir: string) => string[];

  constructor(p: Policy, reads: readonly string[], homeHidden: readonly string[], homeBack: readonly string[], names: (dir: string) => string[]) {
    this.#names = names;
    this.#ws = p.workspace;
    this.#tmp = p.tmp;
    this.#deny = p.deny;
    this.#asWritten = p.deny.asWritten();
    this.#reads = DenyList.only(reads);
    this.#homeHidden = homeHidden.flatMap(h => [P.absolute(h), realOrAbsolute(h)]);
    this.#homeBack = homeBack;
  }

  #relative(path: string): string { return path.slice(this.#ws === "/" ? 1 : this.#ws.length + 1); }

  *run(): Generator<void, WorkspaceHides> {
    const open: { readonly dir: string; readonly names: string[]; at: number }[] = [];
    let seen = 0;
    const enter = (dir: string): void => {
      let names: string[];
      try { names = this.#list(dir); }
      catch (e) {
        if (e instanceof OperationException) throw e;
        this.#failed(dir, e);
        return;
      }
      if (this.#into(dir)) open.push({ dir, names, at: 0 });
    };
    enter(this.#ws);
    while (open.length > 0) {
      const top = open.at(-1)!;
      if (top.at === top.names.length) {
        open.pop();
        if (top.dir === this.#whole) this.#whole = null;
        continue;
      }
      if (++seen % 64 === 0) yield;
      const path = P.resolve(top.dir, top.names[top.at++]!);
      let s: Stats;
      try { s = lstatSync(path); }
      catch (e) {
        this.#failed(path, e);
        continue;
      }
      if (s.isDirectory()) enter(path);
      else this.#file(path, s.isSymbolicLink());
    }
    return this.#result();
  }

  /** The names in a folder. One that can't be opened was made unreadable or is gone; a listing that stops half-way refuses the run. */
  #list(dir: string): string[] {
    const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const at = process.platform === "linux" ? "/proc/self/fd/" + fd : dir, names = this.#names(at);
      return names.some(n => n.includes("\ufffd")) ? this.#nameable(dir, readdirSync(at, "buffer")) : names;
    } catch (e) {
      if (e instanceof OperationException) throw e;
      // What it didn't reach would stay readable, and so would the targets of links in a denied folder.
      throw new OperationException(`cannot list all of ${dir} for the workspace's deny-listed files (${message(e)}), so nothing runs: what the`
        + " listing missed would stay readable. Check that the folder can be read, and that no background process (/processes) is changing it");
    } finally { closeSync(fd); }
  }

  /**
   * The names that are valid Unicode. Bun gives any other with U+FFFD in it, which is another file's name: no rule can be made
   * for the file. One that the deny list hides, or a folder that holds one, is hidden with the folder it is in; a link is
   * hidden where it leads, as any other.
   */
  #nameable(dir: string, raw: readonly Buffer[]): string[] {
    const good: string[] = [];
    for (const n of raw) {
      const name = n.toString(), path = P.resolve(dir, name);
      if (Buffer.from(name).equals(n)) {
        good.push(name);
        continue;
      }
      if (!this.#unnamed(Buffer.concat([Buffer.from(dir + "/"), n]), this.#relative(path), this.#whole !== null) || this.#whole !== null) continue;
      if (dir === this.#ws) throw unnameable(path, "is on the deny list, or holds a file that is");
      this.#add(this.#hide, dir);
    }
    return good;
  }
  /** Whether an entry below a name that can't be said, or that one itself, has to be hidden; its denied links count as they come. */
  #unnamed(path: Buffer, rel: string, inDenied: boolean): boolean {
    const denied = this.#deny.deniedEntry(rel);
    try {
      const s = lstatSync(path);
      if (s.isSymbolicLink()) {
        if (denied && (!inDenied || this.#deniedByItself(rel))) this.#leads(path, rel);
        return false;
      }
      if (!s.isDirectory() || isBuild(rel) || isGit(rel)) return denied;
      let holds = denied;
      for (const n of readdirSync(path, "buffer"))
        holds = this.#unnamed(Buffer.concat([path, Buffer.from("/"), n]), rel + "/" + n.toString(), inDenied || denied) || holds;
      return holds;
    } catch (e) {
      if (e instanceof OperationException) throw e;
      return !F.isNotFound(e); // it can't be looked at, so it counts
    }
  }
  /** A denied link by its bytes: notes where it leads, unless there is nothing to hide. */
  #leads(link: Buffer, rel: string): void {
    const real = target(link, rel);
    if (real === null) return;
    const at = realOrAbsolute(real), whole = this.#whole;
    if (this.#outOfSight(at) || this.#needed(at) || whole !== null && (P.startsWith(at, whole) || P.startsWith(whole, at))) return;
    this.#linked.add(at);
  }

  #folder(dir: string): Folder {
    if (isGit(dir)) return "left alone";
    const build = isBuild(dir), rel = this.#relative(dir);
    if (!this.#deny.deniedEntry(rel)) return build ? "left alone" : "open";
    if (!this.#givenBack(dir)) return "hidden";
    // Of a build folder nothing was hidden before the wider reading either.
    return build || this.#asWritten.deniedEntry(rel) ? "given back" : "given back without secrets";
  }

  /** Whether the walk goes into a folder. */
  #into(dir: string): boolean {
    if (dir === this.#ws) return true;
    const build = isBuild(dir);
    if (this.#whole !== null) return !build && !isGit(dir);
    const f = this.#folder(dir);
    if (f === "hidden") this.#add(this.#hide, realOrAbsolute(dir));
    else if (f === "given back" || f === "given back without secrets") this.#add(this.#readOnly, dir);
    // Without the glob that denies it a build folder is left alone, links and all.
    if (f === "left alone" || build && f !== "open") return false;
    if (f === "hidden" || f === "given back") this.#whole = dir;
    return true;
  }

  #file(f: string, link: boolean): void {
    if (this.#whole !== null && !link) return;
    const rel = this.#relative(f);
    if (isGit(f) || !this.#deny.deniedEntry(rel)) return;
    if (link) target(Buffer.from(f), rel); // refuses one that no rule can name
    const real = realOrAbsolute(f);
    if (this.#nothingToHide(f, real, link)) return;
    if (this.#whole !== null) {
      // Not a folder that holds this one, up to the workspace: denying a folder would hide all of it.
      if (!P.startsWith(real, this.#whole) && !P.startsWith(this.#whole, real) && this.#deniedByItself(rel)) this.#linked.add(real);
    } else if (this.#givenBack(f)) this.#add(this.#readOnly, f);
    else if (link) this.#linked.add(real);
    else this.#add(this.#hide, real);
  }

  /**
   * A link is hidden where it leads, as the child would open it; one that leads nowhere, to the host's /tmp outside what the
   * child sees, or to a folder that every run needs, has nothing to hide. Anything else counts even when it can't be checked again, since a child may have just
   * made its folder unreadable (spec 210).
   */
  #nothingToHide(x: string, real: string, link: boolean): boolean {
    return link && (!F.exists(real) || this.#needed(real)) || real !== x && this.#outOfSight(real);
  }
  /** Whether it is the workspace or a folder of the system's programs, or holds one, by both paths macOS shows a folder at. */
  #needed(real: string): boolean {
    this.#need ??= [...RealPath.bothNames(this.#ws), ...programs()];
    return this.#need.some(n => P.startsWith(n, real));
  }
  #outOfSight(real: string): boolean { return P.startsWith(real, TMP) && !P.startsWith(real, this.#ws) && !P.startsWith(real, this.#tmp); }

  /**
   * Whether some deny glob matches the link and no folder above it. It would hide the link's target if the folder weren't
   * denied, so it still does. A glob such as vault/** matches every link in vault only because it names the folder:
   * vault/readme doesn't hide the README it leads to.
   */
  #deniedByItself(link: string): boolean { return DenyList.byItself(this.#each ??= this.#deny.each(), link); }

  /**
   * Whether a reads glob gives this denied entry back. Only what the workspace really holds, through no link below it, so a
   * link (committed or made by a build) never chooses what is shown; and nothing the home's hidden list holds when the
   * workspace reaches it, which only ~/PATH names.
   */
  #givenBack(x: string): boolean {
    if (!this.#reads.denied(this.#relative(x).replaceAll("\\", "/"))) return false;
    const real = realOrAbsolute(x);
    return real === x && linkFreeBelow(x, this.#ws) && (!underAny(real, this.#homeHidden) || underAny(real, this.#homeBack));
  }

  /**
   * What the walk can't read is hidden whole, so a child that makes a folder unreadable shows nothing in it. The links in such
   * a folder stay unseen, so the files outside it that they lead to are not hidden for them.
   */
  #failed(f: string, e: unknown): void {
    // Gone: nothing to hide there. A child can't move a hidden file's folders (D-247), so this isn't one.
    if (F.isNotFound(e)) return;
    // Hidden or given back already, with the folder it is in.
    if (this.#whole !== null) return;
    const folder = F.isRealDirectory(f);
    if (folder && f !== this.#ws && !isGit(f) && this.#folder(f) === "left alone") return;
    const unread = folder ? f : P.parent(f);
    if (unread === null || unread === this.#ws || !P.startsWith(unread, this.#ws))
      throw new OperationException(`cannot list ${this.#ws} for its deny-listed files (${message(e)}), and the OS sandbox can't hide the`
        + " workspace itself, so nothing runs. A running process may be changing the folder's permissions: check your background"
        + " processes (/processes) and stop it, or make it readable again");
    this.#add(this.#hide, unread);
  }

  #add(to: Set<string>, x: string): void {
    to.add(x);
    if (this.#hide.size + this.#readOnly.size > MAX_HIDDEN_FILES)
      throw new OperationException(`the workspace has more than ${MAX_HIDDEN_FILES} files on the deny list (files.deny and the built-in globs`
        + " such as *.pem) or folders it can't read; the OS sandbox can't hide them all, so nothing runs. Narrow files.deny, or move"
        + " them out of the workspace");
  }

  /**
   * A path given back that files.deny names as written wins over a denied link to it. One that only the wider reading of a
   * glob denies doesn't: before that reading such a link hid it from the tool.
   */
  #result(): WorkspaceHides {
    const named = new Set([...this.#readOnly].filter(x => this.#asWritten.deniedEntry(this.#relative(x))));
    for (const x of this.#linked) if (!atOrUnder(x, named) && !atOrUnder(x, this.#hide)) this.#add(this.#hide, x);
    return { hide: [...this.#hide], readOnly: [...this.#readOnly].filter(x => named.has(x) || !atOrUnder(x, this.#hide)) };
  }
}

/**
 * @param reads the deny globs of workspace files the run reads back, matched as written
 * @param homeHidden the hidden home paths this run can't read, of which nothing is given back here
 * @param homeBack the paths inside those that the run reads back by ~/PATH
 * @param names lists a folder; for tests, which make it fail
 */
export const workspaceHides = (
  p: Policy, reads: readonly string[], homeHidden: readonly string[], homeBack: readonly string[], names = (dir: string): string[] => readdirSync(dir),
): Generator<void, WorkspaceHides> => new Walk(p, reads, homeHidden, homeBack, names).run();
