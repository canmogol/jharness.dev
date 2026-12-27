// Spec 134 (D-169): the keys of git.credentials and how a remote's URL picks one. A key is HOST, HOST/OWNER or
// HOST/OWNER/REPO; the most specific key that matches the URL wins. Matching is exact per path segment: the host and owner
// ignore case, the repository doesn't, and .git is stripped from the URL. A URL whose path is encoded (%) or isn't plain
// names matches host keys only.
import { withoutSlashes } from "../events/paths.ts";
import * as Uri from "./uri.ts";

/** A host name in lower case, with an optional port. */
export const HOST = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*(:[0-9]{1,5})?$/;
/** An owner or repository name, as GitHub allows them. */
const isName = (s: string): boolean => /^[A-Za-z0-9_.-]{1,100}$/.test(s) && s !== "." && s !== "..";
const EXPECTED = "expected a host name such as github.com, HOST/OWNER such as github.com/acme, or HOST/OWNER/REPO such as github.com/acme/menu.stream";

/** A key: the host and owner are in lower case. */
export interface Key { readonly host: string; readonly owner: string | null; readonly repo: string | null }
/**
 * Where a git or forge request goes: the host has a port unless it is 443, the owner is there when the path has two plain
 * names or more, and the repository when it has exactly two.
 */
export type Target = Key;

/** Parses and checks a key; the error says what is wrong and what is expected. */
export function parseKey(raw: string): Key {
  const no = (why: string): never => { throw new Error(`${why}; ${EXPECTED}`); };
  if (raw === "") no("the key is empty");
  if (raw.includes("://")) no("leave out the scheme (https://)");
  if (raw.includes("@")) no("leave out the user name");
  if (raw.endsWith("/")) no("leave out the trailing /");
  const parts = raw.split("/"), [host = "", owner, repo] = parts;
  if (parts.length > 3) no("at most three parts, HOST/OWNER/REPO");
  if (!HOST.test(host.toLowerCase())) no(`"${host}" isn't a host name`);
  const name = (s: string, what: string): void => { if (!isName(s)) no(`"${s}" isn't a valid ${what} name (letters, digits, '.', '-' and '_')`); };
  // Spec 173: a Bitbucket Data Center personal project, ~USER, is an owner; '~' only leads one.
  if (owner !== undefined) name(owner.replace(/^~/, ""), "owner");
  if (repo !== undefined) name(repo, "repository");
  if (repo?.toLowerCase().endsWith(".git")) no("leave out .git at the end");
  return { host: host.toLowerCase(), owner: owner?.toLowerCase() ?? null, repo: repo ?? null };
}

/** The target of an https:// URL; throws when it isn't one, has no host, or has a user name or password in it. */
export function targetOf(url: string): Target {
  const u = Uri.parse(url);
  if (u?.scheme?.toLowerCase() !== "https" || u.host === null) throw new Error("not an https:// URL with a host");
  if (u.userInfo !== null) throw new Error("the URL has a user name or password in it");
  const host = u.host.toLowerCase() + (u.port === -1 || u.port === 443 ? "" : ":" + u.port);
  const names = withoutSlashes(u.path).replace(/\.git$/, "").split("/").slice(1);
  if (names.length < 2 || !names.every(isName)) return { host, owner: null, repo: null };
  return { host, owner: names[0]!, repo: names.length === 2 ? names[1]! : null };
}

/** The keys that would cover a target, most specific first, for the message that says how to map a token. */
export const keysFor = ({ host, owner, repo }: Target): string[] =>
  [...repo !== null ? [`${host}/${owner}/${repo}`] : [], ...owner !== null ? [`${host}/${owner}`] : [], host];
/** HOST/OWNER/REPO, or as much of it as is known: a key's canonical form. */
export const text = (k: Key | Target): string => keysFor(k)[0]!;

/** How specific a key is: 1 for a host, 2 for an owner, 3 for a repository. */
export const rank = (k: Key): number => k.repo !== null ? 3 : k.owner !== null ? 2 : 1;
export function matches(k: Key, t: Target): boolean {
  if (k.host !== t.host) return false;
  if (k.owner === null) return true;
  return k.owner === t.owner?.toLowerCase() && (k.repo === null || k.repo === t.repo);
}
/** The most specific key that covers the target, with its value; null when none does. */
export function best<V>(entries: Iterable<readonly [Key, V]>, t: Target): readonly [Key, V] | null {
  let found: readonly [Key, V] | null = null;
  for (const e of entries) if (matches(e[0], t) && (found === null || rank(e[0]) > rank(found[0]))) found = e;
  return found;
}
