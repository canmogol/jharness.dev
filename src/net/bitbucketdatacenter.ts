// Bitbucket Data Center on a host that the user names bitbucket-datacenter in git.hosts (specs 173, 200, D-228). Remotes are
// https://HOST/scm/PROJECT/REPO.git and ssh://git@HOST:7999/PROJECT/REPO.git; the repository is PROJECT/REPO without scm. An HTTP
// access token goes as a bearer token, for the API and for git over https. Checks are the head commit's build statuses, beside
// the API under /rest; whether it can be merged is a call of its own.
import { instant } from "../events/clock.ts";
import { write } from "../events/json.ts";
import { asBool, asInt, asText, at, cut, forgeRepo, fullName, items, pushFirst, str, together, under, type Forge, type ForgeRepo } from "./forge.ts";
import { webHost } from "./gitremote.ts";
import type { Listed } from "./pullview.ts";

const pulls = (r: ForgeRepo): string => `/projects/${r.path[0]}/repos/${r.path[1]}/pull-requests`, reads = (r: ForgeRepo): string => "/api/latest" + pulls(r);
const nameOf = (user: unknown): string => str(at(user, "name")) || str(at(user, "displayName"));
/** {"errors": [{"context", "message", "exceptionName"}]} in words. */
export const wordsOf = (a: unknown, raw: string): string => cut(together(items(at(a, "errors")).map(e => at(e, "message")).filter(m => typeof m === "string"))
  || raw);
const when = (ms: unknown): string => typeof ms === "number" && Math.abs(ms) <= 8.64e15 ? instant(Math.trunc(ms)) : "";
const listed = (pr: unknown): Listed => {
  const state = asText(at(pr, "state"));
  return {
    number: asInt(at(pr, "id")), title: str(at(pr, "title")), url: str(at(pr, "links", "self", 0, "href")), state: state === "OPEN" ? "open"
      : state === "MERGED" ? "merged" : "closed", draft: asBool(at(pr, "draft")),
    head: str(at(pr, "fromRef", "displayId")), base: str(at(pr, "toRef", "displayId")), author: nameOf(at(pr, "author", "user")),
      updatedAt: when(at(pr, "updatedDate")),
  };
};

export const BITBUCKET_DATA_CENTER: Forge = {
  kind: "bitbucket-datacenter", product: "Bitbucket Data Center", noun: "pull request", mark: "#", hosts: [], noDrafts: null,
  draftDropped: "Bitbucket Data Center opened it ready for review: draft pull requests need version 8.18 or later",
  permissions: "Repository write permission",
  tokenNeeds: "A Bitbucket Data Center HTTP access token (personal, project or repository) needs Repository write permission.",
  gitAuthorization: token => "Bearer " + token,
  auth: token => ["Authorization", "Bearer " + token],
  repository(remote) {
    const { path, scheme, host } = remote, repo = scheme === "ssh" ? path : path.length === 3 && path[0] === "scm" ? path.slice(1) : [];
    // A project's key, or ~USER for a personal project.
    if (repo.length !== 2 || !/^~?[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(repo[0]!) || !/^[A-Za-z0-9_.-]{1,128}$/.test(repo[1]!))
      throw new RangeError(`Bitbucket Data Center pull requests need a https://${webHost(remote)}/scm/PROJECT/REPO.git or`
        + ` ssh://git@${host}:7999/PROJECT/REPO.git remote (one under a path such as`
        + " https://HOST/bitbucket/scm/… isn't supported)");
    return forgeRepo(webHost(remote), repo);
  },
  api: r => `https://${r.host}/rest/api/latest`,
  request(api, r, p) {
    const ref = (branch: string): object => ({ id: "refs/heads/" + branch, repository: { slug: r.path[1], project: { key: r.path[0] } } });
    return {
      method: "POST", url: under(api, pulls(r)), headers: [["Accept", "application/json"], ["Content-Type", "application/json"]],
      body: write({ title: p.title, description: p.body ?? undefined, fromRef: ref(p.head), toRef: ref(p.base), draft: p.draft || undefined }),
    };
  },
  opened: (status, a) => status !== 201 ? null : { number: asInt(at(a, "id")), url: asText(at(a, "links", "self", 0, "href")), draft: asBool(at(a, "draft")) },
  refused({ status, answer, raw, repo, proposal: { head, base, draft }, source }) {
    const text = wordsOf(answer, raw), lower = text.toLowerCase(), r = fullName(repo),
      kinds = items(at(answer, "errors")).map(e => asText(at(e, "exceptionName"))).join(" ").toLowerCase();
    // It answers 401 both for a token it doesn't take and for one without the permission.
    const hint = status === 401 || status === 403
      ? ` (${source} was refused, or can't open pull requests on ${r}: it may have expired or been revoked, and it needs Repository write permission. The`
        + ` user (not the agent) puts a new`
        + ` token in ~/.jharness/secrets (mode 0600) or the environment, or maps another token to ${repo.host}/${repo.path[0]} in git.credentials in`
        + ` ~/.jharness/settings.json, then restarts JHarness, which reads settings and`
        + " secrets only at start)"
      : status === 404 ? lower.includes("branch") || lower.includes("ref") ? ` (${pushFirst(head)})`
        : ` (no repository ${r} the token can see on ${repo.host}, or no branch ${head} there: push it first)`
      : status !== 409 ? draft && lower.includes("draft") ? " (draft pull requests need Bitbucket Data Center 8.18 or later; open it without draft)" : ""
      : kinds.includes("duplicatepullrequest") || lower.includes("already exists") ? ` (a pull request from ${head} to ${base} is already open)`
      : kinds.includes("emptypullrequest") || lower.includes("up-to-date") ? ` (${base} already has every commit of ${head})`
      : lower.includes("archived") ? ` (${r} is archived)` : "";
    return `Bitbucket Data Center refused the pull request (HTTP ${status}): ${text}${hint}`;
  },
  reason: wordsOf,
  readBase: r => `https://${r.host}/rest`,
  readHeaders: [["Accept", "application/json"]],
  list: (r, max) => `${reads(r)}?state=OPEN&order=NEWEST&limit=${max}`,
  listed: a => items(at(a, "values")).map(listed),
  view: (r, number) => `${reads(r)}/${number}`,
  viewed(pr, v) {
    v.pull = listed(pr);
    v.sha = at(pr, "fromRef", "latestCommit");
    v.body = str(at(pr, "description"));
    for (const r of items(at(pr, "reviewers"))) {
      const status = asText(at(r, "status"));
      v.reviewer(nameOf(at(r, "user")), status === "APPROVED" ? "approved" : status === "NEEDS_WORK" ? "changes_requested" : "pending");
    }
  },
  more(r, v) {
    if (v.sha === null) v.noHead();
    return [
      ...v.pull.state === "open" ? [{ name: "merge", path: `${reads(r)}/${v.pull.number}/merge` }] : [],
      ...v.sha !== null ? [{ name: "builds", path: `/build-status/latest/commits/${v.sha}?limit=100` }] : [],
    ];
  },
  read(call, a, v) {
    if (call === "merge") {
      const conflicted = at(a, "conflicted");
      v.mergeable = asText(at(a, "outcome")) === "UNKNOWN" || typeof conflicted !== "boolean" ? null : !conflicted;
      return;
    }
    for (const b of items(at(a, "values"))) {
      const state = asText(at(b, "state"));
      v.check(str(at(b, "name")) || str(at(b, "key")), state === "SUCCESSFUL" ? "passed" : state === "FAILED" || state === "CANCELLED" ? "failed" : "pending",
        str(at(b, "url")));
    }
    if (at(a, "isLastPage") !== undefined && !asBool(at(a, "isLastPage"), true)) v.checksTruncated = true;
  },
};
