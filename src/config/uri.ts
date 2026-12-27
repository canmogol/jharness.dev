// A URL as java.net.URI reads it, which decides what baseUrl, a git remote and a request's URL may be: stricter than the URL
// class, which repairs what it is given, so that what is checked and what is used could differ.
export interface Uri {
  readonly scheme: string | null;
  /** As written, or null when there is none. */
  readonly authority: string | null;
  readonly userInfo: string | null;
  /** Null when there is none, or when it isn't a server's name, such as my_host. An IPv6 address has its brackets. */
  readonly host: string | null;
  /** -1 when there is none. */
  readonly port: number;
  /** As written; empty for an opaque one, such as mailto:x. */
  readonly path: string;
  readonly query: string | null;
  readonly fragment: string | null;
  /** What follows the scheme when that isn't a path, such as x in mailto:x; else null. */
  readonly opaque: string | null;
}
/** The text isn't a URI; the message is java.net.URISyntaxException's reason, without the text or the place. */
export class UriError extends Error {}
const fail = (reason: string): never => { throw new UriError(reason); };

/** An escaped byte, or a character beyond ASCII that is neither a control character nor a space. */
const OTHER = String.raw`%[0-9a-fA-F]{2}|[^\0-\x9f\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`;
const some = (chars: string, others = true): RegExp => new RegExp(`(?:[a-zA-Z0-9_.!~*'()${chars}-]${others ? "|" + OTHER : ""})*`, "y");
const PATH = some(":@&=+$,;/"), URIC = some(String.raw`;/?:@&=+$,\[\]`), REGISTRY = some("$,;:@&=+"), USER = some(";:&=+$,");
const SERVER = some(String.raw`;:&=+$,@\[\]`), SERVER_PERCENT = some(String.raw`;:&=+$,@\[\]%`);
const SCHEME = /[a-zA-Z0-9+.-]*/y, DIGITS = /[0-9]*/y, SCOPE = /[a-zA-Z0-9_.]*/y;

/** Where the characters of a set that start at `from` end, as far as `s` goes. A `%` that starts no escape is refused where escapes may stand. */
function end(set: RegExp, s: string, from = 0): number {
  set.lastIndex = from;
  const at = from + set.exec(s)![0].length;
  if (s[at] === "%" && set !== SCHEME && set !== DIGITS && set !== SCOPE) fail("Malformed escape pair");
  return at;
}
function only(set: RegExp, s: string, what: string): void { if (end(set, s) < s.length) fail("Illegal character in " + what); }

/** The parts of a URI; throws a UriError when it isn't one. */
export function read(s: string): Uri {
  const [, scheme = null, rest = ""] = /^(?:([^/?#:]*):)?(.*)$/s.exec(s)!;
  if (scheme !== null) {
    if (scheme === "") fail("Expected scheme name");
    if (!/^[a-zA-Z]/.test(scheme)) fail("Illegal character in scheme name");
    only(SCHEME, scheme, "scheme name");
  }
  const [, before = "", fragment = null] = /^([^#]*)(?:#(.*))?$/s.exec(rest)!;
  const none = { scheme, authority: null, userInfo: null, host: null, port: -1, path: "", query: null, fragment, opaque: null };
  let u: Uri;
  if (scheme !== null && !rest.startsWith("/")) {
    if (before === "") fail("Expected scheme-specific part");
    only(URIC, before, "opaque part");
    u = { ...none, opaque: before };
  } else {
    const [, authority, path = "", query = null] = /^(?:\/\/([^/?]*))?([^?]*)(?:\?(.*))?$/s.exec(before)!;
    if (authority === "" && rest === "//") fail("Expected authority");
    const named = authority ? { authority, ...server(authority) } : {};
    only(PATH, path, "path");
    if (query !== null) only(URIC, query, "query");
    u = { ...none, ...named, path, query };
  }
  if (fragment !== null) only(URIC, fragment, "fragment");
  return u;
}
/** The parts of a URI, or null when it isn't one. */
export function parse(s: string): Uri | null {
  try { return read(s); }
  catch (e) { if (e instanceof UriError) return null; throw e; }
}

type Server = Pick<Uri, "userInfo" | "host" | "port">;
/** The server an authority names; without one when it is only a registry's name. */
function server(a: string): Server {
  const none: Server = { userInfo: null, host: null, port: -1 };
  // A bracket, unless it is the first character's, lets a % stand for an address's zone.
  const servers = a.indexOf("]") !== 0 ? endOfServer(a) : end(SERVER, a) === a.length, registry = end(REGISTRY, a) === a.length;
  if (servers) {
    try { return named(a); }
    catch (e) { if (!registry) throw e; }
  }
  return registry ? none : fail("Illegal character in authority");
}
function endOfServer(a: string): boolean {
  SERVER_PERCENT.lastIndex = 0;
  return SERVER_PERCENT.exec(a)![0].length === a.length;
}
function named(a: string): Server {
  const at = a.indexOf("@"), userInfo = at < 0 ? null : a.slice(0, at);
  if (userInfo !== null) only(USER, userInfo, "user info");
  const rest = a.slice(at + 1);
  let host: string;
  if (rest.startsWith("[")) {
    const close = rest.indexOf("]");
    if (close <= 1) fail("Expected closing bracket for IPv6 address");
    const inside = rest.slice(1, close), zone = inside.indexOf("%");
    ipv6(zone > 0 ? inside.slice(0, zone) : inside);
    if (zone > 0) {
      if (zone === inside.length - 1) fail("scope id expected");
      only(SCOPE, inside.slice(zone + 1), "scope id");
    }
    host = rest.slice(0, close + 1);
  } else {
    const m = /^[0-9.]+(?=:|$)/.exec(rest);
    host = m && IPV4.test(m[0]) ? m[0] : name(rest);
  }
  const after = rest.slice(host.length);
  if (after !== "" && !after.startsWith(":")) fail("Expected port number");
  only(DIGITS, after.slice(1), "port number");
  const port = after.length > 1 ? Number(after.slice(1)) : -1;
  return port < 2 ** 31 ? { userInfo, host, port } : fail("Malformed port number");
}

const BYTE = "0*(?:[0-9]{1,2}|1[0-9]{2}|2[0-4][0-9]|25[0-5])", IPV4 = new RegExp(`^${BYTE}(?:\\.${BYTE}){3}$`);
/** The host name at the start of a text: labels of letters, digits and inner dashes, the last of several starting with a letter. */
function name(s: string): string {
  const bad = (): never => fail("Illegal character in hostname");
  let p = 0, last = -1;
  while (p < s.length) {
    const label = /[a-zA-Z0-9][a-zA-Z0-9-]*/y;
    label.lastIndex = p;
    const m = label.exec(s);
    if (!m) break;
    if (m[0].endsWith("-")) bad();
    last = p;
    p += m[0].length;
    if (s[p] !== ".") break;
    p++;
  }
  if (p < s.length && s[p] !== ":") bad();
  if (last < 0) fail("Expected hostname");
  if (last > 0 && /[0-9]/.test(s[last]!)) bad();
  return s.slice(0, p);
}
/** Checks an IPv6 address, with the reasons in the order the original finds them. */
function ipv6(s: string): void {
  let p = 0, bytes = 0;
  const v4 = (expected: string): void => {
    const rest = s.slice(p);
    if (!/^[0-9.]+$/.test(rest)) fail("Expected " + expected);
    if (!IPV4.test(rest)) fail("Malformed IPv4 address");
    p = s.length;
    bytes += 4;
  };
  const hex = (at: number): number => { let q = at; while (q < s.length && /[0-9a-fA-F]/.test(s[q]!)) q++; return q; };
  /** Groups of hex digits; stops before `::` and before an IPv4 address. */
  const groups = (): boolean => {
    let q = hex(p);
    if (q === p || s[q] === ".") return false;
    for (;;) {
      if (q > p + 4) fail("IPv6 hexadecimal digit sequence too long");
      bytes += 2;
      p = q;
      if (s[p] !== ":" || s[p + 1] === ":") return true;
      q = hex(p + 1);
      if (q === p + 1) fail("Expected digits for an IPv6 address");
      if (s[q] === ".") return true;
      p++;
    }
  };
  const post = (): void => {
    p += 2;
    if (p === s.length) return;
    if (!groups()) v4("hex digits or IPv4 address");
    else if (s[p] === ":") { p++; v4("hex digits or IPv4 address"); }
  };
  let zeros = false;
  if (groups()) {
    if (s.startsWith("::", p)) { zeros = true; post(); }
    else if (s[p] === ":") { p++; v4("IPv4 address"); }
  } else if (s.startsWith("::", p)) { zeros = true; post(); }
  if (p < s.length) fail("Malformed IPv6 address");
  if (bytes > 16) fail("IPv6 address too long");
  if (!zeros && bytes < 16) fail("IPv6 address too short");
  if (zeros && bytes === 16) fail("Malformed IPv6 address");
}

/** The text of a URI, from its parts. */
export const text = (u: Uri): string => (u.scheme === null ? "" : u.scheme + ":")
  + (u.opaque ?? (u.authority === null ? "" : "//" + u.authority) + u.path + (u.query === null ? "" : "?" + u.query))
  + (u.fragment === null ? "" : "#" + u.fragment);

/** A reference in the document at `base`, by RFC 2396 as java.net.URI.resolve has it: a reference with only a query replaces the last name too. */
export function resolve(base: Uri, child: Uri): Uri {
  if (child.opaque !== null || base.opaque !== null || child.scheme !== null) return child;
  if (child.authority !== null) return { ...child, scheme: base.scheme };
  if (child.path === "" && child.query === null && child.fragment !== null) return { ...base, fragment: child.fragment };
  const at = base.path.lastIndexOf("/");
  const path = child.path.startsWith("/") ? child.path
    : normalizePath((at < 0 && base.scheme !== null && child.path !== "" ? "/" : base.path.slice(0, at + 1)) + child.path);
  return { ...base, path, query: child.query, fragment: child.fragment };
}
/** Without '.' and, where a name is before it, '..'; a '..' that has none stays. */
export const normalize = (u: Uri): Uri => u.opaque !== null ? u : { ...u, path: normalizePath(u.path) };
function normalizePath(path: string): string {
  if (!/(^|\/)\.{0,2}(\/|$)/.test(path)) return path;
  const names = path.split("/").filter(n => n !== ""), kept: string[] = [], from: number[] = [], root = path.startsWith("/") ? "/" : "";
  // Each name with the slash after it, which goes when the name does.
  for (const [i, n] of names.entries()) {
    if (n === ".") continue;
    if (n === ".." && kept.length > 0 && kept.at(-1) !== "../") { kept.pop(); from.pop(); }
    else { kept.push(n + (i < names.length - 1 || path.endsWith("/") ? "/" : "")); from.push(i); }
  }
  // A relative path whose first name could now be read as a scheme gets a '.' before it.
  const dot = root === "" && kept[0]?.includes(":") && from[0] !== 0 ? "./" : "";
  return root + dot + kept.join("");
}
