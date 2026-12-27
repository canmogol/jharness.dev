// Bitbucket Cloud, bitbucket.org only (specs 173, 200, D-228). Its API is on another host, api.bitbucket.org/2.0. The token is the
// bitbucket.org key's, sent as a bearer token: Atlassian API tokens take that without the account's email, and repository,
// project and workspace access tokens take nothing else. git over https gets it with the user x-token-auth, which both accept.
// Checks are the pull request's statuses; the review is the participants' states; Cloud says nothing of conflicts.
import { write } from "../events/json.ts";
import { isBlank } from "../events/paths.ts";
import { asBool, asInt, asText, at, basic, cut, fields, forgeRepo, fullName, items, NEW_TOKEN, pushFirst, str, together, twoNames, under, type Forge,
  type ForgeRepo } from "./forge.ts";
import { webHost } from "./gitremote.ts";
import type { Listed } from "./pullview.ts";

const HOST = "bitbucket.org";
/** Fixed, never taken from an answer or a project. */
export const API = "https://api.bitbucket.org/2.0";
const pulls = (r: ForgeRepo): string => `/repositories/${r.path[0]}/${r.path[1]}/pullrequests`;
/** An account's nickname, else its display name. */
const nameOf = (account: unknown): string => str(at(account, "nickname")) || str(at(account, "display_name"));
/** {"type": "error", "error": {"message", "detail", "fields"}} in words. */
export function wordsOf(a: unknown, raw: string): string {
  const e = at(a, "error"), message = asText(at(e, "message")), detail = at(e, "detail");
  const text = together([[message, typeof detail === "string" && !isBlank(detail) ? detail : ""].filter(x => x !== "").join(": "), ...fields(at(e, "fields"))]);
  return cut(text === "" ? raw : text);
}
const listed = (pr: unknown): Listed => {
  const state = asText(at(pr, "state"));
  return {
    number: asInt(at(pr, "id")), title: str(at(pr, "title")), url: str(at(pr, "links", "html", "href")), state: state === "OPEN" ? "open" : state === "MERGED"
      ? "merged" : "closed", draft: asBool(at(pr, "draft")),
    head: str(at(pr, "source", "branch", "name")), base: str(at(pr, "destination", "branch", "name")), author: nameOf(at(pr, "author")),
      updatedAt: str(at(pr, "updated_on")),
  };
};

export const BITBUCKET_CLOUD: Forge = {
  kind: "bitbucket", product: "Bitbucket Cloud", noun: "pull request", mark: "#", hosts: [HOST], noDrafts: null,
  permissions: "the write:pullrequest:bitbucket scope (pullrequest:write for an access token)",
  tokenNeeds: "A Bitbucket Cloud API token needs the write:pullrequest:bitbucket scope, and write:repository:bitbucket for the push before it; a repository,"
    + " project or workspace access token needs pullrequest:write and"
    + " repository:write.",
  gitAuthorization: token => basic("x-token-auth", token),
  auth: token => ["Authorization", "Bearer " + token],
  repository(remote) {
    if (webHost(remote) !== HOST || !twoNames(remote.path, /^[A-Za-z0-9_.-]{1,128}$/))
      throw new RangeError("Bitbucket Cloud pull requests need a https://bitbucket.org/WORKSPACE/REPO or git@bitbucket.org:WORKSPACE/REPO.git remote");
    return forgeRepo(HOST, remote.path);
  },
  api(r) {
    // Another host's token must never go to Bitbucket Cloud's API.
    if (r.host !== HOST) throw new RangeError("Bitbucket Cloud is bitbucket.org only, not " + r.host);
    return API;
  },
  request: (api, r, p) => ({
    method: "POST", url: under(api, pulls(r)), headers: [["Accept", "application/json"], ["Content-Type", "application/json"]],
    body: write({ title: p.title, source: { branch: { name: p.head } }, destination: { branch: { name: p.base } }, description: p.body ?? undefined,
      draft: p.draft || undefined }),
  }),
  opened: (status, a) => status !== 201 ? null : { number: asInt(at(a, "id")), url: asText(at(a, "links", "html", "href")), draft: asBool(at(a, "draft")) },
  refused({ status, answer, raw, repo, proposal: { head, base }, source }) {
    const text = wordsOf(answer, raw), lower = text.toLowerCase(), r = fullName(repo);
    const hint = status === 401 ? ` (${source}${NEW_TOKEN}`
      : status === 403 ? ` (${source} can't open pull requests on ${r}: an API token needs the write:pullrequest:bitbucket scope, an access token`
        + ` pullrequest:write, and write access to ${r}. The user (not the agent) makes a`
        + ` new token on Bitbucket, or maps another token to bitbucket.org/${repo.path[0]} in git.credentials in ~/.jharness/settings.json and restarts`
        + ` JHarness)`
      : status === 404 ? ` (no repository ${r} the token can see on bitbucket.org)`
      : lower.includes("branch") && /not found|does not exist|no such/.test(lower) ? ` (${pushFirst(head)})`
      : lower.includes("no changes") ? ` (${head} has no commits that ${base} doesn't have)`
      : lower.includes("already") ? ` (a pull request from ${head} to ${base} may be open already)` : "";
    return `Bitbucket Cloud refused the pull request (HTTP ${status}): ${text}${hint}`;
  },
  reason: wordsOf,
  readHeaders: [["Accept", "application/json"]],
  list: (r, max) => `${pulls(r)}?state=OPEN&sort=-created_on&pagelen=${max}`,
  listed: a => items(at(a, "values")).map(listed),
  view: (r, number) => `${pulls(r)}/${number}`,
  viewed(pr, v) {
    v.pull = listed(pr);
    v.sha = at(pr, "source", "commit", "hash");
    v.body = str(at(pr, "description"));
    for (const p of items(at(pr, "participants"))) {
      const who = nameOf(at(p, "user")), state = asText(at(p, "state"));
      if (state === "approved" || state === "changes_requested") v.reviewer(who, state);
      else if (asBool(at(p, "approved"))) v.reviewer(who, "approved");
      else if (asText(at(p, "role")) === "REVIEWER") v.requested(who);
    }
    for (const r of items(at(pr, "reviewers"))) v.requested(nameOf(r));
  },
  more: (r, v) => [{ name: "statuses", path: `${pulls(r)}/${v.pull.number}/statuses?pagelen=100` }],
  read(_, a, v) {
    for (const s of items(at(a, "values"))) {
      const state = asText(at(s, "state"));
      v.check(str(at(s, "name")) || str(at(s, "key")), state === "SUCCESSFUL" ? "passed" : state === "INPROGRESS" ? "pending" : "failed", str(at(s, "url")));
    }
    if (typeof at(a, "next") === "string") v.checksTruncated = true;
  },
};
