// A page's links as java.net.URL and jsoup resolve them, which is not as browsers do: nothing is escaped or repaired, so that a
// link is shown as the page has it.
import { trim } from "../config/units.ts";
import { parse as parseAddress } from "./address.ts";

interface Url { readonly protocol: string; readonly authority: string | null; readonly host: string; readonly port: number; readonly path: string;
  readonly query: string | null; readonly ref: string | null }
/** The text isn't a URL to Java. */
class Malformed extends Error {}
const bad = (): never => { throw new Malformed(); };
/** The kinds that Java knows; any other link stays as it is. */
const KNOWN = ["http", "https", "ftp", "file", "mailto"];
const isHttp = (protocol: string): boolean => /^https?$/i.test(protocol);

/** The absolute address of a link on the page at `base`; "" when it has none. */
export function resolveUrl(base: string, link: string): string {
  const rel = link.replace(/[\0-\x1f]+/g, "");
  let from: Url;
  try {
    from = parse(null, base.replace(/[\0-\x1f]+/g, ""));
    return text(checked(relative(from, rel)));
  } catch (e) { if (!(e instanceof Malformed)) throw e; }
  try { return text(withHost(parse(null, rel))); }
  catch (e) {
    if (!(e instanceof Malformed)) throw e;
    return /^[a-zA-Z][a-zA-Z0-9+-.]*:/.test(rel) && !/^https?:/i.test(rel) ? rel : "";
  }
}
/** What Java refuses in a host's name, with the letters that some systems read as one of / : ? # @. */
const NOT_IN_HOST = /[\0-\x20\x7f"#/:<>?@[\\\]^`{|}\u2047-\u2049\u2100\u2101\u2105\u2106\u2a74\ufe55\ufe56\ufe5f\ufe6b\uff03\uff0f\uff1a\uff1f\uff20]/;
const relative = (base: Url, rel: string): Url => parse(base, rel.startsWith("?") ? base.path + rel : rel);
/** Without the ../ that a path starts with when it goes above the root, and with only a host and port of the authority. */
function checked(u: Url): Url {
  const file = (u.path + (u.query === null ? "" : "?" + u.query)).replace(/^\/(?:\.\.?\/)+/, "/") + (u.ref === null ? "" : "#" + u.ref);
  const hash = file.indexOf("#"), before = hash < 0 ? file : file.slice(0, hash), mark = before.lastIndexOf("?");
  return withHost({
    ...u, authority: u.host + (u.port < 0 ? "" : ":" + u.port), path: mark < 0 ? before : before.slice(0, mark), query: mark < 0 ? null
      : before.slice(mark + 1), ref: hash < 0 ? null : file.slice(hash + 1),
  });
}
const withHost = (u: Url): Url => isHttp(u.protocol) && u.host === "" ? bad() : u;
const text = (u: Url): string => `${u.protocol}:${u.authority ? "//" + u.authority : ""}${u.path}${u.query === null ? "" : "?" + u.query}${u.ref === null ? ""
  : "#" + u.ref}`;

/** As new URL(base, spec) and URLStreamHandler.parseURL. */
function parse(base: Url | null, spec: string): Url {
  let s = trim(spec).replace(/^url:/i, ""), protocol: string | null = null, relative = false;
  const colon = /^([^/:#][^/:]*):/.exec(s);
  if (colon && /^\p{L}[\p{L}\p{Nd}.+-]*$/u.test(colon[1]!)) { protocol = colon[1]!.toLowerCase(); s = s.slice(colon[0].length); }
  if (base && (protocol === null || protocol === base.protocol)) relative = protocol === null || base.path.startsWith("/");
  const kind = protocol ?? base?.protocol ?? bad();
  if (!KNOWN.includes(kind)) bad();
  const from: Url = relative ? base! : { protocol: kind, authority: null, host: "", port: -1, path: "", query: null, ref: null }, hash = s.indexOf("#");
  let ref: string | null = null;
  if (hash >= 0) { ref = s.slice(hash + 1); s = s.slice(0, hash); }
  let { authority, host, port, path, query } = { ...from, query: relative && s === "" ? from.query : null };
  if (relative && s === "") ref ??= from.ref;
  if (kind === "mailto") return s.trim() === "" ? bad() : { protocol: kind, authority: null, host: "", port: -1, path: s, query: null, ref: null };
  const mark = s.indexOf("?"), only = mark === 0;
  if (mark >= 0) { query = s.slice(mark + 1); s = s.slice(0, mark); }
  if (s.startsWith("//") && !s.startsWith("////")) {
    const end = s.indexOf("/", 2);
    authority = s.slice(2, end < 0 ? s.length : end);
    ({ host, port } = server(authority));
    s = end < 0 ? "" : s.slice(end);
    if (authority !== "") path = "";
  }
  if (s.startsWith("/")) path = s;
  else if (s !== "") path = path !== "" ? joined(path, s, authority !== null) : (authority !== null ? "/" : "") + s;
  else if (only && relative) path = path.slice(0, path.lastIndexOf("/") + 1) || "/";
  return { protocol: kind, authority, host, port, path, query, ref };
}
function server(authority: string): { host: string; port: number } {
  const parts = authority.split("@");
  if (parts.length > 2) return { host: "", port: -1 };
  if (parts.length === 2 && /[\0-\x1f\x7f#/?@[\\\]]/.test(parts[0]!)) bad();
  const at = parts.at(-1)!, m = at.startsWith("[") ? /^(\[[^\]]{2,}\])(?::(.*))?$/s.exec(at) : /^([^:]*)(?::(.*))?$/s.exec(at);
  if (!m || at.startsWith("[") && !(m[1]!.includes(":") && parseAddress(m[1]!))) return bad();
  if (m[2] && !/^[+-]?\p{Nd}+$/u.test(m[2])) bad();
  const port = m[2] ? Number(m[2]) : -1, zone = /^\[[^%]*%?(.*)\]$/s.exec(m[1]!);
  if (zone ? /[\0-\x1f\x7f[\]/\\#?]/.test(zone[1]!) : NOT_IN_HOST.test(m[1]!)) bad();
  return port >= -1 && port < 2 ** 31 ? { host: m[1]!, port } : bad();
}
/** A path beside another one, without the . and .. that can go. */
function joined(base: string, s: string, server: boolean): string {
  const at = base.lastIndexOf("/");
  let path = (at < 0 && server ? "/" : base.slice(0, at + 1)) + s;
  path = path.replace(/\/(?:\.\/)+/g, "/");
  // Java's: a name goes with the /../ after it, but the first of a path without a slash; so does a .. that isn't the first.
  const out: string[] = [], names = path.split("/"), last = names.pop()!;
  for (const n of names) if (n === ".." && out.length >= 2 && !(out.length === 2 && out[0] === "" && out[1] === "..")) out.pop(); else out.push(n);
  path = [...out, last].join("/");
  // And a /.. at the end cuts the path at the first name that starts with two dots.
  while (path.endsWith("/..")) {
    const i = path.indexOf("/.."), cut = i > 0 ? path.lastIndexOf("/", i - 1) : -1;
    if (cut < 0) break;
    path = path.slice(0, cut + 1);
  }
  if (path.startsWith("./") && path.length > 2) path = path.slice(2);
  return path.endsWith("/.") ? path.slice(0, -1) : path;
}
