// Which adapter serves a remote (spec 172, D-208). Built-in hosts need no setting; a self-hosted one is named in the user's
// git.hosts, host to kind, as a project's settings never set git (D-055). A new product is a new adapter in ADAPTERS.
import type { HostKind } from "../config/gitsettings.ts";
import { BITBUCKET_CLOUD } from "./bitbucketcloud.ts";
import { BITBUCKET_DATA_CENTER } from "./bitbucketdatacenter.ts";
import type { Forge, ForgeRepo } from "./forge.ts";
import { FORGEJO, GITEA } from "./gitea.ts";
import { GITHUB } from "./github.ts";
import { GITLAB } from "./gitlab.ts";
import { webHost, type GitRemote } from "./gitremote.ts";

export const ADAPTERS: readonly Forge[] = [GITHUB, GITLAB, GITEA, FORGEJO, BITBUCKET_CLOUD, BITBUCKET_DATA_CENTER];
/** Host, in lower case and with a port if not 443, to its adapter. */
export type Forges = ReadonlyMap<string, Forge>;

const known = (): string => ADAPTERS.map(f => f.kind).join(", ");
export function kindOf(kind: string): Forge {
  const f = ADAPTERS.find(a => a.kind === kind);
  if (!f) throw new RangeError(`no git host kind ${kind} (known: ${known()})`);
  return f;
}
/**
 * The built-in hosts and the user's git.hosts. A RangeError refuses a built-in host named as another kind, and another host named bitbucket, whose token
 * Bitbucket Cloud would get.
 */
export function forges(hosts: ReadonlyMap<string, HostKind> = new Map()): Forges {
  const m = new Map<string, Forge>(ADAPTERS.flatMap(f => f.hosts.map(h => [h, f] as const)));
  for (const [host, kind] of [...hosts].sort(([a], [b]) => a < b ? -1 : 1)) {
    const f = kindOf(kind), before = m.get(host);
    if (f === BITBUCKET_CLOUD && before !== f) {
      throw new RangeError(`git.hosts.${host}: bitbucket is Bitbucket Cloud, bitbucket.org only; a self-hosted Bitbucket is bitbucket-datacenter`);
    }
    if (before && before !== f) throw new RangeError(`git.hosts.${host}: ${host} is ${before.kind} already; leave it out`);
    m.set(host, f);
  }
  return m;
}
/** A remote's adapter and repository; a RangeError says which remotes work and how to name a self-hosted host. */
export function find(all: Forges, remote: GitRemote): { forge: Forge; repo: ForgeRepo } {
  const host = webHost(remote), forge = all.get(host);
  if (!forge) throw new RangeError("pull requests need a https://github.com/OWNER/REPO remote, one on gitlab.com, codeberg.org or bitbucket.org, or one on a"
    + " host the user names in ~/.jharness/settings.json:"
    + ` "git": {"hosts": {"${host}": "KIND"}} with KIND one of ${known()} (GitHub Enterprise Server is github, Bitbucket Data Center is`
    + ` bitbucket-datacenter), then restarts JHarness`);
  return { forge, repo: forge.repository(remote) };
}
