// What git operations say about the git hosts' adapters (src/net/forges.ts; specs 134, 172, 173).
import { keysFor, type Target } from "../config/gitcredentials.ts";
import { fullName, type Forge, type ForgeRepo } from "../net/forge.ts";

/** The repository as a question names it: with its host unless the host is built in. */
export const shownRepo = (forge: Forge, repo: ForgeRepo): string => forge.hosts.includes(repo.host) ? fullName(repo) : `${repo.host}/${fullName(repo)}`;

/** Spec 114: the host whose git.credentials token opens pull requests, and the API it is sent to. */
export const GITHUB = "github.com";

/** The secret name to suggest for a host: GITHUB_TOKEN for github.com, GITLAB_TOKEN for gitlab.com. */
export const suggestedSecret = (host: string): string => host.split(/[.:]/, 1)[0]!.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_TOKEN";
/**
 * Spec 134: what the user does to map a token, with the exact keys for this target, where the secret goes, the token's permissions (`needs`,
 * a whole sentence) and the restart.
 */
export function setup(what: string, t: Target, needs: string): string {
  const [first, ...more] = keysFor(t), secret = suggestedSecret(t.host);
  const others = more.length === 0 ? "" : ` (or the key ${more.map(k => `"${k}"`).join(" or ")}${
    more.length === 2 ? ", for the owner's repositories or every repository on the host" : ", for every repository on the host"})`;
  return `${what}, and none is mapped for ${first}. The user (not the agent) sets one up: 1. add "git": {"credentials": {"${first}": "${secret}"}} to ~/.jharness/settings.json`
    + `${others}; 2. put ${secret}=<the token> in ~/.jharness/secrets (mode 0600) or in the environment; 3. restart JHarness, which reads settings and secrets only at start. ${needs}`;
}
const UNMAPPED = /^opening a (pull request|merge request) on [^ \t\n\v\f\r]+ needs a ([A-Za-z][A-Za-z ]{0,40}?) token, and none is mapped for ([^ \t\n\v\f\r]+?)\. /;
/** Spec 172: a pull request's "no token" message in parts: what it is called, the product and the target; null for any other message. */
export function unmapped(message: string | null): { readonly noun: string; readonly product: string; readonly target: string } | null {
  const m = UNMAPPED.exec(message ?? "");
  return m && { noun: m[1]!, product: m[2]!, target: m[3]! };
}
/** Spec 134: the target a GitHub pull request's "no token" message names, or null for any other message. */
export function unmappedGithubTarget(message: string | null): string | null {
  const u = unmapped(message);
  return u?.product === "GitHub" ? u.target : null;
}
