// The Seatbelt profile of one child on macOS. The last matching rule wins, so the order of the rules is part of them.
import { mkdirSync } from "node:fs";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import * as F from "../events/files.ts";
import { foldersAbove, hidden, replaceableLinks, type Hidden } from "./hiding.ts";
import { realOrAbsolute, resolvedToo, underReplaced, userHome } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { NO_GRANTS, ownFolder, type Grants, type Policy, type ProxyRoute } from "./policy.ts";

/**
 * Spec 194 (D-226): the Mach services a Seatbelt child may look up. Every other lookup is denied: a user service that acts for
 * whoever asks (LaunchServices opens apps, Apple events drive them, the pasteboard hands over what the user copied, a container
 * service runs containers) would otherwise act outside the sandbox.
 *
 * The list is what git over https, Maven, Gradle, npm, pnpm, Yarn, Go, uv, pip, curl, the JDK, Node and an MCP server looked up
 * on macOS with every lookup reported, plus com.apple.trustd next to its agent and com.apple.bsd.dirhelper, which Apple's
 * /usr/bin shims ask for the user's temp folder. Each one answers questions (user names, preferences under the client's own
 * sandbox check, network settings, certificate trust, logging) and starts nothing.
 */
export const MACH_ALLOWED = [
  "com.apple.system.notification_center", "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.logd",
  "com.apple.cfprefsd.agent", "com.apple.cfprefsd.daemon", "com.apple.SystemConfiguration.configd", "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.trustd", "com.apple.trustd.agent", "com.apple.bsd.dirhelper",
] as const;
/** The keychain's services (spec 184, D-220). */
const KEYCHAIN_SERVICES = [
  "com.apple.SecurityServer", "com.apple.securityd", "com.apple.securityd.systemkeychain", "com.apple.securityd.xpc", "com.apple.securityd.general",
  "com.apple.securityd.ckks", "com.apple.securityd.sos", "com.apple.securityd.aps", "com.apple.security.octagon", "com.apple.security.kcsharing",
  "com.apple.security.escrow-update", "com.apple.security.KeychainStasher", "com.apple.security.cloudkeychainproxy3",
  "com.apple.keychainsharingmessagingd", "com.apple.security.agent", "com.apple.security.agent.login", "com.apple.ctkd.token-client",
  "com.apple.ctkd.slot-client",
] as const;
const lookups = (services: readonly string[]): string => services.map(s => ` (global-name "${s}")`).join("");
/** The profile's one rule that allows Mach lookups. */
export const machRule = (): string => `(allow mach-lookup${lookups(MACH_ALLOWED)})\n`;

/** The real user's keychain folder, not the session's home, as securityd serves the OS user. */
export const keychains = (): string => P.resolve(userHome(), "Library/Keychains");

export function quote(p: string): string {
  if (RealPath.reserved(p) && !underReplaced(p)) throw new OperationException(`the OS sandbox can't name ${p}; use its plain path`);
  return `"${p.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`;
}
const subpaths = (paths: readonly string[]): string => paths.map(p => ` (subpath ${quote(p)})`).join("");
const literals = (paths: readonly string[]): string => paths.map(p => ` (literal ${quote(p)})`).join("");

/**
 * The folders of JHarness's sessions in these temp folders, this one's too: `jharness-` and six letters or digits (agent/sessiontemp.ts).
 * What could mean something else in a pattern stands for any part of a name, which only denies more.
 */
const sessions = (temps: readonly string[]): string => temps.map(t => P.resolve(t, "jharness-").replace(/[^A-Za-z0-9/_-]+/g, "[^/]+"))
  .map(t => ` (regex #"^${t}${"[A-Za-z0-9]".repeat(6)}(/|$)")`).join("");

export interface ProfileOptions {
  /** The user's own temp folder, when the run may write it. */
  readonly userTemp?: string | null;
  readonly hideWorkspace?: boolean;
  /** What `hidden` gives for this run. */
  readonly hidden?: Hidden;
  /** The user's own temp folder, whether or not the run may write it: sessions have their folders there, and where TMPDIR says. */
  readonly hostTemp?: string | null;
}
export function seatbeltProfile(p: Policy, g: Grants = NO_GRANTS, route: ProxyRoute | null = null, o: ProfileOptions = {}): string {
  const hideWorkspace = o.hideWorkspace ?? false, hid = o.hidden ?? hidden(p, g, hideWorkspace);
  const mine = g.noWorkspace ? [] : [p.workspace], userTemp = o.userTemp ? [o.userTemp] : [];
  // A session that was started without TMPDIR has its folder in /tmp.
  const temps = [...new Set([F.tempFolder(), "/tmp", ...o.hostTemp ? [o.hostTemp] : []].map(realOrAbsolute))];
  // Only what lies in a temp folder can lie in a session's. One that is or holds a temp folder would open the sessions' folders in there again.
  const inTemps = [p.tmp, ...g.writable, ...hideWorkspace ? [] : [p.workspace]]
    .filter(x => temps.some(t => P.startsWith(x, t)) && !temps.some(t => P.startsWith(t, x)));
  /** Denies this of every session's folder, but for what is this run's own in there. */
  const notSessions = (operation: string, but = inTemps): string =>
    `(deny ${operation}${sessions(temps)})\n${but.length > 0 ? `(allow ${operation}${subpaths(but)})\n` : ""}`;
  const callers = route && P.absolute(route.callersDir), named = resolvedToo(hid.paths), jharness = P.resolve(p.workspace, ".jharness");
  let s = `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow ipc-posix-shm-read-data)
(allow file-read*)
`;
  // A session's folder in the temp folder holds what its processes wrote, and its callers' files for the proxy. Of this one's a run has its
  // temp folder and what it may write, and it may ask what the folders above those are; of the others it has nothing. Before the denies of
  // what is hidden, which may lie in a folder that it may write.
  s += notSessions("file-read*");
  s += `(allow file-read-metadata${literals(resolvedToo([P.parent(p.tmp) ?? "/", ...callers === null ? [] : [P.parent(callers) ?? "/"]]))})\n`;
  s += machRule();
  // The keychain's services stay denied after the list, should it ever grow.
  s += `(deny mach-lookup${lookups(KEYCHAIN_SERVICES)})\n`;
  if (named.length > 0 || hideWorkspace) s += `(deny file-read*${subpaths(named)}${hideWorkspace ? subpaths([p.workspace]) : ""})\n`;
  // Spec 177: what the user's own tool file gives back, read-only.
  if (hid.back.length > 0) s += `(allow file-read*${subpaths(resolvedToo(hid.back))})\n`;
  // Spec 153: a child without the workspace (the model helper) writes only its temp and its own folders.
  s += `(allow file-write*${subpaths([...mine, p.tmp, ...g.writable, ...userTemp])} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))\n`;
  s += notSessions("file-write*", g.noWorkspace ? inTemps.filter(x => x !== p.workspace) : inTemps);
  // Spec 212: as written and where a link leads (a dotfile manager's ~/.jharness when the workspace is the home).
  s += `(deny file-write*${subpaths(resolvedToo([jharness]))})\n`;
  // The folders the run may write can't be renamed themselves either, or a child could move the workspace (or a grant) to a new
  // path, read its hidden files there and write into its .jharness, as Linux already refuses (EBUSY). Files inside them are still
  // created, written and moved. Only the rename and removal (file-write-unlink): a deny of file-write* would make access(W_OK) on
  // them fail, and Gradle refuses a project folder it thinks it can't write.
  s += `(deny file-write-unlink${literals(resolvedToo([...mine, p.tmp, ...g.writable, ...userTemp]))})\n`;
  // Spec 212: a link on the way to a JHarness folder, in a folder the run may write (a dotfile manager's ~/.jharness with the
  // workspace at the home or above it), can't be removed or renamed, so no child puts a folder of its own in its place. By the
  // path given and with its folder resolved (Seatbelt matches the link itself, under its folder's real path).
  const links = replaceableLinks(p, [...g.writable, ...mine, p.tmp, ...userTemp]);
  if (links.length > 0)
    s += `(deny file-write-unlink${literals([...new Set(links.flatMap(l => [l, P.resolve(realOrAbsolute(P.parent(l)!), P.fileName(l)!)]))])})\n`;
  // Spec 210 (D-247): Seatbelt decides by the path an access names, so a child that renamed a hidden file's folder would read the
  // file under its new path. The folders on the way can't be renamed, removed or chmod-ed; files inside them still can, and
  // access(W_OK) still says writable.
  if (hid.pins.length > 0) s += `(deny file-write-unlink file-write-mode${literals(resolvedToo(hid.pins))})\n`;
  // clonefile(2) of a folder copies everything below it under a new path, which no rule names. So nothing that this run can't read, and no folder above it (the pins,
  // the workspace, a grant, the home, up to /), is cloned.
  if (callers !== null) mkdirSync(callers, { recursive: true });
  s += notSessions("file-clone");
  const unread = resolvedToo([...hid.paths, ...hideWorkspace ? [p.workspace] : [], ...callers === null ? [] : [callers], keychains()]);
  const above = foldersAbove([...unread.map(P.absolute), ...temps.map(t => P.resolve(t, "jharness-"))]);
  s += `(deny file-clone${subpaths(unread)}${literals(resolvedToo([...above]))})\n`;
  // Spec 177: a hidden path, or a deny-listed file read back, is never written, even inside a writable folder, as on Linux, where
  // it is a read-only bind.
  const unwritable = [...named, ...resolvedToo(hid.readOnly)];
  if (unwritable.length > 0) s += `(deny file-write*${subpaths(unwritable)})\n`;
  s += `(allow file-ioctl (literal "/dev/null"))\n`;
  // The only network rule: the proxy's port on loopback (D-049). Everything else stays denied.
  if (g.network) s += `(allow network-outbound (remote ip "localhost:${route!.port}"))\n`;
  if (callers !== null) {
    // Each caller's proxy settings hold its own credentials: a run reads only its caller's folder. Seatbelt matches the resolved
    // path (/private/var/... for /var/...), so the rules name both it and the path as given. The deny comes after the broad allow
    // of reads, and this caller's allow after the deny.
    const real = realOrAbsolute(callers), both = real === callers ? [real] : [real, callers];
    s += `(deny file-read* file-write*${subpaths(both)})\n`;
    if (g.network) s += `(allow file-read*${subpaths(both.map(c => P.resolve(c, P.fileName(route!.callerDir)!)))})\n`;
  }
  // Spec 093, D-126: the server may listen on its one port and accept connections there. Seatbelt can't tell a loopback address
  // from all addresses, so a server listening on all of them is reachable from the network too.
  if (g.serves !== 0) s += `(allow network-bind (local ip "localhost:${g.serves}"))\n(allow network-inbound (local ip "localhost:${g.serves}"))\n`;
  // D-050, Article V exception for Gradle: its client and daemon talk over loopback TCP and it uses loopback UDP for lock
  // contention. Seatbelt can't limit this to Gradle's own sockets, so the build can reach any local service; outside hosts stay
  // blocked.
  if (g.loopback) s += `(allow network-bind (local ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n(allow network-outbound (remote ip "localhost:*"))\n`;
  // Spec 184 (D-220, F-07): the real user's keychain files, after every allow of reads and writes so no grant reopens them; with
  // the Mach denies above a child can't reach a keychain item. trustd stays open, so TLS trust still works; the system keychain
  // goes with securityd.
  s += `(deny file-read* file-write*${subpaths(resolvedToo([keychains()]))})\n`;
  // Spec 271: after the denies of ~/.jharness. A program asks what the folders above its own are, and hears that they are there, not what is in them.
  const alone = ownFolder(p, g);
  if (alone !== null) {
    const above: string[] = [];
    for (let d = P.parent(alone); d !== null && d !== "/"; d = P.parent(d)) above.push(d);
    s += `(allow file-read-metadata${literals(above)})\n(allow file-read* file-write* file-clone${subpaths([alone])})\n(deny file-write-unlink${literals([alone])})\n`;
  }
  return s;
}

/**
 * `tmpdir` as a real folder, unless it is / or holds the home or the workspace: a grant meant for temporary files must never
 * open those.
 */
export function userTemp(tmpdir: string, home: string, workspace: string): string | null {
  if (!F.isDirectory(tmpdir)) return null;
  const t = realOrAbsolute(tmpdir);
  return t === "/" || P.startsWith(realOrAbsolute(home), t) || P.startsWith(realOrAbsolute(workspace), t) ? null : t;
}

/**
 * Spec 184 (D-220): output that may come from a keychain read, matched loosely on purpose. Libraries word a refused read in many
 * ways (Python's keyring: "Can't get password from keychain: (-50, ...)", git-credential-osxkeychain: "failed to get: -50",
 * @napi-rs/keyring: "A default keychain could not be found", keytar: "An unknown error occurred."), so exact texts keep missing
 * some. The hint it adds is conditional, so a false match costs a sentence.
 */
const KEYCHAIN_MENTIONED =
  /keychain|keyring|An unknown error occurred\.|\bSecKeychain|\bSecItem|\berrSec|failed to get|OSStatus|(?<![\w.-])-(?:50|25291|25300|25308|34018)\b/i;

/** Whether a failed child's output may be a keychain read the Seatbelt profile refused. */
export const keychainMentioned = (mechanism: string, output: string | null): boolean =>
  mechanism === "seatbelt" && output !== null && KEYCHAIN_MENTIONED.test(output);
