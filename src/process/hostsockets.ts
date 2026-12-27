// Spec 194 (D-226): the Unix sockets of services outside the sandbox, which a bubblewrap child must not reach. A read-only bind
// doesn't stop connect(), and a service on the other end (the session bus, the system bus, a container engine, an agent) may act
// outside the sandbox for whoever connects. Two rules close them:
//   1. The folders where services keep their sockets are empty in every child: /run, and /var/run when it is a real folder. A
//      few things builds read there are put back.
//   2. Every socket bound with a path in the host's network namespace (/proc/net/unix) gets /dev/null bound over it where a
//      child would see it. Children have network namespaces of their own, so each socket listed there was bound by a process
//      outside every sandbox; only the session's proxy socket is let through.
// Abstract sockets need nothing: they belong to the network namespace, and each child has its own.
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { deepest, entry, isSocket, resolved, sorted, underAny } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";

export const RUN = "/run";
const VAR_RUN = "/var/run", PROC_NET_UNIX = "/proc/net/unix", RESOLV_CONF = "/etc/resolv.conf";
/** NixOS keeps its system profile, setuid wrappers and GPU drivers under /run: links and folders, no sockets. */
const RUN_KEPT = ["current-system", "booted-system", "wrappers", "opengl-driver", "opengl-driver-32"];
/** A run that would need more binds over sockets than this is refused rather than run with some of them reachable. */
const MAX_COVERED = 2000;
/** A child's root as a read-only view of /, for tests. */
const EVERYWHERE: readonly string[] = ["/"];

/**
 * /run, and /var/run when it is a folder rather than the usual link to /run. A runtime folder elsewhere (XDG_RUNTIME_DIR under
 * /tmp is already emptied) is covered socket by socket.
 */
export const runtimeFolders = (): string[] => [RUN, VAR_RUN].filter(F.isRealDirectory);

/**
 * The absolute paths in a /proc/net/unix listing (Num RefCount Protocol Flags Type St Inode Path). Unbound sockets have no path,
 * abstract ones start with @; a relative path can't be placed and is left out.
 */
export function parse(listing: string): string[] {
  const out: string[] = [];
  for (const line of listing.split("\n")) {
    // Only ASCII spaces: a name may end in another.
    const path = /^[ \t\v\f\r]*(?:[^ \t\v\f\r]+[ \t\v\f\r]+){7}(\/[^]*)$/.exec(line)?.[1];
    if (path === undefined) continue;
    let end = path.length;
    while (" \t\v\f\r".includes(path[end - 1]!)) end--;
    try { out.push(P.normalize(P.of(path.slice(0, end)))); }
    catch { /* not a path Bun can name */ }
  }
  return sorted(out);
}

/**
 * Whether a child sees p, in a root that holds only `shown` (bound first, read-only) and `boundBack`: a path in neither isn't in
 * it; otherwise the deepest of the emptied and bound-back folders holding it decides, as bubblewrap's later, deeper mounts sit on
 * the earlier ones. A shown folder never wins over an emptied one: a later empty folder above it hides it.
 */
export function visible(p: string, emptied: readonly string[], boundBack: readonly string[], shown: readonly string[] = EVERYWHERE): boolean {
  const empty = deepest(p, emptied), back = deepest(p, boundBack);
  return (back >= 0 || underAny(p, shown)) && (empty < 0 || back >= empty);
}

export class HostSockets {
  /**
   * @param folders the folders every child sees empty
   * @param bound the absolute paths of the sockets bound in the host's network namespace
   */
  constructor(readonly folders: readonly string[], readonly bound: readonly string[]) {}
  static readonly NONE = new HostSockets([], []);

  /**
   * This machine's; elsewhere than on Linux, where only a test builds bubblewrap arguments, none. Refuses when the listing can't
   * be read: without it, sockets outside the runtime folders would stay reachable.
   */
  static ofThisHost(): HostSockets {
    if (process.platform !== "linux") return HostSockets.NONE;
    let listing: string;
    // Strict: Bun can't name a socket whose name isn't valid Unicode, so nothing would cover it.
    try { listing = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(PROC_NET_UNIX)); }
    catch (e) { throw new OperationException(`cannot read ${PROC_NET_UNIX} to keep services' sockets out of the sandbox: ${(e as Error).message}`); }
    return new HostSockets(runtimeFolders(), parse(listing));
  }

  /**
   * The bubblewrap arguments that empty the folders and put back what builds read there: the NixOS entries (a link stays a link,
   * a folder is bound read-only) and the file /etc/resolv.conf leads to.
   */
  emptyFolders(): string[] {
    const a = this.folders.flatMap(f => ["--tmpfs", f]);
    for (const k of this.kept()) {
      if (!F.isLink(k)) a.push("--ro-bind", k, k);
      else try { a.push("--symlink", P.of(readlinkSync(k)), k); } catch { /* gone since: nothing to put back */ }
    }
    return a;
  }

  /** What `emptyFolders` puts back, as the paths a child sees. */
  kept(): string[] {
    if (!this.folders.includes(RUN)) return [];
    const out = RUN_KEPT.map(n => P.resolve(RUN, n)).filter(k => F.isLink(k) || F.isRealDirectory(k));
    // The stub resolver's file on systemd-resolved machines. Children have no network of their own, so DNS isn't used, but tools
    // that read the file to set up keep working; the varlink sockets next to it stay gone.
    const resolv = resolved(RESOLV_CONF);
    if (resolv !== RESOLV_CONF && underAny(resolv, this.folders) && entry(resolv)?.isFile()) out.push(resolv);
    return out;
  }

  /**
   * The host's sockets a child would see, which get /dev/null bound over them: each listed socket, by its real path, that the
   * child sees, except `allowed`.
   *
   * @param emptied what the child sees empty or not at all: the runtime folders, /tmp, /dev, the hidden folders
   * @param boundBack what is bound again inside them: the workspace, the session's folders, paths the run names
   * @param shown spec 197: all that the child's root holds besides; a socket in neither isn't in it and needs no cover
   */
  covered(emptied: readonly string[], boundBack: readonly string[], allowed: readonly string[], shown: readonly string[] = EVERYWHERE, socket = isSocket): string[] {
    const allow = allowed.map(resolved);
    const seen = (d: string): boolean => visible(d, emptied, boundBack, shown) || underAny(d, boundBack) || boundBack.some(b => P.startsWith(b, d));
    const out = this.#candidates(socket, seen, p => visible(p, emptied, boundBack, shown)).filter(r => !allow.includes(r) && socket(r) && visible(r, emptied, boundBack, shown));
    if (out.length > MAX_COVERED)
      throw new OperationException(`more than ${MAX_COVERED} Unix sockets of other programs are in reach of the sandbox (${out.length});`
        + " JHarness runs nothing rather than leave some connectable");
    return out;
  }

  /**
   * Each listed socket by its real path, and every other socket in its folder: a program may bind a socket under a temporary name
   * and rename it into place (ssh's control sockets do), and the kernel keeps showing the name it was bound with; and a socket
   * bound by a relative path next to another isn't placed by the listing either. Only the folder is read, not what lies below it.
   */
  #candidates(socket: (p: string) => boolean, seen: (dir: string) => boolean, inReach: (p: string) => boolean): string[] {
    const out = this.bound.map(resolved);
    // Where it really is: a socket renamed away is gone from the path it was bound through, which may be a link.
    const folders = new Set(sorted(out.flatMap(r => P.parent(r) ?? [])).map(resolved));
    for (const dir of folders) {
      // Spec 197: a folder the child's root doesn't hold; nothing in it can be in reach.
      if (!seen(dir)) continue;
      try {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          // The listing says what most entries are; asking the disk for each takes long in a big folder.
          if (e.isFile() || e.isDirectory() || e.isSymbolicLink()) continue;
          const f = P.resolve(dir, e.name);
          if (socket(f)) out.push(resolved(f));
          // Bun gives a name that isn't UTF-8 as another one, so nothing could be bound over it.
          else if (e.name.includes("\ufffd") && inReach(f)) throw new OperationException(`the socket ${f} is in reach of the sandbox and its`
            + " name isn't valid Unicode, so the OS sandbox can't cover it and nothing runs. Remove it, or rename it");
        }
      } catch (e) {
        if (e instanceof OperationException) throw e;
        // A folder this user can't list holds nothing it can reach by name either, unless it knows the name.
      }
    }
    return sorted(out);
  }
}
