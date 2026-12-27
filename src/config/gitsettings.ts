// The git section (spec 017, D-055). Only the user's settings may set it.
import { fail, section } from "./check.ts";
import { HOST, parseKey, text } from "./gitcredentials.ts";
import { isObject, isText, type Node } from "./jsonread.ts";

export interface GitSettings {
  /**
   * HOST, HOST/OWNER or HOST/OWNER/REPO, in its canonical form (spec 134, D-169), to the name of the secret (D-042) whose
   * token git sends for that key only.
   */
  readonly credentials: ReadonlyMap<string, string>;
  /** Spec 172 (D-208): a self-hosted git host's kind, so that pull requests can be opened there. */
  readonly hosts: ReadonlyMap<string, HostKind>;
}
/** Each has a pull request adapter. Spec 173: bitbucket is Cloud, bitbucket.org only. */
export const KINDS = ["github", "gitlab", "gitea", "forgejo", "bitbucket", "bitbucket-datacenter"] as const;
export type HostKind = typeof KINDS[number];
/** The name of a secret. */
export const SECRET = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function parse(n: Node | undefined, source: string): GitSettings {
  const credentials = new Map<string, string>(), hosts = new Map<string, HostKind>(), written = new Map<string, string>();
  for (const [key, v] of section(n, source, "git") ?? []) {
    const where = `${source}: git.${key}`;
    if (key === "hosts") { readHosts(v, where, hosts); continue; }
    if (key !== "credentials") fail(where + " is not a known setting (known: credentials, hosts)");
    if (!isObject(v)) fail(where + " must be an object of HOST, HOST/OWNER or HOST/OWNER/REPO to secret name");
    for (const [name, secret] of v) {
      let k: string;
      try { k = text(parseKey(name)); }
      catch (e) { fail(`${where}.${name}: ${(e as Error).message}`); }
      if (!isText(secret) || !SECRET.test(secret)) fail(`${where}.${name}: expected the name of a secret, such as GITHUB_TOKEN`);
      const before = written.get(k);
      if (before !== undefined) fail(`${where}: "${before}" and "${name}" are the same key (the host and owner ignore case); keep one`);
      written.set(k, name);
      credentials.set(k, secret);
    }
  }
  return { credentials, hosts };
}
/** HOST, with a port if the web server isn't on 443, to one of KINDS. */
function readHosts(n: Node, where: string, into: Map<string, HostKind>): void {
  if (!isObject(n)) fail(`${where} must be an object of host name to kind (${KINDS.join(", ")}), such as {"git.acme.corp": "gitlab"}`);
  for (const [name, v] of n) {
    const host = name.toLowerCase(), kind = KINDS.find(k => k === v);
    if (!HOST.test(host)) fail(`${where}.${name}: expected a host name such as git.acme.corp (no scheme, user or path)`);
    if (kind === undefined) fail(`${where}.${name}: expected one of ${KINDS.join(", ")}`);
    if (into.has(host)) fail(`${where}: "${name}" is named twice (host names ignore case); keep one`);
    into.set(host, kind);
  }
}
