// A git remote's URL (spec 172), as `git remote get-url` gives it, taken apart for finding the repository on its host. Three
// shapes: https://HOST[:PORT]/PATH, ssh://[USER@]HOST[:PORT]/PATH and git's [USER@]HOST:PATH. Only pull requests read ssh
// remotes; git itself still runs over https only.
import { read, UriError, type Uri } from "../config/uri.ts";
import { isBlank, strip, withoutSlashes } from "../events/paths.ts";

export interface GitRemote {
  /** ssh for a remote written as USER@HOST:PATH too. */
  readonly scheme: "https" | "ssh";
  /** In lower case, without a port. */
  readonly host: string;
  /** The URL's, or -1; for ssh it says nothing about the web server. */
  readonly port: number;
  /** Without empty parts and without .git at the end. */
  readonly path: readonly string[];
}
const MAX = 2048, USER = /^[A-Za-z0-9._-]{1,100}$/;
const no = (why: string): never => { throw new RangeError(why); };

/** Reads a remote's URL; a RangeError says what is wrong and never repeats a password from it. */
export function parse(raw: string | null): GitRemote {
  if (raw === null || isBlank(raw)) return no("the remote has no URL");
  const s = strip(raw), scheme = s.indexOf("://");
  if (s.length > MAX || /[\0-\x20\x7f]/.test(s)) no(`the remote's URL is over ${MAX} characters or has spaces or control characters in it`);
  if (scheme >= 0) return url(s, s.slice(0, scheme).toLowerCase());
  // git's short form has a ':' before any '/'.
  const m = /^([^:/]+):(.*)$/s.exec(s);
  if (!m) return no("the remote isn't an https://, ssh:// or USER@HOST:PATH URL (a local path has no host)");
  const at = m[1]!.lastIndexOf("@");
  if (at >= 0 && !USER.test(m[1]!.slice(0, at))) no("the remote's user name isn't plain (letters, digits, '.', '-' and '_')");
  return { scheme: "ssh", host: hostOf(m[1]!.slice(at + 1)), port: -1, path: segments(m[2]!) };
}
function url(s: string, scheme: string): GitRemote {
  if (scheme !== "https" && scheme !== "ssh") return no(`the remote's scheme is ${scheme.length > 20 ? scheme.slice(0, 20) + "…"
    : scheme}:; pull requests need an https://, ssh:// or USER@HOST:PATH remote`);
  let u: Uri;
  try { u = read(s); }
  catch (e) { return e instanceof UriError ? no("the remote's URL isn't valid: " + e.message) : (() => { throw e; })(); }
  if (u.query !== null || u.fragment !== null) no("the remote's URL has a query or fragment");
  if (u.userInfo !== null
    && (scheme === "https"
    || !USER.test(u.userInfo)))
    no("the remote's URL has a user name or password in it; JHarness sends only tokens mapped in git.credentials");
  return { scheme, host: hostOf(u.host ?? no("the remote's URL has no host")), port: u.port, path: segments(u.path) };
}
function hostOf(h: string): string {
  const host = h.toLowerCase();
  // Label by label, so that no pattern goes back over the dots.
  return host.length <= MAX && host.split(".").every(l => /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(l)) ? host : no("the remote's host isn't a host name");
}
function segments(raw: string): string[] {
  const p = withoutSlashes(raw).replace(/\.git$/, "").replace(/^\/+/, "");
  if (p === "") no("the remote's URL has no repository path");
  const seg = p.split("/");
  for (const x of seg) if (!/^[A-Za-z0-9_.~+-]{1,255}$/.test(x) || x === "."
    || x === "..")
    no("the remote's path has a part that isn't a plain name (letters, digits, '.', '-', '_')");
  return seg;
}
/** The host that a token and a git.hosts entry are keyed by: with the port of an https remote on another than 443. An ssh remote's port is the ssh server's. */
export const webHost = ({ scheme, host, port }: GitRemote): string => scheme === "https" && port !== -1 && port !== 443 ? `${host}:${port}` : host;
/** The URL to show, without the user. */
export const text = ({ scheme, host, port, path }: GitRemote): string => `${scheme}://${host}${port === -1 ? "" : ":" + port}/${path.join("/")}`;
