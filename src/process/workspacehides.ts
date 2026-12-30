// What the deny list hides of the workspace from one run (spec 177), found by walking it: `hide`, the files and folders the
// run can't read, and `readOnly`, those a tool's reads globs give back to it. A denied folder is one entry. .git, which builds
// and git read, is left out, and so is what a real node_modules or target folder holds (D-249). No link is followed; a denied
// link hides the file it leads to. One to the workspace, to the home, to a folder above them or to the system's programs or
// certificates hides nothing: no run would have anything left to work on or with. Nor does one into a real build folder.
//
// Where denied links lead goes on the session's list (security/linkedfiles.ts, spec 254) as soon as it is found, and what is on
// that list is hidden whether or not its link is still there. So the walk goes on to its end when it has to refuse the run: the
// file calls, which go on, then have the whole list.
//
// Two rules hold whatever files.deny and reads say: another deny glob never shows a file that was hidden without it, and a
// reads glob never shows what the home's hidden list holds.
import { closeSync, constants, type Dirent, lstatSync, openSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { BUILD_FOLDERS, DenyList, isBuildFolder, type Current } from "../security/denylist.ts";
import type { LinkedFiles } from "../security/linkedfiles.ts";
import { entry, isGone, isSocket, linkFreeBelow, realOrAbsolute, TMP, underAny, userHome } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { MAX_HIDDEN_FILES, type Policy } from "./policy.ts";

export interface WorkspaceHides { readonly hide: readonly string[]; readonly readOnly: readonly string[] }

/** An entry of a listing; as a name alone when the listing doesn't say what it is. */
export type Listed = string | Dirent;
const entries = (dir: string): readonly Listed[] => readdirSync(dir, { withFileTypes: true });
const nameOf = (e: Listed): string => typeof e === "string" ? e : e.name;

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

/** The links that a link leads through to its file, by their real folders, the first one not among them. */
function chain(link: string): string[] {
  const steps: string[] = [];
  try {
    for (let at = link; steps.length < 40; steps.push(at)) {
      const to = readlinkSync(at), cut = to.lastIndexOf("/"), name = to.slice(cut + 1);
      if (name === "" || name === "." || name === "..") break;
      // As the system reads it: a ".." behind a link counts from where that link leads.
      const folder = cut < 0 ? P.parent(at)! : cut === 0 ? "/" : (to.startsWith("/") ? "" : P.parent(at) + "/") + to.slice(0, cut);
      at = P.resolve(realOrAbsolute(F.toRealPath(folder)), name);
      if (!F.isLink(at)) break;
    }
  } catch { /* what can't be followed further has no more steps */ }
  return steps;
}
/** The nearest folder above that can still be looked at. */
function lastSeen(p: string): string {
  let up = P.parent(p)!;
  while (up !== "/" && entry(up) === null) up = P.parent(up)!;
  return up;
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

/**
 * Where systems keep the certificates of the authorities they trust, by place: in a container run as root, and with Homebrew, the
 * user owns them too. They are no secret, and without them no program can check whom it talks to. What a private key may lie in,
 * such as /etc/ssl itself, isn't among them.
 */
const certificates = (): string[] => [
  "/etc/ssl/certs", "/etc/ssl/cert.pem", "/usr/share/ca-certificates", "/usr/local/share/ca-certificates",
  "/nix/var/nix/profiles/default/etc/ssl/certs/ca-bundle.crt",
  ...process.platform === "darwin"
    ? ["/opt/homebrew", "/usr/local"].flatMap(brew => ["ca-certificates", "openssl@3/cert.pem", "openssl@3/certs"].map(p => `${brew}/etc/${p}`))
    : ["/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem", "/etc/pki/tls/certs", "/etc/pki/tls/certs/ca-bundle.crt",
      "/etc/pki/tls/cert.pem", "/etc/pki/ca-trust", "/etc/ca-certificates", "/usr/share/pki", "/var/lib/ca-certificates"],
].flatMap(d => [d, realOrAbsolute(d)]);

/** So long may a project's own globs take in one search for links, all entries together: it runs before anyone trusts the project, and calls wait for it. */
const PROJECT_MS = 250;

class Walk {
  readonly #ws: string;
  readonly #tmp: string;
  /** The deny list; in a search for links with a project's globs only what isn't the project's. */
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
  /** Files that a reads glob names and the deny list doesn't: given back when only a link to their folder hides them. */
  readonly #wanted: string[] = [];
  readonly #homes: readonly string[];
  readonly #session: LinkedFiles;
  /** The session's deny list, which may be another one by the end of the walk. */
  readonly #current: Current;
  readonly #began: DenyList;
  /** Why the run is refused, the first reason. */
  #refusal: OperationException | null = null;
  /** Why there may be denied links that the walk didn't come to, the first reason. */
  missed: string | null = null;
  /** The folder hidden or given back whole that the walk is in, where it looks at links only; else null. */
  #whole: string | null = null;
  /** What `#needed` asks about, and the certificates' places, made when the first link needs them. */
  #need: readonly string[] | null = null;
  #certificates: readonly string[] | null = null;
  /** DenyList.each, and the list with case kept, made when the first link needs them. */
  #each: DenyList[] | null = null;
  #caseKept: DenyList | null = null;

  readonly #names: (dir: string) => readonly Listed[];
  /** The project's globs in a search for links, and what is left of PROJECT_MS; null without any, or when they have had it. */
  #projects: { readonly deny: DenyList; each: DenyList[] | null; caseKept: DenyList | null; left: number } | null = null;
  /** How many of the session's list are hidden though no link was found that leads there now. */
  #remembered = 0;
  /** Whether one question to the deny list may take some milliseconds, as a project's globs may. Then there is a pause after each. */
  readonly #slow: boolean;
  #tooMany: OperationException | null = null;

  constructor(p: Policy, reads: readonly string[], homeHidden: readonly string[], homeBack: readonly string[], names: (dir: string) => readonly Listed[],
    private readonly linksOnly = false) {
    this.#names = names;
    this.#session = p.linked;
    this.#current = p.deny;
    const deny = this.#began = p.deny.now;
    this.#homes = [userHome(), ...p.state === null ? [] : [P.parent(p.state)!]];
    this.#ws = p.workspace;
    this.#tmp = p.tmp;
    if (linksOnly && deny.bounded) {
      const { own, projects } = deny.apart();
      this.#deny = own;
      this.#projects = { deny: projects, each: null, caseKept: null, left: PROJECT_MS };
    } else this.#deny = deny;
    this.#slow = deny.bounded;
    this.#asWritten = deny.asWritten();
    this.#reads = DenyList.only(reads);
    this.#homeHidden = homeHidden.flatMap(h => [P.absolute(h), realOrAbsolute(h)]);
    this.#homeBack = homeBack;
  }

  #relative(path: string): string { return path.slice(this.#ws === "/" ? 1 : this.#ws.length + 1); }

  *run(): Generator<void, WorkspaceHides> {
    const open: { readonly dir: string; readonly names: readonly Listed[]; at: number }[] = [];
    let seen = 0;
    const enter = function* (this: Walk, dir: string): Generator<void, void> {
      let names: readonly Listed[];
      try { names = yield* this.#list(dir); }
      catch (e) {
        if (e instanceof OperationException) this.#refuse(e);
        else if (dir !== this.#ws && F.isThere(dir) && !F.isRealDirectory(dir)) this.#file(dir); // replaced since it was listed
        else this.#failed(dir, e);
        return;
      }
      if (this.#into(dir)) open.push({ dir, names, at: 0 });
    }.bind(this);
    yield* enter(this.#ws);
    while (open.length > 0) {
      const top = open.at(-1)!;
      if (top.at === top.names.length) {
        open.pop();
        if (top.dir === this.#whole) this.#whole = null;
        continue;
      }
      // One path may take a project's globs some milliseconds.
      if (++seen % 64 === 0 || this.#slow) yield;
      const listed = top.names[top.at++]!, path = P.resolve(top.dir, nameOf(listed));
      // Most entries are plain files, which the listing itself tells; asking the system about each took a third of the walk's time.
      let folder = typeof listed !== "string" && listed.isDirectory();
      if (!folder && (typeof listed === "string" || !listed.isFile() && !listed.isSymbolicLink())) {
        try { folder = lstatSync(path).isDirectory(); }
        catch (e) {
          this.#failed(path, e);
          continue;
        }
      }
      if (folder) { yield* enter(path); continue; }
      // What is asked about a link in a denied folder takes a while to make of a long list.
      if (this.#whole !== null && this.#each === null && (typeof listed === "string" || listed.isSymbolicLink())) this.#each = yield* this.#deny.eachInTurn();
      if (!this.linksOnly || typeof listed === "string" || !listed.isFile()) this.#file(path);
    }
    const result = yield* this.#result();
    if (this.#refusal === null) return result;
    if (this.#refusal !== this.#tooMany || this.#remembered === 0) throw this.#refusal;
    throw new OperationException(`${this.#refusal.message}. ${this.#remembered} of them are hidden because a deny-listed link led to them earlier in this session:`
      + " if the links are gone, start JHarness again");
  }

  #refuse(e: OperationException, sawAll = false): void {
    this.#refusal ??= e;
    if (!sawAll) this.missed ??= e.message;
  }

  /** What the project's globs say in a search for links; `otherwise` when there are none, or when they have had their time. The others are always asked. */
  #project(ask: (p: { readonly deny: DenyList; each: DenyList[] | null; caseKept: DenyList | null }) => boolean, otherwise: boolean): boolean {
    const p = this.#projects;
    if (p === null) return otherwise;
    const began = performance.now(), answer = ask(p);
    if ((p.left -= performance.now() - began) < 0) {
      this.#projects = null;
      this.missed ??= "files.deny in the project's .jharness/settings.json takes too long to match";
    }
    return answer;
  }
  #denied(rel: string): boolean { return this.#deny.deniedEntry(rel) || this.#project(p => p.deny.deniedEntry(rel), false); }

  /** The entries of a folder. One that can't be opened was made unreadable or is gone; a listing that stops half-way refuses the run. */
  *#list(dir: string): Generator<void, readonly Listed[]> {
    const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const at = process.platform === "linux" ? "/proc/self/fd/" + fd : dir, names = this.#names(at);
      return names.some(n => nameOf(n).includes("\ufffd")) ? yield* this.#nameable(dir, readdirSync(at, "buffer")) : names;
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
  *#nameable(dir: string, raw: readonly Buffer[]): Generator<void, string[]> {
    const good: string[] = [];
    for (const n of raw) {
      const name = n.toString(), path = P.resolve(dir, name);
      if (Buffer.from(name).equals(n)) {
        good.push(name);
        continue;
      }
      if (!(yield* this.#unnamed(Buffer.concat([Buffer.from(dir + "/"), n]), this.#relative(path), this.#whole !== null)) || this.#whole !== null) continue;
      if (dir === this.#ws) this.#refuse(unnameable(path, "is on the deny list, or holds a file that is"));
      else this.#add(this.#hide, dir);
    }
    return good;
  }
  /** Whether an entry below a name that can't be said, or that one itself, has to be hidden; its denied links count as they come. */
  *#unnamed(path: Buffer, rel: string, inDenied: boolean): Generator<void, boolean> {
    yield;
    const denied = this.#denied(rel);
    try {
      const s = lstatSync(path);
      if (s.isSymbolicLink()) {
        if (denied && (!inDenied || this.#deniedByItself(rel))) this.#leads(path, rel);
        return false;
      }
      if (!s.isDirectory() || isBuild(rel) || isGit(rel)) return denied;
      let holds = denied;
      for (const n of readdirSync(path, "buffer"))
        holds = (yield* this.#unnamed(Buffer.concat([path, Buffer.from("/"), n]), rel + "/" + n.toString(), inDenied || denied)) || holds;
      return holds;
    } catch (e) {
      if (e instanceof OperationException) throw e;
      return !F.isNotFound(e); // it can't be looked at, so it counts
    }
  }
  /** A denied link by its bytes: notes where it leads, unless there is nothing to hide. */
  #leads(link: Buffer, rel: string): void {
    let at: string;
    try {
      const real = target(link, rel);
      if (real === null) return;
      at = realOrAbsolute(real);
    } catch (e) {
      if (!(e instanceof OperationException)) throw e;
      this.#refuse(e);
      return;
    }
    if (this.#spared(at) || this.#whole !== null && this.#hidesItself(at, this.#whole, rel)) return;
    this.#leadsTo(at, null, rel);
  }
  /**
   * Notes where a denied link leads: for this run, unless no child sees that place, and for the session. The session's list gets each
   * link on the way too: once the first is gone, another file put in such a link's place is as hidden.
   */
  #leadsTo(real: string, link: string | null, rel: string): void {
    if (!this.#outOfSight(real)) this.#linked.add(real);
    for (const p of [real, ...link === null ? [] : chain(link)]) if (!this.#spared(p)) this.#remember(p, rel);
  }
  /** For the session, unless its deny list was replaced meanwhile by one that leaves the link alone. */
  #remember(path: string, link: string): void {
    if (this.#current.now === this.#began || this.#current.now.denied(link)) this.#session.add(path, link);
  }

  #folder(dir: string): Folder {
    if (isGit(dir)) return "left alone";
    const build = isBuild(dir), rel = this.#relative(dir);
    if (!this.#denied(rel)) return build ? "left alone" : "open";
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

  /**
   * A link is hidden where it leads, as the child would open it; one that leads nowhere or to what `#spared` says has nothing to
   * hide. Anything else counts even when it can't be checked again, since a child may have just made its folder unreadable (spec 210).
   */
  #file(f: string): void {
    const rel = this.#relative(f);
    if (isGit(f)) return;
    if (!this.#denied(rel)) {
      if (this.#reads.globs.length > 0 && this.#whole === null && this.#reads.denied(rel)) this.#wanted.push(f);
      return;
    }
    // Asked now, as one listed a while ago may be a link since.
    let link: boolean;
    try { link = lstatSync(f).isSymbolicLink(); }
    catch (e) {
      this.#failed(f, e);
      return;
    }
    if (this.#whole !== null && !link) return;
    let real: string;
    try {
      if (link) target(Buffer.from(f), rel); // refuses one that no rule can name
      real = realOrAbsolute(f);
    } catch (e) {
      if (!(e instanceof OperationException)) throw e;
      this.#refuse(e);
      return;
    }
    if (link ? !F.exists(real) || this.#spared(real) : real !== f && this.#outOfSight(real)) return;
    if (this.#whole !== null) {
      if (!this.#hidesItself(real, this.#whole, rel) && this.#deniedByItself(rel)) this.#leadsTo(real, f, rel);
    } else if (this.#givenBack(f)) this.#add(this.#readOnly, f);
    else if (link) this.#leadsTo(real, f, rel);
    else this.#add(this.#hide, real);
  }
  /**
   * Whether a link in a hidden folder leads into it, or to a folder that holds it: denying a folder would hide all of that. The second not where the globs, with
   * case kept, name the link and none of its folders, as it was before they ignored case.
   */
  #hidesItself(real: string, whole: string, link: string): boolean {
    const named = (ask: (caseKept: DenyList) => boolean): boolean =>
      ask(this.#caseKept ??= this.#deny.caseKept()) || this.#project(p => ask(p.caseKept ??= p.deny.caseKept()), false);
    return P.startsWith(real, whole) || P.startsWith(whole, real) && (!named(d => d.deniedEntry(link)) || named(d => d.denied(P.parent(link) ?? "")));
  }
  /** Whether it is the workspace, the home, the run's temp folder or a folder of the system's programs, or holds one, by both paths macOS shows a folder at. */
  #needed(real: string): boolean {
    this.#need ??= [...[this.#ws, ...[this.#tmp, ...this.#homes].map(realOrAbsolute)].flatMap(RealPath.bothNames), ...programs()];
    return this.#need.some(n => P.startsWith(n, real));
  }
  /** What a denied link doesn't hide: what every run needs, devices such as /dev/null, the system's certificates, and what a real build folder of the workspace holds. */
  #spared(real: string): boolean {
    return this.#needed(real) || P.startsWith(real, "/dev") && isSocket(real) || underAny(real, this.#certificates ??= certificates())
      || P.startsWith(real, this.#ws) && this.#inBuildFolder(this.#relative(real));
  }
  #inBuildFolder(rel: string): boolean {
    const real = (prefix: string): boolean => isBuildFolder(this.#ws, prefix);
    return this.#deny.inBuildFolder(rel, real) && this.#project(p => p.deny.inBuildFolder(rel, real), true);
  }
  /** Whether it lies in the host's /tmp outside what a child sees of it. The agent may see it through a mount. */
  #outOfSight(real: string): boolean { return P.startsWith(real, TMP) && !P.startsWith(real, this.#ws) && !P.startsWith(real, this.#tmp); }

  /**
   * Whether some deny glob matches the link and no folder above it. It would hide the link's target if the folder weren't
   * denied, so it still does. A glob such as vault/** matches every link in vault only because it names the folder:
   * vault/readme doesn't hide the README it leads to.
   */
  #deniedByItself(link: string): boolean {
    return DenyList.byItself(this.#each ??= this.#deny.each(), link) || this.#project(p => DenyList.byItself(p.each ??= p.deny.each(), link), false);
  }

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
    if (unread === null || unread === this.#ws || !P.startsWith(unread, this.#ws)) {
      this.#refuse(new OperationException(`cannot list ${this.#ws} for its deny-listed files (${message(e)}), and the OS sandbox can't hide the`
        + " workspace itself, so nothing runs. A running process may be changing the folder's permissions: check your background"
        + " processes (/processes) and stop it, or make it readable again"));
      return;
    }
    this.#add(this.#hide, unread);
  }

  #add(to: Set<string>, x: string): void {
    if (this.#hide.size + this.#readOnly.size <= MAX_HIDDEN_FILES) to.add(x);
    if (this.#hide.size + this.#readOnly.size > MAX_HIDDEN_FILES)
      this.#refuse(this.#tooMany ??= new OperationException(`the workspace has more than ${MAX_HIDDEN_FILES} files on the deny list (files.deny and the built-in globs`
        + " such as *.pem) or folders it can't read; the OS sandbox can't hide them all, so nothing runs. Narrow files.deny, or move"
        + " them out of the workspace"), true);
  }

  /**
   * A path given back that files.deny names as written wins over a denied link to it. One that only the wider reading of a
   * glob denies doesn't: before that reading such a link hid it from the tool. What only a link hides is given back too when a
   * reads glob names it, or something in it.
   */
  *#result(): Generator<void, WorkspaceHides> {
    const named = new Set([...this.#readOnly].filter(x => this.#asWritten.deniedEntry(this.#relative(x)))), back = new Set<string>(), linked = new Set(this.#linked);
    let seen = 0;
    for (const found of [this.#linked, this.#listed()]) for (const x of found) {
      if (++seen % 64 === 0 || this.#slow) yield;
      linked.add(x);
      if (atOrUnder(x, named) || atOrUnder(x, this.#hide)) continue;
      // Asked last what may take long, and in a search for links, which gives nothing back, not at all.
      if (this.#reads.globs.length > 0 && P.startsWith(x, this.#ws) && !this.#deny.denied(this.#relative(x)) && this.#givenBack(x)) back.add(x);
      else this.#add(this.#hide, x);
    }
    for (const w of this.#wanted) {
      if (++seen % 64 === 0) yield;
      if (atOrUnder(w, linked) && atOrUnder(w, this.#hide) && !this.#deny.denied(this.#relative(w)) && this.#givenBack(w)) back.add(w);
    }
    for (const x of back) this.#add(this.#readOnly, x);
    return { hide: [...this.#hide], readOnly: [...this.#readOnly].filter(x => named.has(x) || back.has(x) || !atOrUnder(x, this.#hide)) };
  }
  /**
   * What the session's list hides from this run: each entry that is still there, whatever became of its link. One that is a link by
   * now, or lies behind one, counts where that leads, for the file calls too. One in a folder that was closed since is hidden with that folder.
   */
  *#listed(): Generator<string> {
    for (const { path, link } of this.#session.all()) {
      if (this.#linked.has(path)) continue;
      let at: string;
      if (F.exists(path)) {
        at = realOrAbsolute(path);
        if (at !== path) {
          if (this.#spared(at)) continue;
          this.#remember(at, link);
        }
      } else {
        if (F.isLink(path) || isGone(path)) continue;
        at = lastSeen(path);
        // Where its folder was there is a file now, which holds nothing.
        if (!F.isRealDirectory(at)) continue;
        if (this.#needed(at)) {
          this.#refuse(new OperationException(`cannot look into ${at} for a file that is hidden from processes, and the OS sandbox can't hide`
            + " that folder itself, so nothing runs. Check that it can be read, and that no background process (/processes) is changing it"));
          continue;
        }
      }
      if (this.#outOfSight(at)) continue;
      this.#remembered++;
      yield at;
    }
  }
}

/**
 * @param reads the deny globs of workspace files the run reads back, matched as written
 * @param homeHidden the hidden home paths this run can't read, of which nothing is given back here
 * @param homeBack the paths inside those that the run reads back by ~/PATH
 * @param names lists a folder; for tests, which make it fail
 */
export const workspaceHides = (
  p: Policy, reads: readonly string[], homeHidden: readonly string[], homeBack: readonly string[],
  names = entries,
): Generator<void, WorkspaceHides> => new Walk(p, reads, homeHidden, homeBack, names).run();

/** Only fills the session's list, for its file calls: gives why links may have been missed, or null. That a run would be refused doesn't matter to them. */
export function* findLinks(p: Policy): Generator<void, string | null> {
  const walk = new Walk(p, [], p.hidden, [], entries, true);
  try { yield* walk.run(); }
  catch (e) { if (!(e instanceof OperationException)) throw e; }
  return walk.missed;
}
